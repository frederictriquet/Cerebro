import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree } from './fixtures/component-harness.mjs';

// [SPEC-DP-4] The model of the Carte: levels, cycles, critical path, bottlenecks and lanes, on pure data. Three graphs
// are checked by hand: two projects with epics, a prerequisite and a delegation across them; the same machine under
// the other views of the map; and a graph with cycles, which must end and put them after the others.

const { analyse, graphAlerts, pickOnMap, shownPick, taskGraph } = await createTree({}).load('backlog/graph.ts');

const project = (id, name) => ({ id, name });
const epic = (id, projectId, title, dueDate = null) => ({ id, projectId, title, dueDate });
const task = (id, projectId, over = {}) => ({
  id,
  projectId,
  text: `Task ${id}`,
  status: 'todo',
  epicId: null,
  dependsOn: [],
  originTaskId: null,
  ...over,
});
const done = { status: 'done' };

// Atelier ('a') holds two epics and loose tasks, Labo ('l') one epic: x1 is a prerequisite of t4, y1 is the copy of u1.
const projects = [project('a', 'Atelier'), project('l', 'Labo')];
const epics = [epic('e1', 'a', 'Commandes'), epic('e2', 'a', 'Livraison'), epic('e3', 'l', 'Étalonnage')];
const machine = [
  task('t1', 'a', { epicId: 'e1', ...done }),
  task('t2', 'a', { epicId: 'e1', dependsOn: ['t1'] }),
  task('t3', 'a', { epicId: 'e1', dependsOn: ['t2'] }),
  task('t4', 'a', { epicId: 'e1', dependsOn: ['t3', 'x1'] }),
  task('t5', 'a', { epicId: 'e1', dependsOn: ['t4'] }),
  task('u1', 'a', { epicId: 'e2', status: 'started' }),
  task('u2', 'a', { epicId: 'e2', dependsOn: ['u1', 't2'] }),
  task('l1', 'a', { dependsOn: ['u2'] }),
  task('n1', 'a'),
  task('n2', 'a', done),
  task('x1', 'l', { epicId: 'e3' }),
  task('x2', 'l', { epicId: 'e3', dependsOn: ['x1'] }),
  task('y1', 'l', { originTaskId: 'u1' }),
];
const data = (tasks = machine, over = {}) => ({ tasks, epics, projects, analysis: analyse(tasks), ...over });
const OPEN = { hideDone: true, showOthers: true };
const ids = (nodes) => nodes.map((node) => node.task.id);
const laneIds = (graph) => Object.fromEntries(graph.lanes.map((lane) => [lane.key, ids(lane.nodes)]));
const levels = (analysis, list) => Object.fromEntries(list.map((id) => [id, analysis.level.get(id)]));

test('a level is 0 without an open dependency, else 1 + the highest level of the open ones; a finished task holds nothing back', () => {
  const { level } = analyse(machine);
  assert.deepEqual(
    levels({ level }, ['t1', 't2', 't3', 't4', 't5', 'u1', 'u2', 'l1', 'n1', 'n2', 'x1', 'x2', 'y1']),
    { t1: 0, t2: 0, t3: 1, t4: 2, t5: 3, u1: 0, u2: 1, l1: 2, n1: 0, n2: 0, x1: 0, x2: 1, y1: 0 },
    't2 waits for t1, which is finished: level 0; t4 waits for t3 (1) and for x1 of another project (0)',
  );
});

test('what an open task holds back counts the open tasks that wait for it, through any chain and across projects', () => {
  const { unlocks, directUnlocks } = analyse(machine);
  assert.deepEqual(
    Object.fromEntries(['t2', 't3', 't4', 't5', 'u1', 'u2', 'x1', 'n1'].map((id) => [id, unlocks.get(id)])),
    { t2: 5, t3: 2, t4: 1, t5: 0, u1: 2, u2: 1, x1: 3, n1: 0 },
  );
  assert.deepEqual(Object.fromEntries(['t2', 't3', 'x1', 'u1'].map((id) => [id, directUnlocks.get(id)])), {
    t2: 2,
    t3: 1,
    x1: 2,
    u1: 1,
  });
  assert.equal(unlocks.has('t1'), false, 'a finished task holds nothing back');
  assert.equal(unlocks.has('y1') && unlocks.get('y1'), 0, 'a delegation is not a dependency');
  // A finished task that names an open one is not waiting for it: it is not counted among what it holds back.
  const odd = analyse([
    task('o1', 'a'),
    task('o2', 'a', { dependsOn: ['o1'], ...done }),
    task('o3', 'a', { dependsOn: ['o1'] }),
  ]);
  assert.deepEqual([odd.unlocks.get('o1'), odd.directUnlocks.get('o1')], [1, 1]);
});

