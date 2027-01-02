import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { view as copyView } from './fixtures/worktree-view.mjs';
import { createTree, expand, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-3] « À traiter » is the one place that lists what waits for the owner: the sessions, and what the tasks ask.
globalThis.window = { location: { hash: '' } };
const NOW = 1_800_000_000_000;
const world = { sessions: [], tasks: [], questions: [], questionsError: null, held: [] };
const project = { id: 'p1', name: 'Alpha', color: '#e25c6a' };
const stubs = {
  'store.tsx': {
    useStore: () => ({
      sessions: world.sessions,
      tasks: world.tasks,
      deleteTask: async (id) => world.onDelete(id),
      questions: world.questions,
      questionsError: world.questionsError,
      projects: [project],
      pipelineVersion: 0,
      connected: true,
    }),
  },
  'polling.tsx': { useNow: () => NOW, usePolling() {} },
  'epic-runs.ts': { useEpicRuns: () => ({ runs: new Map(), error: null, loaded: true, refresh: async () => {} }) },
  'integrations/context.ts': { useIntegrations: () => ({ pending: world.held, error: null }) },
  'AgentLabel.tsx': { AgentLabel: ({ agent }) => h('span', null, agent) },
  'QuotaProposalNotice.tsx': { QuotaProposalNotice: () => null },
  'attention/IntegrationRow.tsx': {
    IntegrationRow: ({ entry }) => h('li', { className: 'at-row', 'data-run': entry.run.id }),
  },
};
const { AttentionPanel } = await createTree(stubs).load('attention/AttentionPanel.tsx');

const asked = (id, over = {}, question = {}) => ({
  question: {
    id,
    taskId: 'b8e8aaaa',
    kind: 'question',
    status: 'open',
    text: 'Quelles plages veux-tu pour le nombre d’échos ?',
    options: [
      { label: 'De 1 à 5', detail: 'Le curseur s’arrête à cinq échos.', proposed: true },
      { label: 'De 1 à 10', detail: 'Dix échos ralentissent l’aperçu.', proposed: false },
    ],
    sessionId: null,
    createdAt: NOW - 60_000,
    details: null,
    ...question,
  },
  projectId: 'p1',
  taskTitle: 'Échos de la silhouette',
  blockedSubtasks: 7,
  blockedIds: [],
  subtaskLabels: [],
  ...over,
});
const card = (over = {}) => ({
  key: 'k',
  column: 'answer',
  taskId: 'c2d8aaaa',
  projectId: 'p1',
  label: 'c2d8',
  title: 'Livrer',
  subtask: null,
  waits: 'you',
  detail: 'Session sortie avec le code 3',
  rank: null,
  sessionId: null,
  runId: 'r1',
  questionId: null,
  optional: false,
  byHand: false,
  at: NOW - 60_000,
  ...over,
});
const session = (id, over = {}) => ({
  id,
  projectId: 'p1',
  status: 'idle',
  attention: true,
  pendingFindings: 0,
  epic: null,
  agent: 'claude',
  title: `Session ${id}`,
  subtaskId: null,
  attentionReason: null,
  attentionDetail: null,
  updatedAt: NOW,
  ...over,
});
const reading = (decisions, answer = [], over = {}) => ({
  view: {
    columns: { analysis: [], answer, task: [], queue: [], running: [], validate: [], done: [] },
    decisions,
  },
  error: null,
  missing: false,
  retry() {},
  ...over,
});
const panel = (pipeline, props = {}) =>
  renderToStaticMarkup(h(AttentionPanel, { projectId: 'p1', pipeline, ...props })).replaceAll('<!-- -->', '');
const count = (html) => Number(html.match(/<h2[^>]*>À traiter(?:<span class="count">(\d+)<\/span>)?/)[1] ?? 0);

test('a question of a task is in « À traiter », with what it takes to answer it there', () => {
  const html = panel(reading([asked('q1')]));
  assert.doesNotMatch(html, /Rien à traiter/);
  assert.equal(count(html), 1);
  assert.match(html, /Tâche : attend ta réponse/);
  assert.match(html, /href="#\/p\/p1\/tasks\/b8e8aaaa"[^>]*>Échos de la silhouette</);
  assert.match(html, /bloque 7/);
  assert.match(html, /Quelles plages veux-tu/);
  assert.match(html, />De 1 à 5 · proposé<\/button><span>Le curseur s’arrête à cinq échos\.</);
  assert.match(html, />De 1 à 10<\/button><span>Dix échos ralentissent l’aperçu\.</);
  assert.match(html, /Demander des détails…/);
});

