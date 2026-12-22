import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree } from './fixtures/component-harness.mjs';

// [SPEC-DP-4] Where the Carte puts its cards and where its links go: numbers only, worked out from the graph.

const tree = createTree({});
const { analyse, taskGraph } = await tree.load('backlog/graph.ts');
const { CARD, GRID, dropPath, layoutGraph, linkPath } = await tree.load('backlog/graph-layout.ts');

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
const projects = [
  { id: 'a', name: 'Atelier' },
  { id: 'l', name: 'Labo' },
];
const epics = [
  { id: 'e1', projectId: 'a', title: 'Commandes', dueDate: null },
  { id: 'e2', projectId: 'a', title: 'Livraison', dueDate: null },
];
const OPEN = { hideDone: true, showOthers: true };
const map = (tasks, view = { projectId: 'a', ...OPEN }) => {
  const graph = taskGraph({ tasks, epics, projects, analysis: analyse(tasks) }, view);
  return { graph, layout: layoutGraph(graph) };
};

// Lane e1 holds t1 to t3 in a chain, lane e2 holds u1 and u2, which wait for nothing, and u3, which waits for t1.
const tasks = [
  task('t1', 'a', { epicId: 'e1' }),
  task('t2', 'a', { epicId: 'e1', dependsOn: ['t1'] }),
  task('t3', 'a', { epicId: 'e1', dependsOn: ['t2'] }),
  task('u1', 'a', { epicId: 'e2' }),
  task('u2', 'a', { epicId: 'e2' }),
  task('u3', 'a', { epicId: 'e2', dependsOn: ['t1'] }),
];

test('a column per level that holds a card, at the right of the lane heads', () => {
  const { layout } = map(tasks);
  assert.deepEqual(
    layout.columns.map((column) => [column.level, column.x, column.width]),
    [0, 1, 2].map((level) => [level, GRID.head + level * GRID.column, GRID.column]),
  );
  assert.equal(layout.width, GRID.head + 3 * GRID.column);
});

test('a lane is as high as its fullest level and no lower than its head, the lanes follow one another under the level headers', () => {
  const { layout } = map(tasks);
  // The head of an epic holds a title, its facts and a bar: a lane of one row of cards is as high as the head.
  const one = Math.max(GRID.pad * 2 + CARD.height, GRID.epicLane);
  const two = Math.max(GRID.pad * 2 + 2 * CARD.height + GRID.gap, GRID.epicLane);
  assert.ok(GRID.pad * 2 + CARD.height < GRID.epicLane, 'the cards of e1 do not fill their lane');
  assert.deepEqual(
    layout.lanes.map((lane) => [lane.key, lane.y, lane.height]),
    [
      ['e1', GRID.levelHead, one],
      ['e2', GRID.levelHead + one, two],
    ],
    'e2 piles u1 and u2 on the level 0',
  );
  assert.equal(layout.height, GRID.levelHead + one + two);
});

test('a card is centred in the column of its level, and the cards of one level of a lane pile up in the lane order', () => {
  const { layout } = map(tasks);
  const at = (id) => layout.cards.get(id);
  const centred = (level) => GRID.head + level * GRID.column + (GRID.column - CARD.width) / 2;
  // The cards are centred in their lane, as the cells of the mockup's grid are.
  const one = Math.max(GRID.pad * 2 + CARD.height, GRID.epicLane);
  const two = Math.max(GRID.pad * 2 + 2 * CARD.height + GRID.gap, GRID.epicLane);
  const e1Top = GRID.levelHead + (one - CARD.height) / 2;
  const e2Top = GRID.levelHead + one + (two - (2 * CARD.height + GRID.gap)) / 2;
  assert.deepEqual([at('t1').x, at('t1').y], [centred(0), e1Top]);
  assert.deepEqual([at('t2').x, at('t2').y], [centred(1), e1Top]);
  assert.deepEqual([at('t3').x, at('t3').y], [centred(2), e1Top]);
  assert.deepEqual([at('u1').x, at('u1').y], [centred(0), e2Top]);
  assert.deepEqual([at('u2').x, at('u2').y], [centred(0), e2Top + CARD.height + GRID.gap]);
  assert.deepEqual([at('u3').x, at('u3').y], [centred(1), e2Top]);
  assert.equal(layout.cards.size, 6);
});

test('a link runs from the right edge of the task waited for to the left edge of the one that waits', () => {
  const { layout } = map(tasks);
  assert.deepEqual(
    layout.links.map((link) => link.id),
    ['dependency:t1>t2', 'dependency:t2>t3', 'dependency:t1>u3'],
  );
  const [first] = layout.links;
  const from = layout.cards.get('t1');
  const to = layout.cards.get('t2');
  const startX = from.x + CARD.width;
  const middle = from.y + CARD.height / 2;
  assert.ok(first.d.startsWith(`M${startX} ${middle} C`), first.d);
  assert.ok(first.d.endsWith(`${to.x} ${to.y + CARD.height / 2}`), first.d);
  assert.deepEqual(first.mid, { x: (startX + to.x) / 2, y: middle });
  const down = layout.links[2];
  const target = layout.cards.get('u3');
  assert.deepEqual(down.mid, {
    x: (startX + target.x) / 2,
    y: (middle + target.y + CARD.height / 2) / 2,
  });
});