test('the map of a project: a lane per epic, the tasks with a link, the other projects, and the strip of the rest', () => {
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  assert.deepEqual(
    graph.lanes.map((lane) => [lane.key, lane.kind, lane.title, lane.projectName, lane.done, lane.total]),
    [
      ['e1', 'epic', 'Commandes', null, 1, 5],
      ['e2', 'epic', 'Livraison', null, 0, 2],
      ['loose:a', 'loose', 'Sans epic', null, 0, 0],
      ['others', 'others', 'Autres projets', null, 0, 0],
    ],
    'the progress of an epic counts its finished tasks although the map hides them',
  );
  assert.deepEqual(laneIds(graph), {
    e1: ['t2', 't3', 't4', 't5'],
    e2: ['u1', 'u2'],
    'loose:a': ['l1'],
    others: ['x1', 'y1'],
  });
  assert.deepEqual(ids(graph.unlinked), ['n1'], 'n2 has no link either, but it is finished and hidden');
  assert.deepEqual(
    graph.columns,
    [0, 1, 2, 3].map((level) => ({ level, afterCycle: false })),
  );
  assert.deepEqual([graph.done, graph.others], [2, 2]);
  assert.deepEqual(graph.cycles, []);
});

test('the critical path is the longest chain of open tasks, whatever the buttons of the map show', () => {
  for (const view of [OPEN, { projectId: 'a', hideDone: false, showOthers: false }, { projectId: null, ...OPEN }]) {
    const graph = taskGraph(data(), { projectId: 'a', ...view });
    assert.deepEqual(graph.criticalPath, ['t2', 't3', 't4', 't5'], JSON.stringify(view));
  }
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  assert.deepEqual(ids([...graph.nodes.values()].filter((node) => node.critical)), ['t2', 't3', 't4', 't5']);
  assert.deepEqual(
    graph.links.filter((link) => link.critical).map((link) => link.id),
    ['dependency:t2>t3', 'dependency:t3>t4', 'dependency:t4>t5'],
  );
  // Chains of one task are not a path; a tie goes to the chain that ends first.
  const flat = [task('a1', 'a'), task('a2', 'a')];
  assert.deepEqual(taskGraph(data(flat), { projectId: 'a', ...OPEN }).criticalPath, []);
  const twins = [
    task('b1', 'a'),
    task('b2', 'a', { dependsOn: ['b1'] }),
    task('b3', 'a'),
    task('b4', 'a', { dependsOn: ['b3'] }),
  ];
  assert.deepEqual(taskGraph(data(twins), { projectId: 'a', ...OPEN }).criticalPath, ['b1', 'b2']);
  // Two prerequisites of the same length: the one the task lists first is on the path.
  const fork = [task('f1', 'a'), task('f2', 'a'), task('f3', 'a', { dependsOn: ['f1', 'f2'] })];
  assert.deepEqual(taskGraph(data(fork), { projectId: 'a', ...OPEN }).criticalPath, ['f1', 'f3']);
});

test('the bottlenecks are the open cards that hold back the most tasks, then the most directly, then the earliest level', () => {
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  assert.deepEqual(
    graph.bottlenecks.map((node) => [node.task.id, node.unlocks]),
    [
      ['t2', 5],
      ['x1', 3],
      ['u1', 2],
      ['t3', 2],
      ['u2', 1],
      ['t4', 1],
    ],
    'u1 and t3 hold back two tasks each, one directly: u1 is on the lower level',
  );
});