test('the questions of a task share its row and count one each, a stopped task has its reason and its gestures', () => {
  const html = panel(
    reading(
      [
        asked('go', {}, { kind: 'confirm', text: 'Confiance de 0,88 : lancer ?' }),
        asked('q1'),
        asked('later', { after: [{ label: 'ca76', title: '' }] }, { kind: 'action', text: 'Possible plus tard' }),
      ],
      [card()],
    ),
  );
  assert.equal(count(html), 3);
  assert.match(html, />Bloquées 3</);
  assert.equal(html.match(/data-kind="task"/g).length, 2, 'one row per task');
  assert.ok(html.indexOf('Quelles plages') < html.indexOf('Confiance de 0,88'), 'whether to start comes last');
  assert.ok(html.indexOf('Échos de la silhouette') < html.indexOf('Livrer'), 'what blocks most comes first');
  assert.match(html, /Tâche bloquée.*Livrer.*Session sortie avec le code 3.*>Relancer<\/button>.*>Annuler<\/button>/s);
  assert.doesNotMatch(html, /Possible plus tard/);
  assert.match(panel(reading([asked('go', {}, { kind: 'confirm' })])), /Tâche : attend ta confirmation/);
  assert.match(panel(reading([asked('do', {}, { kind: 'action' })])), /Tâche : attend une action de ta part/);
});

test('one thing to do has one row: what a listed session or a held integration tells is not repeated', () => {
  world.sessions = [session('s1', { status: 'waiting' }), session('s2', { attention: false })];
  try {
    const html = panel(
      reading(
        [
          asked('said', {}, { kind: 'session', sessionId: 's1' }),
          asked('seen', {}, { kind: 'session', sessionId: 's2' }),
        ],
        [
          card({ key: 'a', sessionId: 's1' }),
          card({ key: 'b', taskId: 'd4', title: 'Lue, pas close', sessionId: 's2' }),
        ],
      ),
    );
    // The session, the question of the session already read, and the turn it left without closing its sub-task.
    assert.equal(count(html), 3);
    assert.match(html, /Session s1/);
    assert.match(html, /Réponse à taper dans la session/);
    assert.match(html, /Lue, pas close/);
    assert.doesNotMatch(html, /Livrer/);
    assert.ok(html.indexOf('Session s1') < html.indexOf('data-kind="task"'), 'a stopped session comes first');
  } finally {
    world.sessions = [];
  }
  world.held = [
    {
      taskId: 'c2d8aaaa',
      projectId: 'p1',
      title: 'Livrer',
      run: { id: 'r1', status: 'to-validate', review: false, reason: null },
      since: 0,
      copy: copyView({
        behind: 1,
        integrationConflicts: ['a.txt'],
        integrationBlocks: [{ kind: 'conflicts', text: 'Des conflits sont prévus.', files: ['a.txt'], count: 1 }],
      }),
    },
  ];
  try {
    const html = panel(reading([], [card()]));
    assert.equal(count(html), 1);
    assert.match(html, /data-run="r1"/);
    assert.doesNotMatch(html, /data-kind="task"/);
  } finally {
    world.held = [];
  }
});

test('the old failure of a task is not shown while its session works on it again', () => {
  const stopped = reading([], [card({ sessionId: 's1' })]);
  try {
    world.sessions = [session('s1', { status: 'running', attention: false })];
    assert.equal(count(panel(stopped)), 0);
    world.sessions = [session('s1', { status: 'idle', attention: false })];
    assert.match(panel(stopped), /Session sortie avec le code 3/, 'read, the failure still waits');
  } finally {
    world.sessions = [];
  }
});

test('the question of a sub-task session is read whole and answered on its row', () => {
  const text = `Veux-tu que la vidéo suive tes changements ?\n\n${'Constat. '.repeat(30)}\n\n1. Oui\n2. Non, comme aujourd’hui`;
  const reason = `Question : ${text}`.slice(0, 160);
  world.sessions = [session('s1', { status: 'waiting', subtaskId: 'st', attentionReason: reason })];
  const question = asked('q', {}, { kind: 'session', sessionId: 's1', text, options: [] });
  try {
    const html = panel(reading([question]));
    assert.equal(count(html), 1, 'still one row for one thing to do');
    assert.match(html, /Non, comme aujourd’hui/, 'the choices at the end of the question are there');
    assert.match(html, /<input aria-label="Réponse à taper dans la session"/);
    assert.match(html, />Répondre<\/button>/);
    assert.equal(html.match(/Ouvrir la session/g).length, 1);

    // Answered, the session waits until the scheduler types the answer: nothing is asked again.
    const typed = reading([]);
    typed.view.columns.queue = [card({ key: 'b8e8aaaa:answer', taskId: 'b8e8aaaa', column: 'queue', sessionId: 's1' })];
    const after = panel(typed);
    assert.match(after, /Ta réponse est enregistrée/);
    assert.doesNotMatch(after, /attend ta réponse/);
    assert.doesNotMatch(after, /<input/);

    // Until the Pipeline is read, the row does not offer a field that another one replaces under the pointer.
    assert.doesNotMatch(panel({ ...reading([]), view: null }), /<input/);
  } finally {
    world.sessions = [];
  }
});

