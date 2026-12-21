import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backlogList, OPEN_VIEW } from '../web/src/backlog/list-model.ts';
import { gutter, lanePitch, LOOSE_HEAD, statusHeadKey, tableRows } from '../web/src/backlog/gutter.ts';
import { openBlockers } from '../web/src/backlog/tasks.ts';

// [SPEC-DP-3] The « Dép. » gutter: which lanes run through which row. Pure model: the rows are the lines the table shows
// in its order, the lanes are assigned so that two links which meet on a row never share one.

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}`,
  status: 'todo',
  dependsOn: [],
  epicId: null,
  dueDate: null,
  ...over,
});
const epic = (id) => ({ id, projectId: 'p', title: `Epic ${id}`, dueDate: null });
const line = (id) => ({ key: id, tasks: [id] });
const rowsOf = (...ids) => ids.map(line);
const lanesOf = (g, key) => g.cell(key).marks.map((mark) => [mark.lane, mark.part]);

test('a chain: one lane per link, and the two links that meet on the middle row do not share a lane', () => {
  const tasks = [task('a'), task('b', { dependsOn: ['a'] }), task('c', { dependsOn: ['b'] })];
  const g = gutter(rowsOf('a', 'b', 'c'), tasks, 'p');
  assert.equal(g.links, 2);
  assert.equal(g.lanes, 2);
  assert.deepEqual(lanesOf(g, 'a'), [[0, 'first']]);
  assert.deepEqual(
    lanesOf(g, 'b'),
    [
      [0, 'last'],
      [1, 'first'],
    ],
    'b ends the first link and starts the second',
  );
  assert.deepEqual(lanesOf(g, 'c'), [[1, 'last']]);
});

test('the prerequisite is where the lane starts to be waited for, the dependent where the arrow comes in', () => {
  const tasks = [task('a'), task('b', { dependsOn: ['a'] })];
  const down = gutter(rowsOf('a', 'b'), tasks, 'p');
  assert.deepEqual(
    down.cell('a').marks.map((mark) => mark.role),
    ['prerequisite'],
  );
  assert.deepEqual(
    down.cell('b').marks.map((mark) => mark.role),
    ['dependent'],
  );
  // The list may show the dependent above its prerequisite (another grouping, another epic): the roles follow the link.
  const up = gutter(rowsOf('b', 'a'), tasks, 'p');
  assert.deepEqual(lanesOf(up, 'b'), [[0, 'first']]);
  assert.deepEqual(
    up.cell('b').marks.map((mark) => mark.role),
    ['dependent'],
  );
  assert.deepEqual(
    up.cell('a').marks.map((mark) => mark.role),
    ['prerequisite'],
  );
});

test('lanes: links whose rows overlap or touch take two lanes, disjoint links share one, a short link nests inside a long one', () => {
  const t = (id, ...dependsOn) => task(id, { dependsOn });
  // 0-2 and 1-3 overlap
  let g = gutter(rowsOf('a', 'b', 'c', 'd'), [t('a'), t('b'), t('c', 'a'), t('d', 'b')], 'p');
  assert.equal(g.lanes, 2);
  // 0-1 and 2-3 are disjoint
  g = gutter(rowsOf('a', 'b', 'c', 'd'), [t('a'), t('b', 'a'), t('c'), t('d', 'c')], 'p');
  assert.equal(g.lanes, 1);
  assert.equal(g.links, 2);
  // 0-1 and 1-2 touch on row 1
  g = gutter(rowsOf('a', 'b', 'c'), [t('a'), t('b', 'a'), t('c', 'b')], 'p');
  assert.equal(g.lanes, 2);
  // 0-3 contains 1-2: the short one takes the lane next to the rows, the long one goes around it
  g = gutter(rowsOf('a', 'b', 'c', 'd'), [t('a'), t('b'), t('c', 'b'), t('d', 'a')], 'p');
  assert.equal(g.lanes, 2);
  assert.deepEqual(
    lanesOf(g, 'b'),
    [
      [0, 'first'],
      [1, 'through'],
    ],
    'the short link is on lane 0, the long one goes by on lane 1',
  );
  assert.deepEqual(lanesOf(g, 'a'), [[1, 'first']]);
  assert.deepEqual(lanesOf(g, 'c'), [
    [0, 'last'],
    [1, 'through'],
  ]);
  assert.deepEqual(lanesOf(g, 'd'), [[1, 'last']]);
});

test('a lane passes through the rows between its two ends, whatever they are', () => {
  const tasks = [task('a'), task('b'), task('c'), task('d', { dependsOn: ['a'] })];
  const g = gutter(rowsOf('a', 'b', 'c', 'd'), tasks, 'p');
  assert.deepEqual(lanesOf(g, 'a'), [[0, 'first']]);
  assert.deepEqual(lanesOf(g, 'b'), [[0, 'through']]);
  assert.deepEqual(lanesOf(g, 'c'), [[0, 'through']]);
  assert.deepEqual(lanesOf(g, 'd'), [[0, 'last']]);
  assert.equal(g.cell('b').node, false, 'a row that is no end has no node');
  assert.equal(g.cell('a').node, true);
});

test('a link is blocking while its prerequisite is not finished, satisfied once it is', () => {
  const tasks = [
    task('a'),
    task('b', { status: 'started' }),
    task('c', { status: 'done' }),
    task('x', { dependsOn: ['a'] }),
    task('y', { dependsOn: ['b'] }),
    task('z', { dependsOn: ['c'] }),
  ];
  const g = gutter(rowsOf('a', 'b', 'c', 'x', 'y', 'z'), tasks, 'p');
  const stateOf = (key) => g.cell(key).marks.find((mark) => mark.part === 'last').state;
  assert.equal(stateOf('x'), 'blocking');
  assert.equal(stateOf('y'), 'blocking');
  assert.equal(stateOf('z'), 'satisfied');
});

test('the gutter calls a link blocking exactly where the line says the task waits [SPEC-DP-3]', () => {
  const tasks = [
    task('a'),
    task('b', { status: 'done' }),
    task('c', { status: 'started' }),
    task('x', { dependsOn: ['a', 'b', 'c'] }),
    task('y', { dependsOn: ['b'] }),
  ];
  const g = gutter(rowsOf('a', 'b', 'c', 'x', 'y'), tasks, 'p');
  for (const dependent of ['x', 'y']) {
    const open = openBlockers(
      tasks.find((t) => t.id === dependent),
      tasks,
    ).length;
    const blocking = g.cell(dependent).marks.filter((mark) => mark.part === 'last' && mark.state === 'blocking').length;
    assert.equal(blocking, open, `${dependent}: as many blocking lanes as open blockers`);
  }
});

test('a dependency on a row the list does not show draws nothing, a prerequisite that is gone is ignored', () => {
  const tasks = [task('a'), task('b', { dependsOn: ['a', 'gone'] })];
  const g = gutter(rowsOf('b'), tasks, 'p');
  assert.equal(g.links, 0);
  assert.equal(g.lanes, 0);
  assert.deepEqual(g.cell('b'), { marks: [], node: false, external: null });
});

test('a dependency on a task of another project is a diamond on the row of the dependent task [SPEC-DP-2]', () => {
  const tasks = [
    task('f', { projectId: 'q' }),
    task('g', { projectId: 'q', status: 'done' }),
    task('a', { dependsOn: ['f'] }),
    task('b', { dependsOn: ['g'] }),
    task('c', { dependsOn: ['f', 'g'] }),
    task('d'),
  ];
  const g = gutter(rowsOf('a', 'b', 'c', 'd'), tasks, 'p');
  assert.equal(g.cell('a').external, 'blocking');
  assert.equal(g.cell('b').external, 'satisfied');
  assert.equal(g.cell('c').external, 'blocking', 'one open prerequisite is enough');
  assert.equal(g.cell('d').external, null);
  assert.equal(g.cell('a').node, true, 'the diamond sits on a node');
  assert.equal(g.links, 0, 'no lane: the other task is in another table');
  // The inverse is not drawn: a task of another project that waits for this one says nothing on this one.
  const waited = gutter(rowsOf('d'), [task('d'), task('w', { projectId: 'q', dependsOn: ['d'] })], 'p');
  assert.equal(waited.cell('d').external, null);
});

test('an epic folded keeps the links that leave it on its header and loses the ones inside it', () => {
  const tasks = [
    task('x'),
    task('t1', { epicId: 'E', dependsOn: ['x'] }),
    task('t2', { epicId: 'E', dependsOn: ['t1', 'x'] }),
    task('y', { dependsOn: ['t2'] }),
  ];
  const rows = [line('x'), { key: 'E', tasks: ['t1', 't2'] }, line('y')];
  const g = gutter(rows, tasks, 'p');
  // x -> E (once, although two tasks of E wait for x) and E -> y; t1 -> t2 stays inside.
  assert.equal(g.links, 2);
  assert.deepEqual(
    g
      .cell('E')
      .marks.map((mark) => [mark.part, mark.role])
      .sort(),
    [
      ['first', 'prerequisite'],
      ['last', 'dependent'],
    ],
  );
  assert.equal(g.cell('E').node, true);
  // Unfolded, the header is no end: the lanes of its tasks pass by it.
  const open = gutter([line('x'), { key: 'E', tasks: [] }, line('t1'), line('t2'), line('y')], tasks, 'p');
  assert.equal(open.links, 4);
  assert.equal(open.cell('E').node, false);
  assert.ok(open.cell('E').marks.length > 0, 'a lane runs by the header of the open epic');
});

test('links folded onto one header count as blocking when one of them is, whatever their order', () => {
  const tasks = [
    task('p1', { status: 'done' }),
    task('p2'),
    task('t1', { epicId: 'E', dependsOn: ['p2'] }),
    task('t2', { epicId: 'E', dependsOn: ['p1'] }),
  ];
  const rows = [{ key: 'E', tasks: ['t1', 't2'] }, line('p1'), line('p2')];
  const g = gutter(rows, tasks, 'p');
  assert.equal(g.links, 2, 'one link per prerequisite row');
  const both = gutter(
    [
      { key: 'E', tasks: ['t1', 't2'] },
      { key: 'P', tasks: ['p1', 'p2'] },
    ],
    tasks,
    'p',
  );
  assert.equal(both.links, 1, 'two prerequisites of one folded epic on one folded epic: one link');
  assert.equal(both.cell('E').marks[0].state, 'blocking');
});

test('the ends on one row do not share an attach point: they are spread around the middle, in lane order', () => {
  const tasks = [task('a'), task('b'), task('c'), task('hub', { dependsOn: ['a', 'b', 'c'] })];
  const g = gutter(rowsOf('a', 'b', 'c', 'hub'), tasks, 'p');
  const offsets = g.cell('hub').marks.map((mark) => [mark.lane, mark.offset]);
  assert.deepEqual(
    offsets.map(([lane]) => lane),
    [...offsets.map(([lane]) => lane)].sort((x, y) => x - y),
    'in lane order',
  );
  const spread = offsets.map(([, offset]) => offset);
  assert.equal(spread[1], 0);
  assert.equal(spread[0], -spread[2]);
  assert.ok(spread[2] > 0 && spread[2] <= 5);
  assert.equal(g.cell('a').marks[0].offset, 0, 'a lone end sits on the middle');
  assert.equal(
    g.cell('b').marks.find((mark) => mark.part === 'through')?.offset ?? 0,
    0,
    'a lane that only passes by has no attach point',
  );
});

test('the attach points of a row with many ends stay within 14 px around the middle', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const tasks = [...ids.map((id) => task(id)), task('hub', { dependsOn: ids })];
  const g = gutter(rowsOf(...ids, 'hub'), tasks, 'p');
  const offsets = g.cell('hub').marks.map((mark) => mark.offset);
  assert.equal(offsets.length, 6);
  assert.ok(Math.max(...offsets.map(Math.abs)) <= 7 + 1e-9, 'six ends: 2.8 px apart, 7 px each way at most');
  assert.ok(Math.abs(offsets[1] - offsets[0] - 2.8) < 1e-9);
});

test('rows that are no end (a header of group, the note under an epic) draw the lanes that cross their place', () => {
  const tasks = [task('a'), task('c', { dependsOn: ['a'] })];
  const rows = [line('a'), { key: LOOSE_HEAD, tasks: [] }, line('c')];
  const g = gutter(rows, tasks, 'p');
  assert.deepEqual(lanesOf(g, LOOSE_HEAD), [[0, 'through']]);
  assert.deepEqual(
    g.gap('a').map((mark) => [mark.lane, mark.part]),
    [[0, 'through']],
    'the place under a',
  );
  assert.deepEqual(
    g.gap(LOOSE_HEAD).map((mark) => mark.lane),
    [0],
    'nor stops under the header that is between the two',
  );
  assert.deepEqual(g.gap('c'), [], 'nothing runs under the last row');
  assert.deepEqual(g.gap(null), [], 'nor above the first');
  assert.deepEqual(g.gap('unknown'), []);
  assert.deepEqual(g.cell('unknown'), { marks: [], node: false, external: null });
});

test('a cycle left in old data does not stop the model: two links between the same rows, two lanes', () => {
  const tasks = [task('a', { dependsOn: ['b'] }), task('b', { dependsOn: ['a'] })];
  const g = gutter(rowsOf('a', 'b'), tasks, 'p');
  assert.equal(g.links, 2);
  assert.equal(g.lanes, 2);
});

test('the lanes get closer to fit the column, from 5 px apart down to nothing lost', () => {
  assert.equal(lanePitch(0), 5);
  assert.equal(lanePitch(1), 5);
  assert.equal(lanePitch(6), 5, 'five gaps of five px fit the 28 px that are left');
  assert.ok(lanePitch(12) < 5);
  assert.ok((12 - 1) * lanePitch(12) <= 28 + 1e-9, 'the last lane stays in the column');
  assert.ok((40 - 1) * lanePitch(40) <= 28 + 1e-9);
});

const listOf = (tasks, epics, view = OPEN_VIEW) => backlogList(tasks, epics, view);
const keys = (rows) => rows.map((row) => row.key);

test('the rows of a table: epic header, its tasks unless it is folded, then the header of the others and their tasks', () => {
  const tasks = [
    task('a', { epicId: 'e1' }),
    task('b', { epicId: 'e1', dependsOn: ['a'] }),
    task('c', { epicId: 'e2' }),
    task('d'),
  ];
  const list = listOf(tasks, [epic('e1'), epic('e2')]);
  assert.deepEqual(keys(tableRows(list, 'epic', () => false)), ['e1', 'a', 'b', 'e2', 'c', LOOSE_HEAD, 'd']);
  const folded = tableRows(list, 'epic', (id) => id === 'e1');
  assert.deepEqual(keys(folded), ['e1', 'e2', 'c', LOOSE_HEAD, 'd']);
  assert.deepEqual(folded[0].tasks, ['a', 'b'], 'a folded header stands for the tasks it hides');
  assert.deepEqual(tableRows(list, 'epic', () => false)[0].tasks, [], 'an open header stands for none');
  // An epic without task stays listed; the header of « Sans epic » only comes when an epic is above it.
  assert.deepEqual(keys(tableRows(listOf([task('d')], [epic('e1')]), 'epic', () => false)), ['e1', LOOSE_HEAD, 'd']);
  assert.deepEqual(keys(tableRows(listOf([task('d')], []), 'epic', () => false)), ['d']);
});

test('the rows of a table without epic header: one header per status, or none at all', () => {
  const tasks = [task('a'), task('b', { status: 'started' }), task('c', { status: 'done' })];
  const view = { ...OPEN_VIEW, statuses: new Set(['todo', 'started', 'done']) };
  const byStatus = tableRows(listOf(tasks, [], { ...view, grouping: 'status' }), 'status', () => false);
  assert.deepEqual(keys(byStatus), [
    statusHeadKey('todo'),
    'a',
    statusHeadKey('started'),
    'b',
    statusHeadKey('done'),
    'c',
  ]);
  assert.ok(byStatus.filter((row) => row.key.startsWith('status:')).every((row) => row.tasks.length === 0));
  const flat = tableRows(listOf(tasks, [], { ...view, grouping: 'none' }), 'none', () => false);
  assert.deepEqual(keys(flat), ['a', 'b', 'c']);
  assert.deepEqual(
    flat.map((row) => row.tasks),
    [['a'], ['b'], ['c']],
  );
});

test('the lanes follow the order of the grouping: by status the same link can run the other way', () => {
  const tasks = [task('a', { status: 'done' }), task('b', { dependsOn: ['a'] })];
  const view = { ...OPEN_VIEW, statuses: new Set(['todo', 'started', 'done']), grouping: 'status' };
  const rows = tableRows(listOf(tasks, [], view), 'status', () => false);
  const g = gutter(rows, tasks, 'p');
  assert.equal(g.links, 1);
  // « À faire » comes first: b above a, the lane runs from b (dependent) down to a (prerequisite).
  assert.deepEqual(lanesOf(g, 'b'), [[0, 'first']]);
  assert.equal(g.cell('b').marks[0].role, 'dependent');
  assert.equal(g.cell('a').marks[0].role, 'prerequisite');
  assert.equal(g.cell('a').marks[0].state, 'satisfied');
  assert.deepEqual(lanesOf(g, statusHeadKey('done')), [[0, 'through']], 'the header of the group between them');
});

test('a lane is the first one that is free, and the marks of a row and of a gap come in lane order', () => {
  const t = (id, ...dependsOn) => task(id, { dependsOn });
  // Two links from row 0 take lanes 0 and 1; a third one, further down, goes back to lane 0 although 1 is free too.
  let g = gutter(
    rowsOf('a', 'b', 'c', 'd', 'e', 'f'),
    [t('a'), t('b', 'a'), t('c', 'a'), t('d'), t('e', 'd'), t('f')],
    'p',
  );
  assert.equal(g.lanes, 2, 'a-c overlaps a-b; d-e overlaps neither and reuses a lane');
  assert.deepEqual(lanesOf(g, 'd'), [[0, 'first']]);
  // Links 0-1 and 1-2 take lanes 0 and 1; the link 4-5 is free to take either: the first one.
  g = gutter(
    rowsOf('r0', 'r1', 'r2', 'r3', 'r4', 'r5'),
    [t('r0'), t('r1', 'r0', 'r2'), t('r2'), t('r3'), t('r4'), t('r5', 'r4')],
    'p',
  );
  assert.equal(g.lanes, 2);
  assert.deepEqual(lanesOf(g, 'r4'), [[0, 'first']]);
  // A chain: the third link goes back to lane 0, so that on row c the lane 0 mark comes before the lane 1 mark.
  g = gutter(rowsOf('a', 'b', 'c', 'd'), [t('a'), t('b', 'a'), t('c', 'b'), t('d', 'c')], 'p');
  assert.equal(g.lanes, 2);
  assert.deepEqual(lanesOf(g, 'c'), [
    [0, 'first'],
    [1, 'last'],
  ]);
  // Rows 0..4: r1 waits for r0 (lane 0), r3 for r1 (lane 1), r4 for r2 (lane 0): between r2 and r3 two lanes run.
  g = gutter(
    rowsOf('r0', 'r1', 'r2', 'r3', 'r4'),
    [t('r0'), t('r1', 'r0'), t('r2'), t('r3', 'r1'), t('r4', 'r2')],
    'p',
  );
  assert.deepEqual(
    g.gap('r2').map((mark) => mark.lane),
    [0, 1],
  );
  assert.deepEqual(
    g.gap('r2').map((mark) => mark.part),
    ['through', 'through'],
  );
});
