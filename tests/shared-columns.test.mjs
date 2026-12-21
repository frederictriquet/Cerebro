import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createTree } from './fixtures/component-harness.mjs';

// [SPEC-DP-3] In the scope « Tous » the project sections are tables of their own, and their columns State, Due date
// and Execution share one width, the widest content of any section on screen, so that their headers line up. What a
// browser measures is checked in Chrome (see the report of step E of lot 3); these tests hold the calculation, which
// cells it reads and which tables it leaves out, and the stylesheet the shared widths go through.

const { SHARED_COLUMNS, measureSharedColumns, sharedWidth } = await createTree({}).load('backlog/shared-columns.ts');
const [STATE, TRIAGE, DUE, EXECUTION] = SHARED_COLUMNS;

// A table that answers the two queries the measure makes: its header cells and the cells of a column, by selector.
const table = ({ head = [], cells = {}, shown = true } = {}) => ({
  getClientRects: () => (shown ? [{}] : []),
  querySelectorAll: (selector) => (selector === 'thead th' ? head : (cells[selector] ?? [])),
});
const cell = (width) => ({ width });
const rootOf = (...tables) => ({ querySelectorAll: (selector) => (selector === '.task-table' ? tables : []) });
const widthOf = (element) => element.width;
// A table with a header and some cells in each of the four columns.
const sample = (widths, { shown = true } = {}) =>
  table({
    shown,
    head: [cell(0), cell(0), cell(0), ...widths.map(([head]) => cell(head))],
    cells: Object.fromEntries(SHARED_COLUMNS.map((column, i) => [column.cells, widths[i].slice(1).map(cell)])),
  });

test('the shared width is the widest cell, up to the 64th of a pixel, and none without a cell', () => {
  assert.equal(sharedWidth([]), null);
  assert.equal(sharedWidth([85]), 85, 'a width a browser lays out stays as it is');
  assert.equal(sharedWidth([78.25, 91.5, 85]), 91.5);
  assert.equal(sharedWidth([91.5 + 1e-9]), 91.515625, 'a rounding error of the measure is taken up, never cut');
  const narrow = sharedWidth([91.6]);
  assert.ok(narrow >= 91.6 && narrow < 91.6 + 1 / 64, `${narrow}: the content fits, with less than a 64th to spare`);
});

test('the four columns share the widest width found in any table, the heading of the column counting too', () => {
  const root = rootOf(
    sample([
      [60, 91.6, 70],
      [50, 120],
      [80, 151.2],
      [75, 115.5, 100],
    ]),
    sample([
      [60, 85],
      [50, 110],
      [80, 85],
      [75, 105.8],
    ]),
    sample([[60, 78.4], [55.5, 100], [90.2, 85], [75]]),
  );
  assert.deepEqual(measureSharedColumns(root, widthOf), [91.609375, 120, 151.203125, 115.5]);
  assert.deepEqual(measureSharedColumns(rootOf(sample([[60], [40], [90.25], [75]])), widthOf), [60, 40, 90.25, 75]);
});

test('a table that is not shown, or no table at all, gives no width', () => {
  const hidden = sample(
    [
      [300, 300],
      [300, 300],
      [300, 300],
      [300, 300],
    ],
    { shown: false },
  );
  const visible = sample([
    [60, 70],
    [45, 55],
    [80, 90],
    [75, 100],
  ]);
  assert.deepEqual(
    measureSharedColumns(rootOf(hidden, visible), widthOf),
    [70, 55, 90, 100],
    'a hidden one measures zero',
  );
  assert.deepEqual(measureSharedColumns(rootOf(hidden), widthOf), [null, null, null, null]);
  assert.deepEqual(measureSharedColumns(rootOf(), widthOf), [null, null, null, null]);
});

test('each column reads the header and the cells of its own position', () => {
  assert.deepEqual(
    SHARED_COLUMNS.map(({ head }) => head),
    [3, 4, 5, 6],
    'State, Triage, Due date and Execution follow the gutter, the code and « Tâche »',
  );
  assert.deepEqual(
    SHARED_COLUMNS.map(({ cells }) => cells),
    ['td.task-state', 'td.task-triage', 'td.task-due', 'td.task-execution'],
  );
  assert.deepEqual(
    SHARED_COLUMNS.map(({ property }) => property),
    ['--col-state', '--col-triage', '--col-due', '--col-execution'],
  );
  const columns = (widths) => measureSharedColumns(rootOf(widths), widthOf);
  const only = (index, width) =>
    table({
      head: [cell(0), cell(0), cell(0), ...[0, 1, 2, 3].map((i) => cell(i === index ? width : 0))],
      cells: { [SHARED_COLUMNS[index].cells]: [cell(width)] },
    });
  for (const index of [0, 1, 2, 3]) {
    const expected = [0, 1, 2, 3].map((i) => (i === index ? 50 : 0));
    assert.deepEqual(columns(only(index, 50)), expected, `${SHARED_COLUMNS[index].property} reads its own column`);
  }
  assert.ok(STATE && TRIAGE && DUE && EXECUTION);
});

test('the columns read the shared width, which a project alone has not: its content decides', () => {
  const css = readFileSync(new URL('../web/src/backlog/backlog.css', import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );
  for (const { property } of SHARED_COLUMNS) {
    const column = property.replace('--col-', '.col-');
    const rule = new RegExp(
      `\\.task-table ${column.replace('.', '\\.')}\\s*\\{[^}]*width:\\s*var\\(${property}, 1%\\)`,
    );
    assert.match(css, rule, `${column}: the shared width, else 1 % (the content decides)`);
  }
  assert.match(
    css,
    /\.project-sections\s*\{[^}]*display:\s*contents/,
    'the element that carries the widths takes no box: the sections stay what they were for the layout',
  );
});