test('two bottlenecks that hold back as many tasks are ranked by the tasks that name them directly', () => {
  const tasks = [
    task('r1', 'a'),
    task('r2', 'a', { dependsOn: ['r1'] }),
    task('r3', 'a', { dependsOn: ['r1'] }),
    task('s1', 'a'),
    task('s2', 'a', { dependsOn: ['s1'] }),
    task('s3', 'a', { dependsOn: ['s2'] }),
  ];
  const graph = taskGraph(data(tasks), { projectId: 'a', ...OPEN });
  assert.deepEqual(
    graph.bottlenecks.map((node) => [node.task.id, node.unlocks, node.directUnlocks]),
    [
      ['r1', 2, 2],
      ['s1', 2, 1],
      ['s2', 1, 1],
    ],
  );
});

test('the links join the cards the map shows: blocking while the prerequisite is open, another project, delegation', () => {
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  assert.deepEqual(
    graph.links.map((link) => [link.id, link.state, link.otherProject]),
    [
      ['dependency:t2>t3', 'blocking', false],
      ['dependency:t3>t4', 'blocking', false],
      ['dependency:x1>t4', 'blocking', true],
      ['dependency:t4>t5', 'blocking', false],
      ['dependency:u1>u2', 'blocking', false],
      ['dependency:t2>u2', 'blocking', false],
      ['dependency:u2>l1', 'blocking', false],
      ['delegation:u1>y1', 'blocking', true],
    ],
    't1 is finished and hidden: its link to t2 is not drawn',
  );
  const shownDone = taskGraph(data(), { projectId: 'a', hideDone: false, showOthers: true });
  const link = shownDone.links.find((candidate) => candidate.id === 'dependency:t1>t2');
  assert.equal(link?.state, 'satisfied', 'a finished prerequisite: the link is satisfied');
  assert.deepEqual(laneIds(shownDone).e1, ['t1', 't2', 't3', 't4', 't5']);
  assert.deepEqual(ids(shownDone.unlinked), ['n1', 'n2']);
});

test('« Autres projets » off drops its lane and the links to it, not the critical path or the counts', () => {
  const graph = taskGraph(data(), { projectId: 'a', hideDone: true, showOthers: false });
  assert.deepEqual(Object.keys(laneIds(graph)), ['e1', 'e2', 'loose:a']);
  assert.equal(
    graph.links.some((link) => link.from === 'x1' || link.to === 'y1'),
    false,
  );
  assert.equal(graph.links.length, 6);
  assert.equal(graph.others, 2, 'the button still says how many there are');
  assert.deepEqual(graph.criticalPath, ['t2', 't3', 't4', 't5']);
});

test('in « Tous » the lanes carry the project name, there is no « Autres projets », and the links cross the lanes', () => {
  const graph = taskGraph(data(), { projectId: null, ...OPEN });
  assert.deepEqual(
    graph.lanes.map((lane) => [lane.key, lane.projectName, lane.title]),
    [
      ['e1', 'Atelier', 'Commandes'],
      ['e2', 'Atelier', 'Livraison'],
      ['loose:a', 'Atelier', 'Sans epic'],
      ['e3', 'Labo', 'Étalonnage'],
      ['loose:l', 'Labo', 'Sans epic'],
    ],
  );
  assert.deepEqual(laneIds(graph).e3, ['x1', 'x2']);
  assert.deepEqual(laneIds(graph)['loose:l'], ['y1'], 'y1 has a link: its delegation');
  assert.equal(graph.others, 0);
  assert.ok(graph.links.some((link) => link.id === 'dependency:x1>t4' && link.otherProject));
  assert.equal(
    [...graph.nodes.values()].some((node) => node.external),
    false,
  );
  assert.deepEqual(ids(graph.unlinked), ['n1']);
});

