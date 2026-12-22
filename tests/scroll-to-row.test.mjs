import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree } from './fixtures/component-harness.mjs';

// [SPEC-UI-4] « Aujourd'hui » opens on the line of the current hour, with what came before it above.
const { scrollToRow } = await createTree({}).load('home/scroll-to-row.ts');

const rect = (top) => ({ getBoundingClientRect: () => ({ top }) });
const body = ({ top, scrollTop, clientHeight }) => ({ ...rect(top), scrollTop, clientHeight });

test('the row goes a third of the way down the visible height of the body', () => {
  // The body starts at y = 100 and shows 300 px; the row is 500 px below its top: it is at 600, in the list at 500.
  const panel = body({ top: 100, scrollTop: 0, clientHeight: 300 });
  scrollToRow(rect(600), panel);
  assert.equal(panel.scrollTop, 500 - 100);
});

test('the scroll adds to what the body already scrolled and never goes above the start', () => {
  const scrolled = body({ top: 100, scrollTop: 250, clientHeight: 300 });
  scrollToRow(rect(400), scrolled);
  assert.equal(scrolled.scrollTop, 250 + 300 - 100);
  // A row near the top of the list does not scroll at all.
  const top = body({ top: 100, scrollTop: 0, clientHeight: 300 });
  scrollToRow(rect(130), top);
  assert.equal(top.scrollTop, 0);
});
