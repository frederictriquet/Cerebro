import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree, expand, fakeReact, findAll, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-AG-6] The editor of a scheduled item in the inspector: its fields by kind of item, what its buttons ask of the
// screen, and where a refusal is written. No DOM: the editor renders to markup, or runs as a function under a fake React.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
// Monday 21 December 2026, 10:30.
const now = at(12, 21, 10, 30);
const h = react.createElement;

const store = { agents: [] };
const stubs = {
  'store.tsx': { useStore: () => store },
  // The selector of agent, model and effort is the one of the backlog: here it says what it was given.
  'LlmSelector.tsx': {
    LlmSelector: ({ value, disabled }) =>
      h('div', { className: 'llm', 'data-agent': value.agent, 'data-disabled': String(disabled) }),
  },
};
const model = await createTree({}).load('agenda/editor-model.ts');

const projects = [
  { id: 'p1', name: 'Fournil', path: '/work/fournil', color: null, paused: false, sessionDefaults: undefined },
  { id: 'p2', name: 'Atelier', path: '/work/atelier', color: null, paused: false },
];
const sessions = [
  { id: 's1', projectId: 'p1', title: 'Corriger le bug', status: 'running', updatedAt: now - 60_000 },
  { id: 's2', projectId: 'p2', title: 'Écrire les tests', status: 'idle', updatedAt: now - 120_000 },
];
const stored = (patch = {}) => ({
  id: 'i1',
  kind: 'template',
  projectId: 'p1',
  taskId: null,
  epicId: null,
  title: 'Sauvegarde',
  instructions: 'Copier la base',
  maxMinutes: 45,
  enabled: true,
  createdAt: at(12, 1),
  updatedAt: at(12, 1),
  problem: null,
  label: 'Sauvegarde',
  recurrence: { kind: 'daily', time: '09:00', end: null },
  execution: { type: 'new-session' },
  guards: {},
  history: { succeeded: 3, total: 4 },
  ...patch,
});
const next = [
  { id: 'n1', at: at(12, 22, 9), when: 'Dem. 09:00', state: null },
  { id: 'n2', at: at(12, 23, 9), when: 'Mer. 23 09:00', state: 'en attente de confirmation' },
];

const calls = [];
const failure = { message: null, raw: undefined };
const noted =
  (name) =>
  async (...args) => {
    calls.push([name, ...args]);
    if (failure.raw !== undefined) throw failure.raw;
    if (failure.message !== null) throw new Error(failure.message);
  };
const actions = { save: noted('save'), remove: noted('remove'), runNow: noted('runNow') };

const propsOf = (patch = {}) => {
  const item = 'item' in patch ? patch.item : stored();
  return {
    initial: item === null ? model.newDraft(at(12, 22, 9), 'p1') : model.draftOfItem(item),
    item,
    now,
    machineName: 'Poste de test',
    projects,
    sessions,
    epics: [{ id: 'e1', projectId: 'p2' }],
    next,
    actions,
    onClose: () => calls.push(['close']),
    onDuplicate: (draft) => calls.push(['duplicate', draft.title, draft.itemId]),
    ...patch,
  };
};
const markup = async (patch) => {
  const { AgendaEditor } = await createTree(stubs, react).load('agenda/AgendaEditor.tsx');
  return renderToStaticMarkup(h(AgendaEditor, propsOf(patch)));
};
/** The editor as a tree of host nodes, its hooks under a fake React; `states` set the first values of its state. */
async function run(patch, states = []) {
  const fake = fakeReact(states);
  const { AgendaEditor } = await createTree(stubs, fake.react).load('agenda/AgendaEditor.tsx');
  return { tree: expand(AgendaEditor(propsOf(patch))), updates: fake.updates };
}
const byLabel = (tree, label) => findAll(tree, (node) => node.props?.['aria-label'] === label);
const button = (tree, label) => findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0];
const labelsOf = (html) => [...html.matchAll(/<span class="field-label">([^<]*)<\/span>/g)].map((match) => match[1]);
const draftOf = (updates) => updates.find((update) => update.index === 0).value;

