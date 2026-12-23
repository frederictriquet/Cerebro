import assert from 'node:assert/strict';
import test from 'node:test';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree, fakeReact, settle } from './fixtures/component-harness.mjs';
import { scopeHash } from '../web/src/route.ts';

// [SPEC-UI-11] The palette as a component: what its window does with the keys, the rows and the writes. The window itself
// (the Modal) and the list (PaletteView) are stubs here; their markup is tested in tests/palette.test.mjs.

const now = new Date(2026, 11, 20, 10, 0, 0).getTime();
const projects = [
  { id: 'fournil', name: 'Fournil' },
  { id: 'potager', name: 'Potager' },
];
const sessions = [
  {
    id: 's1',
    projectId: 'fournil',
    agent: 'claude',
    title: 'Page de paiement',
    prompt: '',
    status: 'idle',
    attention: false,
    pendingFindings: 0,
    updatedAt: now - 60_000,
  },
];
const press = (key, overrides = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  nativeEvent: { isComposing: false },
  prevented: 0,
  preventDefault() {
    this.prevented += 1;
  },
  ...overrides,
});

// `states` are the values of the useState calls of the component, in order: the clock, the text, the filter, the
// highlighted row, the write in flight and the message.
const state = ({ query = '', filter = 'all', active = 0, busy = false, feedback = null } = {}) => [
  now,
  query,
  filter,
  active,
  busy,
  feedback,
];

const topicListCalls = [];

async function mount({
  states = state(),
  scope = 'fournil',
  calendar = { status: null, failure: null },
  globalBacklog = { backlog: null, failure: null },
  topicList = { topics: [], error: null },
  store = {},
  api = {},
} = {}) {
  const calls = { go: [], focus: [], created: [], createdGlobal: [], refreshed: 0, closed: 0, newSession: [] };
  const fake = fakeReact(states);
  const effects = [];
  const tree = createTree(
    {
      'store.tsx': {
        useStore: () => ({
          sessions,
          tasks: [],
          epics: [],
          projects,
          createTask: async (...args) => {
            calls.created.push(args);
            if (store.refuse !== undefined) throw new Error(store.refuse);
            return {};
          },
        }),
      },
      'agenda/useCalendar.ts': { useCalendarReading: () => calendar },
      'topics/useTopicList.ts': {
        useTopicList: (...args) => {
          topicListCalls.push(args);
          return topicList;
        },
      },
      'backlog/useGlobalBacklog.ts': {
        useGlobalBacklogReading: () => ({
          ...globalBacklog,
          refresh: async () => {
            calls.refreshed += 1;
          },
        }),
      },
      'api.ts': {
        createGlobalTask: async (...args) => {
          calls.createdGlobal.push(args);
          if (api.refuse !== undefined) throw new Error(api.refuse);
        },
      },
      'Dialog.tsx': { Modal: function Modal() {} },
      'palette/PaletteView.tsx': { PaletteView: function PaletteView() {} },
      'route.ts': { go: (hash) => calls.go.push(hash), scopeHash },
      'focus-request.ts': { requestFocus: (...args) => calls.focus.push(args), PLAN_RECURRING: 'plan-recurring' },
    },
    {
      ...fake.react,
      useId: () => 'pal',
      useEffect: (effect) => {
        effects.push(effect);
      },
    },
  );
  const { Palette } = await tree.load('palette/Palette.tsx');
  const element = Palette({
    scopeProjectId: scope,
    onClose: () => {
      calls.closed += 1;
    },
    onNewSession: (request) => calls.newSession.push(request),
  });
  return {
    modal: element.props,
    view: element.props.children.props,
    calls,
    updates: fake.updates,
    runEffects: () => effects.forEach((effect) => effect()),
  };
}

// The last value a state received: the message of a write is set after the one that clears it.
const lastUpdate = (updates, index) => updates.findLast((update) => update.index === index)?.value;
const titles = (view) => view.sections.flatMap((section) => section.entries.map((entry) => entry.title));

test('la fenêtre porte le titre « Palette de commandes », caché, et la classe de la palette', async () => {
  const { modal } = await mount();
  assert.equal(modal.title, 'Palette de commandes');
  assert.equal(modal.hideTitle, true);
  assert.equal(modal.className, 'palette');
});

