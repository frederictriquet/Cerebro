import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-10] The board of the Pipeline screen: a column with no card is a narrow band that keeps its name and its
// count, the columns that hold cards share the width.
globalThis.window = { location: { hash: '' } };
const nothing = async () => {};
let state = null;
const moves = [];
// Three hours after the cards were last touched (`at` is 0).
const NOW = 3 * 3_600_000;
const stubs = {
  'backlog/tasks-view.ts': { setTasksView() {} },
  'backlog/PendingQuestions.tsx': { PendingQuestions: () => null },
  'backlog/decision-api.ts': { analyzeTask: nothing },
  'store.tsx': { useStore: () => ({ tasks: [], pipelineVersion: 0, connected: true }) },
  'route.ts': { go() {}, href: () => '#', taskHash: () => '#' },
  'pipeline/pipeline-api.ts': {
    cancelRun: nothing,
    dismissReview: nothing,
    markSubtaskDone: nothing,
    moveInQueue: async (taskId, before) => {
      moves.push([taskId, before]);
    },
    retryRun: nothing,
    setSuspended: nothing,
    validateRun: nothing,
  },
  'polling.tsx': { useNow: () => NOW },
  'pipeline/SplitPanel.tsx': { SplitPanel: () => null },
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
const view = (filled, over = {}) => ({
  generatedAt: 0,
  launch: { state: 'on', error: null },
  places: { machine: { used: 0, max: 2 }, projects: [] },
  waitingForYou: 0,
  blockedSubtasks: 0,
  nextPlace: null,
  columns: Object.fromEntries(
    COLUMNS.map((column) => [column, (filled[column] ?? []).map((key) => card(column, key, over[key]))]),
  ),
  decisions: [],
});

/** The board drawn for a view: one entry per column, in order, with its class, its heading and its cards. */
async function board(filled, over) {
  state = { view: view(filled, over), error: null, missing: false, retry() {} };
  const { Pipeline } = await createTree(stubs).load('pipeline/Pipeline.tsx');
  const html = renderToStaticMarkup(h(Pipeline, { projectId: 'p1' })).replaceAll('<!-- -->', '');
  const board = /<div class="pipeline-board">(.*?)<div class="pipeline-panels">/s.exec(html)?.[1] ?? '';
  return [...board.matchAll(/<section class="([^"]*)" data-column="([a-z]+)"[^>]*>(.*?)<\/section>/gs)].map(
    ([, className, column, body]) => ({
      column,
      className,
      heading: /<h3>(.*?)<\/h3>/s.exec(body)?.[1] ?? null,
      cards: [...body.matchAll(/<li /g)].length,
      body,
    }),
  );
}

test('a column with no card is a narrow band that keeps its name and its count, the others keep their cards', async () => {
  const columns = await board({ answer: ['a', 'b'], validate: ['c'], done: ['d'] });
  assert.deepEqual(
    columns.map((column) => column.column),
    COLUMNS,
  );
  const empty = columns.filter((column) => column.className === 'pipeline-column empty').map((column) => column.column);
  assert.deepEqual(empty, ['analysis', 'task', 'queue', 'running']);
  const held = columns.filter((column) => column.className === 'pipeline-column');
  assert.deepEqual(
    held.map((column) => [column.column, column.cards]),
    [
      ['answer', 2],
      ['validate', 1],
      ['done', 1],
    ],
  );
  const analysis = columns[0];
  assert.equal(analysis.heading, 'Analyse <span class="pipeline-count">0</span>');
  assert.equal(analysis.cards, 0);
  assert.doesNotMatch(analysis.body, /pipeline-cards|Rien ici/);
  assert.equal(columns[1].heading, 'Attend ta réponse <span class="pipeline-count">2</span>');
});

test('with a card in every column none is a band, and a column that gets a card stops being one', async () => {
  const full = await board(Object.fromEntries(COLUMNS.map((column) => [column, [`k-${column}`]])));
  assert.deepEqual(
    full.map((column) => column.className),
    COLUMNS.map(() => 'pipeline-column'),
  );
  const next = await board({ queue: ['a'] });
  assert.deepEqual(
    next.filter((column) => !column.className.includes('empty')).map((column) => column.column),
    ['queue'],
  );
});

test('a finished card says when it ended instead of « Prête », a card of the queue keeps saying it is ready', async () => {
  // The server words a finished card « Terminée » (`detail`) and has nothing left to wait for.
  const columns = await board({ queue: ['a'], done: ['d'] }, { a: { rank: 1 }, d: { detail: 'Terminée' } });
  const queue = columns.find((column) => column.column === 'queue');
  const done = columns.find((column) => column.column === 'done');
  assert.match(done.body, /<span class="pipeline-wait none">Terminée il y a 3 h<\/span><\/p>/);
  assert.doesNotMatch(done.body, /Prête/);
  assert.match(queue.body, /<span class="pipeline-wait none">Prête<\/span><\/p>/);
});

/** The board as plain elements (hooks faked, columns expanded one level): what a drag over a column reaches. */
async function columnsOf(filled, over) {
  state = { view: view(filled, over), error: null, missing: false, retry() {} };
  const { react } = fakeReact();
  const { Pipeline } = await createTree(stubs, react).load('pipeline/Pipeline.tsx');
  const tree = Pipeline({ projectId: 'p1' });
  const found = findAll(tree, (node) => typeof node.type === 'function' && typeof node.props.column === 'string');
  return Object.fromEntries(found.map((node) => [node.props.column, node.type(node.props)]));
}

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

test('a card dropped on the column « En file » goes to the end of the queue, the band of an empty queue takes the same drop', async () => {
  moves.length = 0;
  const open = await columnsOf({ queue: ['first', 'second'] }, { first: { rank: 1 }, second: { rank: 2 } });
  assert.equal(open.queue.props.className, 'pipeline-column');
  const over = dragOf('first');
  open.queue.props.onDragOver(over.event);
  assert.equal(over.seen.accepted, 1, 'the open column accepts the drag');
  const dropped = dragOf('first');
  open.queue.props.onDrop(dropped.event);
  await settle();
  assert.equal(dropped.seen.accepted, 1);
  assert.deepEqual(moves, [['first', null]], 'dropped on the column itself, the card goes to the end of the queue');

  // An empty queue is a band: it stays a drop target, and a card that is not in the queue is left where it is.
  moves.length = 0;
  const band = await columnsOf({});
  assert.equal(band.queue.props.className, 'pipeline-column empty');
  assert.equal(typeof band.queue.props.onDragOver, 'function', 'the band accepts a drag over it');
  assert.equal(typeof band.queue.props.onDrop, 'function', 'the band accepts a drop');
  const leftover = dragOf('ghost');
  band.queue.props.onDragOver(leftover.event);
  band.queue.props.onDrop(leftover.event);
  await settle();
  assert.equal(leftover.seen.accepted, 2, 'the band takes the drag and the drop like the open column');
  assert.deepEqual(moves, [], 'a card the queue does not hold is not moved');

  // Only the queue is reordered by hand: no other column, open or band, takes a drop.
  for (const [column, element] of Object.entries(band)) {
    if (column === 'queue') continue;
    assert.equal(element.props.onDrop, undefined, `${column} takes no drop`);
    assert.equal(element.props.onDragOver, undefined, `${column} takes no drag`);
  }
});