test('a new model asks for a name, an instruction, a project, a recurrence, an hour, a duration and an execution', async () => {
  const html = await markup({ item: null });
  assert.match(html, /^<aside class="space-inspector agenda-editor" aria-label="Éditeur d’un élément planifié">/);
  assert.match(html, /<strong>Nouveau modèle<\/strong><span class="pill status idle">Modèle récurrent<\/span>/);
  assert.deepEqual(labelsOf(html), [
    'Nom',
    'Consigne',
    'Machine',
    'Projet',
    'Récurrence',
    'Jour',
    'Heure',
    'Durée max. (min)',
    'Exécution',
    'Garde-fous',
  ]);
  assert.match(html, /<span class="ae-value">Poste de test<\/span>/);
  assert.match(html, /Un élément vit dans la base de la machine affichée/);
  assert.match(html, /<span class="picker-field-value">Fournil<\/span>/);
  assert.match(html, /<input type="date" aria-label="Jour" value="2026-12-22"/);
  assert.match(html, /<input type="time" aria-label="Heure" value="09:00"/);
  assert.match(
    html,
    /<input type="number" aria-label="Durée maximale en minutes" min="1" max="1440" placeholder="Sans limite" value="30"\/>/,
  );
  // The recurrence and the execution are groups of buttons.
  assert.deepEqual(
    [...html.matchAll(/role="radio" aria-checked="(true|false)" class="choice[^"]*">([^<]*)</g)].map((m) => [
      m[2],
      m[1],
    ]),
    [
      ['Une fois', 'true'],
      ['Quotidienne', 'false'],
      ['Jours ouvrés', 'false'],
      ['Hebdomadaire', 'false'],
      ['Cron', 'false'],
      ['Nouvelle session', 'true'],
      ['Session imposée', 'false'],
      ['Ceux du projet', 'true'],
      ['Propres à ce modèle', 'false'],
    ],
  );
  assert.doesNotMatch(html, /<select/);
  // A model that has not been saved has no runs, no history and nothing to start, copy or delete.
  assert.doesNotMatch(html, /Prochaines exécutions|Historique|Lancer maintenant|Dupliquer|Supprimer/);
  assert.match(html, /Précédence : la machine fixe les plafonds/);
  const actionButtons = [...html.matchAll(/<button type="button" class="btn[^"]*"[^>]*>([^<]*)<\/button>/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(actionButtons.slice(-2), ['Enregistrer', 'Annuler']);
  // Three guards apply to every item; the two that concern a session that is imposed come with it.
  assert.deepEqual(
    [...html.matchAll(/<input type="checkbox"[^>]*\/>([^<]*)<\/label>/g)].map((m) => m[1]),
    [
      'Rattraper au réveil de la machine',
      'Demander confirmation avant de lancer',
      'Notifier en cas d’échec',
      'Élément actif',
    ],
  );
  assert.match(html, /<input type="checkbox" checked=""[^>]*\/>Rattraper/);
  assert.doesNotMatch(html, /<input type="checkbox" checked=""[^>]*\/>Demander confirmation/);
});

