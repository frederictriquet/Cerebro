import assert from 'node:assert/strict';
import test from 'node:test';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import {
  ALL_LIMIT,
  FILTER_LIMIT,
  FILTERS,
  actionEntries,
  flattenSections,
  fold,
  highlight,
  nextFilter,
  paletteEntries,
  paletteSections,
  queryTokens,
  scoreEntry,
} from '../web/src/palette/palette-model.ts';

// [SPEC-UI-11] What the palette searches and offers, without any window.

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
const epics = [{ id: 'levain', projectId: 'fournil', title: 'Saison prochaine' }];
const data = (overrides = {}) => ({
  sessions: [],
  tasks: [],
  epics,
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
const globalEpics = [
  { id: 'tournees', title: 'Tournées de livraison', description: '', dueDate: null, createdAt: 0, updatedAt: 0 },
];

const sectionsFor = (input, query, filter = 'all', scope = { projectId: null, projectName: null }) =>
  paletteSections(paletteEntries(input), actionEntries(query, scope), query, filter);
const titles = (section) => section.entries.map((item) => item.title);

test('le repli ignore la casse et les accents, et les mots d’une requête se cherchent un à un', () => {
  assert.equal(fold('Récurrence À FAIRE'), 'recurrence a faire');
  assert.equal(fold('Cre\u0301me'), 'creme', 'un accent décomposé aussi');
  assert.deepEqual(queryTokens('  Récu   règles '), ['recu', 'regles']);
  assert.deepEqual(queryTokens('   '), []);
});

test('une session se présente par son titre, son projet et son agent, et dit si elle attend l’utilisateur', () => {
  const sessions = [
    session('a', { title: 'Étape 2 · Récurrence', status: 'waiting' }),
    session('b', { title: 'Pétrin', projectId: 'potager', agent: 'codex', status: 'running' }),
    session('c', { title: '[CEREBRO_EPIC_STEP] étape 1 de l’epic « Saison prochaine »', status: 'exited' }),
  ];
  const { sessions: entries } = paletteEntries(data({ sessions }));
  assert.deepEqual(
    entries.map(({ title, meta, tail, attention }) => ({ title, meta, tail, attention })),
    [
      { title: 'Étape 2 · Récurrence', meta: 'Fournil · claude', tail: 'à traiter', attention: true },
      { title: 'Pétrin', meta: 'Potager · codex', tail: 'en cours', attention: false },
      { title: 'Étape de l’epic « Saison prochaine »', meta: 'Fournil · claude', tail: 'terminé', attention: false },
    ],
  );
  assert.deepEqual(entries[0].target, { kind: 'session', sessionId: 'a' });
});

test('une tâche se présente par sa première ligne, son projet, son epic et son statut', () => {
  const tasks = [
    task('t1', 'Revoir la cuisson\nDétail sur plusieurs lignes', { epicId: 'levain', status: 'started' }),
    task('t2', 'Passer la commande de farine', { status: 'done', projectId: 'potager' }),
  ];
  const { tasks: entries } = paletteEntries(data({ tasks }));
  assert.deepEqual(
    entries.map(({ title, meta, tail }) => ({ title, meta, tail })),
    [
      { title: 'Revoir la cuisson', meta: 't1 · Fournil · Saison prochaine', tail: 'en cours' },
      { title: 'Passer la commande de farine', meta: 't2 · Potager · sans epic', tail: 'terminée' },
    ],
  );
  assert.deepEqual(entries[1].target, { kind: 'task', projectId: 'potager', taskId: 't2' });
  assert.deepEqual(entries[0].target, { kind: 'task', projectId: 'fournil', taskId: 't1' });
});

test('une tâche du backlog global se présente par sa première ligne, « Backlog global », son epic et « à dispatcher »', () => {
  const globalTasks = [
    globalTask('g1', 'Imaginer une tournée du dimanche\nDétail sur plusieurs lignes', { epicId: 'tournees' }),
    globalTask('g2', 'Racheter des bannetons'),
    globalTask('g3', 'Idée d’un epic disparu', { epicId: 'absent' }),
  ];
  const { tasks: entries } = paletteEntries(data({ globalTasks, globalEpics }));
  assert.deepEqual(
    entries.map(({ title, meta, tail, group }) => ({ title, meta, tail, group })),
    [
      {
        title: 'Imaginer une tournée du dimanche',
        meta: 'g1 · Backlog global · Tournées de livraison',
        tail: 'à dispatcher',
        group: 'tasks',
      },
      {
        title: 'Racheter des bannetons',
        meta: 'g2 · Backlog global · sans epic',
        tail: 'à dispatcher',
        group: 'tasks',
      },
      {
        title: 'Idée d’un epic disparu',
        meta: 'g3 · Backlog global · sans epic',
        tail: 'à dispatcher',
        group: 'tasks',
      },
    ],
  );
  assert.deepEqual(entries[0].target, { kind: 'global-task', taskId: 'g1' });
  assert.equal(entries[0].id, 'global-task:g1', 'ni l’id ni la cible ne se confondent avec ceux d’une tâche de projet');
});

test('les tâches du backlog global se cherchent avec celles des projets : texte entier, epic, « backlog global »', () => {
  const input = data({
    tasks: [task('t1', 'Revoir la cuisson')],
    globalTasks: [
      globalTask('g1', 'Imaginer une tournée', { epicId: 'tournees' }),
      globalTask('g2', 'Noter\nla farine de seigle à tester'),
    ],
    globalEpics,
  });
  const found = (query, filter = 'all') => sectionsFor(input, query, filter).flatMap((section) => titles(section));
  assert.deepEqual(found('farine seigle', 'tasks'), ['Noter'], 'le texte entier, au-delà de la première ligne');
  assert.deepEqual(found('tournées livraison', 'tasks'), ['Imaginer une tournée'], 'par le titre de son epic');
  assert.deepEqual(
    found('backlog global', 'tasks').sort(),
    ['Imaginer une tournée', 'Noter'],
    'par le nom du backlog, sans les tâches des projets',
  );
  assert.deepEqual(found('cuisson', 'tasks'), ['Revoir la cuisson'], 'les tâches des projets restent trouvées');
  assert.deepEqual(found('noter', 'sessions'), [], 'le filtre Sessions n’en montre aucune');
  const [section] = sectionsFor(input, '', 'tasks');
  assert.equal(section.total, 3, 'sans texte, le filtre Tâches les propose toutes avec les autres');
});

test('une tâche du backlog global passe avant une tâche terminée, et se classe par date avec les tâches ouvertes', () => {
  const input = data({
    tasks: [
      task('t1', 'Farine à commander', { status: 'done', updatedAt: now - 10_000 }),
      task('t2', 'Farine du jour', { updatedAt: now - 20_000 }),
    ],
    globalTasks: [
      globalTask('g1', 'Farine ancienne', { updatedAt: now - 500_000 }),
      globalTask('g2', 'Farine récente', { updatedAt: now - 5_000 }),
    ],
  });
  const [section] = sectionsFor(input, 'farine', 'tasks');
  assert.deepEqual(titles(section), ['Farine récente', 'Farine du jour', 'Farine ancienne', 'Farine à commander']);
});

test('un rendez-vous se présente par le jour et les heures, et mène à l’Agenda', () => {
  const events = [
    { title: 'Point du matin', start: at(21, 9), end: at(21, 9, 30) },
    { title: 'Revue du soir', start: at(20, 18), end: at(20, 19) },
    { title: 'Déjà fini', start: at(20, 8), end: at(20, 9) },
  ];
  const { agenda } = paletteEntries(data({ events }));
  assert.deepEqual(
    agenda.map(({ title, meta, tail }) => ({ title, meta, tail })),
    [
      { title: 'Revue du soir', meta: 'Aujourd’hui · 18:00–19:00', tail: 'aller à' },
      { title: 'Point du matin', meta: 'Demain · 09:00–09:30', tail: 'aller à' },
    ],
    'les rendez-vous finis ne se proposent pas',
  );
  assert.equal(agenda[0].target.kind, 'meeting');
  assert.equal(typeof agenda[0].target.key, 'string');
});

test('tous les mots doivent se trouver, accents et casse ignorés, dans le titre ou dans le reste', () => {
  const sessions = [
    session('a', { title: 'Récurrence : règles et date de fin', prompt: 'Ajouter le cron' }),
    session('b', { title: 'Cuisson du pain', projectId: 'potager' }),
  ];
  const input = data({ sessions });
  // The actions echo the query: only the matches of the data count here.
  const found = (query) =>
    sectionsFor(input, query)
      .filter((section) => section.group !== 'actions')
      .flatMap(titles);
  assert.deepEqual(found('recu'), ['Récurrence : règles et date de fin']);
  assert.deepEqual(found('RÈGLES fin'), ['Récurrence : règles et date de fin']);
  assert.deepEqual(found('règles pain'), [], 'chaque mot doit se trouver dans la même entrée');
  assert.deepEqual(found('cron'), ['Récurrence : règles et date de fin'], 'le début du prompt se cherche aussi');
  assert.deepEqual(found('potager'), ['Cuisson du pain'], 'le nom du projet se cherche');
  assert.deepEqual(found('zzz'), []);
});

test('un début de titre passe avant un début de mot, puis un milieu de mot, puis le reste de l’entrée', () => {
  const sessions = [
    session('reste', { title: 'Zéro', prompt: 'une rotation des logs' }),
    session('milieu', { title: 'Autorotation des clés' }),
    session('mot', { title: 'Plan de rotation' }),
    session('debut', { title: 'Rotation des clés' }),
  ];
  const [section] = sectionsFor(data({ sessions }), 'rotation');
  assert.deepEqual(titles(section), ['Rotation des clés', 'Plan de rotation', 'Autorotation des clés', 'Zéro']);
});

test('à score égal, ce qui attend l’utilisateur ou reste ouvert passe d’abord, puis le plus récent', () => {
  const sessions = [
    session('vieille', { title: 'Alpha', updatedAt: now - 5000, status: 'running' }),
    session('recente', { title: 'Alpha', updatedAt: now - 1000, status: 'running' }),
    session('attente', { title: 'Alpha', updatedAt: now - 9000, status: 'waiting' }),
  ];
  const [section] = sectionsFor(data({ sessions }), 'alpha');
  assert.deepEqual(
    section.entries.map((item) => item.target.sessionId),
    ['attente', 'recente', 'vieille'],
  );
  const tasks = [
    task('fermee', 'Faire le point', { status: 'done', updatedAt: now - 10 }),
    task('ouverte', 'Faire le point', { updatedAt: now - 9000 }),
  ];
  const [list] = sectionsFor(data({ tasks }), 'point');
  assert.deepEqual(
    list.entries.map((item) => item.target.taskId),
    ['ouverte', 'fermee'],
  );
  const open = [
    task('ancienne', 'Faire le point', { updatedAt: now - 9000 }),
    task('nouvelle', 'Faire le point', { updatedAt: now - 10 }),
  ];
  const [recent] = sectionsFor(data({ tasks: open }), 'point');
  assert.deepEqual(
    recent.entries.map((item) => item.target.taskId),
    ['nouvelle', 'ancienne'],
    'deux tâches ouvertes : la plus récente d’abord',
  );
});

test('à score égal, le rendez-vous le plus proche passe d’abord, puis l’ordre alphabétique du français', () => {
  const events = [
    { title: 'Revue Z', start: at(20, 15), end: at(20, 16) },
    { title: 'Revue A', start: at(20, 18), end: at(20, 19) },
  ];
  const [section] = sectionsFor(data({ events }), 'revue');
  assert.deepEqual(titles(section), ['Revue Z', 'Revue A'], 'le plus proche d’abord, même contre l’ordre alphabétique');
  const sameHour = [
    { title: 'Revue Zèbre', start: at(20, 15), end: at(20, 16) },
    { title: 'Revue Beta', start: at(20, 15), end: at(20, 16) },
    { title: 'Revue Étude', start: at(20, 15), end: at(20, 16) },
  ];
  const [sorted] = sectionsFor(data({ events: sameHour }), 'revue');
  assert.deepEqual(titles(sorted), ['Revue Beta', 'Revue Étude', 'Revue Zèbre'], 'É se classe avec E');
});

test('le texte entier d’une tâche se cherche, pas seulement sa première ligne', () => {
  const tasks = [task('t1', 'Passer la commande\nPenser au fournisseur de farine')];
  const found = sectionsFor(data({ tasks }), 'fournisseur')
    .filter((section) => section.group !== 'actions')
    .flatMap(titles);
  assert.deepEqual(found, ['Passer la commande']);
});

test('sans texte, chaque groupe montre ses premiers éléments sans action', () => {
  const sessions = [session('s', { title: 'Une session' })];
  const tasks = [task('t', 'Une tâche')];
  const events = [{ title: 'Un rendez-vous', start: at(20, 15), end: at(20, 16) }];
  const sections = sectionsFor(data({ sessions, tasks, events }), '');
  assert.deepEqual(
    sections.map((section) => [section.group, section.label, section.total]),
    [
      ['sessions', 'Sessions', 1],
      ['tasks', 'Tâches', 1],
      ['agenda', 'Agenda', 1],
    ],
  );
  assert.deepEqual(actionEntries('   ', { projectId: null, projectName: null }), []);
});

test('« Tout » coupe chaque groupe à ALL_LIMIT et garde le total, un filtre montre son seul groupe jusqu’à FILTER_LIMIT', () => {
  const sessions = Array.from({ length: 70 }, (_, i) =>
    session(`s${i}`, { title: `Cuisson ${i}`, updatedAt: now - i }),
  );
  const tasks = Array.from({ length: 8 }, (_, i) => task(`t${i}`, `Cuisson ${i}`, { updatedAt: now - i }));
  const input = data({ sessions, tasks });
  const all = sectionsFor(input, 'cuisson');
  assert.deepEqual(
    all.map((section) => [section.group, section.entries.length, section.total]),
    [
      ['sessions', ALL_LIMIT, 70],
      ['tasks', ALL_LIMIT, 8],
      ['actions', 3, 3],
    ],
  );
  const onlySessions = sectionsFor(input, 'cuisson', 'sessions');
  assert.deepEqual(
    onlySessions.map((section) => [section.group, section.entries.length, section.total]),
    [['sessions', FILTER_LIMIT, 70]],
  );
  assert.deepEqual(
    sectionsFor(input, 'cuisson', 'tasks').map((section) => [section.group, section.entries.length]),
    [['tasks', 8]],
  );
});

test('les actions prennent le texte tapé et le disent : une seule ouvre une fenêtre, une seule écrit', () => {
  const scope = { projectId: 'fournil', projectName: 'Fournil' };
  const [newSession, planRecurring, addTask] = actionEntries('  récurrence des tâches  ', scope);
  assert.equal(newSession.title, 'Nouvelle session avec ce texte…');
  assert.equal(newSession.meta, 'ouvre « Nouvelle session », prompt prérempli');
  assert.match(newSession.help, /rien n’est lancé/);
  assert.equal(newSession.submitKey, true);
  assert.deepEqual(newSession.target, { kind: 'new-session', prompt: 'récurrence des tâches' });
  assert.equal(planRecurring.title, 'Planifier une tâche récurrente…');
  assert.equal(planRecurring.meta, 'ouvre l’éditeur de l’Agenda');
  assert.match(planRecurring.help, /éditeur avec « récurrence des tâches » comme consigne/);
  assert.match(planRecurring.help, /rien n’est planifié/);
  assert.equal(planRecurring.submitKey, false, 'Entrée atteint toujours « Nouvelle session… » en premier');
  assert.deepEqual(planRecurring.target, { kind: 'plan-recurring', text: 'récurrence des tâches' });
  assert.equal(addTask.title, 'Ajouter au backlog : « récurrence des tâches »');
  assert.equal(addTask.meta, 'Fournil · tâche sans epic');
  assert.equal(addTask.submitKey, false);
  assert.deepEqual(addTask.target, { kind: 'add-task', projectId: 'fournil', text: 'récurrence des tâches' });
});

test('« Ajouter au backlog » vise le backlog global avec la portée « Tous » et écrit le texte entier', () => {
  const long = `${'mot '.repeat(40)}fin`;
  for (const scope of [
    { projectId: null, projectName: null },
    { projectId: 'disparu', projectName: null },
  ]) {
    const [, planRecurring, addTask] = actionEntries(long, scope);
    assert.deepEqual(
      planRecurring.target,
      { kind: 'plan-recurring', text: long },
      'le texte entier part dans la cible',
    );
    assert.ok(!planRecurring.help.includes(long), 'l’infobulle dit le début seulement');
    assert.equal(addTask.meta, 'Backlog global · tâche sans epic');
    assert.deepEqual(addTask.target, { kind: 'add-task', projectId: null, text: long });
    assert.ok(addTask.title.length < long.length, 'le titre est coupé');
    assert.match(addTask.title, /…[ »]*$/);
  }
});

test('les actions suivent les sessions, les tâches et l’agenda, et restent présentes sans autre résultat', () => {
  const input = data({ sessions: [session('a', { title: 'Cuisson' })] });
  assert.deepEqual(
    sectionsFor(input, 'cuisson').map((section) => section.group),
    ['sessions', 'actions'],
  );
  assert.deepEqual(
    sectionsFor(input, 'zzz').map((section) => section.group),
    ['actions'],
  );
  assert.deepEqual(
    sectionsFor(input, 'cuisson', 'actions').map((section) => section.group),
    ['actions'],
  );
  assert.deepEqual(
    flattenSections(sectionsFor(input, 'cuisson')).map((item) => item.id),
    ['session:a', 'action:new-session', 'action:plan-recurring', 'action:add-task'],
  );
});

test('Tab fait défiler les filtres dans l’ordre de la spec, Maj+Tab à l’envers', () => {
  assert.deepEqual(
    FILTERS.map((filter) => filter.label),
    ['Tout', 'Sessions', 'Tâches', 'Topics', 'Agenda', 'Actions'],
  );
  assert.equal(nextFilter('all', false), 'sessions');
  assert.equal(nextFilter('tasks', false), 'topics');
  assert.equal(nextFilter('topics', false), 'agenda');
  assert.equal(nextFilter('agenda', false), 'actions');
  assert.equal(nextFilter('actions', false), 'all');
  assert.equal(nextFilter('all', true), 'actions');
  assert.equal(nextFilter('agenda', true), 'topics');
  assert.equal(nextFilter('topics', true), 'tasks');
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

test('un topic se présente par son titre, son projet et sa dernière contribution, avec ses nouveautés ou son état en fin de ligne', () => {
  const topics = [
    topic('a', 'Levain et hydratation', { unseen: 3 }),
    topic('b', 'Achats groupés', { projectId: null, lastContributionAt: null }),
    topic('c', 'Ancien chantier', { status: 'archived', unseen: 5, projectId: 'potager' }),
    topic('d', 'Veille météo', { followed: false, unseen: 2 }),
  ];
  const { topics: entries } = paletteEntries(data({ topics }));
  assert.deepEqual(
    entries.map(({ id, group, title, meta, tail, attention }) => ({ id, group, title, meta, tail, attention })),
    [
      {
        id: 'topic:a',
        group: 'topics',
        title: 'Levain et hydratation',
        meta: 'Fournil · il y a 1 h',
        tail: '+3',
        attention: false,
      },
      {
        id: 'topic:b',
        group: 'topics',
        title: 'Achats groupés',
        meta: 'sans projet · aucune contribution',
        tail: '4 contributions',
        attention: false,
      },
      {
        id: 'topic:c',
        group: 'topics',
        title: 'Ancien chantier',
        meta: 'Potager · il y a 1 h',
        tail: 'archivé',
        attention: false,
      },
      {
        id: 'topic:d',
        group: 'topics',
        title: 'Veille météo',
        meta: 'Fournil · il y a 1 h',
        tail: '4 contributions',
        attention: false,
      },
    ],
  );
  assert.deepEqual(
    entries.map((entry) => entry.target),
    [
      { kind: 'topic', projectId: 'fournil', topicId: 'a' },
      { kind: 'topic', projectId: null, topicId: 'b' },
      { kind: 'topic', projectId: 'potager', topicId: 'c' },
      { kind: 'topic', projectId: 'fournil', topicId: 'd' },
    ],
  );
  assert.deepEqual(paletteEntries(data()).topics, []);
});

test('un topic se cherche par son titre, sa description, ses mots-clés et son projet, accents et casse ignorés', () => {
  const topics = [
    topic('a', 'Levain', {
      description: 'Hydratation à 75 % pour la tourte',
      keywords: ['fermentation', 'Température'],
    }),
    topic('b', 'Livraisons', { projectId: 'potager' }),
  ];
  const input = data({ topics });
  const ids = (query) =>
    sectionsFor(input, query, 'topics').flatMap((section) => section.entries.map((entry) => entry.id));
  assert.deepEqual(ids('levain'), ['topic:a']);
  assert.deepEqual(ids('tourte hydratation'), ['topic:a']);
  assert.deepEqual(ids('temperature'), ['topic:a']);
  assert.deepEqual(ids('potager'), ['topic:b']);
  assert.deepEqual(ids('absent'), []);
  assert.deepEqual(ids(''), ['topic:a', 'topic:b']);
});

test('à score égal, un topic actif passe avant un topic archivé, puis le plus récemment alimenté, puis l’ordre alphabétique', () => {
  const topics = [
    topic('archived', 'Cuisson ancienne', { status: 'archived', lastContributionAt: now }),
    topic('old', 'Cuisson lente', { lastContributionAt: now - 5 * 3_600_000 }),
    topic('new', 'Cuisson rapide', { lastContributionAt: now - 3_600_000 }),
    topic('never', 'Cuisson jamais', { lastContributionAt: null, updatedAt: now - 10 * 3_600_000 }),
    topic('tie-b', 'Cuisson b', { lastContributionAt: now - 20 * 3_600_000 }),
    topic('tie-a', 'Cuisson a', { lastContributionAt: now - 20 * 3_600_000 }),
  ];
  const [section] = sectionsFor(data({ topics }), 'cuisson', 'topics');
  assert.deepEqual(
    section.entries.map((entry) => entry.id),
    ['topic:new', 'topic:old', 'topic:never', 'topic:tie-a', 'topic:tie-b', 'topic:archived'],
  );
});

test('les topics viennent entre les tâches et l’agenda, « Tout » les coupe à ALL_LIMIT en gardant le total, et leur filtre est seul', () => {
  const topics = Array.from({ length: 7 }, (_, i) => topic(`t${i}`, `Cuisson ${i}`, { lastContributionAt: now - i }));
  const input = data({
    sessions: [session('a', { title: 'Cuisson du pain' })],
    tasks: [task('t1', 'Cuisson du lundi')],
    topics,
    events: [{ title: 'Cuisson de groupe', start: at(20, 15), end: at(20, 16) }],
  });
  const everything = sectionsFor(input, 'cuisson');
  assert.deepEqual(
    everything.map((section) => [section.group, section.label, section.entries.length, section.total]),
    [
      ['sessions', 'Sessions', 1, 1],
      ['tasks', 'Tâches', 1, 1],
      ['topics', 'Topics', ALL_LIMIT, 7],
      ['agenda', 'Agenda', 1, 1],
      ['actions', 'Actions', 3, 3],
    ],
  );
  const alone = sectionsFor(input, 'cuisson', 'topics');
  assert.deepEqual(
    alone.map((section) => [section.group, section.entries.length]),
    [['topics', 7]],
  );
  assert.deepEqual(sectionsFor(data({ topics }), 'zzz', 'topics'), []);
});

test('scoreEntry refuse une entrée à laquelle il manque un mot', () => {
  const [entry] = paletteEntries(data({ sessions: [session('a', { title: 'Cuisson du pain' })] })).sessions;
  assert.ok(scoreEntry(entry, ['cuisson']) > 0);
  assert.equal(scoreEntry(entry, ['cuisson', 'absent']), null);
  assert.equal(scoreEntry(entry, []), 0);
});

test('highlight marque les mots trouvés sans tenir compte des accents ni de la casse', () => {
  const marks = (text, query) =>
    highlight(text, queryTokens(query))
      .map((segment) => (segment.match ? `[${segment.text}]` : segment.text))
      .join('');
  assert.equal(marks('Récurrence : règles', 'recu'), '[Récu]rrence : règles');
  assert.equal(marks('Récurrence : règles', 'RÈGLES récu'), '[Récu]rrence : [règles]');
  assert.equal(marks('Cuisson du pain', 'cuisson pain'), '[Cuisson] du [pain]');
  assert.equal(marks('Cuisson', 'zzz'), 'Cuisson');
  assert.equal(marks('Cuisson', ''), 'Cuisson');
  assert.equal(marks('', 'x'), '');
  // Overlapping and repeated words give one marked run each.
  assert.equal(marks('abcabc', 'ab bc'), '[abcabc]');
  assert.equal(marks('Cre\u0301me', 'creme'), '[Cre\u0301me]', 'un accent décomposé reste avec sa lettre');
});

const synthesis = (decisions) => JSON.stringify({ text: 'Résumé', decisions, questions: [], facts: [], actions: [] });

test('l’état d’une session ou d’une tâche est une pastille de la couleur de son état ; un compte ou « aller à » reste un texte', () => {
  const { sessions, tasks, topics } = paletteEntries(
    data({
      sessions: [
        session('a', { status: 'waiting' }),
        session('b', { status: 'running' }),
        session('c', { status: 'idle', pendingFindings: 2 }),
        session('d', { status: 'idle', updatedAt: now - 30 * 24 * 3_600_000 }),
      ],
      tasks: [
        task('t1', 'À faire'),
        task('t2', 'En cours', { status: 'started' }),
        task('t3', 'Fini', { status: 'done' }),
      ],
      topics: [topic('x', 'Compté', { items: 1 }), topic('y', 'Neuf', { unseen: 2 })],
    }),
  );
  assert.deepEqual(
    sessions.map(({ tail, tailStyle, tone }) => [tail, tailStyle, tone]),
    [
      ['à traiter', 'pill', 'status waiting'],
      ['en cours', 'pill', 'status running'],
      ['à traiter', 'pill', 'status waiting'],
      ['en sommeil', 'pill', 'status dormant'],
    ],
    'des findings à traiter prennent la couleur de l’attente',
  );
  assert.deepEqual(
    tasks.map(({ tail, tailStyle, tone }) => [tail, tailStyle, tone]),
    [
      ['à faire', 'pill', 'task-status todo'],
      ['en cours', 'pill', 'task-status started'],
      ['terminée', 'pill', 'task-status done'],
    ],
  );
  assert.deepEqual(
    topics.map(({ tail, tailStyle, tone }) => [tail, tailStyle, tone]),
    [
      ['1 contribution', 'text', ''],
      ['+2', 'pill', 'accent'],
    ],
  );
});

test('la seconde ligne d’une session ou d’une tâche dit ses étapes, celle d’un topic sa dernière décision', () => {
  const { sessions, tasks, topics } = paletteEntries(
    data({
      sessions: [
        session('a', { subtasks: { done: 2, total: 4 } }),
        session('b', { subtasks: { done: 0, total: 0 } }),
        session('c'),
      ],
      tasks: [
        task('abcd1234', 'Découpée', { triage: { subtasksDone: 1, subtasksTotal: 1 } }),
        task('wxyz9999', 'Découpée en cinq', { triage: { subtasksDone: 2, subtasksTotal: 5 } }),
        task('qrst0000', 'Pas analysée', { triage: null }),
      ],
      topics: [
        topic('a', 'Avec décisions', {
          synthesis: synthesis([
            { id: 'D1', date: '2026-12-01', statement: 'Première', itemIds: [] },
            { id: 'D2', date: '2026-12-02', statement: 'Le créneau est choisi avant le paiement', itemIds: [] },
          ]),
        }),
        topic('b', 'Sans décision', { synthesis: synthesis([]) }),
        topic('c', 'Synthèse illisible', { synthesis: '{pas du json' }),
      ],
    }),
  );
  assert.deepEqual(
    sessions.map((entry) => entry.meta),
    ['Fournil · claude · 2 sur 4 étapes', 'Fournil · claude', 'Fournil · claude'],
  );
  assert.deepEqual(
    tasks.map((entry) => entry.meta),
    [
      'abcd · Fournil · sans epic · 1 sur 1 étape',
      'wxyz · Fournil · sans epic · 2 sur 5 étapes',
      'qrst · Fournil · sans epic',
    ],
    'le code de quatre caractères ouvre la ligne, « étape » s’accorde',
  );
  assert.deepEqual(
    topics.map((entry) => entry.meta),
    ['Fournil · décision D2 : Le créneau est choisi avant le paiement', 'Fournil · il y a 1 h', 'Fournil · il y a 1 h'],
    'sans décision lisible, la ligne dit la dernière contribution',
  );
});
