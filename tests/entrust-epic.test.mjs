import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact, findAll, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-8] « Confier à une session » on an epic: the sessions offered, and the call a click makes.
const calls = [];
const store = { sessions: [] };
const scopeOf = (projectId, space) => `#/p/${projectId}/${space}`;
const stubs = {
  'store.tsx': { useStore: () => store },
  'pipeline/pipeline-api.ts': { entrustEpic: async (...args) => calls.push(args) },
  'focus-request.ts': {
    planEpicKey: (id) => `plan-epic:${id}`,
    requestFocus: (...args) => calls.push(['requestFocus', ...args]),
  },
  'route.ts': {
    go: (path) => calls.push(['go', path]),
    scopeHash: scopeOf,
  },
};
const { entrustCandidates } = await createTree({}).load('backlog/entrust-model.ts');

const session = (id, over = {}) => ({
  id,
  projectId: 'p1',
  title: `Session ${id}`,
  status: 'idle',
  updatedAt: 100,
  ...over,
});
const epic = { id: 'e1', projectId: 'p1', title: 'Epic' };

function expand(node) {
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
}
async function render(states = []) {
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load('backlog/EntrustEpic.tsx');
  return { tree: expand(tree.EntrustEpic({ epic })), updates: fake.updates };
}
const text = (node) =>
  typeof node === 'string'
    ? node
    : Array.isArray(node)
      ? node.map(text).join('')
      : node?.props
        ? text(node.props.children)
        : '';
const buttons = (tree) => findAll(tree, (node) => node.type === 'button');

test('the sessions offered are the live ones of the epic’s project, the most recently used first', () => {
  const all = [
    session('old', { updatedAt: 10 }),
    session('new', { updatedAt: 50, status: 'running' }),
    session('gone', { status: 'exited' }),
    session('other', { projectId: 'p2' }),
  ];
  assert.deepEqual(
    entrustCandidates(all, 'p1').map((entry) => entry.id),
    ['new', 'old'],
  );
  assert.deepEqual(entrustCandidates([], 'p1'), []);
  assert.deepEqual(
    all.map((entry) => entry.id),
    ['old', 'new', 'gone', 'other'],
    'the list given is left as it was',
  );
});

test('the button opens the choice, a session picked is entrusted with the epic, nothing is offered without a session', async () => {
  store.sessions = [session('s1'), session('s2', { status: 'running' })];
  const closed = await render();
  assert.deepEqual(buttons(closed.tree).map(text), ['Confier à une session…']);
  buttons(closed.tree)[0].props.onClick();
  assert.deepEqual(closed.updates, [{ index: 0, value: true }]);

  const open = await render([true]);
  assert.match(text(open.tree), /Confier l’epic valide ses tâches/);
  const all = buttons(open.tree).slice(1);
  const offered = all.slice(0, -1);
  assert.deepEqual(offered.map(text), ['Session s1 · Inactif', 'Session s2 · En cours']);
  offered[1].props.onClick();
  await settle();
  assert.deepEqual(calls, [['e1', 's2']]);

  // [SPEC-AG-11] « À une heure… » hands nothing over: it opens the Agenda of the project on the epic.
  assert.equal(text(all.at(-1)), 'À une heure…');
  assert.match(text(open.tree), /rien ne part avant/);
  calls.length = 0;
  all.at(-1).props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['requestFocus', 'agenda', 'plan-epic:e1'],
    ['go', '#/p/p1/agenda'],
  ]);
  calls.length = 0;

  store.sessions = [session('gone', { status: 'exited' })];
  const nobody = await render([true]);
  assert.match(text(nobody.tree), /Aucune session ouverte dans ce projet/);
  assert.equal(text(buttons(nobody.tree).at(-1)), 'À une heure…', 'the hour can be set before any session is there');
});