test('a stored model also says the runs to come, how the last ones went, and offers to start, copy or delete it', async () => {
  const html = await markup({});
  assert.match(html, /<strong>Sauvegarde<\/strong>/);
  assert.match(
    html,
    /<ul class="ae-next" aria-label="Prochaines exécutions"><li>Dem\. 09:00<\/li><li>Mer\. 23 09:00<span class="meta"> · en attente de confirmation<\/span><\/li><\/ul>/,
  );
  assert.match(
    html,
    /<span class="field-label">Historique<\/span><div class="ae-control"><span class="ae-value">3 sur 4 réussies<\/span><\/div>/,
  );
  const buttons = [...html.matchAll(/<button type="button" class="btn[^"]*"[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
  // What changes the item or starts it comes with the form; what saves it stays in the footer.
  assert.deepEqual(buttons.slice(-5), ['Lancer maintenant', 'Dupliquer', 'Supprimer', 'Enregistrer', 'Annuler']);
  const none = await markup({ next: [], item: stored({ history: { succeeded: 0, total: 0 } }) });
  assert.match(none, /<span class="meta">Aucune exécution à venir\.<\/span>/);
  assert.match(none, /Aucune exécution terminée/);
  // A machine that does not say how the runs went shows no history.
  assert.doesNotMatch(await markup({ item: stored({ history: undefined }) }), /Historique/);
  // A model that is turned off cannot be started.
  const off = await run({ item: stored({ enabled: false }) });
  assert.equal(button(off.tree, 'Lancer maintenant').props.disabled, true);
  assert.equal(button((await run({})).tree, 'Lancer maintenant').props.disabled, false);
});

test('the fields follow the recurrence: the day for once, the days for weekly, the expression for a cron, the end for the rest', async () => {
  const fieldsOf = async (recurrence) => labelsOf(await markup({ item: stored({ recurrence }) }));
  const around = (fields) =>
    fields.filter(
      (name) =>
        ![
          'Nom',
          'Consigne',
          'Machine',
          'Projet',
          'Récurrence',
          'Durée max. (min)',
          'Exécution',
          'Garde-fous',
          'Prochaines exécutions',
          'Historique',
        ].includes(name),
    );
  assert.deepEqual(around(await fieldsOf({ kind: 'once', at: at(12, 24, 16, 20) })), ['Jour', 'Heure']);
  assert.deepEqual(around(await fieldsOf({ kind: 'daily', time: '09:00', end: null })), ['Heure', 'Fin']);
  assert.deepEqual(around(await fieldsOf({ kind: 'weekdays', time: '09:00', end: null })), ['Heure', 'Fin']);
  assert.deepEqual(around(await fieldsOf({ kind: 'weekly', time: '18:00', days: [2, 4], end: null })), [
    'Heure',
    'Jours',
    'Fin',
  ]);
  assert.deepEqual(around(await fieldsOf({ kind: 'cron', expression: '30 8 * * 1-5', end: null })), [
    'Expression cron',
    'Fin',
  ]);

  const weekly = await markup({
    item: stored({ recurrence: { kind: 'weekly', time: '18:00', days: [2, 4], end: null } }),
  });
  assert.deepEqual(
    [...weekly.matchAll(/<button type="button" aria-pressed="(true|false)" class="choice[^"]*" title="([^"]*)">/g)].map(
      (m) => [m[2], m[1]],
    ),
    [
      ['Lundi', 'false'],
      ['Mardi', 'true'],
      ['Mercredi', 'false'],
      ['Jeudi', 'true'],
      ['Vendredi', 'false'],
      ['Samedi', 'false'],
      ['Dimanche', 'false'],
    ],
  );
  const cron = await markup({ item: stored({ recurrence: { kind: 'cron', expression: '30 8 * * 1-5', end: null } }) });
  assert.match(
    cron,
    /<input type="text" aria-label="Expression cron" placeholder="30 8 \* \* 1-5" value="30 8 \* \* 1-5"\/>/,
  );
  assert.match(cron, /Cinq champs : minute, heure, jour du mois, mois, jour de la semaine\./);
  assert.doesNotMatch(cron, /aria-label="Heure"/);
  // « Fin » is « Jamais », or a last day.
  const never = await markup({});
  assert.match(
    never,
    /aria-label="Fin de la récurrence"[^>]*><button type="button" role="radio" aria-checked="true" class="choice checked">Jamais<\/button><button type="button" role="radio" aria-checked="false" class="choice">Le jour du<\/button>/,
  );
  assert.doesNotMatch(never, /aria-label="Dernier jour"/);
  const ends = await markup({ item: stored({ recurrence: { kind: 'daily', time: '09:00', end: '2027-01-31' } }) });
  assert.match(
    ends,
    /aria-checked="true" class="choice checked">Le jour du<\/button><\/div><input type="date" aria-label="Dernier jour" value="2027-01-31"/,
  );
});

test('a session that is imposed is picked with its state, and the four cases are said; a new session has its settings', async () => {
  const imposed = await markup({
    item: stored({ execution: { type: 'imposed-session', sessionId: 's1' }, projectId: null }),
  });
  assert.match(imposed, /<span class="picker-field-value">Corriger le bug<\/span>/);
  assert.match(imposed, /<span class="meta ae-hint">Fournil · En cours · occupée : l’exécution attend la fin du tour/);
  assert.deepEqual(
    [...imposed.matchAll(/<li>((?:Occupée|En attente|En sommeil|Supprimée)[^<]*)<\/li>/g)].map(
      (m) => m[1].split(' : ')[0],
    ),
    ['Occupée', 'En attente d’une réponse', 'En sommeil', 'Supprimée'],
  );
  assert.match(
    imposed,
    /<span class="picker-field-value">Celui de la session<\/span>/,
    'no project: the one of the session',
  );
  assert.deepEqual(
    [...imposed.matchAll(/<input type="checkbox"[^>]*\/>([^<]*)<\/label>/g)].map((m) => m[1]).slice(0, 4),
    [
      'Rattraper au réveil de la machine',
      'Une exécution à la fois par session imposée',
      'Si la session imposée dépasse le plafond : nouvelle session sur le compte le moins chargé',
      'Demander confirmation avant de lancer',
    ],
  );
  assert.doesNotMatch(imposed, /Réglages de la session/);
  const none = await markup({ item: stored({ execution: { type: 'imposed-session', sessionId: 's-gone' } }) });
  assert.match(none, /<span class="picker-field-value">À choisir<\/span>/);

  const fresh = await run({});
  const [settings] = byLabel(fresh.tree, 'Réglages de la session');
  assert.equal(settings.props.role, 'radiogroup');
  const llm = findAll(fresh.tree, (node) => node.props?.className === 'llm')[0];
  assert.deepEqual(
    [llm.props['data-agent'], llm.props['data-disabled']],
    ['claude', 'true'],
    'the project’s, not to be changed',
  );
  const own = await run({ item: stored({ execution: { type: 'new-session', agent: 'codex' } }) });
  const ownLlm = findAll(own.tree, (node) => node.props?.className === 'llm')[0];
  assert.deepEqual([ownLlm.props['data-agent'], ownLlm.props['data-disabled']], ['codex', 'false']);
});

test('a task or an epic keeps its name: the editor says so and asks for the hour, the session and the guards only', async () => {
  const task = stored({
    kind: 'task',
    taskId: 't1',
    title: '',
    instructions: '',
    maxMinutes: null,
    projectId: null,
    label: 'Mettre à jour les dépendances',
    recurrence: { kind: 'once', at: at(12, 23, 9) },
    execution: { type: 'backlog' },
  });
  const html = await markup({ item: task });
  assert.match(
    html,
    /<strong>Mettre à jour les dépendances<\/strong><span class="pill status idle">Tâche du backlog<\/span>/,
  );
  assert.match(html, /La tâche garde son nom et sa consigne, ceux du backlog\./);
  assert.deepEqual(labelsOf(html), [
    'Machine',
    'Jour',
    'Heure',
    'Exécution',
    'Garde-fous',
    'Prochaines exécutions',
    'Historique',
  ]);
  assert.match(html, /Par la file du backlog, avec les réglages de la tâche/);
  assert.doesNotMatch(html, /Nom|Consigne|Dupliquer/);
  const epic = stored({
    kind: 'epic',
    epicId: 'e1',
    title: '',
    instructions: '',
    maxMinutes: null,
    projectId: null,
    label: 'Migration',
    recurrence: { kind: 'once', at: at(12, 23, 9) },
    execution: { type: 'imposed-session', sessionId: 's2' },
  });
  const epicHtml = await markup({ item: epic });
  assert.match(epicHtml, /L’epic garde son nom et sa consigne/);
  assert.match(epicHtml, /<span class="pill status idle">Epic<\/span>/);
  assert.doesNotMatch(epicHtml, /aria-label="Exécution"/, 'an epic is always typed into a session');
  // The sessions offered are those of the project of the epic.
  const { tree } = await run({ item: epic });
  const pickers = findAll(tree, (node) => node.type === 'div' && node.props?.className === 'picker-field');
  assert.equal(pickers.length, 1);
});

test('a refusal of the form is written in the editor, and nothing is sent; a form that holds is sent, then the editor closes', async () => {
  calls.length = 0;
  failure.message = null;
  const blank = await run({ item: null });
  button(blank.tree, 'Enregistrer').props.onClick();
  assert.deepEqual(calls, [], 'the name is missing: no call');
  assert.deepEqual(
    blank.updates.filter((update) => update.index === 2),
    [{ index: 2, value: 'Nom : un texte est attendu' }],
  );
  const shown = await run({ item: null }, [undefined, undefined, 'Nom : un texte est attendu']);
  const [alert] = findAll(shown.tree, (node) => node.props?.role === 'alert');
  assert.equal(textOf(alert), 'Nom : un texte est attendu');

  const filled = await run({ item: stored() });
  button(filled.tree, 'Enregistrer').props.onClick();
  await settle();
  assert.equal(calls[0][0], 'save');
  assert.equal(calls[0][1].itemId, 'i1');
  assert.deepEqual(calls.slice(1), [['close']]);
  const sequence = filled.updates.map((update) => [update.index, update.value]);
  assert.deepEqual(sequence, [
    [1, true],
    [2, null],
    [3, null],
    [1, false],
  ]);

  // The machine refuses: the message is the one of the machine, the editor stays open with what was typed.
  calls.length = 0;
  failure.message = 'L’heure choisie est déjà passée';
  const refused = await run({ item: stored() });
  button(refused.tree, 'Enregistrer').props.onClick();
  await settle();
  assert.deepEqual(
    calls.map((call) => call[0]),
    ['save'],
  );
  assert.deepEqual(refused.updates.filter((update) => update.index === 2).at(-1), {
    index: 2,
    value: 'L’heure choisie est déjà passée',
  });
  failure.message = null;
});

test('the buttons start, copy and delete the item, deleting asks twice, and « Annuler » drops what was typed', async () => {
  calls.length = 0;
  failure.message = null;
  const first = await run({});
  button(first.tree, 'Lancer maintenant').props.onClick();
  await settle();
  assert.deepEqual(calls, [['runNow', 'i1']]);
  assert.deepEqual(first.updates.filter((update) => update.index === 3).at(-1), {
    index: 3,
    value: 'Exécution demandée : le planificateur la prend.',
  });
  const told = await run({}, [undefined, undefined, undefined, 'Exécution demandée : le planificateur la prend.']);
  assert.equal(
    textOf(findAll(told.tree, (node) => node.props?.role === 'status')[0]),
    'Exécution demandée : le planificateur la prend.',
  );

  calls.length = 0;
  button(first.tree, 'Dupliquer').props.onClick();
  button(first.tree, 'Annuler').props.onClick();
  assert.deepEqual(calls, [['duplicate', 'Sauvegarde (copie)', null], ['close']]);

  // The first click on « Supprimer » only asks; nothing is deleted until the second.
  calls.length = 0;
  button(first.tree, 'Supprimer').props.onClick();
  assert.deepEqual(calls, []);
  assert.deepEqual(
    first.updates.filter((update) => update.index === 4),
    [{ index: 4, value: true }],
  );
  const asking = await run({}, [undefined, undefined, undefined, undefined, true]);
  assert.equal(button(asking.tree, 'Supprimer'), undefined);
  button(asking.tree, 'Garder').props.onClick();
  assert.deepEqual(
    asking.updates.filter((update) => update.index === 4),
    [{ index: 4, value: false }],
  );
  button(asking.tree, 'Confirmer la suppression').props.onClick();
  await settle();
  assert.deepEqual(calls, [['remove', 'i1'], ['close']]);

  // A refusal to delete keeps the editor and says why.
  calls.length = 0;
  failure.message = 'Élément planifié introuvable';
  const gone = await run({}, [undefined, undefined, undefined, undefined, true]);
  button(gone.tree, 'Confirmer la suppression').props.onClick();
  await settle();
  assert.deepEqual(calls, [['remove', 'i1']]);
  assert.deepEqual(gone.updates.filter((update) => update.index === 2).at(-1), {
    index: 2,
    value: 'Élément planifié introuvable',
  });
  failure.message = null;

  // A task cannot be copied: it is planned once.
  const task = await run({
    item: stored({
      kind: 'task',
      taskId: 't1',
      recurrence: { kind: 'once', at: at(12, 23, 9) },
      execution: { type: 'backlog' },
    }),
  });
  assert.equal(button(task.tree, 'Dupliquer'), undefined);
});

test('what is typed or chosen changes the draft, field by field', async () => {
  const { tree, updates } = await run({ item: null });
  const [name] = byLabel(tree, 'Nom');
  name.props.onChange({ target: { value: 'Revue' } });
  byLabel(tree, 'Consigne')[0].props.onChange({ target: { value: 'Lire' } });
  byLabel(tree, 'Jour')[0].props.onChange({ target: { value: '2026-12-25' } });
  byLabel(tree, 'Heure')[0].props.onChange({ target: { value: '07:15' } });
  byLabel(tree, 'Durée maximale en minutes')[0].props.onChange({ target: { value: '20' } });
  // Each change is applied to the form as it was opened (the fake React keeps no memory between calls).
  const drafts = updates.filter((update) => update.index === 0).map((update) => update.value);
  assert.deepEqual(
    [drafts[0].title, drafts[1].instructions, drafts[2].date, drafts[3].time, drafts[4].maxMinutes],
    ['Revue', 'Lire', '2026-12-25', '07:15', '20'],
  );
  const choose = (group, label) =>
    findAll(byLabel(tree, group)[0], (node) => node.type === 'button' && textOf(node) === label)[0].props.onClick();
  choose('Récurrence', 'Hebdomadaire');
  choose('Exécution', 'Session imposée');
  choose('Réglages de la session', 'Propres à ce modèle');
  const tail = updates
    .filter((update) => update.index === 0)
    .slice(5)
    .map((update) => update.value);
  assert.deepEqual([tail[0].recurrence, tail[1].execution, tail[2].ownSettings], ['weekly', 'imposed-session', true]);
  // The checkboxes: a guard, and whether the item is active.
  const boxes = findAll(tree, (node) => node.type === 'input' && node.props.type === 'checkbox');
  boxes[1].props.onChange({ target: { checked: true } });
  boxes[3].props.onChange({ target: { checked: false } });
  const last = updates
    .filter((update) => update.index === 0)
    .slice(-2)
    .map((update) => update.value);
  assert.equal(last[0].guards.confirmBefore, true);
  assert.equal(last[1].enabled, false);
});

test('« Le jour du » proposes a last day a month after today, « Jamais » takes it off', async () => {
  const { tree, updates } = await run({ item: stored({ recurrence: { kind: 'daily', time: '09:00', end: null } }) });
  const choose = (label) =>
    findAll(byLabel(tree, 'Fin de la récurrence')[0], (node) => node.type === 'button' && textOf(node) === label)[0];
  choose('Le jour du').props.onClick();
  // The clock of the page is Monday 21 December 2026: the form was not opened that day, nor is the proposal that day.
  assert.equal(draftOf(updates).end, '2027-01-20');
  const ending = await run({ item: stored({ recurrence: { kind: 'daily', time: '09:00', end: '2027-01-31' } }) });
  findAll(
    byLabel(ending.tree, 'Fin de la récurrence')[0],
    (node) => node.type === 'button' && textOf(node) === 'Jamais',
  )[0].props.onClick();
  assert.equal(draftOf(ending.updates).end, '');
});

/** The editor with its search fields replaced by what they are given, to read the choices they offer and to pick. */
async function runSpied(patch, states = []) {
  const seen = [];
  const spied = {
    ...stubs,
    'PickerField.tsx': {
      PickerField: (props) => {
        seen.push(props);
        return null;
      },
    },
  };
  const fake = fakeReact(states);
  const { AgendaEditor } = await createTree(spied, fake.react).load('agenda/AgendaEditor.tsx');
  const tree = expand(AgendaEditor(propsOf(patch)));
  return { tree, updates: fake.updates, picker: (label) => seen.find((props) => props.label === label) };
}
const drafts = (updates) => updates.filter((update) => update.index === 0).map((update) => update.value);

test('a refusal that says nothing is still written in the editor', async () => {
  calls.length = 0;
  failure.raw = 'refusé';
  try {
    const silent = await run({ item: stored() });
    button(silent.tree, 'Enregistrer').props.onClick();
    await settle();
    assert.deepEqual(silent.updates.filter((update) => update.index === 2).at(-1), {
      index: 2,
      value: 'Enregistrement impossible',
    });
  } finally {
    failure.raw = undefined;
  }
});

test('a session is picked among those the item can type into: all for a model, those of the project of an epic', async () => {
  const imposed = { type: 'imposed-session', sessionId: 's1' };
  const model_ = await runSpied({ item: stored({ execution: imposed, projectId: null }) });
  assert.deepEqual(
    model_.picker('Session').items.map((one) => one.id),
    ['s1', 's2'],
  );
  const epic = stored({
    kind: 'epic',
    epicId: 'e1',
    title: '',
    instructions: '',
    maxMinutes: null,
    projectId: null,
    label: 'Migration',
    recurrence: { kind: 'once', at: at(12, 24, 9) },
    execution: { type: 'imposed-session', sessionId: 's2' },
  });
  const entrusted = await runSpied({ item: epic });
  assert.deepEqual(
    entrusted.picker('Session').items.map((one) => one.id),
    ['s2'],
    'the epic belongs to the project of s2',
  );
  entrusted.picker('Session').onPick({ id: 's2' });
  assert.equal(drafts(entrusted.updates)[0].sessionId, 's2');
});

test('the project of a model is picked among the projects; « Celui de la session » only for a model that types into one', async () => {
  const imposed = await runSpied({ item: stored({ execution: { type: 'imposed-session', sessionId: 's1' } }) });
  const ids = imposed.picker('Projet').items.map((one) => one.id);
  assert.equal(ids[0], '');
  assert.deepEqual(ids.slice(1).sort(), ['p1', 'p2']);
  assert.equal(imposed.picker('Projet').items[0].label, 'Celui de la session');
  const fresh = await runSpied({ item: null });
  assert.deepEqual(
    fresh
      .picker('Projet')
      .items.map((one) => one.id)
      .sort(),
    ['p1', 'p2'],
  );
  // The pick goes to the form: « Celui de la session » is no project.
  imposed.picker('Projet').onPick({ id: '' });
  imposed.picker('Projet').onPick({ id: 'p2' });
  assert.deepEqual(
    drafts(imposed.updates).map((draft) => draft.projectId),
    [null, 'p2'],
  );
});

test('a new session has the settings of its project, shown and not to be changed', async () => {
  const withDefaults = projects.map((project) =>
    project.id === 'p2' ? { ...project, sessionDefaults: { agent: 'gemini', model: null, effort: null } } : project,
  );
  const { tree } = await run({ projects: withDefaults, item: stored({ projectId: 'p2' }) });
  const [llm] = findAll(tree, (node) => node.props?.className === 'llm');
  assert.deepEqual([llm.props['data-agent'], llm.props['data-disabled']], ['gemini', 'true']);
});

test('a day of a weekly item is taken off by picking it again, and another is added', async () => {
  const { tree, updates } = await run({
    item: stored({ recurrence: { kind: 'weekly', time: '18:00', days: [2, 4], end: null } }),
  });
  const day = (name) => findAll(tree, (node) => node.type === 'button' && node.props.title === name)[0];
  day('Mardi').props.onClick();
  day('Lundi').props.onClick();
  assert.deepEqual(
    drafts(updates).map((draft) => draft.days),
    [[4], [2, 4, 1]],
  );
});
