import assert from 'node:assert/strict';
import test from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree } from './fixtures/component-harness.mjs';
import { meetingKey, meetingKeyOf, meetingStart } from '../web/src/agenda/grid-model.ts';
import { focusGlobalTask, focusTask } from '../web/src/backlog/list-model.ts';
import { paletteKey } from '../web/src/palette/palette-keys.ts';
import {
  actionEntries,
  flattenSections,
  paletteEntries,
  paletteSections,
  queryTokens,
} from '../web/src/palette/palette-model.ts';
import { runEntry } from '../web/src/palette/run-entry.ts';

// [SPEC-UI-11] The palette around its model: the keys of its field, what Enter does, the window it draws, and the
// request that makes a space pick the task or the meeting that was opened.

const h = react.createElement;
const press = (key, overrides = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
});

// Sunday 20 December 2026, 10:00, local time.
const now = new Date(2026, 11, 20, 10, 0, 0).getTime();
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();
const projects = [
  { id: 'fournil', name: 'Fournil' },
  { id: 'potager', name: 'Potager' },
];
const session = (id, overrides = {}) => ({
  id,
  projectId: 'fournil',
  agent: 'claude',
  title: id,
  prompt: '',
  status: 'idle',
  attention: false,
  pendingFindings: 0,
  updatedAt: now - 60_000,
  ...overrides,
});
const task = (id, text, overrides = {}) => ({
  id,
  projectId: 'fournil',
  text,
  status: 'todo',
  epicId: null,
  updatedAt: now - 60_000,
  ...overrides,
});
const topic = (id, title, overrides = {}) => ({
  id,
  title,
  description: '',
  keywords: [],
  status: 'active',
  projectId: 'fournil',
  followed: true,
  unseen: 0,
  items: 4,
  synthesis: null,
  lastContributionAt: now - 3_600_000,
  updatedAt: now - 7_200_000,
  ...overrides,
});
const data = (overrides = {}) => ({
  sessions: [],
  tasks: [],
  epics: [],
  projects,
  globalTasks: [],
  globalEpics: [],
  topics: [],
  events: [],
  now,
  ...overrides,
});
const globalTask = (id, text, overrides = {}) => ({
  id,
  text,
  epicId: null,
  dueDate: null,
  createdAt: now - 120_000,
  updatedAt: now - 60_000,
  ...overrides,
});
const noScope = { projectId: null, projectName: null };

// ---- Keys of the field

test('↑ et ↓ choisissent une ligne et s’arrêtent aux extrémités : monter depuis la première n’atteint pas la dernière', () => {
  assert.deepEqual(paletteKey(press('ArrowDown'), { active: 0, count: 3 }), { kind: 'move', to: 1 });
  assert.deepEqual(paletteKey(press('ArrowDown'), { active: 2, count: 3 }), { kind: 'move', to: 2 });
  assert.deepEqual(paletteKey(press('ArrowUp'), { active: 2, count: 3 }), { kind: 'move', to: 1 });
  assert.deepEqual(paletteKey(press('ArrowUp'), { active: 0, count: 3 }), { kind: 'move', to: 0 });
  assert.equal(paletteKey(press('ArrowDown'), { active: 0, count: 0 }), null);
  assert.equal(paletteKey(press('ArrowUp'), { active: 0, count: 0 }), null);
});

test('Entrée ouvre la ligne choisie, ⌘+Entrée ouvre « Nouvelle session » avec le texte, Alt+Entrée ne fait rien', () => {
  assert.deepEqual(paletteKey(press('Enter'), { active: 1, count: 3 }), { kind: 'open' });
  assert.equal(paletteKey(press('Enter'), { active: 0, count: 0 }), null, 'rien à ouvrir');
  assert.deepEqual(paletteKey(press('Enter', { metaKey: true }), { active: 0, count: 3 }), { kind: 'new-session' });
  assert.deepEqual(paletteKey(press('Enter', { ctrlKey: true }), { active: 0, count: 0 }), { kind: 'new-session' });
  assert.equal(paletteKey(press('Enter', { altKey: true }), { active: 0, count: 3 }), null);
});

test('Tab change de filtre, Maj+Tab revient ; Ctrl+Tab et Alt+Tab restent au navigateur et au système', () => {
  const state = { active: 0, count: 1 };
  assert.deepEqual(paletteKey(press('Tab'), state), { kind: 'filter', backwards: false });
  assert.deepEqual(paletteKey(press('Tab', { shiftKey: true }), state), { kind: 'filter', backwards: true });
  assert.equal(paletteKey(press('Tab', { ctrlKey: true }), state), null);
  assert.equal(paletteKey(press('Tab', { altKey: true }), state), null);
});

