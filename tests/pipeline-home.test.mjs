import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ownerAnswers } from '../shared/pipeline.ts';
import { createTree, fakeReact, h, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-10] [SPEC-PL-15] The home panel « Pipeline », « Sur une autre machine », and what the screen does with a
// machine that has no Pipeline.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const tasksViews = [];
const loads = [];
const machinesInfo = { local: { name: 'ici', version: null }, remotes: [] };
const views = new Map();
const stubs = {
  'api.ts': {
    ApiError,
    getMachines: async () => machinesInfo,
    apiOnMachine: async () => null,
  },
  'backlog/tasks-view.ts': { setTasksView: (view) => tasksViews.push(view) },
  'pipeline/pipeline-api.ts': {
    loadPipeline: async (projectId) => {
      loads.push(projectId);
      const answer = views.get('local');
      if (answer instanceof Error) throw answer;
      return answer;
    },
    loadPipelineOn: async (machine) => {
      const answer = views.get(machine ?? 'local');
      if (answer instanceof Error) throw answer;
      return answer;
    },
  },
  'store.tsx': { useStore: () => ({ pipelineVersion: 0, connected: true }) },
  'polling.tsx': { usePolling() {}, useNow: () => 1_000_000 },
};

const card = (over = {}) => ({
  key: 'k',
  column: 'queue',
  taskId: 't1',
  projectId: 'p1',
  label: 'c2d8',
  title: 'Une tâche',
  subtask: null,
  waits: 'none',
  detail: '',
  rank: 1,
  sessionId: null,
  runId: null,
  questionId: null,
  optional: false,
  byHand: false,
  at: 0,
  ...over,
});
const view = (over = {}) => ({
  generatedAt: 0,
  launch: { state: 'on', error: null },
  places: { machine: { used: 1, max: 4 }, projects: [{ projectId: 'p1', name: 'Alpha', used: 1, max: 2 }] },
  waitingForYou: 0,
  blockedSubtasks: 0,
  nextPlace: null,
  columns: { analysis: [], answer: [], task: [], queue: [], running: [], validate: [], done: [] },
  decisions: [],
  ...over,
});
const panel = async (props) => {
  const { PipelinePanel } = await createTree(stubs).load('home/PipelinePanel.tsx');
  return renderToStaticMarkup(h(PipelinePanel, props)).replaceAll('<!-- -->', '');
};
const state = (over = {}) => ({ view: null, error: null, missing: false, retry() {}, ...over });
const projects = { p1: { id: 'p1', name: 'Alpha', color: '#e25c6a' } };
const decision = (id, over = {}) => ({
  question: { id, taskId: `t-${id}`, kind: 'question', status: 'open', text: `Question ${id}`, options: [] },
  projectId: 'p1',
  taskTitle: `Tâche ${id}`,
  blockedSubtasks: 0,
  blockedIds: [],
  subtaskLabels: [],
  ...over,
});
/** The panel with what the home gives it: the decisions of the scope, the error of their reading, the projects. */
const home = ({ decisions = [], stopped = [], ...props }) =>
  panel({
    answers: ownerAnswers(stopped, decisions),
    decisionsError: null,
    projectOf: (id) => projects[id],
    ...props,
  });