test('the control points of a link keep it sideways at both ends, and reach no further than a column', () => {
  assert.equal(linkPath(0, 10, 400, 70), 'M0 10 C120 10, 280 70, 400 70', 'a long link reaches at most 120');
  assert.equal(
    linkPath(0, 10, 100, 10),
    'M0 10 C50 10, 50 10, 100 10',
    'half the distance when it is between 36 and 120',
  );
  assert.equal(linkPath(0, 10, 40, 30), 'M0 10 C36 10, 4 30, 40 30', 'a short link still leaves sideways, at least 36');
  assert.equal(
    linkPath(100, 10, 20, 90),
    'M100 10 C60 10, 60 90, 20 90',
    'toward the left: it leaves and enters the other way round',
  );
  assert.equal(linkPath(0.04, 0.06, 10.26, 0), 'M0 0.1 C36 0.1, -25.7 0, 10.3 0', 'one decimal');
});

test('a link between two cards of a column drops from the bottom of the upper to the top of the lower, and the other way', () => {
  assert.equal(
    dropPath(50, 10, 50, 110),
    'M50 10 C50 60, 50 60, 50 110',
    'half the distance when it is between 14 and 60',
  );
  assert.equal(dropPath(50, 10, 50, 300), 'M50 10 C50 70, 50 240, 50 300', 'at most 60');
  assert.equal(dropPath(50, 10, 50, 20), 'M50 10 C50 24, 50 6, 50 20', 'at least 14');
  assert.equal(dropPath(50, 110, 50, 10), 'M50 110 C50 60, 50 60, 50 10', 'upward');
  assert.equal(dropPath(50, 10, 50, 10), 'M50 10 C50 24, 50 -4, 50 10', 'at the same height it drops downward');
  assert.equal(dropPath(50, 10, 90, 110), 'M50 10 C50 60, 90 60, 90 110', 'leaning when the columns differ');
});

test('a finished prerequisite may sit in the same column or after the task that waits: the link follows', () => {
  // d2 is finished, so e does not count it: e is on the level 0 although d2 is on the level 1; a2 shares the level of a1.
  const finished = [
    task('a1', 'a', { epicId: 'e1', status: 'done' }),
    task('a2', 'a', { epicId: 'e1', dependsOn: ['a1'] }),
    task('d1', 'a', { epicId: 'e2' }),
    task('d2', 'a', { epicId: 'e2', status: 'done', dependsOn: ['d1'] }),
    task('e', 'a', { epicId: 'e2', dependsOn: ['d2'] }),
  ];
  const { layout } = map(finished, { projectId: 'a', hideDone: false, showOthers: true });
  const at = (id) => layout.cards.get(id);
  const link = (id) => layout.links.find((candidate) => candidate.id === id);
  const x = at('a1').x + CARD.width / 2;
  assert.equal(at('a2').x, at('a1').x);
  assert.equal(
    link('dependency:a1>a2').d,
    dropPath(x, at('a1').y + CARD.height, x, at('a2').y),
    'the same column: from the bottom of a1 to the top of a2',
  );
  assert.deepEqual(link('dependency:a1>a2').mid, { x, y: (at('a1').y + CARD.height + at('a2').y) / 2 });
  assert.ok(at('d2').x > at('e').x, 'e is on an earlier column than the prerequisite it waited for');
  assert.equal(
    link('dependency:d2>e').d,
    linkPath(at('d2').x, at('d2').y + CARD.height / 2, at('e').x + CARD.width, at('e').y + CARD.height / 2),
    'from the left edge of d2 to the right edge of e',
  );
  assert.deepEqual(link('dependency:d2>e').mid, {
    x: (at('d2').x + at('e').x + CARD.width) / 2,
    y: (at('d2').y + at('e').y + CARD.height) / 2,
  });
  // c1 is finished and in a lane below b1, which waits for it: the link goes up.
  const upward = [
    task('b1', 'a', { epicId: 'e1', dependsOn: ['c1'] }),
    task('c1', 'a', { epicId: 'e2', status: 'done' }),
  ];
  const { layout: up } = map(upward, { projectId: 'a', hideDone: false, showOthers: true });
  const [b1, c1] = ['b1', 'c1'].map((id) => up.cards.get(id));
  assert.ok(c1.y > b1.y);
  const centre = b1.x + CARD.width / 2;
  assert.equal(
    up.links[0].d,
    dropPath(centre, c1.y, centre, b1.y + CARD.height),
    'the prerequisite is below the task: from its top to the bottom of the task',
  );
});

test('a link whose end is not on the map is not drawn, the strip « Hors graphe » has no place', () => {
  const alone = [task('s1', 'a'), task('s2', 'a')];
  const { graph, layout } = map(alone);
  assert.equal(graph.unlinked.length, 2);
  assert.equal(layout.cards.size, 0);
  assert.deepEqual([layout.columns, layout.lanes, layout.links], [[], [], []]);
  assert.deepEqual([layout.width, layout.height], [GRID.head, GRID.levelHead]);
});