test('⌘K referme la palette ; une frappe en cours de composition, une flèche modifiée ou une lettre sont au champ', () => {
  const state = { active: 0, count: 2 };
  assert.deepEqual(paletteKey(press('k', { metaKey: true }), state), { kind: 'close' });
  assert.deepEqual(paletteKey(press('K', { ctrlKey: true }), state), { kind: 'close' });
  assert.equal(paletteKey(press('k', { metaKey: true, shiftKey: true }), state), null);
  assert.equal(paletteKey(press('k', { metaKey: true, altKey: true }), state), null);
  assert.equal(paletteKey(press('k'), state), null);
  assert.equal(paletteKey(press('ArrowDown', { shiftKey: true }), state), null, 'Maj+↓ étend la sélection du texte');
  assert.equal(paletteKey(press('ArrowDown', { metaKey: true }), state), null);
  assert.equal(paletteKey(press('Escape'), state), null, 'Échap est celui de la fenêtre');
  assert.equal(paletteKey(press('Enter', { isComposing: true }), state), null);
  assert.equal(paletteKey(press('ArrowDown', { isComposing: true }), state), null);
});

// ---- What Enter does

function environment(overrides = {}) {
  const calls = [];
  const env = {
    scopeProjectId: null,
    go: (hash) => calls.push(['go', hash]),
    focus: (space, key) => calls.push(['focus', space, key]),
    openNewSession: (request) => calls.push(['new-session', request]),
    addTask: async (projectId, text) => {
      calls.push(['add-task', projectId, text]);
    },
    close: () => calls.push(['close']),
    ...overrides,
  };
  return { env, calls };
}
const entryOf = (input, id, query = '', scope = noScope) => {
  const entries = paletteEntries(input);
  const found = [
    ...entries.sessions,
    ...entries.tasks,
    ...entries.topics,
    ...entries.agenda,
    ...actionEntries(query, scope),
  ].find((candidate) => candidate.id === id);
  assert.ok(found, `entrée ${id} absente`);
  return found;
};

test('ouvrir une session ferme la palette et va à la session, sans rien écrire', async () => {
  const { env, calls } = environment();
  const outcome = await runEntry(entryOf(data({ sessions: [session('s1')] }), 'session:s1'), env);
  assert.deepEqual(outcome, { kind: 'opened' });
  assert.deepEqual(calls, [['close'], ['go', '#/s/s1']]);
});

test('l’identifiant d’une session se code dans l’adresse', async () => {
  const { env, calls } = environment();
  await runEntry(entryOf(data({ sessions: [session('a b/c')] }), 'session:a b/c'), env);
  assert.deepEqual(calls, [['close'], ['go', '#/s/a%20b%2Fc']]);
});

test('ouvrir une tâche demande à son projet de la choisir, puis va à ses Tâches, même depuis « Tous »', async () => {
  const { env, calls } = environment();
  const input = data({ tasks: [task('t1', 'Revoir la cuisson', { projectId: 'potager' })] });
  await runEntry(entryOf(input, 'task:t1'), env);
  assert.deepEqual(calls, [['focus', 'tasks', 't1'], ['close'], ['go', '#/p/potager/tasks']]);
});

test('ouvrir une tâche du backlog global va aux Tâches de « Tous », de n’importe quelle portée, et demande de la choisir', async () => {
  const input = data({ globalTasks: [globalTask('g1', 'Idée sans projet')] });
  const everywhere = environment();
  await runEntry(entryOf(input, 'global-task:g1'), everywhere.env);
  assert.deepEqual(everywhere.calls, [['focus', 'tasks', 'g1'], ['close'], ['go', '#/tasks']]);
  const inProject = environment({ scopeProjectId: 'fournil' });
  await runEntry(entryOf(input, 'global-task:g1'), inProject.env);
  assert.deepEqual(inProject.calls, [['focus', 'tasks', 'g1'], ['close'], ['go', '#/tasks']]);
});

test('ouvrir un rendez-vous va à l’Agenda de la portée courante et demande de le choisir', async () => {
  const input = data({ events: [{ title: 'Revue du soir', start: at(20, 18), end: at(20, 19) }] });
  const [meeting] = paletteEntries(input).agenda;
  const everywhere = environment();
  await runEntry(meeting, everywhere.env);
  assert.deepEqual(everywhere.calls, [['focus', 'agenda', meeting.target.key], ['close'], ['go', '#/agenda']]);
  const inProject = environment({ scopeProjectId: 'fournil' });
  await runEntry(meeting, inProject.env);
  assert.deepEqual(inProject.calls.at(-1), ['go', '#/p/fournil/agenda']);
});