test('the panel shows a count per column, the places in its header, and leads each count to the Pipeline view of the scope', async () => {
  const columns = {
    ...view().columns,
    queue: [card({ key: 'a', rank: 1 }), card({ key: 'b', rank: 2 })],
    running: [card({ key: 'c', column: 'running', waits: 'session' })],
    answer: [card({ key: 'd', column: 'answer', waits: 'answer' })],
  };
  const html = await home({ projectId: null, state: state({ view: view({ columns }) }) });
  assert.match(
    html,
    /<h2 id="[^"]+">Pipeline<\/h2><span class="home-panel-sub">lancement automatique · 1\/4 sessions<\/span>/,
  );
  assert.match(html, />Ouvrir ›<\/a>/);
  // Six cells, in the order of the columns of the Pipeline view, each a link to it.
  const cells = [
    ...html.matchAll(
      /<li class="(home-pipeline-count[^"]*)"><a href="([^"]+)" title="([^"]+)"><b>([^<]+)<\/b><span>([^<]+)<\/span><\/a><\/li>/g,
    ),
  ].map((m) => m.slice(1));
  assert.deepEqual(cells, [
    ['home-pipeline-count zero', '#/tasks', 'analyse : ouvrir le Pipeline', '0', 'analyse'],
    ['home-pipeline-count warn', '#/tasks', 'ta réponse : ouvrir le Pipeline', '1', 'ta réponse'],
    ['home-pipeline-count zero', '#/tasks', 'une tâche : ouvrir le Pipeline', '0', 'une tâche'],
    ['home-pipeline-count', '#/tasks', 'en file : ouvrir le Pipeline', '2', 'en file'],
    ['home-pipeline-count run', '#/tasks', 'en cours : ouvrir le Pipeline', '1/4', 'en cours'],
    ['home-pipeline-count zero', '#/tasks', 'à valider : ouvrir le Pipeline', '0', 'à valider'],
  ]);
  const project = await home({ projectId: 'p1', state: state({ view: view() }) });
  assert.match(project, /<a href="#\/p\/p1\/tasks"/);
  // Nothing waits for an answer: the cell is dimmed, not marked.
  assert.match(project, /<li class="home-pipeline-count zero"><a href="#\/p\/p1\/tasks" title="ta réponse/);
  assert.doesNotMatch(html, /rien ne part tout seul|Lancement/, 'no note while the launch is on');
  assert.doesNotMatch(html, /home-section warn/, 'nothing to answer, no section');
});

