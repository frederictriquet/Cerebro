import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, expand, fakeReact, findAll, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] A running command hides the « Traiter » button of its task, whichever task the inspector is on: the
// list mounts a tracker for every command task, which reads the runs like the details of the inspector do.

const store = { connected: true, runPollMs: 5000 };
const polls = [];
const handlers = [];
const refreshed = [];
const requests = [];
const marked = [];
const stubs = {
  'store.tsx': {
    useStore: () => store,
    useRunEvents: (handler) => {
      handlers.push(handler);
    },
  },
  'polling.tsx': {
    usePolling: (_fetch, intervalMs, options) => {
      polls.push({ intervalMs, options });
      return async () => {
        refreshed.push(true);
      };
    },
  },
  'api.ts': {
    api: async (path, init) => {
      requests.push([path, init?.method]);
      return {};
    },
    apiParsed: async () => [],
    markOperationSeen: (id) => {
      marked.push(id);
    },
  },
};

async function load(states = []) {
  polls.length = 0;
  handlers.length = 0;
  refreshed.length = 0;
  requests.length = 0;
  marked.length = 0;
  const fake = fakeReact(states);
  const exports = await createTree(stubs, fake.react).load('backlog/CommandRunView.tsx');
  return { ...exports, updates: fake.updates };
}
const task = { id: 't', text: 'Run it', execution: { type: 'command', commandId: 'c', completion: 'manual' } };
const run = (over = {}) => ({ id: 'r1', taskId: 't', status: 'running', ...over });

test('the tracker draws nothing and reads the runs at the interval of the machine', async () => {
  store.runPollMs = 5000;
  const { CommandRunTracker } = await load();
  assert.equal(CommandRunTracker({ task, onActive: () => {} }), null);
  assert.equal(polls.length, 1);
  assert.deepEqual([polls[0].intervalMs, polls[0].options.enabled], [5000, true]);
  store.runPollMs = null;
  const { CommandRunTracker: Quiet } = await load();
  Quiet({ task, onActive: () => {} });
  assert.deepEqual([polls[0].intervalMs, polls[0].options.enabled], [0, false], 'a machine that broadcasts events');
  store.runPollMs = 5000;
});

test('the tracker tells whether the latest run is running, from what it reads and from the events', async () => {
  const { CommandRunTracker, updates } = await load();
  const heard = [];
  CommandRunTracker({ task, onActive: (active) => heard.push(active) });
  const { onData } = polls[0].options;
  onData([run()]);
  onData([run({ status: 'succeeded' }), run({ id: 'older' })]);
  onData([]);
  assert.deepEqual(heard, [true, false, false]);
  heard.length = 0;
  const [listen] = handlers;
  listen({ type: 'command-run', run: run({ id: 'r2' }) });
  assert.deepEqual(heard, [true]);
  assert.deepEqual(
    updates.at(-1).value,
    [{ ...run({ id: 'r2' }), output: '' }],
    'a new run is put first, without output',
  );
  assert.deepEqual(refreshed, [], 'a running command is not read again');
  listen({ type: 'command-run', run: run({ id: 'r2', status: 'failed' }) });
  assert.deepEqual(heard, [true, false]);
  assert.equal(refreshed.length, 1, 'a finished one is read again, for its output');
  listen({ type: 'command-run', run: run({ taskId: 'other' }) });
  listen({ type: 'session', session: {} });
  assert.deepEqual(heard, [true, false], 'another task or another kind of event');
});

test('an event about the run already known updates its status and keeps its output', async () => {
  const known = { ...run({ id: 'r2' }), output: 'kept' };
  const { CommandRunTracker, updates } = await load([[known]]);
  CommandRunTracker({ task, onActive: () => {} });
  handlers[0]({ type: 'command-run', run: run({ id: 'r2', status: 'failed' }) });
  assert.deepEqual(updates.at(-1).value, [{ ...known, status: 'failed' }]);
});

test('the details of the inspector read the output every second while the command runs and the details are open', async () => {
  const running = { ...run(), output: 'line', startedAt: 1, finishedAt: null, exitCode: null, command: 'make' };
  const opened = await load([true, [running]]);
  opened.CommandRunView({ task });
  assert.equal(polls[0].intervalMs, 1000);
  const closed = await load([false, [running]]);
  closed.CommandRunView({ task });
  assert.equal(polls[0].intervalMs, 5000, 'closed: the status only');
  const finished = await load([true, [{ ...running, status: 'succeeded' }]]);
  finished.CommandRunView({ task });
  assert.equal(polls[0].intervalMs, 5000, 'finished: nothing to follow second by second');
});

test('the details show the command, its status and its output, and stop a running command', async () => {
  const running = {
    ...run(),
    command: { executable: 'make', args: ['all'] },
    cwd: '/work',
    output: 'compiling',
    startedAt: 1,
    finishedAt: null,
    exitCode: null,
    error: null,
  };
  const view = await load([false, [running]]);
  const shown = view.CommandRunView({ task });
  // What the exit code means opens from the word « Commande »; it is not written under the details.
  const tip = 'Un code de sortie nul décrit l’exécution. La clôture du travail reste une validation explicite.';
  const plain = (node) => textOf(expand(node)).replace(tip, '');
  assert.ok(textOf(expand(shown)).includes(tip));
  const text = plain(shown);
  assert.match(text, /Commande — running/);
  assert.match(text, /make \["all"\] — \/work/);
  assert.match(text, /Code : — ; durée : \d+ s/);
  assert.match(text, /compiling/);
  const [stop] = findAll(shown, (node) => node.type === 'button');
  assert.equal(textOf(stop), 'Arrêter la commande');
  stop.props.onClick();
  assert.deepEqual(requests, [['/api/command-runs/r1/stop', 'POST']]);
  const done = await load([false, [{ ...running, status: 'succeeded', exitCode: 0, finishedAt: 5000 }]]);
  const finished = done.CommandRunView({ task });
  assert.match(plain(finished), /Commande — succeeded ; travail à valider/);
  assert.match(plain(finished), /Code : 0 ; durée : 4 s/);
  assert.equal(findAll(finished, (node) => node.type === 'button').length, 0, 'nothing to stop');
  const doneTask = await load([false, [{ ...running, status: 'succeeded', exitCode: 0, finishedAt: 5000 }]]);
  assert.doesNotMatch(
    plain(doneTask.CommandRunView({ task: { ...task, status: 'done' } })),
    /travail à valider/,
    'the work is already validated',
  );
  const failed = await load([false, [{ ...running, status: 'failed', exitCode: 2, finishedAt: 5000, error: 'Boom' }]]);
  const failedView = failed.CommandRunView({ task });
  assert.match(textOf(failedView), /Boom/);
  assert.equal(findAll(failedView, (node) => node.type === 'button').length, 0, 'a failed command is not stopped');
  // Opening the details reads the output again and, for a finished run, tells the server it was seen.
  const [details] = findAll(finished, (node) => node.type === 'details');
  details.props.onToggle({ currentTarget: { open: true } });
  assert.deepEqual([refreshed.length, marked, done.updates.at(-1)], [1, ['r1'], { index: 0, value: true }]);
  const never = await load([false, []]);
  assert.match(plain(never.CommandRunView({ task })), /Commande — non exécutée/);
});
