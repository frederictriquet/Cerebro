import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// [SPEC-UI-7] [SPEC-UI-8] The Agenda, the Topics and the Git spaces give the pane the whole height and every panel
// scrolls by itself, as the Réglages do. The rules stand in a media query that says from which width: narrower, the
// page scrolls as it always did.

const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

/** The text between the braces that follow `head` (the first match), braces balanced. */
function block(source, head) {
  const start = source.indexOf(head);
  assert.notEqual(start, -1, `${head} is in the file`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}' && --depth === 0) return source.slice(open + 1, index);
  }
  throw new Error(`${head} is not closed`);
}

/** The declarations of the rule `selector` in `source`, as « property: value » lines (white space is not compared). */
function rule(source, selector) {
  const flat = ` ${source.replace(/\s+/g, ' ')}`;
  const wanted = ` ${selector.replace(/\s+/g, ' ')} {`;
  // The rule starts after another one, a comment or the opening of a block: `a, b {` does not answer for `b`.
  let start = flat.indexOf(wanted);
  while (start !== -1 && !['', '}', '{', '/'].includes(flat.slice(0, start).trimEnd().slice(-1))) {
    start = flat.indexOf(wanted, start + 1);
  }
  assert.notEqual(start, -1, `the rule ${selector} is there`);
  return block(flat.slice(start), wanted)
    .split(';')
    .map((line) => line.trim())
    .filter(Boolean);
}

test('the Agenda: side by side (1101 px and more) the left column, the grid and the inspector scroll by themselves', async () => {
  const css = await read('agenda/agenda.css');
  const wide = block(css, '@media (min-width: 1101px)');
  assert.deepEqual(rule(wide, '.pane.padded:has(.agenda-space)'), ['padding: 8px', 'overflow: hidden']);
  assert.ok(rule(wide, '.view-tab-panel:has(> .agenda-space)').includes('min-height: 0'));
  assert.deepEqual(rule(wide, '.agenda-space'), [
    'display: flex',
    'flex: 1',
    'flex-direction: column',
    'min-height: 0',
  ]);
  const split = rule(wide, '.agenda-space .space-split');
  for (const line of ['flex: 1', 'align-items: stretch', 'grid-template-rows: minmax(0, 1fr)', 'min-height: 0'])
    assert.ok(split.includes(line), line);
  const panels = rule(
    wide,
    '.agenda-space .space-split > .agenda-side,\n  .agenda-space .space-split > .agenda-main,\n  .agenda-space .space-split > .space-inspector',
  );
  for (const line of ['position: static', 'max-height: none', 'min-height: 0', 'overflow-y: auto'])
    assert.ok(panels.includes(line), line);
  // The heads of the days stay at the top of the grid panel; the grid itself clips, it does not scroll.
  const heads = rule(wide, '.agenda-main .ag-corner,\n  .agenda-main .ag-head');
  for (const line of ['position: sticky', 'top: 0']) assert.ok(heads.includes(line), line);
  assert.ok(rule(css, '.agenda-grid').includes('overflow: clip'));
  // Stacked, nothing of it applies: the pane keeps its padding and the page scrolls.
  const rest = css.replace(`@media (min-width: 1101px) {${wide}}`, '');
  assert.doesNotMatch(rest, /has\(\.agenda-space\)/);
  assert.match(block(rest, '@media (max-width: 1100px) {\n  .pane.padded:has(.agenda-editor)'), /padding-bottom: 0/);
});

test('the Git space: with the inspector in its own column the sections and the inspector scroll by themselves', async () => {
  const css = await read('git/git-space.css');
  assert.deepEqual(rule(css, '.pane.padded:has(.git-split > .git-side)'), ['padding: 8px', 'overflow: hidden']);
  assert.ok(rule(css, '.view-tab-panel:has(> .git-space > .git-split > .git-side)').includes('min-height: 0'));
  const split = rule(css, '.git-split:has(> .git-side)');
  for (const line of ['flex: 1', 'align-items: stretch', 'grid-template-rows: minmax(0, 1fr)', 'min-height: 0'])
    assert.ok(split.includes(line), line);
  assert.ok(rule(css, '.git-split > .git-main').includes('overflow-y: auto'));
  assert.ok(rule(css, '.git-split > .git-side').includes('overflow: hidden'));
  const inspector = rule(css, '.git-split > .git-side .git-inspector');
  for (const line of ['position: static', 'height: 100%', 'max-height: none'])
    assert.ok(inspector.includes(line), line);
});

test('Topics: wide (1361 px and more) four columns, the header over two of them, and each panel scrolls by itself', async () => {
  const css = await read('topics/topics.css');
  const wide = block(css, '@media (min-width: 1361px)');
  assert.deepEqual(rule(wide, '.pane.padded:has(.topics-layout)'), ['padding: 8px', 'overflow: hidden']);
  const layout = rule(wide, '.topics-layout');
  assert.ok(layout.includes('grid-template-columns: clamp(260px, 18vw, 310px) minmax(0, 1fr)'));
  assert.ok(layout.includes('grid-template-rows: minmax(0, 1fr)'));
  assert.ok(rule(wide, '.topics-side').includes('overflow-y: auto'));
  const detail = rule(wide, '.topic-detail');
  assert.ok(
    detail.includes('grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) clamp(298px, calc(20vw + 8px), 348px)'),
    'the synthesis, the chronology and the panel of the links',
  );
  assert.ok(detail.includes('grid-template-rows: auto minmax(0, 1fr)'));
  assert.deepEqual(rule(wide, '.topic-detail-cols'), ['display: contents']);
  assert.ok(rule(wide, '.topic-detail-top').includes('grid-column: 1 / 3'), 'the header spans the two columns');
  assert.ok(
    rule(wide, '.topic-inspector').includes('grid-row: 1 / 3'),
    'the panel of the links is as tall as the detail',
  );
  for (const panel of ['.topic-synthesis', '.topic-timeline-body', '.topic-inspector-body'])
    assert.ok(rule(wide, panel).includes('overflow-y: auto'), `${panel} scrolls`);
  // The bar of the filters and the tabs are not in a scrolling element: they stay at the top.
  assert.ok(!rule(wide, '.topic-timeline-bar').some((line) => line.startsWith('overflow')));
  // Narrow, the three stack in one column and the page scrolls.
  const rest = css.replace(`@media (min-width: 1361px) {${wide}}`, '');
  assert.ok(rule(rest, '.topic-detail-cols').includes('grid-template-columns: minmax(0, 1fr)'));
  assert.doesNotMatch(rest, /has\(\.topics-layout\)/);
});