/** The « Attend ta réponse » lines: task id, title, « bloque N », project, then the kind and text of each question. */
const decisionLines = (html) =>
  [...html.matchAll(/<li class="home-decision">(.*?)<\/ul><\/li>/g)].map(([, line]) => ({
    id: line.match(/home-line-id">([^<]*)</)[1],
    title: line.match(/home-line-title" title="[^"]*">([^<]*)</)[1],
    blocks: line.match(/home-line-block"[^>]*>([^<]*)</)?.[1],
    project: line.match(/home-pcx"[^>]*>([^<]*)</)?.[1],
    answers: line.match(/>Répondre<\/button>/g).length,
    questions: [
      ...line.matchAll(
        /<li class="home-question" title="([^"]*)"><span[^>]*>([^<]*)<\/span><span[^>]*>([^<]*)<\/span>/g,
      ),
    ].map((m) => m.slice(1)),
  }));

test('the decisions to take come under their task, the one that blocks most first, with the project in « Tous »', async () => {
  const decisions = [
    decision('q1', { blockedSubtasks: 1, blockedIds: ['a'] }),
    decision('q2', { blockedSubtasks: 3, blockedIds: ['b', 'c', 'd'], projectId: 'inconnu' }),
    decision('q3'),
  ];
  // The sub-tasks blocked in the whole Pipeline are not what waits for the owner: the heading counts the decisions.
  const html = await home({ projectId: null, decisions, state: state({ view: view({ blockedSubtasks: 4 }) }) });
  assert.match(html, /<h3 class="home-section warn">Attend ta réponse · 3<\/h3>/);
  const line = (n, blocks, project) => ({
    id: 't-q'.concat(n),
    title: `Tâche q${n}`,
    blocks,
    project,
    answers: 1,
    questions: [[`Question q${n}`, 'Question', `Question q${n}`]],
  });
  assert.deepEqual(decisionLines(html), [
    line(2, 'bloque 3', undefined),
    line(1, 'bloque 1', 'Alpha'),
    line(3, undefined, 'Alpha'),
  ]);
  assert.match(html, /<span class="home-pcx" style="--c:#e25c6a">Alpha<\/span>/);
  // On the home of a project the lines do not repeat it.
  const own = await home({ projectId: 'p1', decisions: [decision('q1')], state: state({ view: view() }) });
  assert.match(own, /Attend ta réponse · 1</);
  assert.doesNotMatch(own, /home-pcx/);
  // The reading of the decisions can fail while the pipeline is read: both are said.
  const failed = await home({
    projectId: null,
    decisionsError: 'Lecture des questions impossible',
    state: state({ view: view() }),
  });
  assert.match(failed, /<p class="form-error" role="alert">Lecture des questions impossible<\/p>/);
});

test('a task that stopped has its line too, with its reason, and what comes later has none', async () => {
  const html = await home({
    projectId: 'p1',
    stopped: [card({ key: 'x', column: 'answer', title: 'Livrer', detail: 'Session sortie avec le code 3' })],
    decisions: [decision('q9', { after: [{ label: 'ca76', title: '' }] })],
    state: state({ view: view() }),
  });
  assert.match(html, /Attend ta réponse · 1</);
  assert.match(html, /Livrer.*Ouvrir<\/button>.*Bloquée.*Session sortie avec le code 3/s);
  assert.doesNotMatch(html, /Question q9/);
});

test('two questions of a task read apart under one title, and a sub-task both block counts once', async () => {
  const asked = (id, kind, text, over) =>
    decision(id, {
      question: { id, taskId: 'c4ef26d5', kind, status: 'open', text, options: [] },
      taskTitle: 'Raccourcis clavier',
      blockedSubtasks: 1,
      ...over,
    });
  const read = async (first, second) =>
    decisionLines(
      await home({
        projectId: 'p1',
        decisions: [
          asked('q1', 'question', 'Que se passe-t-il ?', first),
          asked('q2', 'confirm', 'Lancer cette tâche ?', second),
        ],
        state: state({ view: view() }),
      }),
    );
  const [task, ...rest] = await read({ blockedIds: ['a'] }, { blockedIds: ['a'] });
  assert.equal(rest.length, 0);
  assert.deepEqual(task, {
    id: 'c4ef',
    title: 'Raccourcis clavier',
    blocks: 'bloque 1',
    project: undefined,
    answers: 1,
    questions: [
      ['Que se passe-t-il ?', 'Question', 'Que se passe-t-il ?'],
      ['Lancer cette tâche ?', 'Confirmer', 'Lancer cette tâche ?'],
    ],
  });
  assert.equal((await read({ blockedIds: ['a'] }, { blockedIds: ['b'] }))[0].blocks, 'bloque 2');
  assert.equal((await read({}, {}))[0].blocks, 'bloque 1', 'an older server gives counts without ids');
});

test('« Répondre » opens the task in the list of the Tâches space, where the question is answered', async () => {
  const { PipelinePanel } = await createTree({
    ...stubs,
    'home/HomePanel.tsx': { HomePanel: ({ children }) => h('div', null, children) },
  }).load('home/PipelinePanel.tsx');
  const tree = PipelinePanel({
    projectId: null,
    state: state({ view: view() }),
    answers: ownerAnswers([], [decision('q1', { projectId: 'p1' })]),
    decisionsError: null,
    projectOf: (id) => projects[id],
  });
  const buttons = [];
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object' && 'props' in node) {
      if (node.type === 'button' && node.props.children === 'Répondre') buttons.push(node);
      visit(node.props.children);
    }
  };
  visit(tree);
  assert.equal(buttons.length, 1);
  tasksViews.length = 0;
  buttons[0].props.onClick();
  assert.deepEqual(tasksViews, ['list']);
  assert.equal(globalThis.window.location.hash, '#/p/p1/tasks/t-q1');
});