test('ouvrir un topic demande à l’espace Topics de le choisir : celui de son projet, ou la portée de la palette s’il n’en a pas', async () => {
  const input = data({
    topics: [topic('t1', 'Levain', { projectId: 'potager' }), topic('t2', 'Achats groupés', { projectId: null })],
  });
  const own = environment({ scopeProjectId: 'fournil' });
  const outcome = await runEntry(entryOf(input, 'topic:t1'), own.env);
  assert.deepEqual(outcome, { kind: 'opened' });
  assert.deepEqual(own.calls, [['focus', 'topics', 't1'], ['close'], ['go', '#/p/potager/topics']]);
  const everywhere = environment();
  await runEntry(entryOf(input, 'topic:t1'), everywhere.env);
  assert.deepEqual(everywhere.calls.at(-1), ['go', '#/p/potager/topics'], 'depuis « Tous » aussi');
  const free = environment({ scopeProjectId: 'fournil' });
  await runEntry(entryOf(input, 'topic:t2'), free.env);
  assert.deepEqual(free.calls, [['focus', 'topics', 't2'], ['close'], ['go', '#/p/fournil/topics']]);
  const all = environment();
  await runEntry(entryOf(input, 'topic:t2'), all.env);
  assert.deepEqual(all.calls.at(-1), ['go', '#/topics']);
});

test('« Nouvelle session avec ce texte… » ouvre la fenêtre avec le texte et ne lance ni n’écrit rien', async () => {
  const { env, calls } = environment({ scopeProjectId: 'fournil' });
  const entry = entryOf(data(), 'action:new-session', ' réécrire la cuisson ', {
    projectId: 'fournil',
    projectName: 'Fournil',
  });
  const outcome = await runEntry(entry, env);
  assert.deepEqual(outcome, { kind: 'opened' });
  assert.deepEqual(calls, [['close'], ['new-session', { projectId: 'fournil', prompt: 'réécrire la cuisson' }]]);
  assert.ok(!calls.some(([name]) => name === 'add-task' || name === 'go'));
});

test('« Ajouter au backlog » écrit la tâche dans le projet de la portée, ou dans le backlog global, et garde la palette', async () => {
  const scoped = environment({ scopeProjectId: 'fournil' });
  const inProject = entryOf(data(), 'action:add-task', 'revoir la cuisson', {
    projectId: 'fournil',
    projectName: 'Fournil',
  });
  assert.deepEqual(await runEntry(inProject, scoped.env), {
    kind: 'added',
    projectId: 'fournil',
    text: 'revoir la cuisson',
  });
  assert.deepEqual(
    scoped.calls,
    [['add-task', 'fournil', 'revoir la cuisson']],
    'la palette reste ouverte pour le dire',
  );

  const global = environment();
  const everywhere = entryOf(data(), 'action:add-task', 'une idée sans projet', noScope);
  assert.deepEqual(await runEntry(everywhere, global.env), {
    kind: 'added',
    projectId: null,
    text: 'une idée sans projet',
  });
  assert.deepEqual(global.calls, [['add-task', null, 'une idée sans projet']]);
});

test('une écriture refusée remonte à l’appelant, qui la montre : la palette ne se ferme pas et ne navigue pas', async () => {
  const { env, calls } = environment({
    addTask: async () => {
      throw new Error('Le serveur a refusé la tâche');
    },
  });
  const entry = entryOf(data(), 'action:add-task', 'texte', noScope);
  await assert.rejects(runEntry(entry, env), /Le serveur a refusé la tâche/);
  assert.deepEqual(calls, []);
});

// ---- Pure helpers of the spaces

test('ouvrir une tâche : le projet qui la tient la choisit et rend la tâche à la liste qui doit la montrer', () => {
  const tasks = [
    { id: 'a', status: 'todo' },
    { id: 'b', status: 'started' },
    { id: 'c', status: 'done' },
  ];
  for (const task of tasks) {
    assert.deepEqual(focusTask(tasks, task.id), { selection: { kind: 'task', id: task.id }, task });
  }
  assert.equal(focusTask(tasks, 'ailleurs'), null, 'un autre projet laisse la demande à celui qui la tient');
});

test('ouvrir une tâche du backlog global : la liste de « Tous » la choisit une fois lue, sinon elle laisse la demande', () => {
  const tasks = [{ id: 'g1' }, { id: 'g2' }];
  assert.deepEqual(focusGlobalTask(tasks, 'g2'), { kind: 'task', id: 'g2' });
  assert.equal(focusGlobalTask(tasks, 'ailleurs'), null, 'une tâche de projet reste pour le projet qui la tient');
  assert.equal(focusGlobalTask([], 'g1'), null, 'avant la première lecture, la demande attend');
});

test('ouvrir un rendez-vous : l’Agenda va à son jour et le choisit, avec la clé que la grille lui donne', () => {
  const events = [{ title: 'Revue | du soir', start: at(20, 18), end: at(20, 19) }];
  const [{ target }] = paletteEntries(data({ events })).agenda;
  assert.equal(meetingStart(target.key), events[0].start);
  assert.equal(meetingKeyOf(target.key), meetingKey(events[0]));
  assert.equal(meetingStart('absent'), null, 'une clé qui n’est pas celle d’un rendez-vous ne mène nulle part');
});

