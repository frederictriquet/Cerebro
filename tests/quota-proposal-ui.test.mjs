import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-PL-19] « Quota atteint »: the proposal of another account, on the session or the task it is about, what its click
// asks of the server, and the failure of the launch. The real components run; the store and the route are replaced.
globalThis.window = { location: { hash: '#/' } };
after(() => {
  delete globalThis.window;
});

const sessionProposal = {
  kind: 'session',
  sessionId: 's1',
  id: 'session:s1:',
  projectId: 'p',
  cap: 1,
  from: { id: null, name: 'claude', percent: 96 },
  to: { id: 'second', name: 'claude 2', percent: 0 },
};
const taskProposal = {
  ...sessionProposal,
  kind: 'task',
  sessionId: undefined,
  taskId: 't1',
  subtaskId: 'st1',
  id: 'task:st1:',
};
const calls = [];
const world = {
  quotaProposals: [],
  refusal: null,
  sessions: [],
  tasks: [],
  epics: [],
  projects: [{ id: 'p', name: 'Atelier', color: null }],
};
const stubs = {
  'store.tsx': {
    useStore: () => ({
      ...world,
      openQuotaProposal: async (id) => {
        calls.push(['open', id]);
        if (world.refusal !== null) throw new Error(world.refusal);
        return { id: 'new' };
      },
    }),
  },
  'AgentLabel.tsx': { AgentLabel: ({ agent }) => agent },
  'route.ts': {
    go: (hash) => calls.push(['go', hash]),
    href: (hash) => hash,
    scopeHash: () => '#',
    taskHash: () => '#',
  },
};
const markup = async (path, name, props) =>
  renderToStaticMarkup(h((await createTree(stubs).load(path))[name], props)).replaceAll('<!-- -->', '');
/** The notice run as a plain function: `states` are « under way » then the failure. */
const run = async (props, states = []) => {
  const fake = fakeReact(states);
  const { QuotaProposalNotice } = await createTree(stubs, fake.react).load('QuotaProposalNotice.tsx');
  return { tree: QuotaProposalNotice(props), updates: fake.updates };
};
const byButton = (node) => node.type === 'button';

test('the notice names the two accounts with their load, and its button says what it does', async () => {
  world.quotaProposals = [taskProposal, sessionProposal];
  const session = await markup('QuotaProposalNotice.tsx', 'QuotaProposalNotice', { subject: { sessionId: 's1' } });
  assert.match(session, />Quota atteint : claude à 96 %, claude 2 à 0 %</);
  assert.match(session, /title="Plafond de quota de la machine : 1 %"/);
  assert.match(session, />Nouvelle session sur claude 2<\/button>/);
  assert.match(
    session,
    /title="Ouvre une session neuve sur claude 2, dans le même dossier[^"]*cette session reste ouverte\."/,
  );
  const task = await markup('QuotaProposalNotice.tsx', 'QuotaProposalNotice', { subject: { taskId: 't1' } });
  assert.match(task, />Lancer sur claude 2<\/button>/);
  assert.match(task, /title="Remplace claude par claude 2 dans les réglages de la tâche/);
  assert.doesNotMatch(session + task, /<select/);
});

test('nothing is drawn for an object without a proposal, nor when the server sends none', async () => {
  world.quotaProposals = [sessionProposal];
  for (const subject of [{ sessionId: 's2' }, { taskId: 's1' }, { taskId: 't1' }])
    assert.equal(await markup('QuotaProposalNotice.tsx', 'QuotaProposalNotice', { subject }), '');
  world.quotaProposals = [];
  assert.equal(await markup('QuotaProposalNotice.tsx', 'QuotaProposalNotice', { subject: { sessionId: 's1' } }), '');
});

test('a click opens the proposal, closes the popover that holds it and shows the new session', async () => {
  world.quotaProposals = [sessionProposal];
  world.refusal = null;
  calls.length = 0;
  const { tree } = await run({ subject: { sessionId: 's1' }, onNavigate: () => calls.push(['closed']) });
  findAll(tree, byButton)[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [['open', 'session:s1:'], ['closed'], ['go', '#/s/new']]);
  const { tree: busy } = await run({ subject: { sessionId: 's1' } }, [true]);
  assert.equal(findAll(busy, byButton)[0].props.disabled, true, 'no second click while it starts');
});

test('a launch that fails is said on the spot, stays when the proposal goes, and leads nowhere', async () => {
  world.quotaProposals = [sessionProposal];
  world.refusal = 'Espace de session introuvable';
  calls.length = 0;
  const { tree, updates } = await run({ subject: { sessionId: 's1' } });
  findAll(tree, byButton)[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [['open', 'session:s1:']]);
  assert.ok(updates.some(({ index, value }) => index === 1 && value === 'Espace de session introuvable'));
  world.quotaProposals = [];
  const { tree: left } = await run({ subject: { sessionId: 's1' } }, [false, 'Espace de session introuvable']);
  const [alert] = findAll(left, (node) => node.props?.role === 'alert');
  assert.equal(textOf(alert), 'Lancement impossible : Espace de session introuvable');
  assert.equal(findAll(left, byButton).length, 0);
  world.refusal = null;
});

const session = {
  id: 's1',
  projectId: 'p',
  agent: 'claude',
  title: 'Refonte',
  status: 'idle',
  attention: true,
  attentionReason: 'Tour terminé',
  attentionDetail: null,
  pendingFindings: 0,
  epic: null,
  updatedAt: 1,
  worktree: null,
};
const task = {
  id: 't1',
  projectId: 'p',
  text: 'Refonte',
  status: 'todo',
  sessionId: null,
  dependsOn: [],
  execution: { type: 'llm' },
  epicId: null,
};
const PLACES = [
  [
    'the row of « À traiter »',
    'attention/AttentionRow.tsx',
    'AttentionRow',
    { item: { session, kind: 'turn', run: null, since: 1 }, now: 2, active: false, onStepValidated: async () => {} },
    'Nouvelle session sur claude 2',
  ],
  ['the card of the phone', 'mobile/SessionCard.tsx', 'SessionCard', { session }, 'Nouvelle session sur claude 2'],
  [
    'the backlog of the phone',
    'mobile/MobileBacklog.tsx',
    'MobileBacklog',
    { project: { id: 'p', name: 'Atelier', sessionDefaults: {} } },
    'Lancer sur claude 2',
  ],
];
for (const [place, path, name, props, label] of PLACES)
  test(`${place} carries the proposal of its object, and nothing without one`, async () => {
    world.tasks = [task];
    world.quotaProposals = [sessionProposal, taskProposal];
    assert.equal((await markup(path, name, props)).split(`>${label}</button>`).length, 2);
    world.quotaProposals = [];
    assert.doesNotMatch(await markup(path, name, props), /Quota atteint/);
  });

test('the screens of a session and the inspector of a task give the notice their object', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = (path) => readFile(new URL(`../web/src/${path}`, import.meta.url), 'utf8');
  for (const [path, subject] of [
    ['SessionView.tsx', 'sessionId: session.id'],
    ['mobile/SessionScreen.tsx', 'sessionId: id'],
    ['backlog/TaskHead.tsx', 'taskId: task.id'],
  ])
    assert.ok((await source(path)).includes(`subject={{ ${subject} }}`), path);
});
