import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

// [SPEC-UI-1] [SPEC-UI-3] The bell and the Todo button of the top bar, as the mockup draws them: a mark, the count, and a
// label that the stylesheet drops under 1700 px.
let sessions = [];
let todos = { remaining: 0, loadError: null };
const stubs = {
  'attention/AttentionPanel.tsx': { AttentionPanel: () => null },
  // What it counts besides the sessions: tests/attention-tasks-ui.test.mjs.
  'attention/useWaiting.ts': { useWaiting: () => ({ held: [], tasks: [], count: 0 }) },
  'pipeline/usePipeline.ts': { usePipeline: () => ({ view: null, error: null, missing: false }) },
  'frame/Popover.tsx': { Popover: ({ trigger }) => trigger({ open: false, toggle() {}, panelId: 'panel' }) },
  'store.tsx': { useStore: () => ({ sessions }) },
  'todos-state.tsx': { useTodos: () => todos },
  'frame/TodoPanel.tsx': { TodoPanel: () => null },
};
const tree = createTree(stubs);
const { BellButton } = await tree.load('frame/BellButton.tsx');
const { TodoButton } = await tree.load('frame/TodoButton.tsx');
const session = (status, extra = {}) => ({ status, attention: false, pendingFindings: 0, ...extra });

test('the bell shows its count, tints on a question and always carries its label', () => {
  sessions = [];
  const calm = renderToStaticMarkup(h(BellButton, { activeSessionId: null }));
  assert.match(calm, /class="topbar-button bell-button"/);
  assert.doesNotMatch(calm, /topbar-count/);
  assert.match(calm, /<span class="topbar-label">à traiter<\/span><\/button>/);
  sessions = [session('waiting'), session('idle', { attention: true })];
  const busy = renderToStaticMarkup(h(BellButton, { activeSessionId: null }));
  assert.match(busy, /class="topbar-button bell-button alert waiting"/);
  assert.match(busy, /<span class="topbar-count">2<\/span><span class="topbar-label">à traiter<\/span>/);
});

test('the Todo button has a check mark, a label and the number still to do in bold', () => {
  todos = { remaining: 0, loadError: null };
  const empty = renderToStaticMarkup(h(TodoButton));
  assert.match(
    empty,
    /<svg[^>]*><path d="m5 12\.5 4\.5 4\.5L19 7"><\/path><\/svg><span class="topbar-label">Todo<\/span><\/button>/,
  );
  assert.doesNotMatch(empty, /topbar-total/);
  todos = { remaining: 5, loadError: null };
  const some = renderToStaticMarkup(h(TodoButton));
  assert.match(some, /<span class="topbar-label">Todo<\/span><b class="topbar-total">5<\/b>/);
  assert.match(some, /aria-label="Todo : 5 à faire"/);
  todos = { remaining: 5, loadError: 'Lecture impossible' };
  assert.match(
    renderToStaticMarkup(h(TodoButton)),
    /class="topbar-button todo-button failed"[^>]*title="Lecture impossible"/,
  );
});
