import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, expand, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';
import { foldHelp, helpsOf } from './fixtures/help-markup.mjs';

// [SPEC-PL-10] The board of the Pipeline screen as the mockup draws it: six columns, compact cards,
// what each column explains under its cards, the strip above, and which task the panel under the columns shows.
globalThis.window = { location: { hash: '' } };
const nothing = async () => {};
let state = null;
let stored = null;
const moves = [];
const created = [];
const dismissed = [];
const setViews = [];
// The tasks the interface holds, the projects whose analysis was asked for, and the reasons for which a project refuses.
let heldTasks = [];
const analyzed = [];
const refusals = new Map();
// Three hours after the cards were last touched (`at` is 0).
const NOW = 3 * 3_600_000;
const PROJECTS = [
  { id: 'p1', name: 'Alpha', color: '#e25c6a' },
  { id: 'p2', name: 'Beta', color: null },
];
let quotaProposals = [];
const stubs = {
  'backlog/tasks-view.ts': { useTasksView: () => ['pipeline', (view) => setViews.push(view)] },
  'backlog/decision-api.ts': { analyzeTask: nothing, answerQuestion: nothing },
  'store.tsx': {
    useStore: () => ({
      tasks: heldTasks,
      projects: PROJECTS,
      quotaProposals,
      pipelineVersion: 0,
      connected: true,
      createTask: async (projectId, text) => {
        created.push([projectId, text]);
      },
      analyzeOpenTasks: async (projectId) => {
        analyzed.push(projectId);
        if (refusals.has(projectId)) throw new Error(refusals.get(projectId));
        return 1;
      },
    }),
  },
  'storage.ts': { readStored: () => stored, writeStored() {} },
  'route.ts': { go() {}, href: () => '#', taskHash: () => '#' },
  'pipeline/pipeline-api.ts': {
    cancelRun: nothing,
    dismissReview: nothing,
    dismissReviews: async (ids) => {
      dismissed.push(ids);
    },
    markSubtaskDone: nothing,
    moveInQueue: async (taskId, before) => {
      moves.push([taskId, before]);
    },
    retryRun: nothing,
    setSuspended: nothing,
    validateRun: nothing,
  },
  'polling.tsx': { useNow: () => NOW },
  'pipeline/TaskPanel.tsx': { TaskPanel: ({ taskId }) => h('div', { 'data-task': taskId }) },
  'pipeline/OtherMachines.tsx': { OtherMachines: () => null },
  'pipeline/usePipeline.ts': { usePipeline: () => state },
};

const card = (column, key, over = {}) => ({
  key,
  column,
  taskId: key,
  projectId: 'p1',
  label: 'c2d8',
  title: `Tâche ${key}`,
  subtask: null,
  waits: 'none',
  detail: '',
  rank: null,
  sessionId: null,
  runId: null,
  questionId: null,
  optional: false,
  byHand: false,
  at: 0,
  ...over,
});
const COLUMNS = ['analysis', 'answer', 'task', 'queue', 'running', 'validate', 'done'];
const view = (filled, over = {}, extra = {}) => ({
  generatedAt: 0,
  launch: { state: 'on', error: null },
  places: { machine: { used: 1, max: 4 }, projects: [{ projectId: 'p1', name: 'Alpha', used: 1, max: 2 }] },
  waitingForYou: 0,
  blockedSubtasks: 0,
  nextPlace: null,
  columns: Object.fromEntries(
    COLUMNS.map((column) => [column, (filled[column] ?? []).map((key) => card(column, key, over[key]))]),
  ),
  decisions: [],
  ...extra,
});

