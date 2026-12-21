import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { gutter } from '../web/src/backlog/gutter.ts';
import { createTree, fakeReact, h } from './fixtures/component-harness.mjs';

// [SPEC-DP-3] The « Dép. » gutter, cell by cell: what a row draws from the model, and the folds of the epics the list keeps.

const reads = [];
const writes = [];
const folded = new Set();
const stubs = {
  'storage.ts': {
    readFlag: (key, fallback) => {
      reads.push(key);
      return folded.has(key) || fallback;
    },
    writeFlag: (key, value) => writes.push([key, value]),
  },
};
const real = createTree(stubs);
const { GutterCell, GutterGap } = await real.load('backlog/DepGutter.tsx');

const task = (id, over = {}) => ({ id, projectId: 'p', text: `Task ${id}`, status: 'todo', dependsOn: [], ...over });
const line = (id) => ({ key: id, tasks: [id] });
const cell = (g, row, shape) => renderToStaticMarkup(h(GutterCell, { gutter: g, row, shape }));
const spans = (html, kind) => [...html.matchAll(new RegExp(`<span class="dep-${kind}([^"]*)"([^>]*)></span>`, 'g'))];

test('a lane that only passes by runs the whole height of the row, a pixel into the borders above and below', () => {
  const g = gutter([line('a'), line('b'), line('c')], [task('a'), task('b'), task('c', { dependsOn: ['a'] })], 'p');
  const html = cell(g, 'b');
  assert.match(html, /^<td class="dep-gutter" aria-hidden="true">/);
  assert.match(
    html,
    /<span class="dep-lane blocking" data-lane="0" data-part="through" style="left:26px;top:-1px;bottom:-1px"><\/span>/,
  );
  assert.equal(spans(html, 'stub').length, 0, 'nothing joins a row that is no end');
  assert.ok(!html.includes('dep-node'));
});

test('the row of the prerequisite starts its lane at its middle, the one of the dependent ends it there, with the arrow', () => {
  const g = gutter([line('a'), line('b')], [task('a'), task('b', { dependsOn: ['a'] })], 'p');
  const first = cell(g, 'a');
  assert.match(first, /data-lane="0" data-part="first" style="left:26px;top:50%;bottom:-1px"/);
  assert.match(
    first,
    /<span class="dep-stub blocking prerequisite" data-lane="0" style="left:18px;width:8px;top:50%"><\/span>/,
  );
  assert.match(first, /<span class="dep-node task" style="left:14px"><\/span>/);
  const last = cell(g, 'b');
  assert.match(last, /data-lane="0" data-part="last" style="left:26px;top:-1px;bottom:50%"/);
  assert.match(last, /<span class="dep-stub blocking dependent" data-lane="0"/);
});