test('the departures say what each task waits for, with the project in « Tous » and the rest counted', async () => {
  const queue = [
    card({ key: 'a', rank: 0, waits: 'place', detail: 'sa réponse attend d’être tapée' }),
    card({ key: 'b', rank: 1, label: 'e5f6', title: 'Prête', waits: 'none' }),
    card({ key: 'c', rank: 2, title: 'Attend le quota', waits: 'quota', detail: 'quota à 91 %' }),
    card({ key: 'd', rank: null, title: 'À 18:30', waits: 'window', detail: 'fenêtre à 18:30', projectId: 'inconnu' }),
    card({ key: 'e', rank: 3 }),
    card({ key: 'f', rank: 4, title: 'Sixième' }),
    card({ key: 'g', rank: 5, title: 'Septième' }),
  ];
  const html = await home({
    projectId: null,
    state: state({ view: view({ columns: { ...view().columns, queue } }) }),
  });
  assert.match(html, /<h3 class="home-section run">Prochains départs, sans toi<\/h3>/);
  const lines = [
    ...html.matchAll(
      /<li class="home-line"><a class="home-line-main"[^>]*><span class="home-line-id">([^<]*)<\/span><span class="home-line-title">([^<]*)<\/span><\/a><span class="home-line-why">([^<]*)<\/span>(?:<span class="home-pcx"[^>]*>([^<]*)<\/span>)?<\/li>/g,
    ),
  ].map((m) => m.slice(1));
  assert.deepEqual(lines, [
    ['c2d8', 'Une tâche', 'sa réponse attend d’être tapée', 'Alpha'],
    ['e5f6', 'Prête', '1re · Prête', 'Alpha'],
    ['c2d8', 'Attend le quota', '2e · quota à 91 %', 'Alpha'],
    ['c2d8', 'À 18:30', 'fenêtre à 18:30', undefined],
    ['c2d8', 'Une tâche', '3e · ' + lines[4][2].slice(5), 'Alpha'],
  ]);
  assert.match(html, /et 2 autres en file/);
  const scoped = await home({
    projectId: 'p1',
    state: state({ view: view({ columns: { ...view().columns, queue } }) }),
  });
  assert.doesNotMatch(scoped, /home-pcx/, 'the project is named only in « Tous »');
  const empty = await home({ projectId: null, state: state({ view: view() }) });
  assert.match(empty, /Rien en file : aucune tâche ne partira toute seule/);
  assert.doesNotMatch(empty, /autre en file|autres en file/);
});

test('the panel says when the launch is suspended or stopped, and why the view is missing', async () => {
  const suspended = await home({
    projectId: null,
    state: state({ view: view({ launch: { state: 'suspended', error: null } }) }),
  });
  assert.match(
    suspended,
    /<p class="home-pipeline-launch" role="status">Lancement automatique suspendu : rien ne part tout seul\.<\/p>/,
  );
  assert.match(suspended, /home-panel-sub">lancement suspendu · 1\/4 sessions</);
  const broken = await home({
    projectId: null,
    state: state({ view: view({ launch: { state: 'error', error: 'JSON invalide' } }) }),
  });
  assert.match(broken, /Lancement arrêté : réglages du planificateur illisibles \(JSON invalide\)\./);
  assert.match(broken, /home-panel-sub">lancement arrêté · 1\/4 sessions</);
  assert.match(await home({ projectId: null, state: state() }), /Lecture du Pipeline…/);
  const failed = await home({ projectId: null, state: state({ error: 'Lecture du Pipeline impossible' }) });
  assert.match(failed, /role="alert">Lecture du Pipeline impossible/);
  assert.match(failed, />Réessayer<\/button>/);
  assert.doesNotMatch(failed, /Lecture du Pipeline…/);
  const missing = await home({ projectId: null, state: state({ missing: true }) });
  assert.match(missing, /Cette machine n’a pas encore le pipeline\./);
  assert.doesNotMatch(missing, /Lecture du Pipeline…|role="alert"/);
});

test('a click on a count opens the Pipeline view before the link goes to the Tâches space', async () => {
  const { PipelinePanel } = await createTree({
    ...stubs,
    'home/HomePanel.tsx': { HomePanel: ({ tools, children }) => h('div', null, tools, children) },
  }).load('home/PipelinePanel.tsx');
  const tree = PipelinePanel({
    projectId: null,
    state: state({ view: view({ columns: { ...view().columns, queue: [card()] } }) }),
    answers: ownerAnswers([], []),
    decisionsError: null,
    projectOf: (id) => projects[id],
  });
  const anchors = [];
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object' && 'props' in node) {
      if (typeof node.type === 'function') visit(node.type(node.props));
      else {
        if (node.type === 'a') anchors.push(node);
        visit(node.props.children);
      }
    }
  };
  visit(tree);
  assert.ok(anchors.length >= 8, 'six counts, « Ouvrir » and the departures');
  tasksViews.length = 0;
  for (const anchor of anchors) anchor.props.onClick();
  assert.equal(tasksViews.length, anchors.length);
  assert.ok(tasksViews.every((choice) => choice === 'pipeline'));
});