test('the question of a session without sub-task is read whole and answered on its row too', () => {
  const detail = { kind: 'turn', message: 'Le bilan du tour.', asked: 'Quel choix ?\n\n1. Le premier\n2. Le second' };
  world.sessions = [
    session('s1', { status: 'waiting', attentionReason: 'Question : Quel choix ? 1. Le', attentionDetail: detail }),
    // Recorded before the whole question was kept: what is known of it, and the answer all the same.
    session('s2', { status: 'waiting', attentionReason: 'Question : Et ici ?' }),
    // A prompt drawn on the screen waits for a key, not for a text.
    session('s3', { status: 'waiting', attentionReason: 'Trust this folder?' }),
  ];
  try {
    const html = panel(reading([]));
    const row = (id) => html.split('<li class="at-row').find((part) => part.includes(`Session ${id}<`));
    assert.match(row('s1'), /Le second/);
    assert.match(row('s1'), /aria-label="Répondre à la session"/);
    assert.match(row('s1'), />Tout lire<\/button>/);
    assert.doesNotMatch(row('s1'), /Marquer comme lu/, 'a question leaves the list once answered');
    assert.match(row('s2'), /Et ici \?/);
    assert.match(row('s2'), /aria-label="Répondre à la session"/);
    assert.doesNotMatch(row('s3'), /<input/);
  } finally {
    world.sessions = [];
  }
});

test('a task is deleted from its row, whether its session stopped or the task itself asks', async () => {
  world.sessions = [session('s1', { subtaskId: 'st' }), session('s2'), session('s3', { subtaskId: 'gone' })];
  world.tasks = [
    { id: 'b8e8aaaa', sessionId: 's1' },
    { id: 'hand', sessionId: 's2' },
  ];
  try {
    const html = panel(reading([asked('q', { taskTitle: 'Autre' }, { taskId: 'c2d8aaaa' })]));
    const rows = html.split('<li class="at-row').slice(1);
    const row = (text) => rows.find((part) => part.includes(text));
    assert.match(row('Session s1<'), /Supprimer la tâche/);
    assert.doesNotMatch(row('Session s2<'), /Supprimer/, 'the session was opened by hand');
    assert.doesNotMatch(row('Session s3<'), /Supprimer/, 'its task is unknown');
    assert.match(row('data-kind="task"'), /Supprimer la tâche/);
  } finally {
    world.sessions = [];
    world.tasks = [];
  }

  // The click only starts the countdown of the button; the refusal of the server is written on the row.
  const calls = [];
  world.onDelete = (id) => {
    calls.push(id);
    throw new Error('Une session de cette tâche est protégée.');
  };
  const fake = fakeReact();
  const { DeleteTask } = await createTree(stubs, fake.react).load('attention/DeleteTask.tsx');
  const button = findAll(DeleteTask({ taskId: 'b8e8aaaa' }), (node) => node.props?.onAction !== undefined)[0];
  button.props.onAction();
  await settle();
  assert.deepEqual(calls, ['b8e8aaaa']);
  assert.ok(fake.updates.some((update) => update.value === 'Une session de cette tâche est protégée.'));
});

test('« Terminées » leaves the tasks out, and an unread or failed Pipeline never says that nothing waits', () => {
  assert.match(panel(reading([asked('q1')]), { filter: 'reviews' }), /Aucune session terminée à voir\./);
  const unread = { view: null, error: null, missing: false, retry() {} };
  assert.match(panel(unread), /role="status">Chargement…/);
  assert.match(panel({ ...unread, missing: true }), /Rien à traiter\./);
  const failed = panel({ ...unread, error: 'Délai dépassé' });
  assert.match(failed, /role="alert">Ce que demandent les tâches n’a pas pu être relu : Délai dépassé/);
  assert.match(failed, />Réessayer<\/button>/);
  assert.doesNotMatch(failed, /Rien à traiter/);
  // Before the view is read, the questions the store holds are already there.
  world.questions = [asked('q1')];
  try {
    assert.match(panel(unread), /Quelles plages veux-tu/);
  } finally {
    world.questions = [];
  }
});

