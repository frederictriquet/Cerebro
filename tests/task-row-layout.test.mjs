import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// [SPEC-DP-3] [SPEC-UI-15] The layout of a row of the Liste lives in the stylesheet: the title first (what comes with it is
// cut before it, the session down to its state dot) and the columns State, Due date and Execution as wide as their
// content. A browser decides what that looks like, and the figures of the real page are measured in Chrome (see the
// report of step E of lot 3); what these tests hold is the contract the rules rely on, so that a later edit cannot undo
// it without a test saying so.

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const backlogCss = read('../web/src/backlog/backlog.css');
const stylesCss = read('../web/src/styles.css');

// The declarations that apply to exactly this selector, the later block winning.
function rule(css, selector) {
  const declarations = {};
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(',').some((s) => s.trim() === selector)) continue;
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon > 0) declarations[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
    }
  }
  return declarations;
}

// The shrink factor of a flex item: the `flex-shrink` declaration when it has one, else the second number of `flex`.
const shrink = (declarations) =>
  Number(declarations['flex-shrink'] ?? declarations.flex?.split(/\s+/)[1] ?? Number.NaN);
const px = (value) => Number.parseFloat(value);

const TITLE = '.task-cell .task-line-title';
const COMPLEMENT = '.task-cell .task-line-meta > *';
const SESSION = '.task-cell .task-line-meta > .task-session';
const BLOCKERS = '.task-cell .task-line-meta > .task-blockers';

test('the complement of a title gives room before the title does, and the session before the rest', () => {
  const title = shrink(rule(backlogCss, TITLE));
  const complement = shrink(rule(backlogCss, COMPLEMENT));
  const session = shrink(rule(backlogCss, SESSION));
  assert.ok(title > 0, 'the title still shrinks, last');
  // A share of the deficit that the flex algorithm takes from an item is its factor times its size: with factors this far
  // apart the title (resp. the rest) gives up under a hundredth of a pixel while the others still have room to give.
  assert.ok(complement / title >= 10_000, 'the tags, the delegation and « Attend : … » shrink long before the title');
  assert.ok(session / complement >= 10_000, 'the session shrinks long before them');
});

test('what comes with a title takes part in the line of the title, and each keeps a minimum', () => {
  assert.equal(rule(backlogCss, '.task-cell .task-line-meta').display, 'contents', 'no box of its own: one flex line');
  // The minima are per item, since the box that held them is gone: the dot of the session stays whole, « Attend : … »
  // keeps a stub, the tags too; the title has none and is cut to whatever is left.
  assert.ok(px(rule(backlogCss, SESSION)['min-width']) >= 14, 'the dot of the session (14 px for a question mark)');
  assert.ok(px(rule(backlogCss, BLOCKERS)['min-width']) > px(rule(backlogCss, COMPLEMENT)['min-width']));
  assert.ok(px(rule(backlogCss, COMPLEMENT)['min-width']) > 0, 'a tag is not cut to nothing');
  assert.equal(rule(backlogCss, '.task-line-title')['min-width'], '0');
  assert.equal(rule(backlogCss, '.task-line-main')['min-width'], '0');
});

test('the session of a row is its state dot, and its title only when the link can hold it whole', () => {
  const link = rule(backlogCss, SESSION);
  assert.equal(link.display, 'flex');
  assert.equal(link['flex-wrap'], 'wrap', 'the title wraps under the dot as soon as the link is narrower than both');
  assert.equal(link.height, '1lh', 'the link is one line high, which hides what wrapped');
  assert.equal(
    link['max-width'],
    'none',
    'the cap is on the title: a link cut by it would hide the title it could show',
  );
  assert.equal(rule(backlogCss, '.task-cell .task-session-title').flex, 'none', 'the title never shrinks, it wraps');
  assert.ok(rule(backlogCss, '.task-cell .task-session-title')['max-width'], 'a long title is cut like the tags');
  // The first line keeps the height of a line even when only the dot is on it.
  assert.equal(rule(backlogCss, '.task-cell .task-session::before').height, '1lh');
  // The link is a link whose tooltip names the session: its box stays, only its text goes.
  assert.equal(rule(stylesCss, '.task-session').overflow, 'hidden');
  assert.equal(rule(stylesCss, '.task-session-title')['min-width'], '0');
});

test('the columns State, Due date and Execution are as wide as their content, « Tâche » takes the rest', () => {
  assert.equal(
    rule(backlogCss, '.task-table')['table-layout'],
    undefined,
    'not a fixed layout: it cannot fit a content',
  );
  // 1 % is less than any content, so the content decides; the sections of « Tâche » replace it with their shared width.
  for (const column of ['triage', 'due', 'execution']) {
    assert.equal(
      rule(backlogCss, `.task-table .col-${column}`).width,
      `var(--col-${column}, 1%)`,
      `.col-${column}: the width the sections share, else less than any content`,
    );
  }
  assert.equal(rule(backlogCss, '.task-table .col-task').width, undefined, '« Tâche » has no width of its own');
  for (const column of ['.col-gutter', '.col-code', '.col-actions']) {
    assert.match(rule(backlogCss, `.task-table ${column}`).width, /^\d+px$/, `${column} keeps a width of its own`);
  }
  for (const cell of ['.task-triage', '.task-due', '.task-execution']) {
    assert.equal(
      rule(backlogCss, `.task-table ${cell}`)['white-space'],
      'nowrap',
      `${cell}: its content does not wrap`,
    );
  }
  assert.equal(rule(backlogCss, '.task-table th')['white-space'], 'nowrap', 'nor does a heading');
});

test('what spans the table or fills « Tâche » adds nothing to the width of the columns', () => {
  for (const content of ['.task-table .task-line-main', '.task-table .epic-line-body', '.task-table .epic-note p']) {
    assert.equal(rule(backlogCss, content).contain, 'inline-size', `${content}: cut to the room the columns leave`);
  }
});

// [SPEC-DP-3] With the inspector open on a laptop screen the table is short of room: the title keeps its place (28
// characters at least on the test base), so the Exécution column leaves the table first (the inspector says what it
// says), then the button of the row (« Traiter dans une session… » is as long as a column, and the inspector has it too).
test('short of room, the Exécution column leaves the table first, then the button of the row', () => {
  assert.equal(rule(backlogCss, '.task-table-wrap').container, 'task-table / inline-size', 'the table is measured');
  const queries = [...backlogCss.matchAll(/@container task-table \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/g)].map(
    ([, width, body]) => ({ width: Number(width), body }),
  );
  assert.equal(queries.length, 2);
  const hiding = (selectors) =>
    queries.find((query) => selectors.every((selector) => rule(query.body, selector).display === 'none'));
  const execution = hiding([
    '.task-table .col-execution',
    '.task-table .col-head-execution',
    '.task-table td.task-execution',
  ]);
  const actions = hiding(['.task-table .col-actions', '.task-table .col-head-actions', '.task-table td.task-actions']);
  assert.ok(execution, 'the column, its heading and its cells go together');
  assert.ok(actions, 'so do the column, the heading and the cells of the buttons');
  assert.ok(execution.width > actions.width, 'the Exécution column goes at a width where the button still stays');
  const table = readFileSync(new URL('../web/src/backlog/TaskTable.tsx', import.meta.url), 'utf8');
  assert.match(table, /className="col-head-execution"/, 'the heading of Exécution carries the class the query hides');
  assert.match(table, /className="col-head-actions"/, 'so does the heading of the buttons');
});