test('a machine that answers 404 has no Pipeline yet; any other failure stays an error', async () => {
  const run = async (answer) => {
    views.set('local', answer);
    const fake = fakeReact([], { effects: true });
    const { usePipeline } = await createTree(stubs, fake.react).load('pipeline/usePipeline.ts');
    const result = usePipeline(null);
    await settle();
    return { result, last: fake.updates.at(-1)?.value.reading };
  };
  const old = await run(new ApiError(404, 'Not Found'));
  assert.deepEqual(old.last, { view: null, error: null, missing: true });
  const down = await run(new ApiError(502, 'Bad Gateway'));
  assert.equal(down.last.missing, false);
  assert.equal(down.last.error, 'Bad Gateway');
  const ok = await run(view());
  assert.deepEqual([ok.last.missing, ok.last.error, ok.last.view === null], [false, null, false]);
  assert.equal(old.result.missing, false, 'the first read starts with nothing to say');
});

test('the other machines: the displayed one is left out, a machine without Pipeline is omitted, a failure is said', async () => {
  const { readOtherMachines } = await createTree(stubs).load('pipeline/useOtherMachines.ts');
  const busy = view({ columns: { ...view().columns, queue: [card({ key: 'q', title: 'En file chez lui' })] } });
  machinesInfo.remotes = [
    { id: 'pc', name: 'PC', status: null },
    { id: 'vieux', name: 'Vieux', status: null },
    { id: 'coupe', name: 'Coupé', status: null },
  ];
  views.set('local', view());
  views.set('pc', busy);
  views.set('vieux', new ApiError(404, 'Not Found'));
  views.set('coupe', new ApiError(502, 'Machine injoignable'));

  globalThis.window.location.hash = '';
  const fromHere = await readOtherMachines();
  assert.deepEqual(
    fromHere.map((machine) => [machine.id, machine.name, machine.rows.length, machine.error]),
    [
      ['pc', 'PC', 1, null],
      ['coupe', 'Coupé', 0, 'Machine injoignable'],
    ],
  );
  assert.equal(fromHere[0].rows[0].title, 'En file chez lui');

  // On the PC, the other machines are this one and the rest.
  globalThis.window.location.hash = '#/m/pc/tasks';
  const fromPc = await readOtherMachines();
  assert.deepEqual(
    fromPc.map((machine) => [machine.id, machine.name]),
    [
      [null, 'ici'],
      ['coupe', 'Coupé'],
    ],
  );
  globalThis.window.location.hash = '';
  machinesInfo.remotes = [];
  assert.deepEqual(await readOtherMachines(), [], 'a single machine has no other machine');
});

test('« Sur une autre machine » is drawn only when a machine answers or fails, and read-only', async () => {
  const section = async (result) => {
    const { OtherMachines } = await createTree({
      ...stubs,
      'pipeline/useOtherMachines.ts': { useOtherMachines: () => result },
    }).load('pipeline/OtherMachines.tsx');
    return renderToStaticMarkup(h(OtherMachines, {})).replaceAll('<!-- -->', '');
  };
  assert.equal(await section({ machines: null, error: null }), '');
  assert.equal(await section({ machines: [], error: null }), '');
  const rows = [
    { key: 'r', column: 'running', label: 'a1b2·1', title: 'Au travail', project: 'Alpha', wait: 'Attend la session' },
  ];
  const html = await section({
    machines: [
      { id: 'pc', name: 'PC', rows, error: null },
      { id: 'calme', name: 'Calme', rows: [], error: null },
      { id: 'coupe', name: 'Coupé', rows: [], error: 'Machine injoignable' },
    ],
    error: null,
  });
  assert.match(html, /<div class="pl-sec">Sur une autre machine<\/div>/);
  assert.match(
    html,
    /<div class="pl-hist" title="Au travail · en cours · Alpha · Attend la session"><span class="pl-trunc">PC<\/span><span class="pl-trunc"><span class="pl-id">a1b2·1<\/span> Au travail · en cours · Alpha · Attend la session<\/span><\/div>/,
  );
  assert.match(html, /<span class="pl-trunc">Calme<\/span><span class="pl-faint">rien en cours ni en file<\/span>/);
  assert.match(html, /<p class="form-error" role="alert">Coupé : Machine injoignable<\/p>/);
  assert.doesNotMatch(html, /<button/, 'read-only');
  const failed = await section({ machines: null, error: 'Lecture des autres machines impossible' });
  assert.match(failed, /role="alert">Lecture des autres machines impossible/);
});