// ---- The window

const tree = createTree();
const { PaletteView } = await tree.load('palette/PaletteView.tsx');

const view = (overrides = {}) => {
  const input = overrides.data ?? data();
  const query = overrides.query ?? '';
  const filter = overrides.filter ?? 'all';
  const entries = paletteEntries(input);
  const actions = actionEntries(query, overrides.scope ?? noScope);
  const sections = paletteSections(entries, actions, query, filter);
  // « Tout » counts every group, whatever the filter.
  const allTotal = paletteSections(entries, actions, query, 'all').reduce((sum, section) => sum + section.total, 0);
  return renderToStaticMarkup(
    h(PaletteView, {
      listId: 'p',
      query,
      filter,
      allTotal,
      sections,
      tokens: queryTokens(query),
      active: 0,
      busy: false,
      feedback: null,
      notes: [],
      onQuery() {},
      onKeyDown() {},
      onFilter() {},
      onHover() {},
      onPick() {},
      ...overrides.props,
    }),
  );
};

const inputData = () =>
  data({
    sessions: [session('a', { title: 'Étape 2 · Récurrence', status: 'waiting' }), session('b', { title: 'Cuisson' })],
    tasks: [task('t1', 'Récurrence : règles quotidiennes')],
    events: [{ title: 'Exécutions récurrentes', start: at(20, 15), end: at(20, 16) }],
  });

test('le champ de la palette est une liste de choix : il désigne la ligne choisie et la liste qu’il commande', () => {
  const html = view({ query: 'recu', data: inputData() });
  assert.match(html, /<input[^>]*role="combobox"[^>]*aria-expanded="true"[^>]*aria-controls="p"/);
  assert.match(html, /aria-activedescendant="p-0"/);
  assert.match(html, /placeholder="Rechercher, lancer, aller à…"/);
  assert.match(html, /<span class="palette-scope">dans tous les projets<\/span>/);
  assert.match(html, /<div id="p" class="palette-results" role="listbox"/);
  const options = [...html.matchAll(/<div id="(p-\d+)" role="option" aria-selected="(true|false)"/g)];
  assert.deepEqual(
    options.map((match) => match[1]),
    ['p-0', 'p-1', 'p-2', 'p-3', 'p-4', 'p-5'],
    'trois groupes de résultats d’une ligne, puis les trois actions',
  );
  assert.deepEqual(
    options.map((match) => match[2]),
    ['true', 'false', 'false', 'false', 'false', 'false'],
  );
});

test('les résultats se rangent par section avec leur nombre, et la frappe y est marquée sans les accents', () => {
  const html = view({ query: 'recu', data: inputData() });
  const heads = [...html.matchAll(/class="palette-section"[^>]*>([^<]+)<span class="palette-count">([^<]*)</g)];
  assert.deepEqual(
    heads.map((match) => [match[1], match[2]]),
    [
      ['Sessions', '1'],
      ['Tâches', '1'],
      ['Agenda', '1'],
      ['Actions', '3'],
    ],
  );
  assert.match(html, /Étape 2 · <mark>Récu<\/mark>rrence/);
  assert.match(html, /<mark>Récu<\/mark>rrence : règles quotidiennes/);
  assert.match(html, /Exécutions <mark>récu<\/mark>rrentes/);
  assert.match(html, /<span class="palette-meta">Fournil · claude<\/span>/);
  assert.match(html, /<span class="palette-tail pill status waiting">à traiter<\/span>/);
  assert.match(html, /<span class="palette-tail">aller à<\/span>/, 'aller à reste un texte');
});

test('les actions disent ce qu’elles font avant d’être choisies : l’une ouvre une fenêtre, l’autre écrit', () => {
  const html = view({ query: 'recu', data: inputData(), scope: { projectId: 'fournil', projectName: 'Fournil' } });
  assert.match(html, /Nouvelle session avec ce texte…/);
  assert.match(html, /ouvre « Nouvelle session », prompt prérempli</);
  assert.match(html, /Planifier une tâche récurrente…/);
  assert.match(html, /<span class="palette-meta">ouvre l’éditeur de l’Agenda<\/span>/);
  assert.match(html, /<span class="palette-tail pill">action<\/span>/, 'l’ajout au backlog écrit : « action »');
  assert.match(html, /Ajouter au backlog : « recu »/);
  assert.match(html, /Fournil · tâche sans epic/);
  assert.match(html, /<kbd class="palette-key">(⌘\+Entrée|Ctrl\+Entrée)<\/kbd>/, 'le raccourci de la première');
  // The title of an action echoes the text typed: it is not marked as a match.
  assert.doesNotMatch(html, /Ajouter au backlog : « <mark>/);
  const everywhere = view({ query: 'recu', data: inputData() });
  assert.match(everywhere, /Backlog global · tâche sans epic/);
});