test('epics are laid out by due date like the list, and an epic with nothing to show has no lane', () => {
  const dated = [
    epic('f1', 'a', 'Later', '2027-03-01'),
    epic('f2', 'a', 'Sooner', '2027-01-01'),
    epic('f3', 'a', 'Empty'),
  ];
  const tasks = [
    task('p1', 'a', { epicId: 'f1' }),
    task('p2', 'a', { epicId: 'f2' }),
    task('p3', 'a', { epicId: 'f3', ...done }),
    task('p4', 'a', { epicId: 'gone' }),
  ];
  const graph = taskGraph({ tasks, epics: dated, projects, analysis: analyse(tasks) }, { projectId: 'a', ...OPEN });
  assert.deepEqual(
    graph.lanes.map((lane) => lane.key),
    ['f2', 'f1'],
    'sooner first; f3 has only a finished task',
  );
  assert.deepEqual(ids(graph.unlinked), ['p4'], 'a task whose epic is gone is a task without epic');
});

test('a cycle and what waits for it come after the others, are reported, and never stop the calculation', () => {
  const tasks = [
    task('c1', 'a', { dependsOn: ['c2'] }),
    task('c2', 'a', { dependsOn: ['c1'] }),
    task('c3', 'a', { dependsOn: ['c2'] }),
    task('c4', 'a', { dependsOn: ['c5'] }),
    task('c5', 'a'),
    task('c6', 'a', { dependsOn: ['c4'] }),
    task('c7', 'a', { dependsOn: ['c7'] }),
    task('d1', 'a', { dependsOn: ['d2'] }),
    task('d2', 'a', { dependsOn: ['d1'], ...done }),
  ];
  const analysis = analyse(tasks);
  assert.deepEqual(
    levels(analysis, ['c5', 'c4', 'c6', 'c1', 'c2', 'c7', 'c3', 'd1', 'd2']),
    { c5: 0, c4: 1, c6: 2, c1: 3, c2: 3, c7: 3, c3: 4, d1: 0, d2: 1 },
    'the cycles come after level 2; c3 waits for a cycle, one level further; d1 and d2 are no cycle: d2 is finished',
  );
  assert.deepEqual([...analysis.cyclic], ['c1', 'c2', 'c7']);
  assert.deepEqual([...analysis.afterCycle], ['c3']);
  assert.deepEqual(analysis.cycles, [['c1', 'c2'], ['c7']]);
  assert.deepEqual(
    [analysis.unlocks.get('c1'), analysis.unlocks.get('c2')],
    [2, 2],
    'each holds back the other and c3',
  );

  const graph = taskGraph({ tasks, epics: [], projects, analysis }, { projectId: 'a', ...OPEN });
  assert.deepEqual(graph.criticalPath, ['c5', 'c4', 'c6'], 'tasks of a cycle have no order: they are not on the path');
  assert.deepEqual(
    graph.columns.map((column) => [column.level, column.afterCycle]),
    [
      [0, false],
      [1, false],
      [2, false],
      [3, true],
      [4, true],
    ],
  );
  assert.deepEqual(graph.cycles, [['c1', 'c2'], ['c7']]);
  const alerts = graphAlerts(graph, new Map());
  assert.deepEqual(alerts, [
    { kind: 'cycle', taskIds: ['c1', 'c2'] },
    { kind: 'cycle', taskIds: ['c7'] },
  ]);
});

test('a cycle and the tasks that wait for it never make the critical path, whatever their length', () => {
  const tasks = [
    task('k1', 'a', { dependsOn: ['k3'] }),
    task('k2', 'a', { dependsOn: ['k1'] }),
    task('k3', 'a', { dependsOn: ['k2'] }),
    task('k4', 'a', { dependsOn: ['k3'] }),
    task('k5', 'a', { dependsOn: ['k4'] }),
    task('k6', 'a', { dependsOn: ['k5'] }),
    task('m1', 'a'),
    task('m2', 'a', { dependsOn: ['m1'] }),
  ];
  const graph = taskGraph(data(tasks), { projectId: 'a', ...OPEN });
  assert.deepEqual(graph.criticalPath, ['m1', 'm2']);
  assert.deepEqual(graph.cycles, [['k1', 'k2', 'k3']]);
});