test('Échap et le clic à l’extérieur ferment la palette, sauf pendant une écriture : un refus ne se perdrait pas', async () => {
  const idle = await mount();
  idle.modal.onClose();
  assert.equal(idle.calls.closed, 1);

  const writing = await mount({ states: state({ query: 'texte', busy: true }) });
  writing.modal.onClose();
  assert.equal(writing.calls.closed, 0);
  const key = press('k', { metaKey: true });
  writing.view.onKeyDown(key);
  assert.equal(writing.calls.closed, 0, '⌘K ne referme pas non plus');
  assert.equal(key.prevented, 1, 'la touche est tout de même prise');

  const toggled = await mount();
  toggled.view.onKeyDown(press('k', { metaKey: true }));
  assert.equal(toggled.calls.closed, 1, '⌘K referme la palette');
});

test('le champ reprend le focus quand l’écriture se termine : le clic extérieur refusé le lui avait pris', async () => {
  globalThis.document = { getElementById: () => null };
  try {
    for (const [busy, taken] of [
      [false, 1],
      [true, 0],
    ]) {
      const { view, runEffects } = await mount({ states: state({ busy }) });
      let focused = 0;
      view.inputRef.current = {
        focus: () => {
          focused += 1;
        },
      };
      runEffects();
      assert.equal(focused, taken, busy ? 'pendant l’écriture le focus reste où il est' : 'écriture finie');
    }
  } finally {
    delete globalThis.document;
  }
});

test('la ligne en surbrillance reste visible : la liste défile jusqu’à elle, même quand la surbrillance dépasse la liste', async () => {
  const scrolled = [];
  globalThis.document = {
    getElementById: (id) => ({
      scrollIntoView: (options) => {
        scrolled.push([id, options]);
      },
    }),
  };
  try {
    const { runEffects, view } = await mount({ states: state({ query: 'paiement', active: 1 }) });
    runEffects();
    assert.equal(titles(view).length, 4, 'une session et trois actions : quatre lignes');
    assert.deepEqual(scrolled, [['pal-1', { block: 'nearest' }]]);
    scrolled.length = 0;
    const past = await mount({ states: state({ query: 'paiement', active: 40 }) });
    past.runEffects();
    assert.deepEqual(scrolled, [['pal-3', { block: 'nearest' }]], 'la dernière ligne, pas une ligne absente');
  } finally {
    delete globalThis.document;
  }
});

test('la saisie remet la première ligne, efface le message et change la liste ; les filtres de la palette suivent', async () => {
  const { view, updates } = await mount({ states: state({ active: 2, feedback: { tone: 'ok', text: 'Fait' } }) });
  view.onQuery('pai');
  assert.deepEqual(updates, [
    { index: 1, value: 'pai' },
    { index: 3, value: 0 },
    { index: 5, value: null },
  ]);
  const filtered = await mount();
  filtered.view.onFilter('tasks');
  assert.deepEqual(filtered.updates, [
    { index: 2, value: 'tasks' },
    { index: 3, value: 0 },
  ]);
});

test('Tab passe au filtre suivant, Maj+Tab au précédent, et la touche n’atteint pas le navigateur', async () => {
  const forward = await mount();
  const tab = press('Tab');
  forward.view.onKeyDown(tab);
  assert.deepEqual(forward.updates, [
    { index: 2, value: 'sessions' },
    { index: 3, value: 0 },
  ]);
  assert.equal(tab.prevented, 1);
  const backward = await mount();
  backward.view.onKeyDown(press('Tab', { shiftKey: true }));
  assert.equal(backward.updates[0].value, 'actions', 'depuis Tout, en arrière : le dernier filtre');
});

test('↓ et ↑ déplacent la ligne choisie et s’arrêtent aux bornes', async () => {
  const states = state({ query: 'paiement' });
  const down = await mount({ states });
  down.view.onKeyDown(press('ArrowDown'));
  assert.deepEqual(down.updates, [{ index: 3, value: 1 }]);
  const last = await mount({ states: state({ query: 'paiement', active: 99 }) });
  assert.equal(last.view.active, titles(last.view).length - 1, 'la ligne choisie reste dans la liste');
  last.view.onKeyDown(press('ArrowDown'));
  assert.deepEqual(last.updates, [{ index: 3, value: titles(last.view).length - 1 }]);
  const first = await mount({ states });
  first.view.onKeyDown(press('ArrowUp'));
  assert.deepEqual(first.updates, [{ index: 3, value: 0 }]);
});

