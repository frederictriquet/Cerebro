import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact } from './fixtures/component-harness.mjs';

// [SPEC-DP-4] What the Carte keeps while it shows: its buttons, its zoom, the card picked and the graph they give.

const world = { tasks: [], epics: [], projects: [] };
const stubs = { 'store.tsx': { useStore: () => world } };
const boot = createTree(stubs);
const { DEFAULT_MAP_OPTIONS, ZOOM_LEVELS, zoomLabel, zoomStep } = await boot.load('backlog/carte-state.ts');

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}`,
  status: 'todo',
  sessionId: null,
  dependsOn: [],
  execution: { type: 'llm' },
  epicId: null,
  originTaskId: null,
  dueDate: null,
  ...over,
});
const epic = (id, over = {}) => ({ id, projectId: 'p', title: `Epic ${id}`, ...over });
const projects = [
  { id: 'p', name: 'Atelier' },
  { id: 'q', name: 'Labo' },
];

test('the map starts on the critical path, the finished tasks hidden, the other projects shown, at 100 %', () => {
  assert.deepEqual(DEFAULT_MAP_OPTIONS, { critical: true, hideDone: true, showOthers: true, zoom: 1, epic: '*' });
  assert.equal(zoomLabel(DEFAULT_MAP_OPTIONS.zoom), '100 %');
});

test('the zoom goes through levels that include 100 %, from half the size to one and a half', () => {
  assert.deepEqual(
    ZOOM_LEVELS,
    [...ZOOM_LEVELS].sort((a, b) => a - b),
    'increasing',
  );
  assert.equal(new Set(ZOOM_LEVELS).size, ZOOM_LEVELS.length);
  assert.ok(ZOOM_LEVELS.includes(1), 'one click of « Revenir à 100 % » can land on a level');
  assert.equal(ZOOM_LEVELS[0], 0.5);
  assert.equal(ZOOM_LEVELS.at(-1), 1.5);
});

test('a click of the zoom buttons goes to the next level, and stays at the end of the scale', () => {
  assert.equal(zoomStep(1, 1), 1.1);
  assert.equal(zoomStep(1, -1), 0.9);
  assert.equal(zoomStep(1.25, 1), 1.5);
  assert.equal(zoomStep(0.6, -1), 0.5);
  assert.equal(zoomStep(1.5, 1), 1.5, 'no level above');
  assert.equal(zoomStep(0.5, -1), 0.5, 'no level below');
  // Walking the whole scale up and down meets every level once.
  const up = [0.5];
  while (zoomStep(up.at(-1), 1) !== up.at(-1)) up.push(zoomStep(up.at(-1), 1));
  assert.deepEqual(up, ZOOM_LEVELS);
  const down = [1.5];
  while (zoomStep(down.at(-1), -1) !== down.at(-1)) down.push(zoomStep(down.at(-1), -1));
  assert.deepEqual(down, [...ZOOM_LEVELS].reverse());
});

test('a scale that is no level counts from the level nearest to it', () => {
  assert.equal(zoomStep(1.2, 1), 1.5, 'nearest level 1.25');
  assert.equal(zoomStep(1.2, -1), 1.1);
  assert.equal(zoomStep(0.2, 1), 0.6, 'nearest level 0.5');
  assert.equal(zoomStep(0.2, -1), 0.5);
  assert.equal(zoomStep(7, -1), 1.25, 'nearest level 1.5');
  // Halfway between 1.25 and 1.5 (exact in binary): counted from the lower level.
  assert.equal(zoomStep(1.375, 1), 1.5);
  assert.equal(zoomStep(1.375, -1), 1.1);
});

test('the scale is told as a whole percentage', () => {
  assert.deepEqual(ZOOM_LEVELS.map(zoomLabel), [
    '50 %',
    '60 %',
    '70 %',
    '80 %',
    '90 %',
    '100 %',
    '110 %',
    '125 %',
    '150 %',
  ]);
  assert.equal(zoomLabel(0.333), '33 %');
});

// The hook run as a function: `states` feed its useState calls in order (options, pick), the effects run at once, and the
// dependencies of each memo are kept to see what they follow.
async function run(projectId, active, states = []) {
  const fake = fakeReact(states, { effects: true });
  const memos = [];
  const react = {
    ...fake.react,
    useMemo: (compute, deps) => {
      memos.push(deps);
      return compute();
    },
  };
  const { useCarteState } = await createTree(stubs, react).load('backlog/carte-state.ts');
  return { state: useCarteState(projectId, active), updates: fake.updates, memos };
}
const setWorld = (tasks, epics = []) => Object.assign(world, { tasks, epics, projects });

test('nothing is worked out while the map is not shown, and a pick made before is let go', async () => {
  setWorld([task('a'), task('b', { dependsOn: ['a'] })]);
  const pick = { projectId: 'p', selection: { kind: 'task', id: 'a' } };
  const hidden = await run('p', false, [DEFAULT_MAP_OPTIONS, pick]);
  assert.equal(hidden.state.graph, null);
  assert.equal(hidden.state.layout, null);
  assert.deepEqual(hidden.updates, [{ index: 1, value: null }], 'the map that comes back starts from the list’s pick');
  assert.equal(hidden.memos[0][0], false, 'the analysis follows whether the map shows');
  const shown = await run('p', true, [DEFAULT_MAP_OPTIONS, pick]);
  assert.deepEqual(shown.updates, [], 'a map that shows keeps its pick');
  assert.equal(shown.state.picked, pick);
});

test('a map that shows holds the graph of its project and the layout of that graph', async () => {
  setWorld([task('a'), task('b', { dependsOn: ['a'] }), task('lone')]);
  const { state } = await run('p', true);
  assert.deepEqual(state.options, DEFAULT_MAP_OPTIONS);
  assert.deepEqual(state.graph.criticalPath, ['a', 'b']);
  assert.deepEqual(
    state.graph.lanes.map((lane) => lane.nodes.map((node) => node.task.id)),
    [['a', 'b']],
  );
  assert.deepEqual(
    state.graph.unlinked.map((node) => node.task.id),
    ['lone'],
  );
  assert.deepEqual([...state.layout.cards.keys()].sort(), ['a', 'b']);
  assert.equal(state.picked, null);
});

test('« Terminées masquées » and « Autres projets » are read from the options of the map', async () => {
  const done = task('d', { status: 'done' });
  const external = task('x', { projectId: 'q' });
  setWorld([done, task('a', { dependsOn: ['d', 'x'] }), external]);
  const ids = (state) => state.graph.lanes.flatMap((lane) => lane.nodes.map((node) => node.task.id));
  const hidden = await run('p', true, [{ ...DEFAULT_MAP_OPTIONS, showOthers: false }]);
  assert.deepEqual(ids(hidden.state), ['a'], 'the finished prerequisite and the one of another project are left out');
  const withDone = await run('p', true, [{ ...DEFAULT_MAP_OPTIONS, hideDone: false, showOthers: false }]);
  assert.deepEqual(ids(withDone.state), ['d', 'a']);
  const withOthers = await run('p', true, [DEFAULT_MAP_OPTIONS]);
  assert.deepEqual(ids(withOthers.state), ['a', 'x'], 'a lane for the prerequisite of the other project');
  assert.deepEqual(
    withOthers.state.graph.lanes.map((lane) => lane.kind),
    ['loose', 'others'],
  );
});

test('the scope « Tous » shows every project and never a lane of other projects, whatever the button says', async () => {
  setWorld([
    task('a', { dependsOn: ['x'] }),
    task('x', { projectId: 'q' }),
    task('y', { projectId: 'q', dependsOn: ['x'] }),
  ]);
  const { state } = await run(null, true, [{ ...DEFAULT_MAP_OPTIONS, showOthers: true }]);
  const kinds = state.graph.lanes.map((lane) => [lane.kind, lane.projectId]);
  assert.deepEqual(kinds, [
    ['loose', 'p'],
    ['loose', 'q'],
  ]);
  assert.ok(
    state.graph.lanes.every((lane) => lane.projectName !== null),
    'each lane says its project',
  );
});

test('the epics of the machine give the lanes of the map', async () => {
  setWorld([task('a', { epicId: 'e' }), task('b', { epicId: 'e', dependsOn: ['a'] })], [epic('e')]);
  const { state } = await run('p', true);
  assert.deepEqual(
    state.graph.lanes.map((lane) => [lane.kind, lane.epicId, lane.total]),
    [['epic', 'e', 2]],
  );
});

test('the options and the pick are the state of the hook, and a button of the map sets them', async () => {
  setWorld([task('a')]);
  const { state, updates } = await run('p', true);
  const next = { ...DEFAULT_MAP_OPTIONS, zoom: 1.1 };
  state.setOptions(next);
  const pick = { projectId: 'p', selection: { kind: 'task', id: 'a' } };
  state.setPicked(pick);
  assert.deepEqual(updates, [
    { index: 0, value: next },
    { index: 1, value: pick },
  ]);
});

test('the levels follow the tasks and the active flag, the graph follows what it shows, the layout follows the graph', async () => {
  setWorld([task('a')]);
  const { memos, state } = await run('p', true, [{ ...DEFAULT_MAP_OPTIONS, zoom: 1.5 }]);
  const [analysis, graph, layout] = memos;
  assert.equal(analysis.length, 2);
  assert.deepEqual(
    [analysis[0], analysis[1] === world.tasks],
    [true, true],
    'the active flag and the tasks, nothing else',
  );
  assert.equal(graph.length, 8);
  assert.deepEqual(graph.slice(1), [world.tasks, world.epics, world.projects, 'p', true, true, '*']);
  assert.deepEqual(layout, [state.graph], 'the zoom is in none of them: a click of it works nothing out again');
});