test('une action dit en infobulle ce qu’elle laisse intact ; le champ refuse la saisie semi-automatique', () => {
  const html = view({ query: 'recu', data: inputData(), scope: { projectId: 'fournil', projectName: 'Fournil' } });
  const rows = [...html.matchAll(/<div id="p-\d+" role="option"[^>]*>/g)].map((match) => match[0]);
  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.map((row) => row.includes(' title="')),
    [false, false, false, true, true, false],
    'seules les actions qui ont à rassurer portent une infobulle',
  );
  assert.match(
    rows[3],
    /title="Nouvelle session avec ce texte…\nOuvre la fenêtre avec le texte dans le prompt ; rien n’est lancé avant votre clic\."/,
  );
  assert.match(
    rows[4],
    /title="Planifier une tâche récurrente…\nOuvre l’éditeur avec « recu » comme consigne d’un nouveau modèle ; rien n’est planifié avant l’enregistrement\."/,
  );
  // The browser would list the earlier entries of the field under it: a drop-down list.
  assert.match(html, /<input[^>]*autoComplete="off"/);
});

test('sans texte, aucune action ne s’affiche ; sans résultat, la fenêtre le dit avec le filtre', () => {
  assert.doesNotMatch(view({ data: inputData() }), /Nouvelle session avec ce texte|Ajouter au backlog/);
  assert.match(view({ query: 'zzz', filter: 'sessions' }), /Aucun résultat pour « zzz » dans Sessions\./);
  assert.match(view({}), /Aucune session, tâche ou réunion à proposer\. Tapez pour chercher\./);
  assert.doesNotMatch(view({ query: 'zzz', filter: 'sessions' }), /role="option"/);
  assert.match(view({ query: 'zzz', filter: 'sessions' }), /aria-expanded="false"/);
  assert.doesNotMatch(view({ query: 'zzz', filter: 'sessions' }), /aria-activedescendant/);
});

test('les filtres sont un groupe de boutons à cinq choix, sans Topics, et « Tout » porte le nombre de résultats', () => {
  const html = view({ query: 'recu', data: inputData(), filter: 'tasks' });
  const group = /role="radiogroup" aria-label="Filtrer les résultats">(.*?)<\/div>/s.exec(html)?.[1] ?? '';
  const choices = [...group.matchAll(/aria-checked="(true|false)"[^>]*>(.*?)<\/button>/gs)].map((match) => [
    match[1],
    match[2].replace(/<[^>]+>/g, '').replace(/<!-- -->/g, ''),
  ]);
  assert.deepEqual(choices, [
    ['false', 'Tout 6'],
    ['false', 'Sessions'],
    ['true', 'Tâches'],
    ['false', 'Topics'],
    ['false', 'Agenda'],
    ['false', 'Actions'],
  ]);
  const empty =
    /role="radiogroup" aria-label="Filtrer les résultats">(.*?)<\/div>/s.exec(view({ data: inputData() }))?.[1] ?? '';
  assert.match(empty, /Tout <span class="palette-count">/, 'sans texte aussi, « Tout » porte son nombre');
  assert.equal((empty.match(/palette-count/g) ?? []).length, 1, 'et lui seul');
});