test('Entrée sur une session ferme la palette et ouvre la session, sans rien écrire', async () => {
  const { view, calls } = await mount({ states: state({ query: 'paiement' }) });
  assert.deepEqual(titles(view).slice(0, 1), ['Page de paiement']);
  view.onKeyDown(press('Enter'));
  await settle();
  assert.equal(calls.closed, 1);
  assert.deepEqual(calls.go, ['#/s/s1']);
  assert.deepEqual([calls.created, calls.createdGlobal], [[], []]);
});

test('⌘+Entrée ouvre « Nouvelle session » avec le texte, dans le projet de la portée, et ne lance ni n’écrit rien', async () => {
  const { view, calls } = await mount({ states: state({ query: 'Revoir la cuisson', active: 1 }) });
  view.onKeyDown(press('Enter', { metaKey: true }));
  await settle();
  assert.deepEqual(calls.newSession, [{ projectId: 'fournil', prompt: 'Revoir la cuisson' }]);
  assert.equal(calls.closed, 1);
  assert.deepEqual([calls.created, calls.createdGlobal, calls.go], [[], [], []]);

  const everywhere = await mount({ states: state({ query: 'Revoir la cuisson' }), scope: null });
  everywhere.view.onKeyDown(press('Enter', { ctrlKey: true }));
  await settle();
  assert.deepEqual(everywhere.calls.newSession, [{ projectId: null, prompt: 'Revoir la cuisson' }]);
});

test('⌘+Entrée sans texte ne fait rien : l’action n’existe pas', async () => {
  const { view, calls } = await mount();
  view.onKeyDown(press('Enter', { metaKey: true }));
  await settle();
  assert.deepEqual(calls.newSession, []);
  assert.equal(calls.closed, 0);
});

test('« Ajouter au backlog » écrit dans le projet de la portée, dit où, vide le champ et garde la palette ouverte', async () => {
  const { view, calls, updates } = await mount({ states: state({ query: 'Revoir la cuisson', active: 2 }) });
  assert.match(view.sections.at(-1).entries[2].title, /^Ajouter au backlog : « Revoir la cuisson »$/);
  view.onKeyDown(press('Enter'));
  assert.deepEqual(
    updates,
    [
      { index: 5, value: null },
      { index: 4, value: true },
    ],
    'le message précédent s’efface et l’écriture en cours est montrée avant la réponse',
  );
  await settle();
  assert.deepEqual(calls.created, [['fournil', 'Revoir la cuisson']]);
  assert.deepEqual(calls.createdGlobal, []);
  assert.deepEqual(updates.slice(2), [
    { index: 1, value: '' },
    { index: 3, value: 0 },
    { index: 5, value: { tone: 'ok', text: 'Tâche ajoutée au backlog de Fournil : « Revoir la cuisson ».' } },
    { index: 4, value: false },
  ]);
  assert.equal(calls.closed, 0);
});

test('avec « Tous », « Ajouter au backlog » écrit dans le backlog global', async () => {
  const { view, calls, updates } = await mount({ states: state({ query: 'Une idée', active: 2 }), scope: null });
  view.onKeyDown(press('Enter'));
  await settle();
  assert.deepEqual(calls.createdGlobal, [['Une idée', null, null]]);
  assert.deepEqual(calls.created, []);
  assert.equal(lastUpdate(updates, 5).text, 'Tâche ajoutée au backlog global : « Une idée ».');
});

test('une idée ajoutée au backlog global se relit aussitôt pour être cherchée ; une tâche de projet ou un refus non', async () => {
  const added = await mount({ states: state({ query: 'Une idée', active: 2 }), scope: null });
  added.view.onKeyDown(press('Enter'));
  await settle();
  assert.equal(added.calls.refreshed, 1);
  const project = await mount({ states: state({ query: 'Une idée', active: 2 }) });
  project.view.onKeyDown(press('Enter'));
  await settle();
  assert.equal(project.calls.refreshed, 0, 'les tâches de projet arrivent par le magasin');
  const refused = await mount({
    states: state({ query: 'Une idée', active: 2 }),
    scope: null,
    api: { refuse: 'Lecture seule' },
  });
  refused.view.onKeyDown(press('Enter'));
  await settle();
  assert.equal(refused.calls.refreshed, 0, 'rien n’a été écrit');
});