test('a cycle is reported on the map that shows one of its tasks, and on no other', () => {
  const tasks = [
    task('c1', 'a', { dependsOn: ['c2'] }),
    task('c2', 'a', { dependsOn: ['c1'] }),
    task('c3', 'l', { dependsOn: ['c4'] }),
    task('c4', 'l', { dependsOn: ['c3'] }),
  ];
  const cycles = (projectId) => taskGraph(data(tasks), { projectId, ...OPEN }).cycles;
  assert.deepEqual(cycles('a'), [['c1', 'c2']]);
  assert.deepEqual(cycles('l'), [['c3', 'c4']]);
  assert.deepEqual(cycles(null), [
    ['c1', 'c2'],
    ['c3', 'c4'],
  ]);
  assert.deepEqual(cycles('zz'), []);
});

test('a task without epic is on the map when it takes part in a link, either way, and in the strip when it has none', () => {
  const tasks = [
    task('q1', 'a', { epicId: 'e1' }),
    task('w1', 'a'),
    task('q2', 'a', { epicId: 'e1', dependsOn: ['w1'] }),
    task('w2', 'a', { dependsOn: ['q1'] }),
    task('w3', 'a'),
    task('w4', 'a', { originTaskId: 'w3' }),
    task('w5', 'a'),
  ];
  const graph = taskGraph(data(tasks), { projectId: 'a', ...OPEN });
  assert.deepEqual(
    laneIds(graph)['loose:a'],
    ['w1', 'w2', 'w3', 'w4'].sort(),
    'a prerequisite, a dependent, an origin, a copy',
  );
  assert.deepEqual(ids(graph.unlinked), ['w5']);
});

test('the map of the other project: what its tasks wait for or delegate to, not what waits for them', () => {
  const graph = taskGraph(data(), { projectId: 'l', ...OPEN });
  assert.deepEqual(laneIds(graph), { e3: ['x1', 'x2'], 'loose:l': ['y1'], others: ['u1'] });
  assert.deepEqual(
    graph.links.map((link) => link.id),
    ['dependency:x1>x2', 'delegation:u1>y1'],
    't4 waits for x1 but is not a prerequisite or a delegation of the map: it is not drawn',
  );
  assert.equal(graph.others, 1);
});

test('a chain of thousands of tasks ends, with the right level, without exhausting the stack', () => {
  const length = 3000;
  const tasks = Array.from({ length }, (_, at) => task(`k${at}`, 'a', { dependsOn: at === 0 ? [] : [`k${at - 1}`] }));
  const analysis = analyse(tasks);
  assert.equal(analysis.level.get(`k${length - 1}`), length - 1);
  assert.equal(analysis.unlocks.get('k0'), length - 1);
  const graph = taskGraph({ tasks, epics: [], projects, analysis }, { projectId: 'a', ...OPEN });
  assert.equal(graph.criticalPath.length, length);
});

test('a dependency on a task that is gone is ignored, and an empty machine is an empty map', () => {
  const tasks = [task('g1', 'a', { dependsOn: ['missing'] })];
  const analysis = analyse(tasks);
  assert.equal(analysis.level.get('g1'), 0);
  assert.deepEqual(analysis.cycles, []);
  const graph = taskGraph({ tasks, epics: [], projects, analysis }, { projectId: 'a', ...OPEN });
  assert.deepEqual(ids(graph.unlinked), ['g1'], 'nothing to link it to');
  const empty = taskGraph({ tasks: [], epics: [], projects, analysis: analyse([]) }, { projectId: 'a', ...OPEN });
  assert.deepEqual([empty.lanes, empty.unlinked, empty.columns, empty.links, empty.criticalPath], [[], [], [], [], []]);
  assert.equal(pickOnMap(empty, null), null);
});

test('« Alertes du graphe » also lists an epic step waiting for validation that holds back tasks of the map', () => {
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  const run = (status, currentTaskId) => ({ status, currentTaskId });
  const runs = new Map([
    ['e1', run('waiting-validation', 't2')],
    ['e2', run('running', 'u1')],
    ['e3', run('waiting-validation', 'x2')],
    ['e4', null],
    ['e5', run('waiting-validation', 'gone')],
    ['e6', run('waiting-validation', null)],
    ['e7', run('waiting-validation', 't5')],
  ]);
  assert.deepEqual(
    graphAlerts(graph, runs),
    [{ kind: 'validation', taskId: 't2', epicId: 'e1', holds: 5 }],
    'e7 waits on t5, which holds nothing back; e3 on a task that is not on the map; e2 is not waiting',
  );
});