const html = async (filled, over, extra, projectId = 'p1') => {
  state = { view: view(filled, over, extra), error: null, missing: false, retry() {} };
  const { Pipeline } = await createTree(stubs).load('pipeline/Pipeline.tsx');
  return renderToStaticMarkup(h(Pipeline, { projectId })).replaceAll('<!-- -->', '');
};
/** The columns of the board: one entry per column, in order, with its heading, its count and its cards. */
const columnsIn = (markup) =>
  [...markup.matchAll(/<section class="pl-col( blank)?" data-column="([a-z]+)"[^>]*>(.*?)<\/section>/gs)].map(
    ([, blank, column, body]) => ({
      column,
      blank: blank !== undefined,
      heading: foldHelp(/<h3>(.*?)<\/h3>/s.exec(body)?.[1] ?? ''),
      count: /<span class="pl-cnt[^"]*">(.*?)<\/span>/s.exec(body)?.[1] ?? null,
      // What the column explains opens from its title: the rule that brings a card in, then what happens to it.
      help: helpsOf(body).find((help) => help.label === /<h3>(.*?)<\/h3>/s.exec(foldHelp(body))?.[1])?.text ?? null,
      cards: [...body.matchAll(/<li class="pl-card/g)].length,
      body,
    }),
  );

test('the board has six columns, each with its rule in the help of its title, whether it holds cards or not', async () => {
  const markup = await html({ answer: ['a', 'b'], running: ['r'], validate: ['c'], done: ['d'] });
  const columns = columnsIn(markup);
  assert.deepEqual(
    columns.map((column) => column.column),
    ['analysis', 'answer', 'task', 'queue', 'running', 'validate'],
    'the finished cards are in « À valider », not in a column of their own',
  );
  assert.deepEqual(
    columns.map((column) => column.heading),
    ['Analyse', 'Attend ta réponse', 'Attend une tâche', 'En file', 'En cours', 'À valider'],
  );
  assert.deepEqual(
    columns.map((column) => column.count),
    ['0', '2', '0', '0', '1/4', '1'],
    'En cours counts the sessions against the places of the machine',
  );
  const rules = [
    'Dès la création de la tâche.',
    'Ce que toi seul peux débloquer maintenant.',
    'Part quand l’amont se termine.',
    'Place, quota ou heure posée.',
    'Sessions · à la main comprises.',
    'Relecture demandée par la tâche.',
  ];
  columns.forEach((column, index) =>
    assert.ok(column.help?.startsWith(rules[index]), `${column.column}: ${column.help}`),
  );
  assert.doesNotMatch(markup, /class="pl-rule"/, 'no rule is written under a title');
  assert.match(
    columns[1].body,
    /<span class="pl-cnt w">2<\/span>/,
    'the count of the answers to give is in the warn tone',
  );
});

test('a card is compact: project dot, id, title of its task, its sub-task, what it waits for', async () => {
  const markup = await html(
    { task: ['a', 'b'], queue: ['c'] },
    {
      a: {
        waits: 'task',
        detail: 'attend 7759·1',
        subtask: { id: 's1', position: 3, total: 7, title: 'Écrire le schéma' },
      },
      b: { waits: 'you', detail: 'attend ta réponse' },
      c: { waits: 'place', rank: 2, detail: 'place Cerebro 2/2' },
    },
  );
  const [, , task, queue] = columnsIn(markup);
  assert.equal(task.cards, 2);
  assert.match(task.body, /<span class="pl-dot" style="--c:#e25c6a"/, 'the dot has the color of the project');
  assert.match(task.body, /<span class="pl-id">c2d8<\/span>/);
  assert.match(
    task.body,
    /class="pl-name pl-trunc"[^>]*>Tâche a<\/button>/,
    'a card keeps the title the task has in the Liste and the Carte',
  );
  assert.match(
    task.body,
    /<div class="pl-r2"><span class="pl-trunc" title="Écrire le schéma">Sous-tâche 3 : Écrire le schéma<\/span><\/div>/,
  );
  assert.equal(task.body.match(/Sous-tâche/g)?.length, 1, 'a card without sub-task has no such line');
  assert.match(task.body, /<span class="pl-why pl-trunc i" title="attend 7759·1">attend 7759·1<\/span>/);
  assert.match(task.body, /<span class="pl-why pl-trunc w"[^>]*>attend ta réponse<\/span>/);
  assert.match(
    queue.body,
    /<span class="pl-why pl-trunc r" title="2e · place Cerebro 2\/2">2e · place Cerebro 2\/2<\/span>/,
  );
  assert.doesNotMatch(task.body, /<button class="btn/, 'the gestures show once a card is picked');
});

test('a card of a project without color has a neutral dot', async () => {
  const markup = await html({ task: ['a'] }, { a: { projectId: 'p2' } });
  assert.match(columnsIn(markup)[2].body, /style="--c:var\(--faint\)"/);
});

test('a running card shows its agent, its model, its progress and how long it runs; a session by hand says so', async () => {
  const markup = await html(
    { running: ['r', 'm'] },
    {
      r: {
        waits: 'session',
        agent: 'claude',
        model: 'Opus 5.5',
        progress: { done: 2, total: 6 },
        at: NOW - 4 * 60_000,
        subtask: { id: 's', position: 3, total: 6, title: 'Tests' },
      },
      m: { byHand: true, title: 'Comparer les farines' },
    },
  );
  const running = columnsIn(markup)[4];
  assert.match(running.body, />Tâche r<\/button>.*>Sous-tâche 3 : Tests<.*<span class="pl-agent claude">/s);
  assert.match(running.body, /<span class="pl-agent claude">claude<\/span><span class="pl-faint">Opus 5\.5<\/span>/);
  assert.match(running.body, /<span class="pl-bar" aria-hidden="true"><i style="width:33%"><\/i><\/span>/);
  assert.match(running.body, /<span class="pl-faint">2\/6<\/span><span class="pl-faint pl-end">4 min<\/span>/);
  assert.match(running.body, /<span class="pl-hand">à la main<\/span>/);
  assert.equal(running.body.match(/<li class="pl-card[^"]*run/g)?.length, 2, 'both are drawn as running cards');
});

test('the cards of « À valider » always have their buttons, and a finished card moves to « Terminées 48 h »', async () => {
  const markup = await html(
    { validate: ['v', 'o'], done: ['d'] },
    {
      v: { runId: 'run1', sessionId: 's1', waits: 'you' },
      o: { optional: true, subtask: { id: 'x', position: 1, total: 1, title: 'Facultative' }, sessionId: 's2' },
      d: { title: 'Panier', label: 'a800', at: NOW - 3_600_000 },
    },
  );
  const validate = columnsIn(markup)[5];
  assert.doesNotMatch(validate.body, /Facultative/, 'the only sub-task of a task has nothing to add to its title');
  assert.equal(validate.cards, 2, 'the finished card is a history line, not a card');
  assert.match(validate.body, />Valider<\/button>/);
  assert.equal(validate.body.match(/>Relire<\/button>/g)?.length, 2);
  assert.match(validate.body, />Classer<\/button>/);
  assert.doesNotMatch(validate.body, />Ouvrir<\/button>/);
  assert.equal(validate.count, '1', 'the optional review is not counted with what waits for the owner');
  assert.match(
    validate.body,
    /<div class="pl-sec">Terminées 48 h<span class="pl-end">1<\/span><\/div><div class="pl-hist"[^>]*><span>\d\d:\d\d<\/span><span class="pl-trunc"><span class="pl-id">a800<\/span> Panier<\/span><\/div>/,
  );
});

test('« À valider » puts what waits for the owner first and the optional reviews in a group with its own count', async () => {
  const review = (id) => ({
    optional: true,
    detail: 'Relecture facultative',
    subtask: { id, position: 1, total: 2, title: `Facultative ${id}` },
    sessionId: 's2',
  });
  const over = {
    o1: review('x1'),
    v: { runId: 'run1', sessionId: 's1', waits: 'you', detail: 'Relecture demandée' },
    o2: review('x2'),
  };
  // The server sends the most recent first: here an optional review is the first card.
  const validate = columnsIn(await html({ validate: ['o1', 'v', 'o2'] }, over))[5];
  const at = (text) => {
    const index = validate.body.indexOf(text);
    assert.notEqual(index, -1, text);
    return index;
  };
  const heading = at('<div class="pl-sec">Relectures facultatives<span class="pl-end">2</span>');
  assert.ok(at('>Tâche v<') < heading, 'the review asked for is above the group');
  assert.ok(heading < at('>Sous-tâche 1 : Facultative x1<'));
  assert.ok(at(': Facultative x1<') < at(': Facultative x2<'), 'the group keeps the order of the server');
  assert.match(validate.body, /<span class="pl-cnt w">1<\/span>/, 'the title counts what waits, in the warn tone');
  assert.match(validate.body, />Relecture demandée</);
  assert.doesNotMatch(validate.body, />Relecture facultative</, 'the heading says it, the cards do not repeat it');

  assert.ok(heading < at('>Tout classer<'), 'the group has the gesture that empties it');

  const onlyOptional = columnsIn(await html({ validate: ['o1'] }, over))[5];
  assert.doesNotMatch(onlyOptional.body, /Tout classer/, 'one card has its own « Classer »');
  assert.match(onlyOptional.body, /<span class="pl-cnt">0<\/span>/, 'nothing waits: no warn tone');
  assert.equal(onlyOptional.blank, false);
  const asked = columnsIn(await html({ validate: ['v'] }, over))[5];
  assert.doesNotMatch(asked.body, /<div class="pl-sec">Relectures facultatives/, 'no optional review, no heading');
  assert.doesNotMatch(asked.body, /Tout classer/);
});

test('a column with nothing to show is a narrow band; a history, a line or the places keep it open', async () => {
  const blanks = async (filled, extra) =>
    columnsIn(await html(filled, {}, extra))
      .filter((column) => column.blank)
      .map((column) => column.column);
  assert.deepEqual(await blanks({}), ['answer', 'task', 'queue', 'validate']);
  assert.deepEqual(await blanks({ task: ['a'], queue: ['b'] }), ['answer', 'validate']);
  const answered = { answeredToday: [{ at: NOW, label: '118f', text: 'Samedi' }] };
  assert.deepEqual(await blanks({ done: ['d'] }, answered), ['task', 'queue']);
  const queue = columnsIn(await html({}))[3];
  assert.equal(queue.heading, 'En file');
  assert.equal(queue.count, '0');
});

test('a column says what it does in the help of its title, and the running one counts the places', async () => {
  const markup = await html(
    {},
    {},
    {
      nextPlace: 'fin de 9a77·3',
      places: {
        machine: { used: 2, max: 4 },
        projects: [
          { projectId: 'p1', name: 'Alpha', used: 2, max: 3 },
          { projectId: 'p2', name: 'Beta', used: 0, max: 2 },
        ],
        quotaPercent: 72.5,
      },
    },
  );
  const columns = columnsIn(markup);
  assert.match(columns[0].body, /<input aria-label="Nouvelle tâche" placeholder="Nouvelle tâche…"/);
  assert.match(columns[0].help, /Chaque tâche créée est analysée aussitôt/);
  assert.match(columns[1].help, /Chaque réponse débloque aussitôt sa sous-tâche/);
  assert.match(columns[3].help, /Glisser une carte pour passer devant\./);
  assert.match(columns[5].help, /La session d’une sous-tâche se ferme à la fin de son travail/);
  for (const column of columns) assert.doesNotMatch(foldHelp(column.body), /class="pl-note">(Chaque|Une heure)/);
  const running = columns[4].body;
  assert.match(running, /<div class="pl-sec">Places occupées<\/div>/);
  assert.match(running, /<span>machine<\/span>.*?<i style="width:50%"><\/i>.*?<span class="[^"]*pl-num">2\/4<\/span>/s);
  assert.match(running, /<span class="pl-proj" style="--c:#e25c6a">Alpha<\/span>.*?<i style="width:67%"><\/i>/s);
  assert.match(running, /Prochaine place : fin de 9a77·3\./);
  assert.match(running, /machine 4 · Alpha 3 · Beta 2 · quota 72,5 %<\/p>/, 'the ceiling of the machine');
  assert.match(
    helpsOf(running).find((help) => help.label === 'Plafonds').text,
    /^Sessions ouvertes à la main comprises/,
  );
});

test('a machine too old to send its quota ceiling shows none', async () => {
  const running = columnsIn(await html({}, {}, { places: { machine: { used: 0, max: 4 }, projects: [] } }))[4].body;
  assert.match(running, /<p class="pl-note">machine 4<\/p>/);
  assert.doesNotMatch(running, /quota/);
});

test('the analyses and the answers of the day are listed under their column, newest first as the server sent them', async () => {
  const today = new Date();
  today.setHours(13, 45, 0, 0);
  const markup = await html(
    {},
    {},
    {
      recentAnalyses: [{ at: today.getTime(), label: '5cf1', text: 'aucun prérequis' }],
      answeredToday: [{ at: today.getTime(), label: '118f', text: 'Samedi matin · Quel jour ?' }],
    },
  );
  const columns = columnsIn(markup);
  assert.match(
    columns[0].body,
    /Dernières analyses<\/div><div class="pl-hist"[^>]*><span>13:45<\/span><span class="pl-trunc"><span class="pl-id">5cf1<\/span> aucun prérequis/,
  );
  assert.match(
    columns[1].body,
    /Répondues aujourd’hui<\/div><div class="pl-hist"[^>]*><span>13:45<\/span>.*?118f.*?Samedi matin/,
  );
  const older = columnsIn(await html({}, {}, {}));
  assert.doesNotMatch(older[0].body, /Dernières analyses/, 'no history, no heading (an older machine sends none)');
});

test('[SPEC-PL-2] the column Analyse says over its cards why the queue of the analyses waits, in words, not in a tooltip', async () => {
  const waiting = { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 };
  const held = columnsIn(
    await html(
      { analysis: ['a1'] },
      { a1: { waits: 'analysis', detail: 'En attente : quota 91 %' } },
      { analysisWaiting: waiting },
    ),
  );
  assert.match(
    held[0].body,
    /<p class="pl-note pl-hold" role="status">Analyses en attente : quota de claude 2 à 91 % \(plafond 90 %\)<\/p>/,
  );
  assert.match(held[0].body, /En attente : quota 91 %/, 'and the card says it too, short: its line is one row');
  for (const extra of [{ analysisWaiting: null }, {}])
    assert.doesNotMatch(columnsIn(await html({ analysis: ['a1'] }, {}, extra))[0].body, /pl-hold/);
  assert.doesNotMatch(held[1].body, /pl-hold/, 'only the column Analyse');
});

test('the strip tells the launch, the sessions, who waits for the owner, and « Suspendre »', async () => {
  const on = await html({ answer: ['a', 'b', 'c', 'd'] }, {}, { blockedSubtasks: 5 });
  assert.match(on, /<b>Lancement automatique<\/b> actif/);
  assert.match(on, /sessions <b>1\/4<\/b><span> · Alpha <b>1\/2<\/b><\/span>/);
  assert.match(
    on,
    /<span class="pl-st w"><b>4<\/b> attendent ta réponse<\/span><span class="pl-st"><b>5<\/b> sous-tâches bloquées/,
    'the blocked sub-tasks inform, they ask nothing of the owner',
  );
  assert.match(on, />Suspendre<\/button><button[^>]*>Nouvelle tâche<\/button>/);
  const onlyAsked = await html({ answer: ['a'] });
  assert.match(onlyAsked, /<b>1<\/b> attend ta réponse<\/span>/);
  assert.doesNotMatch(
    onlyAsked,
    /<b>\d+<\/b> sous-tâches? bloquées?/,
    'nothing is said about sub-tasks when none is blocked',
  );
  const onlyBlocked = await html({}, {}, { blockedSubtasks: 1 });
  assert.match(onlyBlocked, /<span class="pl-st"><b>1<\/b> sous-tâche bloquée<\/span>/);
  assert.doesNotMatch(onlyBlocked, /<b>\d+<\/b> attendent? ta réponse/);
  const quiet = await html({}, {}, {});
  assert.match(quiet, /Rien n’attend ta réponse/);
  const paused = await html({}, {}, { launch: { state: 'suspended', error: null } });
  assert.match(paused, /<span class="pl-st w">.*?<b>Lancement automatique<\/b> suspendu/s);
  assert.match(paused, />Reprendre<\/button>/);
  const broken = await html({}, {}, { launch: { state: 'error', error: 'JSON invalide' } });
  assert.match(broken, /arrêté : réglages illisibles \(JSON invalide\)/);
  assert.match(
    broken,
    /<button[^>]*disabled=""[^>]*>Suspendre<\/button>/,
    'nothing to change while the file is unreadable',
  );
});

test('a project of another machine with no place used is left out of the strip unless it is the scope', async () => {
  const places = { machine: { used: 0, max: 4 }, projects: [{ projectId: 'p2', name: 'Beta', used: 0, max: 2 }] };
  assert.doesNotMatch(await html({}, {}, { places }, 'p1'), /Beta <b>/);
  assert.match(await html({}, {}, { places }, 'p2'), /Beta <b>0\/2<\/b>/);
});

const ask = (id, taskId, over = {}) => ({
  question: {
    id,
    taskId,
    kind: 'question',
    text: `Texte ${id}\n\nLe contexte`,
    options: [],
    status: 'open',
    createdAt: 0,
    ...over,
  },
  taskTitle: `Tâche ${taskId}`,
  projectId: 'p1',
  blockedSubtasks: 1,
  subtaskLabels: ['a1b2·1'],
});
/** The task the panel under the columns shows, or null when there is no panel. */
const panelOf = (markup) => /<div data-task="([^"]*)"/.exec(markup)?.[1] ?? null;