test('un topic se lit comme les autres résultats : son titre, son projet et sa dernière contribution, ses nouveautés en fin de ligne', () => {
  const input = data({
    topics: [
      topic('a', 'Levain et hydratation', { unseen: 2 }),
      topic('b', 'Levain ancien', { status: 'archived', projectId: null, lastContributionAt: null }),
    ],
  });
  const html = view({ query: 'levain', data: input });
  assert.match(html, /<div class="palette-section"[^>]*>Topics<span class="palette-count">2<\/span>/);
  assert.match(html, /<mark>Levain<\/mark> et hydratation/);
  assert.match(html, /<span class="palette-meta">Fournil · il y a 1 h<\/span>/);
  assert.match(html, /<span class="palette-tail pill accent">\+2<\/span>/);
  assert.match(html, /<span class="palette-meta">sans projet · aucune contribution<\/span>/);
  assert.match(html, /<span class="palette-tail pill">archivé<\/span>/);
  assert.match(
    html,
    /<path d="M9\.5 4 8 20M16 4l-1\.5 16M4\.5 9h16M3\.5 15h16"><\/path>/,
    'l’icône de l’espace Topics',
  );
  assert.deepEqual(
    flattenSections(paletteSections(paletteEntries(input), actionEntries('levain', noScope), 'levain', 'all')).map(
      (entry) => entry.group,
    ),
    ['topics', 'topics', 'actions', 'actions', 'actions'],
  );
  const filtered = view({ query: 'levain', data: input, filter: 'topics' });
  assert.match(filtered, /aria-checked="true"[^>]*>Topics/);
  assert.doesNotMatch(filtered, /palette-section"[^>]*>Actions/);
});

test('les lignes se numérotent dans l’ordre des sections : c’est l’ordre des flèches et de aria-activedescendant', () => {
  const sections = paletteSections(paletteEntries(inputData()), actionEntries('recu', noScope), 'recu', 'all');
  assert.deepEqual(
    flattenSections(sections).map((entry) => entry.group),
    ['sessions', 'tasks', 'agenda', 'actions', 'actions', 'actions'],
  );
  assert.deepEqual(flattenSections([]), []);
  const html = view({ query: 'recu', data: inputData() });
  const titles = [...html.matchAll(/id="p-(\d+)" role="option"[^>]*>.*?class="palette-title">(.*?)<\/span>/gs)].map(
    (match) => [match[1], match[2].replace(/<[^>]+>/g, '')],
  );
  assert.deepEqual(
    titles.map(([index]) => index),
    ['0', '1', '2', '3', '4', '5'],
  );
  assert.deepEqual(
    flattenSections(sections)
      .filter((entry) => entry.group === 'actions')
      .map((entry) => entry.id),
    ['action:new-session', 'action:plan-recurring', 'action:add-task'],
    'Entrée atteint « Nouvelle session… » avant « Planifier… »',
  );
  assert.deepEqual(
    titles.map(([, title]) => title),
    flattenSections(sections).map((entry) => entry.title.replace(/<[^>]+>/g, '')),
  );
});

test('un filtre montre jusqu’à cinquante résultats de son groupe, « Tout » cinq de chacun', () => {
  const sessions = Array.from({ length: 60 }, (_, i) => session(`s${i}`, { title: `Cuisson ${i}` }));
  const entries = paletteEntries(data({ sessions }));
  const [all] = paletteSections(entries, [], 'cuisson', 'all');
  assert.deepEqual([all.entries.length, all.total], [5, 60]);
  const [filtered] = paletteSections(entries, [], 'cuisson', 'sessions');
  assert.deepEqual([filtered.entries.length, filtered.total], [50, 60]);
});

test('une section coupée dit combien de résultats elle montre sur combien', () => {
  const sessions = Array.from({ length: 12 }, (_, i) => session(`s${i}`, { title: `Cuisson ${i}` }));
  const html = view({ query: 'cuisson', data: data({ sessions }) });
  assert.match(html, /Sessions<span class="palette-count">5 sur 12<\/span>/);
});

test('un refus d’écriture se lit avec role="alert", une réussite et une écriture en cours avec role="status"', () => {
  assert.match(
    view({ props: { feedback: { tone: 'error', text: 'Le serveur a refusé la tâche' } } }),
    /<p class="palette-feedback error" role="alert">Le serveur a refusé la tâche<\/p>/,
  );
  assert.match(
    view({ props: { feedback: { tone: 'ok', text: 'Tâche ajoutée au backlog global : « x ».' } } }),
    /<p class="palette-feedback ok" role="status">Tâche ajoutée au backlog global/,
  );
  const busy = view({ query: 'x', props: { busy: true } });
  assert.match(busy, /<p class="palette-feedback" role="status">Ajout au backlog en cours…<\/p>/);
  assert.match(busy, /aria-disabled="true"/);
  assert.match(
    view({ props: { notes: ['Lecture de l’agenda impossible : hors ligne'] } }),
    /<p class="palette-note" role="status">Lecture de l’agenda impossible : hors ligne<\/p>/,
  );
});

test('deux lectures impossibles se disent chacune sur sa ligne, sous les résultats', () => {
  const html = view({
    props: { notes: ['Lecture de l’agenda impossible : hors ligne', 'Lecture du backlog global impossible : 500'] },
  });
  const notes = [...html.matchAll(/<p class="palette-note" role="status">([^<]*)<\/p>/g)].map((match) => match[1]);
  assert.deepEqual(notes, [
    'Lecture de l’agenda impossible : hors ligne',
    'Lecture du backlog global impossible : 500',
  ]);
  assert.doesNotMatch(view({}), /palette-note/);
});

test('une tâche du backlog global se lit comme les autres : son titre, « Backlog global », son epic, et « à dispatcher »', () => {
  const html = view({
    query: 'idée',
    data: data({
      globalTasks: [globalTask('g1', 'Idée de tournée\nLe détail', { epicId: 'ge' })],
      globalEpics: [
        { id: 'ge', title: 'Saison prochaine', description: '', dueDate: null, createdAt: 0, updatedAt: 0 },
      ],
    }),
  });
  assert.match(html, /<mark>Idée<\/mark> de tournée/);
  assert.match(html, /<span class="palette-meta">g1 · Backlog global · Saison prochaine<\/span>/);
  assert.match(html, /<span class="palette-tail pill">à dispatcher<\/span>/);
});

test('la fenêtre rappelle les touches : ↑ ↓ choisir, Entrée ouvrir, Tab filtrer, Échap fermer', () => {
  const html = view({});
  const foot = /<div class="palette-foot">(.*?)<\/div>/s
    .exec(html)?.[1]
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  assert.equal(foot?.trim(), '↑ ↓ choisir Entrée ouvrir Tab filtrer Échap fermer');
});

test('cliquer une ligne l’ouvre, survoler une autre la choisit, et la souris ne prend pas le focus du champ', () => {
  const picked = [];
  const hovered = [];
  const element = PaletteView({
    listId: 'p',
    query: 'recu',
    filter: 'all',
    allTotal: 6,
    sections: paletteSections(paletteEntries(inputData()), actionEntries('recu', noScope), 'recu', 'all'),
    tokens: queryTokens('recu'),
    active: 0,
    busy: false,
    feedback: null,
    notes: [],
    onQuery() {},
    onKeyDown() {},
    onFilter() {},
    onHover: (index) => hovered.push(index),
    onPick: (entry) => picked.push(entry.id),
  });
  const rows = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== 'object' || !('props' in node)) return;
    if (node.props.role === 'option') rows.push(node);
    if (typeof node.type !== 'function') walk(node.props.children);
  };
  walk(element);
  assert.equal(rows.length, 6);
  rows[2].props.onClick();
  rows[0].props.onMouseMove();
  rows[3].props.onMouseMove();
  assert.equal(picked.length, 1);
  assert.equal(picked[0].startsWith('meeting:'), true, 'la troisième ligne est le rendez-vous');
  assert.deepEqual(hovered, [3], 'la ligne déjà choisie ne se re-choisit pas');
  const prevented = [];
  const results = [];
  const find = (node) => {
    if (Array.isArray(node)) return node.forEach(find);
    if (node === null || typeof node !== 'object' || !('props' in node)) return;
    if (node.props.role === 'listbox' || node.props.className === 'palette-filters') results.push(node);
    if (typeof node.type !== 'function') find(node.props.children);
  };
  find(element);
  for (const node of results)
    node.props.onMouseDown({ preventDefault: () => prevented.push(node.props.id ?? 'filtres') });
  assert.deepEqual(prevented, ['filtres', 'p']);
});