test('the pick stays on a card or a lane of the map, else goes to the first card of the critical path that the map shows', () => {
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  const onTask = (id, projectId = 'a') => ({ projectId, selection: { kind: 'task', id } });
  const onEpic = (id, projectId = 'a') => ({ projectId, selection: { kind: 'epic', id } });
  const pick = (value) => pickOnMap(graph, value);
  assert.deepEqual(pick(onTask('u2')), onTask('u2'));
  assert.deepEqual(pick(onEpic('e2')), onEpic('e2'));
  assert.deepEqual(pick(onTask('x1', 'l')), onTask('x1', 'l'), 'a card of another project, in « Autres projets »');
  assert.deepEqual(pick(null), onTask('t2'));
  assert.deepEqual(pick(onTask('t1')), onTask('t2'), 't1 is finished and hidden');
  assert.deepEqual(pick(onEpic('e3', 'l')), onTask('t2'), 'an epic of another project has no lane here');
  const flat = taskGraph(data([task('a1', 'a', { epicId: 'e1' })]), { projectId: 'a', ...OPEN });
  assert.deepEqual(pickOnMap(flat, null), onTask('a1'), 'no path: the first card of the first lane');
  const later = [
    task('a1', 'a', { epicId: 'e1' }),
    task('b1', 'a', { epicId: 'e2' }),
    task('b2', 'a', { epicId: 'e2', dependsOn: ['b1'] }),
  ];
  assert.deepEqual(
    pickOnMap(taskGraph(data(later), { projectId: 'a', ...OPEN }), null),
    onTask('b1'),
    'the path wins over the first lane',
  );
  const strip = taskGraph(data([task('a1', 'a')]), { projectId: 'a', ...OPEN });
  assert.deepEqual(pickOnMap(strip, null), onTask('a1'), 'only the strip: its first card');
});

test('the card picked by default is on the map, even when the critical path starts with a card that « Autres projets » hides', () => {
  // The longest chain starts with x3 of the other project, the prerequisite of a1 (x1 and x2 are not tied to this map);
  // the chain of this project alone, b1 then b2, is shorter.
  const tasks = [
    task('x1', 'l'),
    task('x2', 'l', { dependsOn: ['x1'] }),
    task('x3', 'l', { dependsOn: ['x2'] }),
    task('a1', 'a', { epicId: 'e1', dependsOn: ['x3'] }),
    task('a2', 'a', { epicId: 'e1', dependsOn: ['a1'] }),
    task('b1', 'a', { epicId: 'e2' }),
    task('b2', 'a', { epicId: 'e2', dependsOn: ['b1'] }),
  ];
  const pickWith = (showOthers) => {
    const graph = taskGraph(data(tasks), { projectId: 'a', hideDone: true, showOthers });
    return [graph.criticalPath, pickOnMap(graph, null)];
  };
  const [path, withOthers] = pickWith(true);
  assert.deepEqual(path, ['x3', 'a1', 'a2']);
  assert.deepEqual(
    withOthers,
    { projectId: 'l', selection: { kind: 'task', id: 'x3' } },
    'its own project travels with it',
  );
  const [sameWithout, without] = pickWith(false);
  assert.deepEqual(sameWithout, path, 'the path does not depend on the buttons of the map');
  assert.deepEqual(
    without,
    { projectId: 'a', selection: { kind: 'task', id: 'a1' } },
    'the first card of the path that is shown',
  );
});

test('a lane tells its project, a card whether it waits for an open dependency, « Autres projets » none', () => {
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  assert.deepEqual(
    graph.lanes.map((lane) => [lane.key, lane.projectId]),
    [
      ['e1', 'a'],
      ['e2', 'a'],
      ['loose:a', 'a'],
      ['others', null],
    ],
  );
  const blocked = Object.fromEntries([...graph.nodes].map(([id, node]) => [id, node.blocked]));
  assert.deepEqual(blocked, {
    t2: false, // t1 is finished
    t3: true,
    t4: true,
    t5: true,
    u1: false,
    u2: true,
    l1: true,
    x1: false,
    y1: false,
    n1: false,
  });
});