test('un projet de la portée inconnu écrit aussi dans le backlog global, et la tâche coupée tient sur une ligne', async () => {
  const long = 'x'.repeat(200);
  const { view, calls, updates } = await mount({ states: state({ query: long, active: 2 }), scope: 'disparu' });
  view.onKeyDown(press('Enter'));
  await settle();
  assert.equal(calls.createdGlobal.length, 1);
  const message = lastUpdate(updates, 5).text;
  assert.match(message, /^Tâche ajoutée au backlog global : « x{69}… ».$/);
});

test('un refus du serveur reste dans la palette, avec son message ; le texte tapé et la fenêtre ne bougent pas', async () => {
  const project = await mount({ states: state({ query: 'Revoir', active: 2 }), store: { refuse: 'Disque plein' } });
  project.view.onKeyDown(press('Enter'));
  await settle();
  const failure = lastUpdate(project.updates, 5);
  assert.equal(failure.tone, 'error');
  assert.match(failure.text, /Disque plein/);
  assert.deepEqual(project.updates.at(-1), { index: 4, value: false }, 'la palette redevient disponible');
  assert.equal(
    project.updates.some((update) => update.index === 1),
    false,
    'le texte n’est pas effacé : on peut réessayer',
  );
  assert.equal(project.calls.closed, 0);

  const global = await mount({
    states: state({ query: 'Revoir', active: 2 }),
    scope: null,
    api: { refuse: 'Lecture seule' },
  });
  global.view.onKeyDown(press('Enter'));
  await settle();
  assert.match(lastUpdate(global.updates, 5).text, /Lecture seule/);
});

test('une écriture en cours ne se lance pas deux fois : ni Entrée ni un clic ne repartent', async () => {
  const { view, calls } = await mount({ states: state({ query: 'Revoir', active: 1, busy: true }) });
  view.onKeyDown(press('Enter'));
  view.onPick(view.sections.at(-1).entries[2]);
  await settle();
  assert.deepEqual(calls.created, []);
  assert.equal(view.busy, true);
});

test('un clic sur une ligne de résultat l’ouvre comme Entrée', async () => {
  const { view, calls } = await mount({ states: state({ query: 'paiement' }) });
  view.onPick(view.sections[0].entries[0]);
  await settle();
  assert.deepEqual(calls.go, ['#/s/s1']);
  assert.equal(calls.closed, 1);
});

test('« Tout » compte les résultats de tous les groupes, même quand un filtre n’en montre qu’un', async () => {
  const all = await mount({ states: state({ query: 'paiement' }) });
  assert.equal(all.view.allTotal, 4, 'une session et les trois actions');
  const filtered = await mount({ states: state({ query: 'paiement', filter: 'sessions' }) });
  assert.deepEqual(titles(filtered.view), ['Page de paiement']);
  assert.equal(filtered.view.allTotal, 4);
});

test('une lecture d’agenda qui échoue s’écrit sous les résultats de Tout et d’Agenda, pas ailleurs', async () => {
  const calendar = { status: { enabled: true, events: [], error: 'délai dépassé' }, failure: null };
  const lines = ['Lecture de l’agenda impossible : délai dépassé'];
  assert.deepEqual((await mount({ calendar })).view.notes, lines);
  assert.deepEqual((await mount({ calendar, states: state({ filter: 'agenda' }) })).view.notes, lines);
  assert.deepEqual((await mount({ calendar, states: state({ filter: 'sessions' }) })).view.notes, []);
  assert.deepEqual((await mount({ calendar, states: state({ filter: 'tasks' }) })).view.notes, []);
  const offline = { status: null, failure: 'hors ligne' };
  assert.deepEqual((await mount({ calendar: offline })).view.notes, ['Lecture de l’agenda impossible : hors ligne']);
  assert.deepEqual((await mount()).view.notes, []);
});

const globalIdea = (id, text, overrides = {}) => ({
  id,
  text,
  epicId: null,
  dueDate: null,
  createdAt: now - 120_000,
  updatedAt: now - 60_000,
  ...overrides,
});
const readGlobal = (tasks = [], epics = []) => ({ backlog: { tasks, epics }, failure: null });