// ---- The window of the palette is a Modal with a class, and a title only the screen readers read

const noop = () => null;
const { Modal } = await createTree({
  'ActivityStatus.tsx': { ActivityStatus: noop },
  'NewSessionForm.tsx': { NewSessionForm: noop },
  'PickerField.tsx': { PickerField: noop },
  'store.tsx': { useStore: () => ({}) },
  'api.ts': {},
  'attachments.tsx': {},
  'async-action.ts': {},
}).load('Dialog.tsx');

test('[SPEC-UI-11] la fenêtre prend une classe de plus, et son titre peut être réservé aux lecteurs d’écran', () => {
  const plain = renderToStaticMarkup(h(Modal, { title: 'Titre', onClose() {} }, h('p', null, 'corps')));
  assert.match(plain, /<dialog class="modal" aria-labelledby="([^"]+)"/);
  assert.match(plain, /<h2 id="([^"]+)">Titre<\/h2>/);
  const palette = renderToStaticMarkup(
    h(
      Modal,
      { title: 'Palette de commandes', className: 'palette', hideTitle: true, onClose() {} },
      h('p', null, 'corps'),
    ),
  );
  assert.match(palette, /<dialog class="modal palette" aria-labelledby="([^"]+)"/);
  assert.match(palette, /<h2 id="([^"]+)" class="sr-only">Palette de commandes<\/h2>/);
  assert.equal(palette.match(/aria-labelledby="([^"]+)"/)?.[1], palette.match(/<h2 id="([^"]+)"/)?.[1]);
  assert.match(palette, /<p>corps<\/p>/);
  // [SPEC-UI-10] A window with a `head` keeps its title, labelled for the dialog, and adds the bar around it.
  const headed = renderToStaticMarkup(
    h(
      Modal,
      { title: 'Nouvelle session', head: h('span', { className: 'x' }, 'Fournil'), onClose() {} },
      h('p', null, 'corps'),
    ),
  );
  assert.match(
    headed,
    /<div class="modal-body"><div class="modal-head"><h2 id="([^"]+)">Nouvelle session<\/h2><span class="x">Fournil<\/span><\/div><p>corps<\/p>/,
  );
  assert.equal(headed.match(/aria-labelledby="([^"]+)"/)?.[1], headed.match(/<h2 id="([^"]+)"/)?.[1]);
  assert.doesNotMatch(plain, /modal-head/, 'sans head, la fenêtre reste ce qu’elle était');
});

// ---- The request that a space takes