test('a pick is shown while the map has its card or its lane, with no default taken in its place', () => {
  const graph = taskGraph(data(), { projectId: 'a', ...OPEN });
  const on = (kind, id, projectId = 'a') => ({ projectId, selection: { kind, id } });
  assert.deepEqual(shownPick(graph, on('task', 'u2')), on('task', 'u2'));
  assert.deepEqual(shownPick(graph, on('epic', 'e1')), on('epic', 'e1'));
  assert.equal(shownPick(graph, null), null);
  assert.equal(shownPick(graph, on('task', 't1')), null, 't1 is finished and hidden');
  assert.equal(shownPick(graph, on('task', 'zz')), null);
  assert.equal(shownPick(graph, on('epic', 'e3', 'l')), null, 'an epic of another project has no lane here');
  assert.equal(shownPick(graph, on('epic', 'zz')), null);
  assert.deepEqual(pickOnMap(graph, on('task', 't1')), on('task', 't2'), 'pickOnMap takes the default in its place');
});

test('a lane of an epic says its due date and the finished tasks of the epic that the map hides', () => {
  const dated = [epic('f1', 'a', 'Commandes', '2027-01-15'), epic('f2', 'a', 'Livraison')];
  const tasks = [
    task('p1', 'a', { epicId: 'f1', ...done }),
    task('p2', 'a', { epicId: 'f1', ...done }),
    task('p3', 'a', { epicId: 'f1' }),
    task('p4', 'a', { epicId: 'f2' }),
  ];
  const input = { tasks, epics: dated, projects, analysis: analyse(tasks) };
  const lanes = (view) => taskGraph(input, view).lanes.map((lane) => [lane.key, lane.dueDate, lane.hidden]);
  assert.deepEqual(lanes({ projectId: 'a', ...OPEN }), [
    ['f1', '2027-01-15', 2],
    ['f2', null, 0],
  ]);
  assert.deepEqual(
    lanes({ projectId: 'a', hideDone: false, showOthers: true }),
    [
      ['f1', '2027-01-15', 0],
      ['f2', null, 0],
    ],
    'shown, they are not hidden',
  );
  const others = taskGraph(data(), { projectId: 'a', ...OPEN }).lanes.filter((lane) => lane.kind !== 'epic');
  assert.deepEqual(
    others.map((lane) => [lane.dueDate, lane.hidden]),
    [
      [null, 0],
      [null, 0],
    ],
    'a lane that is no epic has neither',
  );
});

test('the « Epic » filter keeps the lane of one epic, or of the tasks without epic, and drops the strip and « Autres projets »', () => {
  const view = (epic) => ({ projectId: 'a', ...OPEN, epic });
  const keys = (graph) => graph.lanes.map((lane) => lane.key);
  assert.deepEqual(keys(taskGraph(data(), view('*'))), ['e1', 'e2', 'loose:a', 'others'], 'every epic: the whole map');
  assert.deepEqual(keys(taskGraph(data(), view(undefined))), ['e1', 'e2', 'loose:a', 'others'], 'no filter: the same');
  const one = taskGraph(data(), view('e2'));
  assert.deepEqual(keys(one), ['e2']);
  assert.deepEqual(ids(one.unlinked), [], 'the strip belongs to no epic');
  assert.deepEqual(
    one.links.map((link) => link.id),
    ['dependency:u1>u2'],
    'the link from t2, an epic that is not shown, is not drawn',
  );
  assert.deepEqual([...one.nodes.keys()], ['u1', 'u2']);
  assert.deepEqual(
    one.criticalPath,
    taskGraph(data(), view('*')).criticalPath,
    'the critical path is the project’s, whatever the filter',
  );
  const loose = taskGraph(data(), view('-'));
  assert.deepEqual(keys(loose), ['loose:a']);
  assert.deepEqual(ids(loose.unlinked), ['n1']);
  assert.deepEqual([one.done, one.others], [2, 2], 'the counts of « Afficher » do not follow the filter');
  assert.deepEqual(
    keys(taskGraph(data(), view('gone'))),
    ['e1', 'e2', 'loose:a', 'others'],
    'an epic that is gone filters nothing',
  );
});