test('« Attend ta réponse » is one list: a card says what its task asks, and the panel below opens the first one', async () => {
  const over = { t1: { questionId: 'q1', waits: 'you' }, t2: { questionId: 'q3', waits: 'you' } };
  const decisions = [ask('q1', 't1', { kind: 'confirm' }), ask('q2', 't1'), ask('q3', 't2')];
  const markup = await html({ answer: ['t1', 't2'] }, over, { decisions });
  const answer = columnsIn(markup)[1];
  assert.equal(answer.cards, 2);
  assert.equal(answer.count, '3', 'the title counts what is asked');
  assert.deepEqual(
    [...answer.body.matchAll(/<span class="pl-why w">([^<]*)<\/span><span class="pl-trunc">([^<]*)<\/span>/g)].map(
      ([, kind, text]) => [kind, text],
    ),
    [
      ['Question', 'Texte q2'],
      ['Confirmer', 'Texte q1'],
      ['Question', 'Texte q3'],
    ],
    'the first line of each question, whether to start after the rest',
  );
  assert.equal(panelOf(markup), 't1');
  assert.equal(markup.split('Texte q3').length - 1, 2, 'once in its line, once in its title: no second list');
  assert.doesNotMatch(answer.body, /<button class="btn|>Ouvrir</, 'the gestures are in the panel');
  assert.equal(panelOf(await html({ running: ['r'] }, {}, {})), null, 'nothing waits: the columns keep the height');
});

test('an action that other steps must make possible is under « Plus tard », out of every count', async () => {
  const early = { ...ask('q1', 't1', { kind: 'action' }), after: [{ label: 'ca76', title: 'Une autre tâche' }] };
  const markup = await html({}, {}, { decisions: [early] });
  const answer = columnsIn(markup)[1];
  assert.equal(answer.blank, false, 'it is read in the column');
  assert.equal(answer.count, '0');
  assert.match(
    answer.body,
    /Plus tard<span class="pl-end">1<\/span>.*<span>t1<\/span><button[^>]*>Texte q1<\/button>/s,
  );
  assert.equal(panelOf(markup), null, 'nothing to do yet: it does not open by itself');
  const due = await html({ answer: ['t1'] }, { t1: { questionId: 'q1' } }, { decisions: [{ ...early, after: [] }] });
  assert.doesNotMatch(due, /Plus tard<span/);
  assert.equal(columnsIn(due)[1].count, '1');
});

test('a task picked for its question gives way to the next one once answered; another stays; « Fermer » closes', async () => {
  const shown = async (picked, filled) => {
    state = { view: view(filled), error: null, missing: false, retry() {} };
    const { react, updates } = fakeReact([picked]);
    const { Pipeline } = await createTree(stubs, react).load('pipeline/Pipeline.tsx');
    const tree = Pipeline({ projectId: 'p1' });
    const [panel] = findAll(tree, (node) => node.props?.taskId !== undefined && node.props.onClose !== undefined);
    const [column] = findAll(tree, (node) => node.props?.column === 'answer');
    return { task: panel?.props.taskId ?? null, panel, column, updates };
  };
  const filled = { answer: ['a', 'b'], queue: ['c'] };
  assert.equal((await shown({ taskId: 'b', asking: true }, filled)).task, 'b');
  assert.equal((await shown({ taskId: 'c', asking: true }, filled)).task, 'a', 'answered, it left for the queue');
  assert.equal((await shown({ taskId: 'c', asking: false }, filled)).task, 'c', 'picked in the queue, it stays');
  assert.equal((await shown(null, filled)).task, null);
  const first = await shown(undefined, filled);
  assert.equal(first.task, 'a');
  first.column.props.onPick('b');
  first.column.props.onPick('c');
  first.panel.props.onClose();
  assert.deepEqual(
    first.updates.map((update) => update.value),
    [{ taskId: 'b', asking: true }, { taskId: 'c', asking: false }, null],
  );
});

/** The board as plain nodes (hooks faked, columns run as functions): what a drag over a column reaches. */
async function columnsOf(filled, over, pickedTask = null) {
  state = { view: view(filled, over), error: null, missing: false, retry() {} };
  const { react } = fakeReact();
  const { Pipeline } = await createTree(stubs, react).load('pipeline/Pipeline.tsx');
  const tree = Pipeline({ projectId: 'p1' });
  const found = findAll(tree, (node) => typeof node.type === 'function' && typeof node.props.column === 'string');
  return Object.fromEntries(found.map((node) => [node.props.column, node.type({ ...node.props, pickedTask })]));
}

test('« Tout classer » sets aside the optional reviews shown, and nothing that waits for a validation', async () => {
  dismissed.length = 0;
  const review = (id) => ({ optional: true, subtask: { id, title: id, status: 'done' }, sessionId: 's' });
  const over = { o1: review('x1'), v: { runId: 'r', subtask: { id: 'asked', title: 'v' } }, o2: review('x2') };
  const { validate } = await columnsOf({ validate: ['o1', 'v', 'o2'] }, over);
  const [button] = findAll(validate, (node) => node.type?.name === 'DelayedActionButton');
  button.props.onAction();
  await settle();
  assert.deepEqual(dismissed, [['x1', 'x2']], 'one call for all of them');
});

/** A drag event carrying `taskId`, counting how many times the page was told to accept it. */
function dragOf(taskId) {
  const seen = { accepted: 0 };
  const event = {
    preventDefault: () => seen.accepted++,
    stopPropagation() {},
    dataTransfer: { getData: () => taskId },
  };
  return { seen, event };
}

test('a card dropped on the column « En file » goes to the end of the queue; no other column takes a drop', async () => {
  moves.length = 0;
  const columns = await columnsOf({ queue: ['first', 'second'] }, { first: { rank: 1 }, second: { rank: 2 } });
  const over = dragOf('first');
  columns.queue.props.onDragOver(over.event);
  assert.equal(over.seen.accepted, 1, 'the column accepts the drag');
  const dropped = dragOf('first');
  columns.queue.props.onDrop(dropped.event);
  await settle();
  assert.equal(dropped.seen.accepted, 1);
  assert.deepEqual(moves, [['first', null]], 'dropped on the column itself, the card goes to the end of the queue');
  for (const [column, element] of Object.entries(columns)) {
    if (column === 'queue') continue;
    assert.equal(element.props.onDrop, undefined, `${column} takes no drop`);
    assert.equal(element.props.onDragOver, undefined, `${column} takes no drag`);
  }
});

test('a card of the queue held by the quota offers the other account without being picked [SPEC-PL-19]', async (t) => {
  t.after(() => {
    quotaProposals = [];
  });
  const account = (id, name, percent) => ({ id, name, percent });
  quotaProposals = [
    {
      kind: 'task',
      taskId: 'a',
      subtaskId: 's1',
      id: 'task:s1:',
      projectId: 'p1',
      cap: 90,
      from: account(null, 'claude', 95),
      to: account('second', 'claude 2', 10),
    },
  ];
  const [, , , queue] = columnsIn(await html({ queue: ['a', 'b'] }, { a: { waits: 'quota' } }));
  assert.equal(queue.body.split('>Lancer sur claude 2</button>').length, 2, 'on its card only');
  assert.match(queue.body, />claude à 95 %, claude 2 à 10 %</, 'the line of the card already names the quota');
});

test('a card dropped on another card of the queue goes in front of it, a card out of the queue is not draggable', async () => {
  moves.length = 0;
  const columns = await columnsOf(
    { queue: ['first', 'second'], task: ['waiting'] },
    { first: { rank: 1 }, second: { rank: 2 } },
  );
  const cards = (column) => findAll(expand(columns[column]), (node) => node.type === 'li');
  const [first, second] = cards('queue');
  assert.equal(first.props.draggable, true);
  assert.equal(second.props.draggable, true);
  assert.equal(cards('task')[0].props.draggable, false, 'only the queue is reordered by hand');
  const dropped = dragOf('second');
  first.props.onDrop(dropped.event);
  await settle();
  assert.equal(dropped.seen.accepted, 1);
  assert.deepEqual(moves, [['second', 'first']]);
});

test('a card shows its gestures once it is picked; « Monter » and « Descendre » only where the card can move', async () => {
  const columns = await columnsOf(
    { queue: ['first', 'second'] },
    { first: { rank: 1, sessionId: 's1' }, second: { rank: 2 } },
    'second',
  );
  const [first, second] = findAll(expand(columns.queue), (node) => node.type === 'li');
  const buttons = (node) => findAll(node, (child) => child.type === 'button').map((button) => textOf(button).trim());
  assert.deepEqual(buttons(first), ['Tâche first', '▼ Descendre'], 'the first card can only go down');
  assert.ok(buttons(second).includes('▲ Monter'), 'the second card can go up');
  assert.ok(buttons(second).includes('Ouvrir'), 'the picked card shows its gestures');
  assert.ok(!buttons(first).includes('Ouvrir'), 'a card that is not picked shows none');
});

test('« Nouvelle tâche… » creates the task in the project of the scope and says when there is no project to put it in', async () => {
  created.length = 0;
  const submit = async (projectId, typed, target = null) => {
    stored = target;
    // The first three cells are the ones of the screen (pick, error, confirmation), then the two of the line of tasks
    // never analyzed (busy, error); the line « Nouvelle tâche… » comes after.
    const { react, updates } = fakeReact([undefined, undefined, undefined, undefined, undefined, typed]);
    const { Pipeline } = await createTree(stubs, react).load('pipeline/Pipeline.tsx');
    state = { view: view({}), error: null, missing: false, retry() {} };
    const board = Pipeline({ projectId });
    const column = findAll(board, (node) => node.props.column === 'analysis')[0];
    const form = findAll(expand(column.type({ ...column.props, pickedTask: null })), (node) => node.type === 'form')[0];
    form.props.onSubmit({ preventDefault() {} });
    await settle();
    return updates;
  };
  const inProject = await submit('p1', 'Relire les mentions légales');
  assert.deepEqual(created, [['p1', 'Relire les mentions légales']]);
  assert.ok(
    inProject.some((update) => update.value === ''),
    'the field is emptied once the task exists',
  );
  created.length = 0;
  const inAll = await submit(null, 'Une idée', 'p2');
  assert.deepEqual(created, [['p2', 'Une idée']], 'in « Tous » the project of « Projet cible » receives it');
  created.length = 0;
  const lost = await submit(null, 'Sans projet', null);
  assert.deepEqual(created, []);
  assert.ok(
    lost.some((update) => typeof update.value === 'string' && /Choisis un projet/.test(update.value)),
    'the reason is shown, nothing is dropped silently',
  );
  assert.equal(inAll.length > 0, true);
});

// [SPEC-PL-2] [SPEC-PL-10] « N tâches ouvertes jamais analysées · Analyser »: under the rule of the column Analyse, only
// while some wait.
const llmTask = (id, over = {}) => ({
  id,
  projectId: 'p1',
  text: `Tâche ${id}`,
  status: 'todo',
  execution: { type: 'llm' },
  triage: null,
  originTaskId: null,
  ...over,
});
const withTasks = async (tasks, projectId) => {
  heldTasks = tasks;
  analyzed.length = 0;
  refusals.clear();
  return html({ analysis: ['a1'] }, {}, {}, projectId);
};
const unseenLine = (markup) => /<div class="pl-unseen">(.*?)<\/div>/s.exec(columnsIn(markup)[0].body)?.[1] ?? null;

/** The tree of the column Analyse with its line expanded; `cells` are the states of the screen and of the line. */
async function analysisColumn(projectId, cells = []) {
  const { react, updates } = fakeReact([undefined, undefined, undefined, ...cells]);
  const { Pipeline } = await createTree(stubs, react).load('pipeline/Pipeline.tsx');
  state = { view: view({}), error: null, missing: false, retry() {} };
  const column = findAll(Pipeline({ projectId }), (node) => node.props.column === 'analysis')[0];
  return { tree: expand(column.type({ ...column.props, pickedTask: null })), updates };
}

test('the line of the tasks never analyzed sits under the header of the column, above the cards, with its count', async () => {
  const markup = await withTasks(
    [llmTask('t1'), llmTask('t2'), llmTask('t3', { status: 'done' }), llmTask('t4', { triage: { verdict: 'human' } })],
    'p1',
  );
  const column = columnsIn(markup)[0].body;
  assert.match(unseenLine(markup), /<span>2 tâches ouvertes jamais analysées<\/span><button[^>]*>Analyser<\/button>/);
  assert.ok(column.indexOf('pl-ph') < column.indexOf('pl-unseen'), 'under the header');
  assert.ok(column.indexOf('pl-unseen') < column.indexOf('pl-cards'), 'above the cards');
  assert.match(unseenLine(await withTasks([llmTask('t1')], 'p1')), /1 tâche ouverte jamais analysée/);
});

test('without a task never analyzed, in the scope, the column has no such line', async () => {
  assert.equal(unseenLine(await withTasks([], 'p1')), null);
  assert.equal(
    unseenLine(
      await withTasks([llmTask('t1', { triage: { verdict: 'autonomous' } }), llmTask('t2', { projectId: 'p2' })], 'p1'),
    ),
    null,
    'a task of another project does not count in the scope of a project',
  );
  assert.equal(unseenLine(await withTasks([llmTask('t1', { execution: { type: 'command' } })], null)), null);
});

test('the button analyzes the project of the scope; the line does not appear in the other columns', async () => {
  heldTasks = [llmTask('t1'), llmTask('t2', { projectId: 'p2' })];
  analyzed.length = 0;
  refusals.clear();
  const { tree } = await analysisColumn('p1');
  const [button] = findAll(tree, (node) => node.type === 'button' && textOf(node) === 'Analyser');
  button.props.onClick();
  await settle();
  assert.deepEqual(analyzed, ['p1']);
  const markup = await withTasks([llmTask('t1')], 'p1');
  assert.equal(columnsIn(markup).filter((column) => column.body.includes('pl-unseen')).length, 1);
});

test('in « Tous », a project with nothing to analyze is not asked', async () => {
  heldTasks = [llmTask('t1', { projectId: 'p2' })];
  analyzed.length = 0;
  refusals.clear();
  const { tree } = await analysisColumn(null);
  findAll(tree, (node) => node.type === 'button' && textOf(node) === 'Analyser')[0].props.onClick();
  await settle();
  assert.deepEqual(analyzed, ['p2']);
});

test('in « Tous », one line counts every project and one button asks for each project that has some', async () => {
  const markup = await withTasks(
    [llmTask('t1'), llmTask('t2', { projectId: 'p2' }), llmTask('t3', { projectId: 'p2' })],
    null,
  );
  assert.match(unseenLine(markup), /<span title="Alpha 1 · Beta 2">3 tâches ouvertes jamais analysées<\/span>/);
  const { tree } = await analysisColumn(null);
  findAll(tree, (node) => node.type === 'button' && textOf(node) === 'Analyser')[0].props.onClick();
  await settle();
  assert.deepEqual(analyzed, ['p1', 'p2']);
});

test('a project that refuses is named under the line, the others are still analyzed; the failure is shown', async () => {
  heldTasks = [llmTask('t1'), llmTask('t2', { projectId: 'p2' })];
  analyzed.length = 0;
  refusals.clear();
  refusals.set('p1', 'Projet en pause');
  const { tree, updates } = await analysisColumn(null);
  findAll(tree, (node) => node.type === 'button' && textOf(node) === 'Analyser')[0].props.onClick();
  await settle();
  assert.deepEqual(analyzed, ['p1', 'p2'], 'the second project is asked even though the first refused');
  assert.ok(updates.some((update) => update.value === 'Alpha : Projet en pause'));
  // In the scope of one project the reason alone is shown, without the name.
  refusals.set('p1', 'Projet en pause');
  heldTasks = [llmTask('t1')];
  const single = await analysisColumn('p1');
  findAll(single.tree, (node) => node.type === 'button' && textOf(node) === 'Analyser')[0].props.onClick();
  await settle();
  assert.ok(single.updates.some((update) => update.value === 'Projet en pause'));
  // The button waits while a request runs.
  const running = await analysisColumn('p1', [true]);
  assert.equal(
    findAll(running.tree, (node) => node.type === 'button' && textOf(node) === 'Analyser')[0].props.disabled,
    true,
  );
  // The message is under the line, as an alert.
  const shown = await analysisColumn('p1', [false, 'Projet en pause']);
  assert.deepEqual(findAll(shown.tree, (node) => node.type === 'p' && node.props.role === 'alert').map(textOf), [
    'Projet en pause',
  ]);
  heldTasks = [];
});