function loadFocusRequest() {
  const captured = { subscribe: null };
  const reactModule = {
    ...react,
    useSyncExternalStore(subscribe, getSnapshot) {
      captured.subscribe = subscribe;
      return getSnapshot();
    },
  };
  return createTree({}, reactModule)
    .load('focus-request.ts')
    .then((module) => ({ ...module, captured }));
}

test('une demande d’ouverture attend son espace, n’est lue que par lui et disparaît quand il l’a prise', async () => {
  const focus = await loadFocusRequest();
  assert.equal(focus.EXPIRES_MS, 10_000, 'dix secondes, comme le dit la spec');
  const timers = [];
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  globalThis.setTimeout = (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length;
  };
  globalThis.clearTimeout = () => {};
  try {
    assert.equal(focus.usePendingFocus('tasks'), null);
    const heard = [];
    const unsubscribe = focus.captured.subscribe(() => heard.push('changed'));
    focus.requestFocus('tasks', 't1');
    assert.deepEqual(heard, ['changed'], 'les espaces montés l’apprennent');
    const request = focus.usePendingFocus('tasks');
    assert.equal(request.key, 't1');
    assert.equal(request.text, '', 'sans texte, la demande n’en porte pas');
    assert.equal(focus.usePendingFocus('agenda'), null, 'un autre espace ne la voit pas');
    focus.consumeFocus(request.seq + 100);
    assert.equal(focus.usePendingFocus('tasks').key, 't1', 'une autre demande ne défait pas celle-ci');
    focus.consumeFocus(request.seq);
    assert.equal(focus.usePendingFocus('tasks'), null);
    assert.deepEqual(heard, ['changed', 'changed']);
    unsubscribe();
    assert.equal(focus.PLAN_RECURRING, 'plan-recurring');
    assert.equal(focus.planTaskKey('k1'), 'plan-task:k1');
    assert.equal(focus.planTaskId('plan-task:k1'), 'k1');
    assert.equal(focus.planTaskId(focus.planTaskKey('a:b')), 'a:b', 'the id is what follows the prefix');
    assert.equal(focus.planTaskId('plan-recurring'), null);
    assert.equal(focus.planTaskId('meeting:x'), null);
    assert.equal(focus.planTaskId(focus.planEpicKey('e1')), null, 'an epic key is not a task key');
    assert.equal(focus.planEpicKey('e1'), 'plan-epic:e1');
    assert.equal(focus.planEpicId('plan-epic:e1'), 'e1');
    assert.equal(focus.planEpicId(focus.planEpicKey('a:b')), 'a:b');
    assert.equal(focus.planEpicId(focus.planTaskKey('t1')), null, 'a task key is not an epic key');
    assert.equal(focus.planEpicId('plan-recurring'), null);
    focus.requestFocus('agenda', focus.PLAN_RECURRING, 'Relancer les paniers');
    assert.deepEqual(
      [focus.usePendingFocus('agenda').key, focus.usePendingFocus('agenda').text],
      ['plan-recurring', 'Relancer les paniers'],
      'la demande porte le texte de la palette',
    );
    focus.requestFocus('agenda', 'k');
    assert.equal(focus.usePendingFocus('agenda').text, '', 'la demande suivante repart sans texte');
    assert.deepEqual(heard, ['changed', 'changed'], 'plus d’écoute après le désabonnement');
    // A request that nobody takes is dropped after its delay.
    assert.equal(timers.at(-1).ms, focus.EXPIRES_MS);
    timers.at(-1).fn();
    assert.equal(focus.usePendingFocus('agenda'), null);
  } finally {
    Object.assign(globalThis, real);
  }
});

test('une demande plus récente remplace la précédente, et une demande périmée ne défait pas la suivante', async () => {
  const focus = await loadFocusRequest();
  const timers = [];
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  globalThis.setTimeout = (fn) => timers.push(fn);
  globalThis.clearTimeout = () => {};
  try {
    focus.requestFocus('tasks', 'first');
    focus.requestFocus('tasks', 'second');
    assert.equal(focus.usePendingFocus('tasks').key, 'second');
    timers[0](); // the delay of the first one fires late: the second one stays
    assert.equal(focus.usePendingFocus('tasks').key, 'second');
    focus.consumeFocus(focus.usePendingFocus('tasks').seq);
  } finally {
    Object.assign(globalThis, real);
  }
});

test('la fenêtre s’ouvre sur son en-tête « Palette » avec le raccourci, avant le champ', () => {
  const html = view({});
  const head = /<div class="palette-head" aria-hidden="true">(.*?)<\/div>/s.exec(html)?.[1] ?? '';
  assert.match(head, /<span class="palette-head-title">Palette<\/span>/);
  assert.match(head, /<kbd class="palette-key">(⌘K|Ctrl\+K)<\/kbd>/);
  assert.match(head, /ouverte depuis n’importe quel écran/);
  assert.ok(html.indexOf('palette-head') < html.indexOf('palette-search'), 'l’en-tête vient avant le champ');
});