test('the bell counts what the tasks ask, in every project, and its panel lists it', async () => {
  const tree = createTree({
    ...stubs,
    'pipeline/usePipeline.ts': {
      usePipeline: (projectId) => {
        assert.equal(projectId, null);
        return reading([asked('q1')]);
      },
    },
    'frame/Popover.tsx': {
      Popover: ({ trigger, children }) =>
        h(
          'div',
          null,
          trigger({ open: true, toggle() {}, panelId: 'panel' }),
          children(() => {}),
        ),
    },
  });
  const { BellButton } = await tree.load('frame/BellButton.tsx');
  const html = renderToStaticMarkup(h(BellButton, { activeSessionId: null }));
  assert.match(
    html,
    /class="topbar-button bell-button alert waiting"[^>]*aria-label="À traiter : 1 demande d’une tâche"/,
  );
  assert.match(html, /<span class="topbar-count">1<\/span>/);
  assert.match(html, /Quelles plages veux-tu/);
});

test('« Relancer », « Marquer terminée » and « Annuler » act from the row, and a refusal is written on it', async () => {
  const calls = [];
  const fake = fakeReact();
  const { TaskRow } = await createTree(
    {
      ...stubs,
      'backlog/useTaskDecision.ts': { useTaskDecision: () => ({ decision: null, error: null, retry() {} }) },
      'pipeline/pipeline-api.ts': {
        retryRun: async (id) => {
          calls.push(['retry', id]);
          throw new Error('Aucune place libre');
        },
        markSubtaskDone: async (id) => void calls.push(['done', id]),
        cancelRun: async (id) => void calls.push(['cancel', id]),
      },
    },
    fake.react,
  ).load('attention/TaskRow.tsx');
  const stopped = card({ subtask: { id: 'st1', position: 1, total: 2, title: 'Première' } });
  const task = {
    key: 'c2d8',
    taskId: 'c2d8',
    projectId: 'p1',
    title: 'Livrer',
    blocked: 0,
    stopped: [stopped],
    questions: [],
  };
  const tree = expand(TaskRow({ task, project, now: NOW }));
  for (const label of ['Relancer', 'Marquer terminée', 'Annuler'])
    findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['retry', 'r1'],
    ['done', 'st1'],
    ['cancel', 'r1'],
  ]);
  assert.ok(fake.updates.some((update) => update.value === 'Aucune place libre'));
});

test('[SPEC-UI-3] a row says what is being done: the relaunch of a task, the integration of a copy', async () => {
  const busy = { run: async () => true, busy: true, error: null, setError() {} };
  const stopped = card();
  const react = fakeReact([{ key: stopped.key, action: 'retry' }]).react;
  const { TaskRow } = await createTree(
    {
      ...stubs,
      'async-action.ts': { useAsyncAction: () => busy },
      'backlog/useTaskDecision.ts': { useTaskDecision: () => ({ decision: null, error: null, retry() {} }) },
      'attention/DeleteTask.tsx': { DeleteTask: () => null },
    },
    react,
  ).load('attention/TaskRow.tsx');
  const task = {
    key: 'c2d8',
    taskId: 'c2d8',
    projectId: 'p1',
    title: 'Livrer',
    blocked: 0,
    stopped: [stopped],
    questions: [],
  };
  const row = textOf(expand(TaskRow({ task, project, now: NOW })));
  assert.match(row, /Tâche : relance en cours/);
  assert.match(row, /Relancer…/);
  assert.doesNotMatch(row, /bloquée/i);

  const dirty = [{ kind: 'copy-dirty', text: 'x', files: ['README.md'], count: 1 }];
  const entry = (run) => ({
    taskId: 'c2d8aaaa',
    projectId: 'p1',
    title: 'Livrer',
    run: { id: 'r1', status: 'to-validate', review: false, reason: null, ...run },
    since: 0,
    copy: copyView({ integrationBlocks: dirty }),
  });
  const { IntegrationRow } = await createTree({ 'store.tsx': {}, 'polling.tsx': stubs['polling.tsx'] }).load(
    'attention/IntegrationRow.tsx',
  );
  const held = (run) => renderToStaticMarkup(h(IntegrationRow, { entry: entry(run), project, now: NOW }));
  assert.match(held({}), /Intégration bloquée.*Commiter la copie….*>Valider</s);
  const working = held({ work: { step: 'commit', since: NOW } });
  assert.match(
    working,
    /class="at-kind working">Intégration en cours<.*activity-spinner.*Commit du travail de la copie/s,
  );
  assert.doesNotMatch(working, /<button|bloquée|dot waiting/);

  // The row stays in the panel under the click, and counts for nothing.
  world.held = [entry({ work: { step: 'commit', since: NOW } })];
  try {
    const html = panel(reading([], [card()]));
    assert.match(html, /data-run="r1"/);
    assert.equal(count(html), 0);
    assert.match(html, />Bloquées 0</);
    assert.doesNotMatch(html, /Rien à traiter|data-kind="task"/);
  } finally {
    world.held = [];
  }
});