test('une lecture du backlog global qui échoue s’écrit sous les résultats de Tout et de Tâches, pas ailleurs', async () => {
  const broken = { backlog: null, failure: 'serveur indisponible' };
  const line = 'Lecture du backlog global impossible : serveur indisponible';
  assert.deepEqual((await mount({ globalBacklog: broken })).view.notes, [line]);
  assert.deepEqual((await mount({ globalBacklog: broken, states: state({ filter: 'tasks' }) })).view.notes, [line]);
  for (const filter of ['sessions', 'agenda', 'actions'])
    assert.deepEqual((await mount({ globalBacklog: broken, states: state({ filter }) })).view.notes, []);
  const stale = { backlog: { tasks: [globalIdea('g1', 'Idée')], epics: [] }, failure: 'hors ligne' };
  const kept = await mount({ globalBacklog: stale, states: state({ query: 'idée' }) });
  assert.deepEqual(kept.view.notes, ['Lecture du backlog global impossible : hors ligne']);
  assert.deepEqual(titles(kept.view).slice(0, 1), ['Idée'], 'la dernière lecture qui a réussi reste cherchée');
  assert.deepEqual((await mount({ globalBacklog: readGlobal() })).view.notes, []);
});

test('l’agenda et le backlog global illisibles se disent tous deux, l’agenda d’abord', async () => {
  const { view } = await mount({
    calendar: { status: null, failure: 'hors ligne' },
    globalBacklog: { backlog: null, failure: '500' },
  });
  assert.deepEqual(view.notes, [
    'Lecture de l’agenda impossible : hors ligne',
    'Lecture du backlog global impossible : 500',
  ]);
});

const levain = (overrides = {}) => ({
  id: 'tp1',
  title: 'Levain et hydratation',
  description: '',
  keywords: [],
  status: 'active',
  projectId: 'potager',
  followed: true,
  unseen: 1,
  lastContributionAt: now - 3_600_000,
  updatedAt: now - 7_200_000,
  ...overrides,
});

test('les topics lus se cherchent avec le reste, et Entrée ouvre l’espace Topics de leur projet sur le topic', async () => {
  const topicList = {
    topics: [levain(), levain({ id: 'tp2', title: 'Achats groupés', projectId: null })],
    error: null,
  };
  const { view, calls } = await mount({ topicList, states: state({ query: 'levain' }) });
  const [section] = view.sections;
  assert.deepEqual([section.group, section.label], ['topics', 'Topics']);
  assert.deepEqual(
    section.entries.map((entry) => [entry.title, entry.meta, entry.tail]),
    [['Levain et hydratation', 'Potager · il y a 1 h', '+1']],
  );
  view.onKeyDown(press('Enter'));
  await settle();
  assert.deepEqual(calls.focus, [['topics', 'tp1']]);
  assert.deepEqual(calls.go, ['#/p/potager/topics']);
  assert.equal(calls.closed, 1);
  assert.deepEqual([calls.created, calls.createdGlobal], [[], []], 'ouvrir n’écrit rien');
  const free = await mount({ topicList, states: state({ query: 'achats', filter: 'topics' }) });
  free.view.onKeyDown(press('Enter'));
  await settle();
  assert.deepEqual(free.calls.go, ['#/p/fournil/topics'], 'un topic sans projet s’ouvre dans la portée de la palette');
  assert.deepEqual(topicListCalls.at(-1), [false], 'la palette lit les topics sans les éléments à classer');
  const none = await mount({ states: state({ query: 'levain' }) });
  assert.ok(!none.view.sections.some((section) => section.group === 'topics'), 'sans topic lu, pas de section');
});

test('une lecture des topics qui échoue s’écrit sous les résultats de Tout et de Topics, pas ailleurs', async () => {
  const broken = { topics: [], error: 'base illisible' };
  const line = 'Lecture des topics impossible : base illisible';
  assert.deepEqual((await mount({ topicList: broken })).view.notes, [line]);
  assert.deepEqual((await mount({ topicList: broken, states: state({ filter: 'topics' }) })).view.notes, [line]);
  for (const filter of ['sessions', 'tasks', 'agenda', 'actions'])
    assert.deepEqual((await mount({ topicList: broken, states: state({ filter }) })).view.notes, []);
  const stale = { topics: [levain()], error: 'hors ligne' };
  const kept = await mount({ topicList: stale, states: state({ query: 'levain' }) });
  assert.deepEqual(kept.view.notes, ['Lecture des topics impossible : hors ligne']);
  assert.deepEqual(
    titles(kept.view).slice(0, 1),
    ['Levain et hydratation'],
    'la dernière lecture qui a réussi reste cherchée',
  );
  const all = await mount({
    calendar: { status: null, failure: 'hors ligne' },
    globalBacklog: { backlog: null, failure: '500' },
    topicList: broken,
  });
  assert.deepEqual(all.view.notes, [
    'Lecture de l’agenda impossible : hors ligne',
    'Lecture du backlog global impossible : 500',
    line,
  ]);
  assert.deepEqual((await mount()).view.notes, []);
});

