import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

// [SPEC-PL-10] The board of the Pipeline screen: a column with no card is a narrow band that keeps its name and its
// count, the columns that hold cards share the width.
globalThis.window = { location: { hash: '' } };
const nothing = async () => {};
let state = null;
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
    moveInQueue: nothing,
    retryRun: nothing,
    setSuspended: nothing,
    validateRun: nothing,
  },
  'pipeline/SplitPanel.tsx': { SplitPanel: () => null },
  'pipeline/OtherMachines.tsx': { OtherMachines: () => null },
  'pipeline/usePipeline.ts': { usePipeline: () => state },
};

const card = (column, key) => ({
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
});
const COLUMNS = ['analysis', 'answer', 'task', 'queue', 'running', 'validate', 'done'];
const view = (filled) => ({
  generatedAt: 0,
  launch: { state: 'on', error: null },
  places: { machine: { used: 0, max: 2 }, projects: [] },
  waitingForYou: 0,
  blockedSubtasks: 0,
  nextPlace: null,
  columns: Object.fromEntries(
    COLUMNS.map((column) => [column, (filled[column] ?? []).map((key) => card(column, key))]),
  ),
  decisions: [],
});

/** The board drawn for a view: one entry per column, in order, with its class, its heading and its cards. */
async function board(filled) {
  state = { view: view(filled), error: null, missing: false, retry() {} };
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
