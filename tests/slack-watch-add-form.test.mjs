import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact, findAll } from './fixtures/component-harness.mjs';
import * as format from '../web/src/format.ts';

// [SPEC-UI-15] The form that adds a Slack thread to a running session: the session is chosen in a search field, not in
// a drop-down list. The form runs as a plain function (`states`: session, link, label); the search field stays
// unexpanded, so that its props can be read and its handler called.

const world = { added: [], saves: 0, closed: 0 };
const stubs = {
  'api.ts': {
    addSlackWatch: async (...args) => world.added.push(args),
    getSlackWatches: async () => ({}),
    removeSlackWatch: async () => {},
    setSlackWatchDelivery: async () => {},
    setSlackWatchLabel: async () => {},
  },
  'async-action.ts': {
    useAsyncAction: (action) => ({
      run: async (...args) => {
        world.saves += 1;
        await action(...args);
      },
      busy: false,
      error: null,
    }),
  },
  'DelayedActionButton.tsx': { DelayedActionButton: function DelayedActionButton() {} },
  'polling.tsx': { useNow: () => 0 },
  'route.ts': { href: (path) => path },
  'SlackWatchSettings.tsx': { DELIVERY_LABELS: {}, toggled: () => [] },
  'store.tsx': { useStore: () => ({}) },
};

const sessions = [
  { id: 's1', title: 'Pétrir la pâte', createdAt: Date.parse('2026-12-20T09:30:00Z') },
  {
    id: 's2',
    title: '[CEREBRO_EPIC_STEP 2/3] Étape de l’epic « Refonte du four »',
    createdAt: Date.parse('2026-12-20T10:00:00Z'),
  },
];

async function form(states, list = sessions) {
  Object.assign(world, { added: [], saves: 0, closed: 0 });
  const fake = fakeReact(states);
  const { AddSlackWatchForm } = await createTree(stubs, fake.react).load('SlackWatches.tsx');
  const onAdded = async () => {};
  const tree = AddSlackWatchForm({ sessions: list, onAdded, onClose: () => (world.closed += 1) });
  return { tree, updates: fake.updates };
}
const picker = (tree) =>
  findAll(tree, (node) => typeof node.type === 'function' && node.type.name === 'PickerField')[0];

test('with several sessions, the session is a search field naming the chosen one', async () => {
  const { tree } = await form([]);
  const { props } = picker(tree);
  assert.equal(props.label, 'Session');
  assert.equal(props.title, 'Session qui reçoit les messages du fil');
  assert.equal(props.value, 'Pétrir la pâte', 'the first session is chosen at the start');
  assert.deepEqual(props.items, [
    { id: 's1', label: 'Pétrir la pâte', detail: format.formatDateTime(sessions[0].createdAt) },
    { id: 's2', label: 'Étape de l’epic « Refonte du four »', detail: format.formatDateTime(sessions[1].createdAt) },
  ]);
  assert.deepEqual(
    findAll(tree, (node) => node.type === 'select' || node.type === 'label'),
    [],
  );
});

test('picking a session makes it the one that receives the thread', async () => {
  const { tree, updates } = await form([]);
  picker(tree).props.onPick({ id: 's2' });
  assert.deepEqual(updates, [{ index: 0, value: 's2' }]);

  const chosen = await form(['s2', 'https://atelier.example/archives/C1/p1', ' fil du four ']);
  assert.equal(picker(chosen.tree).props.value, 'Étape de l’epic « Refonte du four »');
  findAll(chosen.tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(world.added, [['s2', 'https://atelier.example/archives/C1/p1', 'fil du four']]);
  assert.equal(world.closed, 1);
});

test('a session that is no longer running is replaced by the first one, in the field and in the request', async () => {
  const { tree } = await form(['gone', 'https://atelier.example/archives/C1/p2', '']);
  assert.equal(picker(tree).props.value, 'Pétrir la pâte');
  findAll(tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(world.added, [['s1', 'https://atelier.example/archives/C1/p2', undefined]]);
});

test('with one session there is nothing to choose: no field', async () => {
  const { tree } = await form([], [sessions[0]]);
  assert.equal(picker(tree), undefined);
});