test('a lane is faded once what it waits for is finished, and the lanes are 5 px apart', () => {
  const tasks = [task('a', { status: 'done' }), task('b'), task('c', { dependsOn: ['a', 'b'] })];
  const g = gutter([line('a'), line('b'), line('c')], tasks, 'p');
  const html = cell(g, 'c');
  assert.equal(spans(html, 'lane').length, 2);
  // The shorter link, b to c, takes the lane next to the rows.
  assert.match(html, /dep-lane blocking" data-lane="0"[^>]*left:26px/);
  assert.match(html, /dep-lane satisfied" data-lane="1"[^>]*left:31px/);
  assert.match(html, /dep-stub blocking dependent" data-lane="0"/);
  assert.match(html, /dep-stub satisfied dependent" data-lane="1"/);
});

test('the ends of one row are spread around its middle, so that their stubs do not overlap', () => {
  const tasks = [task('a'), task('b'), task('hub', { dependsOn: ['a', 'b'] })];
  const g = gutter([line('a'), line('b'), line('hub')], tasks, 'p');
  const tops = [...cell(g, 'hub').matchAll(/<span class="dep-stub[^"]*" data-lane="\d" style="[^"]*top:([^"]*)"/g)].map(
    ([, top]) => top,
  );
  assert.deepEqual(tops, ['calc(50% - 2.5px)', 'calc(50% + 2.5px)']);
  // The lane of an end that sits lower in its row stops lower: top of a first piece, bottom of a last one.
  assert.match(cell(g, 'hub'), /data-part="last" style="left:26px;top:-1px;bottom:calc\(50% \+ 2.5px\)"/);
  assert.match(cell(g, 'hub'), /data-part="last" style="left:31px;top:-1px;bottom:calc\(50% - 2.5px\)"/);
});

test('the lanes that start on one row start at its middle, spread when there are several', () => {
  const tasks = [task('a'), task('b', { dependsOn: ['a'] }), task('c', { dependsOn: ['a'] })];
  const g = gutter([line('a'), line('b'), line('c')], tasks, 'p');
  const html = cell(g, 'a');
  assert.match(html, /data-lane="0" data-part="first" style="left:26px;top:calc\(50% - 2.5px\);bottom:-1px"/);
  assert.match(html, /data-lane="1" data-part="first" style="left:31px;top:calc\(50% \+ 2.5px\);bottom:-1px"/);
});

test('a folded epic stands for its tasks with a square node; a diamond marks a prerequisite of another project', () => {
  const tasks = [task('x'), task('t', { epicId: 'E', dependsOn: ['x'] })];
  const g = gutter([line('x'), { key: 'E', tasks: ['t'] }], tasks, 'p');
  assert.match(cell(g, 'E', 'epic'), /<span class="dep-node epic" style="left:14px"><\/span>/);
  assert.match(cell(g, 'x'), /<span class="dep-node task"/);
  const other = [task('f', { projectId: 'q' }), task('g', { projectId: 'q', status: 'done' })];
  const waiting = gutter(
    [line('a'), line('b')],
    [...other, task('a', { dependsOn: ['f'] }), task('b', { dependsOn: ['g'] })],
    'p',
  );
  assert.match(
    cell(waiting, 'a'),
    /<span class="dep-external blocking" title="Attend une tâche d’un autre projet"><\/span>/,
  );
  assert.match(
    cell(waiting, 'b'),
    /<span class="dep-external satisfied" title="Dépend d’une tâche terminée d’un autre projet"><\/span>/,
  );
  assert.match(cell(waiting, 'a'), /dep-node task/, 'the diamond comes with the node of the row');
  assert.equal(spans(cell(waiting, 'a'), 'lane').length, 0, 'no lane: the other task is in another table');
});

test('a row that is not in the model draws nothing; the note under a row draws what runs under it', () => {
  const g = gutter([line('a'), line('b')], [task('a'), task('b', { dependsOn: ['a'] })], 'p');
  assert.equal(cell(g, 'unknown'), '<td class="dep-gutter" aria-hidden="true"></td>');
  const gap = renderToStaticMarkup(h(GutterGap, { gutter: g, after: 'a' }));
  assert.match(gap, /data-part="through" style="left:26px;top:-1px;bottom:-1px"/);
  assert.ok(!gap.includes('dep-node') && !gap.includes('dep-stub'), 'a gap has no end');
  assert.equal(
    renderToStaticMarkup(h(GutterGap, { gutter: g, after: 'b' })),
    '<td class="dep-gutter" aria-hidden="true"></td>',
  );
});

test('with many lanes they come closer so that the last one stays in the column', () => {
  const ids = Array.from({ length: 9 }, (_, index) => `t${index}`);
  const tasks = [...ids.map((id) => task(id)), task('hub', { dependsOn: ids })];
  const g = gutter([...ids.map(line), line('hub')], tasks, 'p');
  assert.equal(g.lanes, 9);
  const lefts = [
    ...cell(g, 'hub').matchAll(/<span class="dep-lane[^"]*" data-lane="\d" data-part="last" style="left:([\d.]+)px/g),
  ].map(([, left]) => Number(left));
  assert.equal(lefts.length, 9);
  assert.equal(lefts[0], 26);
  assert.ok(lefts.at(-1) <= 54 + 1e-9, 'inside the 56 px column');
  assert.ok(lefts[1] - lefts[0] < 5, 'closer than 5 px');
});

// ---- the folds the list keeps

const foldsOf = async (states = []) => {
  const fake = fakeReact(states);
  const { useEpicFolds, foldKey } = await createTree(stubs, fake.react).load('backlog/folds.ts');
  return { ...useEpicFolds(), foldKey, updates: fake.updates };
};

test('an epic is folded as this browser kept it, until the page changes it', async () => {
  reads.length = 0;
  folded.clear();
  folded.add('cerebro.epicCollapsed.e');
  const { isFolded, foldKey } = await foldsOf();
  assert.equal(foldKey('e'), 'cerebro.epicCollapsed.e');
  assert.equal(isFolded('e'), true);
  assert.equal(isFolded('f'), false, 'an epic never folded is open');
  assert.deepEqual(reads, ['cerebro.epicCollapsed.e', 'cerebro.epicCollapsed.f']);
  const changed = await foldsOf([
    new Map([
      ['e', false],
      ['f', true],
    ]),
  ]);
  assert.equal(changed.isFolded('e'), false, 'what the page changed prevails over the storage');
  assert.equal(changed.isFolded('f'), true);
});

test('folding or unfolding an epic is kept by the browser for that epic, and told to the list', async () => {
  writes.length = 0;
  const { setFolded, updates } = await foldsOf([new Map([['f', true]])]);
  setFolded('e', true);
  assert.deepEqual(writes, [['cerebro.epicCollapsed.e', true]]);
  assert.equal(updates.length, 1);
  const next = updates[0].value;
  assert.deepEqual(
    [...next],
    [
      ['f', true],
      ['e', true],
    ],
    'the others keep what they were',
  );
  setFolded('f', false);
  assert.deepEqual(writes.at(-1), ['cerebro.epicCollapsed.f', false]);
  assert.equal(updates[1].value.get('f'), false);
});
