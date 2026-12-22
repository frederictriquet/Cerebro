import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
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
  'polling.tsx': { usePolling() {} },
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

test('the panel shows a count per column and the decisions, each leading to the Pipeline view of the scope', async () => {
  const columns = {
    ...view().columns,
    queue: [card({ key: 'a', rank: 1 }), card({ key: 'b', rank: 2 })],
    running: [card({ key: 'c', column: 'running', waits: 'session' })],
  };
  const decisions = [{ question: { id: 'q' } }];
  const html = await panel({ projectId: null, state: state({ view: view({ columns, decisions }) }) });
  assert.match(html, /<h2 id="[^"]+">Pipeline<\/h2>/);
  assert.match(html, /<a href="#\/tasks"[^>]*><b>2<\/b><span>En file<\/span><\/a>/);
  assert.match(html, /<a href="#\/tasks"[^>]*><b>1<\/b><span>En cours<\/span><\/a>/);
  assert.match(html, /<b>1<\/b><span>À trancher<\/span>/);
  for (const label of ['Analyse', 'Attend ta réponse', 'Attend une tâche', 'À valider', 'Terminées 48 h'])
    assert.match(html, new RegExp(`<b>0</b><span>${label}</span>`), label);
  assert.equal([...html.matchAll(/home-pipeline-count zero/g)].length, 5);
  assert.match(html, /home-pipeline-count decide/);
  const project = await panel({ projectId: 'p1', state: state({ view: view() }) });
  assert.match(project, /<a href="#\/p\/p1\/tasks"/);
  assert.doesNotMatch(project, /home-pipeline-count decide/);
  assert.doesNotMatch(html, /rien ne part tout seul|Lancement/, 'no note while the launch is on');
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
  const html = await panel({
    projectId: null,
    state: state({ view: view({ columns: { ...view().columns, queue } }) }),
  });
  assert.match(html, /<h3 class="home-pipeline-title">Prochains départs, sans toi<\/h3>/);
  assert.equal([...html.matchAll(/class="home-mini"/g)].length, 5);
  assert.match(html, /c2d8 · Une tâche<\/span><span class="meta">Alpha · sa réponse attend d’être tapée/);
  assert.match(html, /e5f6 · Prête<\/span><span class="meta">Alpha · Prête/);
  assert.match(html, /<span class="pill status running" title="Prête">n° 1<\/span>/);
  assert.match(html, /<span class="pill status idle" title="Attend le quota">n° 2<\/span>/);
  // The answer waiting to be typed (rank 0) and a card without a rank (a time not reached) say what they wait for in
  // the pill; a project the machine does not name stays unnamed.
  assert.match(html, /<span class="pill status idle" title="Attend une place">Attend une place<\/span>/);
  assert.match(html, /<span class="meta">fenêtre à 18:30<\/span>/);
  assert.match(html, /et 2 autres en file/);
  const scoped = await panel({
    projectId: 'p1',
    state: state({ view: view({ columns: { ...view().columns, queue } }) }),
  });
  assert.doesNotMatch(scoped, /Alpha ·/, 'the project is named only in « Tous »');
  const empty = await panel({ projectId: null, state: state({ view: view() }) });
  assert.match(empty, /Rien en file : aucune tâche ne partira toute seule/);
  assert.doesNotMatch(empty, /autre en file|autres en file/);
});

test('the panel says when the launch is suspended or stopped, and why the view is missing', async () => {
  const suspended = await panel({
    projectId: null,
    state: state({ view: view({ launch: { state: 'suspended', error: null } }) }),
  });
  assert.match(
    suspended,
    /<p class="home-pipeline-launch" role="status">Lancement automatique suspendu : rien ne part tout seul\.<\/p>/,
  );
  const broken = await panel({
    projectId: null,
    state: state({ view: view({ launch: { state: 'error', error: 'JSON invalide' } }) }),
  });
  assert.match(broken, /Lancement arrêté : réglages du planificateur illisibles \(JSON invalide\)\./);
  assert.match(await panel({ projectId: null, state: state() }), /Lecture du Pipeline…/);
  const failed = await panel({ projectId: null, state: state({ error: 'Lecture du Pipeline impossible' }) });
  assert.match(failed, /role="alert">Lecture du Pipeline impossible/);
  assert.match(failed, />Réessayer<\/button>/);
  assert.doesNotMatch(failed, /Lecture du Pipeline…/);
  const missing = await panel({ projectId: null, state: state({ missing: true }) });
  assert.match(missing, /Cette machine n’a pas encore le pipeline\./);
  assert.doesNotMatch(missing, /Lecture du Pipeline…|role="alert"/);
});

test('a click on a count opens the Pipeline view before the link goes to the Tâches space', async () => {
  const { PipelinePanel } = await createTree({
    ...stubs,
    'home/HomePanel.tsx': { HomePanel: ({ children }) => h('div', null, children) },
  }).load('home/PipelinePanel.tsx');
  const tree = PipelinePanel({
    projectId: null,
    state: state({ view: view({ columns: { ...view().columns, queue: [card()] } }) }),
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
  assert.ok(anchors.length >= 9, 'seven columns, the decisions and the departures');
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
    return { result, last: fake.updates.at(-1)?.value };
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