test('les tâches du backlog global se cherchent avec les autres, et Entrée ouvre les Tâches de « Tous » sur la tâche', async () => {
  const globalBacklog = readGlobal(
    [globalIdea('g1', 'Imaginer une tournée', { epicId: 'tournees' }), globalIdea('g2', 'Racheter des bannetons')],
    [{ id: 'tournees', title: 'Tournées de livraison', description: '', dueDate: null, createdAt: 0, updatedAt: 0 }],
  );
  const { view, calls } = await mount({ globalBacklog, states: state({ query: 'tournée' }) });
  const [tasks] = view.sections.filter((section) => section.group === 'tasks');
  assert.deepEqual(
    tasks.entries.map((entry) => [entry.title, entry.meta]),
    [['Imaginer une tournée', 'g1 · Backlog global · Tournées de livraison']],
  );
  view.onKeyDown(press('Enter'));
  await settle();
  assert.deepEqual(calls.focus, [['tasks', 'g1']]);
  assert.deepEqual(calls.go, ['#/tasks'], 'la portée de la palette n’y change rien : « Tous »');
  assert.equal(calls.closed, 1);
  assert.deepEqual([calls.created, calls.createdGlobal], [[], []], 'ouvrir n’écrit rien');
});

test('les réunions ne se cherchent que dans un agenda configuré', async () => {
  const meeting = { title: 'Revue du soir', start: now + 3_600_000, end: now + 7_200_000 };
  const on = await mount({
    calendar: { status: { enabled: true, events: [meeting], error: null }, failure: null },
    states: state({ query: 'revue' }),
  });
  assert.ok(on.view.sections.some((section) => section.group === 'agenda'));
  const off = await mount({
    calendar: { status: { enabled: false, events: [meeting], error: null }, failure: null },
    states: state({ query: 'revue' }),
  });
  assert.ok(!off.view.sections.some((section) => section.group === 'agenda'));
});

test('ouvrir une réunion demande à l’Agenda de la choisir, puis y va avec la portée de la palette', async () => {
  const meeting = { title: 'Revue du soir', start: now + 3_600_000, end: now + 7_200_000 };
  const { view, calls } = await mount({
    calendar: { status: { enabled: true, events: [meeting], error: null }, failure: null },
    states: state({ query: 'revue du soir' }),
  });
  view.onKeyDown(press('Enter'));
  await settle();
  assert.equal(calls.focus.length, 1);
  assert.equal(calls.focus[0][0], 'agenda');
  assert.deepEqual(calls.go, ['#/p/fournil/agenda']);
});

test('« Planifier une tâche récurrente… » demande à l’Agenda un nouveau modèle avec le texte, y va avec la portée, et n’écrit rien', async () => {
  const { view, calls } = await mount({ states: state({ query: '  Relancer les paniers  ', active: 1 }) });
  assert.equal(view.sections.at(-1).entries[1].title, 'Planifier une tâche récurrente…');
  view.onKeyDown(press('Enter'));
  await settle();
  assert.deepEqual(calls.focus, [['agenda', 'plan-recurring', 'Relancer les paniers']]);
  assert.equal(calls.closed, 1);
  assert.deepEqual(calls.go, ['#/p/fournil/agenda']);
  assert.deepEqual([calls.created, calls.createdGlobal, calls.newSession], [[], [], []]);
  const everywhere = await mount({ states: state({ query: 'Relancer', active: 1 }), scope: null });
  everywhere.view.onKeyDown(press('Enter'));
  await settle();
  assert.deepEqual(everywhere.calls.go, ['#/agenda']);
});

test('les touches de la saisie qui ne sont pas à la palette lui restent : lettres, composition', async () => {
  const { view, updates } = await mount({ states: state({ query: 'paiement' }) });
  const letter = press('a');
  view.onKeyDown(letter);
  const composing = press('ArrowDown', { nativeEvent: { isComposing: true } });
  view.onKeyDown(composing);
  assert.equal(letter.prevented + composing.prevented, 0);
  assert.deepEqual(updates, []);
});
