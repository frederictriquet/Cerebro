import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

// [SPEC-UI-13] [SPEC-DP-2] The phone lists the open tasks of a project and starts them. What a task waits for is read
// among the tasks of the machine: a prerequisite of another project holds it back too. Nothing else changes there.

const state = { tasks: [], epics: [], sessions: [], quotaProposals: [] };
const stubs = {
  'store.tsx': { useStore: () => ({ ...state, startTask: async () => ({ id: 'new' }) }) },
  'route.ts': { go() {}, href: (hash) => hash },
};
const { MobileBacklog } = await createTree(stubs).load('mobile/MobileBacklog.tsx');

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}`,
  status: 'todo',
  sessionId: null,
  sourceSessionId: null,
  dependsOn: [],
  execution: { type: 'llm' },
  epicId: null,
  originTaskId: null,
  dueDate: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});
const render = () =>
  renderToStaticMarkup(h(MobileBacklog, { project: { id: 'p', name: 'Atelier', sessionDefaults: {} } }));

test('a task whose prerequisite is open in another project is blocked and cannot be started', () => {
  const foreign = task('foreign', { projectId: 'q', text: 'Ring the alarm' });
  const waiting = task('waiting', { dependsOn: ['foreign'] });
  Object.assign(state, { tasks: [foreign, waiting] });
  const html = render();
  assert.match(html, /task-status blocked">Bloquée/);
  assert.match(html, /Attend : Ring the alarm/);
  assert.doesNotMatch(html, /Démarrer/, 'no start while the prerequisite is open');
  assert.doesNotMatch(html, /Ring the alarm<\/span><\/button>/, 'the tasks of other projects are not listed');
});

test('a task whose run failed says so, why, and is started again', () => {
  const failed = task('failed', { status: 'started', failedRun: { id: 'r1', reason: 'Agent introuvable' } });
  Object.assign(state, { tasks: [failed] });
  const html = render();
  assert.match(html, /task-status waiting">Bloquée/);
  assert.match(html, /La tâche s’est arrêtée\. Agent introuvable/);
  assert.match(html, />Relancer<\/button>/);
});

test('the same task starts once the prerequisite of the other project is finished', () => {
  const foreign = task('foreign', { projectId: 'q', text: 'Ring the alarm', status: 'done' });
  const waiting = task('waiting', { dependsOn: ['foreign'] });
  Object.assign(state, { tasks: [foreign, waiting] });
  const html = render();
  assert.doesNotMatch(html, /Bloquée|Attend :/);
  assert.match(html, /Démarrer/);
});