test('the tasks of a cycle sit in the columns after the others', () => {
  const cycle = [
    task('c1', 'a', { epicId: 'e1', dependsOn: ['c2'] }),
    task('c2', 'a', { epicId: 'e1', dependsOn: ['c1'] }),
    task('c3', 'a', { epicId: 'e1' }),
  ];
  const { layout } = map(cycle);
  assert.deepEqual(
    layout.columns.map((column) => [column.level, column.afterCycle]),
    [
      [0, false],
      [1, true],
    ],
  );
  const at = (id) => layout.cards.get(id);
  assert.ok(at('c3').x < at('c1').x);
  assert.equal(at('c1').x, at('c2').x);
  assert.equal(at('c2').y, at('c1').y + CARD.height + GRID.gap, 'both are on the level 1: they pile up');
  assert.deepEqual(layout.lanes[0].height, GRID.pad * 2 + 2 * CARD.height + GRID.gap);
});

test('a lane without card keeps the height of one, a card without column and a link without end are left out', () => {
  const node = (id, level) => ({ task: { id }, level });
  const graph = {
    columns: [{ level: 0, afterCycle: false }],
    lanes: [
      { key: 'empty', nodes: [] },
      { key: 'one', nodes: [node('a', 0), node('b', 7)] },
    ],
    links: [
      { id: 'to-b', from: 'a', to: 'b' },
      { id: 'to-nowhere', from: 'a', to: 'zz' },
      { id: 'from-nowhere', from: 'zz', to: 'a' },
    ],
  };
  const layout = layoutGraph(graph);
  const oneRow = GRID.pad * 2 + CARD.height;
  assert.deepEqual(
    layout.lanes.map((lane) => [lane.key, lane.height]),
    [
      ['empty', oneRow],
      ['one', oneRow],
    ],
  );
  assert.deepEqual([...layout.cards.keys()], ['a'], 'b is on a level that has no column');
  assert.deepEqual(layout.links, []);
});

test('a frame wider than the columns need is shared between them, the cards widening with their column', () => {
  const { graph, layout: narrow } = map(tasks);
  assert.equal(narrow.cardWidth, CARD.width, 'no room asked: the narrowest layout');
  const room = { width: GRID.head + 3 * 400, height: 0 };
  const wide = layoutGraph(graph, room);
  assert.equal(wide.width, room.width);
  assert.deepEqual(
    wide.columns.map((column) => [column.x, column.width]),
    [0, 1, 2].map((level) => [GRID.head + level * 400, 400]),
  );
  assert.equal(wide.cardWidth, 400 - (GRID.column - CARD.width), 'the room of the links around a card stays the same');
  const at = (id) => wide.cards.get(id);
  assert.equal(at('t1').x, GRID.head + (400 - wide.cardWidth) / 2, 'still centred in its column');
  // A link leaves the right edge of the wider card.
  const [first] = wide.links;
  assert.ok(first.d.startsWith(`M${at('t1').x + wide.cardWidth} `), first.d);
  // A frame narrower than the columns never shrinks them: the map scrolls instead.
  const tight = layoutGraph(graph, { width: 100, height: 0 });
  assert.equal(tight.width, narrow.width);
  assert.equal(tight.cardWidth, CARD.width);
});

test('a frame taller than the lanes grows them evenly and keeps the cards centred in them', () => {
  const { graph, layout: natural } = map(tasks);
  const each = 60;
  const extra = each * natural.lanes.length;
  const tall = layoutGraph(graph, { width: 0, height: natural.height + extra });
  assert.equal(tall.height, natural.height + extra);
  assert.deepEqual(
    tall.lanes.map((lane) => lane.height),
    natural.lanes.map((lane) => lane.height + each),
  );
  assert.deepEqual(
    tall.lanes.map((lane) => lane.y),
    natural.lanes.map((lane, at) => lane.y + at * each),
  );
  // A card moves down by the lanes above it and by half of what its own lane gained: it stays in the middle.
  for (const [id, card] of natural.cards) {
    const lane = natural.lanes.findIndex(
      (candidate) => card.y >= candidate.y && card.y < candidate.y + candidate.height,
    );
    assert.equal(tall.cards.get(id).y, card.y + lane * each + each / 2, id);
  }
  const short = layoutGraph(graph, { width: 0, height: 10 });
  assert.equal(short.height, natural.height, 'a frame lower than the lanes leaves them alone');
});

test('the lane of an epic of « Tous » has room for the name of its project', () => {
  const lane = (projectName) => ({
    key: 'k',
    kind: 'epic',
    nodes: [],
    projectName,
  });
  const empty = (projectName) => ({ lanes: [lane(projectName)], columns: [], links: [], criticalPath: [] });
  const without = layoutGraph(empty(null));
  const named = layoutGraph(empty('Atelier'));
  assert.equal(without.lanes[0].height, GRID.epicLane);
  assert.equal(named.lanes[0].height, GRID.epicLane + GRID.projectLine);
});
