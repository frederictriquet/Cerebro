import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, settle } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] [SPEC-PL-10] The inspector of a task: its head and what each gesture asks, the card of the analysis or of the
// question with where to answer, « Exécution » as a table whose values change in place, and the order of the sections.
const calls = [];
const reads = [];
const scripted = { decision: null, events: [], error: null };
const store = {
  pipelineVersion: 0,
  agents: [],
  sessions: [],
  projects: [
    {
      id: 'p',
      name: 'Atelier',
      workspaceMode: 'isolated',
      automationSettings: {
        threshold: 0.9,
        analysis: { onCreate: true, onDependencyDone: true, onDescriptionChange: true },
      },
      sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high' },
    },
  ],
  tasks: [],
  quotaProposals: [],
  updateTask: async (id, patch) => calls.push(['updateTask', id, patch]),
  deleteTask: async (id) => calls.push(['deleteTask', id]),
};
const backlog = {
  projectId: 'p',
  epics: [],
  launching: new Set(),
  commandActive: new Set(),
  startTask: (candidate) => calls.push(['startTask', candidate.id]),
  reportError: (message) => calls.push(['reportError', message]),
};
const api = Object.fromEntries(
  ['answerQuestion', 'askDetails', 'takeOverTask', 'analyzeTask', 'correctVerdict'].map((name) => [
    name,
    async (...args) => calls.push([name, ...args]),
  ]),
);
// What « Lancer » answers: scripted, so that a test can say that nothing started and why.
const launched = { started: true, reason: null };
api.launchTask = async (...args) => {
  calls.push(['launchTask', ...args]);
  return { task: null, sessionId: null, ...launched };
};
api.loadDecision = async (taskId) => {
  calls.push(['loadDecision', taskId]);
  return null;
};
api.loadHistory = async (taskId) => {
  calls.push(['loadHistory', taskId]);
  return [];
};
const marker = (name) => () => h('span', { 'data-stub': name });
const stubs = {
  'store.tsx': { useStore: () => store },
  'backlog/context.ts': { useBacklog: () => backlog },
  'backlog/useTaskDecision.ts': {
    useTaskDecision: (taskId, enabled) => {
      reads.push([taskId, enabled]);
      return { ...scripted, retry: () => calls.push(['retry']) };
    },
  },
  'backlog/decision-api.ts': api,
  'pipeline/pipeline-api.ts': {
    retryRun: async (id) => calls.push(['retryRun', id]),
    cancelRun: async (id) => calls.push(['cancelRun', id]),
  },
  'LlmSelector.tsx': {
    LlmSelector: (props) => h('div', { 'data-stub': 'llm', 'data-value': JSON.stringify(props.value) }),
  },
  'ClaimControls.tsx': { ClaimToSessionButton: marker('claim') },
  'backlog/Delegation.tsx': { DelegateButton: marker('delegate'), TaskDelegation: marker('task-delegation') },
  'DelayedActionButton.tsx': {
    DelayedActionButton: ({ children, onAction }) => h('button', { type: 'button', onClick: onAction }, children),
  },
  'backlog/TaskSessionLink.tsx': { TaskSessionLink: marker('session-link') },
  'backlog/EpicChoice.tsx': {
    EpicChoice: (props) => h('span', { 'data-stub': 'epic-choice', 'data-value': props.value }),
  },
  'backlog/TaskRelations.tsx': { TaskRelations: marker('relations') },
  'backlog/CommandRunView.tsx': { CommandRunView: marker('command-run') },
  'route.ts': {
    go: (hash) => calls.push(['go', hash]),
    href: (hash) => hash,
    scopeHash: (p, space) => `#/p/${p}/${space}`,
  },
  'focus-request.ts': {
    requestFocus: (space, key) => calls.push(['requestFocus', space, key]),
    planTaskKey: (id) => `plan-task:${id}`,
  },
};
const real = createTree(stubs);
const {
  isAnalyzable,
  optionLetter,
  epicProgress,
  descriptionOf,
  modeLabel,
  folderLabel,
  accountLabel,
  selectionLabel,
  releaseState,
} = await real.load('backlog/inspector-model.ts');
const { verdictProblem } = await real.load('backlog/VerdictForm.tsx');
const { effectiveRunSelection } = await real.load('backlog/run-selection.ts');
const { executionLabel, taskState } = await real.load('backlog/task-state.ts');
const { rowStatus, triageCell } = await real.load('backlog/triage-cell.ts');
const { AnalysisCard, LaterCard, QuestionBlock } = await real.load('backlog/DecisionCards.tsx');
const { TaskInspector } = await real.load('backlog/TaskInspector.tsx');
const { ExecutionTable: TableOf } = await real.load('backlog/ExecutionTable.tsx');

/** Runs `Component(props)` and every component under it as plain functions, so that the callbacks of the buttons can be called. */
function expand(node) {
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
}
async function interactive(file, name, props, states = []) {
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load(file);
  return { tree: expand(tree[name](props)), updates: fake.updates };
}
const text = (node) =>
  typeof node === 'string'
    ? node
    : Array.isArray(node)
      ? node.map(text).join('')
      : node?.props
        ? text(node.props.children)
        : '';
const button = (tree, label) => {
  const found = findAll(tree, (node) => node.type === 'button' && text(node) === label);
  assert.equal(found.length, 1, `bouton « ${label} » : ${found.length}`);
  return found[0];
};
const html = (element) => renderToStaticMarkup(element).replaceAll('<!-- -->', '');

const triage = (over = {}) => ({
  verdict: 'human',
  confidence: 0.4,
  corrected: false,
  analysis: { status: 'done', trigger: 'created', error: null },
  openQuestions: 2,
  blockedSubtasks: 2,
  subtasksDone: 0,
  subtasksTotal: 2,
  ...over,
});
const task = (over = {}) => ({
  id: 'c2d8aaaa',
  projectId: 'p',
  text: 'Paiement\nPage de paiement',
  status: 'todo',
  execution: { type: 'llm' },
  automation: 'auto',
  validatedAt: null,
  runSettings: null,
  dependsOn: [],
  sessionId: null,
  sourceSessionId: null,
  epicId: null,
  dueDate: null,
  subtasksEditedAt: null,
  triage: triage(),
  ...over,
});
const question = (id, over = {}) => ({
  id,
  taskId: 'c2d8aaaa',
  kind: 'question',
  text: 'Quel prestataire de paiement utiliser ?',
  options: [
    { label: 'Prestataire A', detail: 'Frais fixes', proposed: true },
    { label: 'Prestataire B', detail: '', proposed: false },
  ],
  status: 'open',
  answer: null,
  note: null,
  createdAt: 1,
  ...over,
});
const confirm = question('q2', {
  kind: 'confirm',
  text: 'Lancer cette tâche seule ?',
  options: [
    { label: 'Lancer', detail: 'Elle part dès qu’une place est libre.', proposed: true },
    { label: 'Lancer, relecture à la fin', detail: '', proposed: false },
    { label: 'Je m’en charge', detail: 'Cerebro n’y touche plus.', proposed: false },
  ],
});
const subtask = (id, position, over = {}) => ({
  id,
  taskId: 'c2d8aaaa',
  position,
  title: `Sous-tâche ${position}`,
  detail: 'Le détail',
  doneCriterion: 'Un test passe',
  confidence: 0.4,
  status: 'todo',
  prerequisites: [],
  ...over,
});
const analysis = (over = {}) => ({
  id: 'a1',
  taskId: 'c2d8aaaa',
  trigger: 'created',
  status: 'done',
  verdict: 'human',
  confidence: 0.4,
  agent: 'claude',
  model: 'haiku',
  effort: 'low',
  result: { reasons: ['Un choix de produit manque.'], files: ['src/paiement.js'] },
  correction: null,
  error: null,
  createdAt: 1_000,
  startedAt: 1_000,
  finishedAt: 2_000,
  ...over,
});
const full = () => {
  scripted.decision = {
    task: task(),
    analyses: [analysis()],
    subtasks: [
      subtask('s1', 1, {
        prerequisites: [
          { kind: 'question', ref: 'q1' },
          { kind: 'question', ref: 'q2' },
        ],
      }),
      subtask('s2', 2, { confidence: 0.95, prerequisites: [{ kind: 'subtask', ref: 's1' }] }),
    ],
    questions: [question('q1'), confirm],
  };
  scripted.events = [{ id: 'e', taskId: 'c2d8aaaa', at: 3_000, kind: 'note', text: 'Note de test' }];
  scripted.error = null;
  calls.length = 0;
};

const agents = [
  {
    agent: 'claude',
    available: true,
    defaultModel: 'sonnet',
    efforts: ['low', 'high'],
    models: [
      { value: 'sonnet', label: 'Sonnet 5.5', description: '', efforts: ['low', 'high'] },
      { value: 'haiku', label: 'Haiku 5.5', description: '', efforts: ['low'] },
    ],
  },
];

test('an open task that an agent does has an analysis to read; a finished one and a command have none', () => {
  assert.equal(isAnalyzable(task()), true);
  assert.equal(isAnalyzable(task({ status: 'done' })), false);
  assert.equal(isAnalyzable(task({ execution: { type: 'command', command: 'x.sh' } })), false);
});

test('the model of the inspector names the letters, the epic progress, the description, the mode, the folder and the account', () => {
  assert.deepEqual([0, 1, 2].map(optionLetter), ['A', 'B', 'C']);
  const members = [
    { epicId: 'e', status: 'done' },
    { epicId: 'e', status: 'done' },
    { epicId: 'e', status: 'todo' },
    { epicId: 'f', status: 'done' },
  ];
  assert.deepEqual(epicProgress('e', members), { done: 2, total: 3 });
  assert.deepEqual(epicProgress('none', members), { done: 0, total: 0 });
  assert.equal(descriptionOf('Titre\n\nSuite\nencore'), 'Suite\nencore');
  assert.equal(descriptionOf('Titre'), '');
  assert.equal(descriptionOf('\n\nTitre\nSuite'), 'Suite', 'blank lines before the title do not count');
  assert.equal(descriptionOf('  \n \t\nTitre\nSuite'), 'Suite', 'nor do lines of spaces');
  assert.equal(modeLabel(task({ execution: { type: 'command' } }), 0), 'commande');
  assert.equal(modeLabel(task({ status: 'started' }), 3), 'session lancée');
  assert.equal(modeLabel(task(), 2), 'une session par sous-tâche');
  assert.equal(modeLabel(task(), 1), 'nouvelle session');
  assert.equal(modeLabel(task(), 0), 'nouvelle session');
  // [SPEC-WS-2] The queue works in a copy of the task even in a project that works in its own folder.
  assert.equal(folderLabel(task(), 'shared', undefined), 'copie isolée de la tâche');
  assert.equal(folderLabel(task(), 'isolated', undefined), 'copie isolée de la tâche');
  assert.equal(folderLabel(task(), 'shared', { subtaskId: 't1' }), 'copie isolée de la tâche');
  assert.equal(folderLabel(task(), 'shared', { subtaskId: null }), 'dossier de la session');
  assert.equal(folderLabel(task({ automation: 'manual' }), 'shared', { subtaskId: null }), 'dossier du projet');
  assert.equal(folderLabel(task({ automation: 'manual' }), 'isolated', undefined), 'copie isolée de la tâche');
  assert.equal(folderLabel(task({ execution: { type: 'command' } }), 'isolated', undefined), 'dossier du projet');
  assert.equal(accountLabel(null), 'auto, le moins chargé');
  assert.equal(accountLabel({ review: true }), 'auto, le moins chargé', 'no account chosen: the least loaded one');
  assert.equal(accountLabel({ account: null }), 'compte principal');
  assert.equal(accountLabel({ account: 'second' }), 'second');
  assert.equal(selectionLabel(agents, { agent: 'claude', model: 'haiku', effort: 'low' }), 'claude Haiku 5.5 · low');
  assert.equal(
    selectionLabel(agents, { agent: 'claude', model: null, effort: null }),
    'claude Sonnet 5.5 · high',
    'the default model and effort are the ones shown',
  );
  assert.equal(selectionLabel([], { agent: 'codex', model: null, effort: null }), 'codex');
});

test('« Au déblocage » says what happens when the task is free to start, from its verdict, its questions and the owner', () => {
  const release = (over, questions = [], threshold = 0.9) => releaseState(task(over), questions, threshold);
  const open = question('q1');
  assert.equal(release({ status: 'done' }), null);
  assert.equal(release({ status: 'started' }), null);
  assert.equal(release({ execution: { type: 'command' } }), null);
  assert.deepEqual(release({ automation: 'manual' }), {
    text: 'tu t’en charges',
    note: 'Cerebro ne la lance pas',
    tone: 'warn',
  });
  assert.deepEqual(release({}, [open]), { text: 'attend ta réponse', note: 'part seule ensuite', tone: 'warn' });
  assert.equal(
    release({}, [{ ...open, status: 'answered' }]).text,
    'attend ta décision',
    'an answered one waits for nothing',
  );
  const under = release({ triage: triage({ verdict: 'autonomous', confidence: 0.5 }) }, [confirm]);
  assert.deepEqual(under, { text: 'attend ta validation', note: '0,50, sous le seuil de 0,90', tone: 'warn' });
  assert.equal(release({ triage: triage({ verdict: 'autonomous', confidence: 0.95 }) }, [confirm]).note, null);
  const confirmed = release({ validatedAt: Date.UTC(2026, 11, 20, 10, 0) }, [{ ...confirm, status: 'answered' }]);
  assert.equal(confirmed.text, 'part seule');
  assert.equal(confirmed.tone, 'ok');
  assert.match(confirmed.note, /^confirmé à \d\d:\d\d$/);
  assert.deepEqual(release({ triage: triage({ verdict: 'prerequisite' }) }), {
    text: 'après ses prérequis',
    note: null,
    tone: 'info',
  });
  assert.deepEqual(release({ triage: triage({ verdict: 'autonomous', confidence: 0.95 }) }), {
    text: 'part seule',
    note: null,
    tone: 'ok',
  });
  assert.deepEqual(release({ triage: triage({ verdict: 'autonomous', confidence: 0.5 }) }), {
    text: 'attend ta confirmation',
    note: '0,50, sous le seuil de 0,90',
    tone: 'warn',
  });
  assert.equal(
    release({ triage: triage({ verdict: 'autonomous', confidence: 0.9 }) }).text,
    'part seule',
    'a confidence at the threshold is not under it',
  );
  assert.equal(release({ triage: null }).text, 'pas encore analysée');
  assert.equal(release({ triage: null }).tone, 'none');
  assert.equal(
    release({ triage: triage({ verdict: 'autonomous', confidence: 0.5 }) }, [], null).text,
    'part seule',
    'no threshold: nothing is under it',
  );
});

test('the card of the analysis shows the verdict, when and by which model, the reasons; or why it failed, or that it is being read', () => {
  full();
  const card = (candidate, over = {}) =>
    html(
      h(AnalysisCard, {
        task: candidate,
        cell: triageCell(candidate, 0.9, []),
        explained: scripted.decision.analyses[0],
        loading: false,
        ...over,
      }),
    );
  const markup = card(task());
  assert.match(markup, /<section class="insp-verdict human" aria-label="Analyse">/);
  assert.match(markup, /Humain · 2 questions/);
  assert.match(markup, /<li>Un choix de produit manque\.<\/li>/);
  assert.match(markup, /haiku low/);
  assert.match(
    card(task({ triage: triage({ verdict: 'autonomous', confidence: 0.95, openQuestions: 0 }) })),
    /insp-verdict autonomous/,
  );
  assert.match(card(task({ triage: triage({ verdict: 'prerequisite' }) })), /insp-verdict prerequisite/);
  assert.match(card(task({ triage: null }), { explained: null }), /Pas encore analysée/);
  // [SPEC-PL-2] A queued analysis held by the quota says why, in full, in the head of the card.
  const held = task({
    triage: triage({
      verdict: null,
      analysis: {
        status: 'queued',
        trigger: 'created',
        error: null,
        waiting: { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 },
      },
    }),
  });
  assert.match(card(held, { explained: null }), /<span>En attente : quota de claude 2 à 91 % \(plafond 90 %\)<\/span>/);
  assert.doesNotMatch(card(task(), { explained: null }), /En attente/);
  assert.match(card(task(), { explained: null, loading: true }), /Lecture de l’analyse…/);
  const failed = task({
    triage: triage({ verdict: null, analysis: { status: 'failed', trigger: 'created', error: 'Délai dépassé' } }),
  });
  const failure = card(failed, { explained: null });
  assert.match(failure, /Analyse échouée/);
  assert.match(failure, /role="alert">L’analyse a échoué : Délai dépassé/);
});

const questionProps = (over = {}) => {
  full();
  return {
    question: scripted.decision.questions[0],
    questions: scripted.decision.questions,
    subtasks: scripted.decision.subtasks,
    index: 0,
    total: 2,
    anchor: 'insp-answer-c2d8aaaa',
    stamp: scripted.decision.analyses[0],
    reanalyzes: true,
    ...over,
  };
};

test('a question is a card with its options as A, B, C, then « Où répondre » with the letters and the precision, then what the answer relaunches', () => {
  const markup = html(h(QuestionBlock, questionProps()));
  assert.match(markup, /<section class="insp-verdict human" aria-label="Attend ta réponse" data-kind="question">/);
  assert.match(markup, /Attend ta réponse : 2 demandes/);
  assert.match(markup, /haiku low/);
  assert.match(
    markup,
    />pour c2d8·1<\/span><\/p><div class="md insp-question"><p>Quel prestataire de paiement utiliser \?/,
  );
  // The options as cards: the letter, the label with « proposé », the detail; the proposed one is the one chosen.
  assert.match(
    markup,
    /<button type="button" class="insp-opt on" aria-pressed="true"><b>A<\/b><span><span class="insp-opt-label">Prestataire A · proposé<\/span><span class="insp-opt-detail">Frais fixes<\/span>/,
  );
  assert.match(
    markup,
    /<button type="button" class="insp-opt" aria-pressed="false"><b>B<\/b><span><span class="insp-opt-label">Prestataire B<\/span><\/span>/,
  );
  // Where to answer.
  assert.match(
    markup,
    /<section class="insp-sec" id="insp-answer-c2d8aaaa" aria-label="Où répondre"><h3 class="sec">Où répondre<\/h3>/,
  );
  assert.deepEqual(
    [...markup.matchAll(/class="fchip( on)?"[^>]*>(A|B|Autre)</g)].map((match) => [match[2], match[1] === ' on']),
    [
      ['A', true],
      ['B', false],
      ['Autre', false],
    ],
  );
  assert.match(markup, /ajouté à la description de la tâche/);
  assert.match(markup, /placeholder="Précision facultative…"/);
  assert.match(markup, />Envoyer et relancer l’analyse<\/button>/);
  // What the answer relaunches: the sub-task it holds, and what it still waits for besides.
  assert.match(markup, /aria-label="Ce que la réponse relance"/);
  assert.match(
    markup,
    /<span class="idc">c2d8·1<\/span><span class="trunc" title="Sous-tâche 1">Sous-tâche 1<\/span><span class="fnt">attend aussi votre validation<\/span>/,
  );
  assert.equal([...markup.matchAll(/<select/g)].length, 0);
  // The second question has no header of its own; a project that does not read a task again says so on the button.
  const next = html(h(QuestionBlock, questionProps({ index: 1, anchor: undefined, reanalyzes: false })));
  assert.ok(!next.includes('Attend ta réponse :'));
  assert.ok(!next.includes('id="insp-answer'));
  assert.match(html(h(QuestionBlock, questionProps({ reanalyzes: false }))), />Envoyer la réponse<\/button>/);
});

test('[SPEC-PL-3] an action reads as a request, and takes the answer already given to the sub-task before it', () => {
  const action = question('a1', {
    kind: 'action',
    text: 'Choisis les effets à garder.\n\nRegarde `apercu.mp4`.',
    options: [],
  });
  const asked = question('s1', { kind: 'session', status: 'answered', sessionId: 'sess', answeredAt: 1798803994284 });
  const subtasks = [
    subtask('t1', 1, { status: 'done', sessionId: 'sess', prerequisites: [] }),
    subtask('t2', 2, {
      status: 'todo',
      prerequisites: [
        { kind: 'subtask', ref: 't1' },
        { kind: 'question', ref: 'a1' },
      ],
    }),
  ];
  const shown = (questions) =>
    html(h(QuestionBlock, questionProps({ question: action, questions, subtasks, total: 1 })));
  const markup = shown([action, asked]);
  assert.match(markup, /<span>Attend ta réponse<\/span>/);
  assert.doesNotMatch(markup, /Décision humaine/);
  assert.match(markup, /<p>Choisis les effets à garder\.<\/p>.*<code>apercu\.mp4<\/code>/s);
  assert.match(markup, /placeholder="C’est fait, ou ce qui est demandé…"/);
  assert.match(markup, />J’ai déjà répondu<\/button><span>Tu as répondu à une question de c2d8·1 le /);
  assert.doesNotMatch(shown([action]), /J’ai déjà répondu/);
});

test('[SPEC-PL-3] a question that is not clear can be explained from its card, and is answered on what was explained', async () => {
  const shown = (over) => html(h(QuestionBlock, questionProps({ question: question('q1', over) })));
  assert.match(shown({ details: null }), />Demander des détails…<\/button>/);
  assert.match(shown({}), /disabled="" title="Le Cerebro de cette machine est trop ancien/);
  assert.doesNotMatch(shown({ kind: 'session', options: [], details: null }), /Demander des détails/);
  const running = { status: 'running', asked: 'Quels frais ?', at: 1, text: '', options: [], error: null };
  assert.match(shown({ details: running }), /Recherche de détails en cours : « Quels frais \? »/);
  const done = { ...running, status: 'done', text: 'Le **prestataire** encaisse.', options: ['', 'Sans abonnement'] };
  const explained = shown({ details: done });
  assert.match(explained, /insp-explained"?[^>]*>.*Le <strong>prestataire<\/strong> encaisse\./);
  assert.match(explained, /insp-opt-detail">Frais fixes</, 'nothing more was said of it: its own detail stays');
  assert.match(explained, /insp-opt-detail">Sans abonnement</);
  assert.match(explained, />Demander d’autres détails…<\/button>/);
  const failed = shown({ details: { ...done, status: 'failed', error: 'Délai dépassé' } });
  assert.match(failed, /role="alert">Détails non obtenus : Délai dépassé/);
  assert.match(failed, /encaisse/, 'what was explained before stays');

  calls.length = 0;
  const props = { question: question('q1', { details: null }) };
  const { tree } = await interactive('backlog/QuestionDetails.tsx', 'AskDetails', props, [true, ' Quels frais ? ']);
  button(tree, 'Demander').props.onClick();
  await settle();
  assert.deepEqual(calls, [['askDetails', 'q1', 'Quels frais ?']]);
});

test('an action whose turn has not come says after what, with nothing to answer', () => {
  const action = question('qa', { kind: 'action', text: 'Essayer l’application', options: [] });
  const markup = html(h(LaterCard, { question: action, after: ['ca76', 'c2d8·1'] }));
  assert.match(markup, /Plus tard : ton action/);
  assert.match(markup, /rien à faire maintenant/);
  assert.match(markup, /Possible après ca76, c2d8·1/);
  assert.doesNotMatch(markup, /<button|<textarea|<input/);
});

test('a confirmation has its letters and no « Autre »; a question of a session has no option, only the text to type', () => {
  full();
  const confirmation = html(h(QuestionBlock, questionProps({ question: confirm })));
  assert.deepEqual(
    [...confirmation.matchAll(/class="fchip[^"]*"[^>]*>(\w+)</g)].map((match) => match[1]),
    ['A', 'B', 'C'],
  );
  assert.match(confirmation, /décide du lancement de la tâche/);
  const [reason] = scripted.decision.analyses[0].result.reasons;
  assert.ok(confirmation.includes(`<li>${reason}</li>`), 'the reasons of the analysis, to decide on');
  assert.ok(!html(h(QuestionBlock, questionProps())).includes('Ce que dit l’analyse'));
  assert.match(confirmation, />Envoyer la réponse<\/button>/);
  const asked = question('qs', { kind: 'session', text: 'Quel nom donner au fichier ?', options: [] });
  const session = html(h(QuestionBlock, questionProps({ question: asked, questions: [asked] })));
  assert.ok(!session.includes('class="fchip'), 'no letter to choose from');
  assert.match(
    session,
    /<input aria-label="Réponse à taper dans la session" placeholder="Réponse à taper dans la session…"/,
  );
  assert.match(session, /tapée dans la session/);
  assert.ok(!session.includes('aria-label="Ce que la réponse relance"'), 'it holds no sub-task');
});

test('the send button answers with the option chosen and the precision typed, or with an answer of the owner’s own', async () => {
  const props = questionProps();
  const chosen = await interactive('backlog/DecisionCards.tsx', 'QuestionBlock', props, [undefined, '  Pour la v1 ']);
  button(chosen.tree, 'Envoyer et relancer l’analyse').props.onClick();
  await settle();
  assert.deepEqual(
    calls,
    [['answerQuestion', 'q1', 'Prestataire A', 'Pour la v1']],
    'the proposed one is chosen at first, the precision is trimmed',
  );
  // The proposed option is the one chosen at first, wherever it stands.
  const second = question('q9', {
    options: [
      { label: 'Premier', detail: '', proposed: false },
      { label: 'Second', detail: '', proposed: true },
    ],
  });
  assert.match(
    html(h(QuestionBlock, questionProps({ question: second, questions: [second] }))),
    /class="insp-opt on" aria-pressed="true"><b>B<\/b>/,
  );
  calls.length = 0;
  const other = await interactive('backlog/DecisionCards.tsx', 'QuestionBlock', props, ['Prestataire B', 'Précis']);
  button(other.tree, 'Envoyer et relancer l’analyse').props.onClick();
  await settle();
  assert.deepEqual(calls, [['answerQuestion', 'q1', 'Prestataire B', 'Précis']]);
  // A click on a card or on a letter chooses it.
  const picking = await interactive('backlog/DecisionCards.tsx', 'QuestionBlock', props);
  const cards = findAll(
    picking.tree,
    (node) => node.type === 'button' && String(node.props.className).startsWith('insp-opt'),
  );
  cards[1].props.onClick();
  button(picking.tree, 'B').props.onClick();
  button(picking.tree, 'Autre').props.onClick();
  assert.deepEqual(picking.updates, [
    { index: 0, value: 'Prestataire B' },
    { index: 0, value: 'Prestataire B' },
    { index: 0, value: 'other' },
  ]);
  // « Autre »: a field for the answer; a blank one is not sent.
  calls.length = 0;
  const own = await interactive('backlog/DecisionCards.tsx', 'QuestionBlock', props, [
    'other',
    '',
    'Un autre prestataire',
  ]);
  button(own.tree, 'Envoyer et relancer l’analyse').props.onClick();
  await settle();
  assert.deepEqual(calls, [['answerQuestion', 'q1', 'Un autre prestataire', '']]);
  calls.length = 0;
  const blank = await interactive('backlog/DecisionCards.tsx', 'QuestionBlock', props, ['other', '', '   ']);
  assert.equal(button(blank.tree, 'Envoyer et relancer l’analyse').props.disabled, true);
  // A question a session asked takes the owner’s text, typed into the session ([SPEC-PL-9]).
  const asked = question('qs', { kind: 'session', text: 'Quel nom donner au fichier ?', options: [] });
  const typed = await interactive(
    'backlog/DecisionCards.tsx',
    'QuestionBlock',
    questionProps({ question: asked, questions: [asked], subtasks: [] }),
    [undefined, '', 'resultat.txt'],
  );
  button(typed.tree, 'Envoyer la réponse').props.onClick();
  await settle();
  assert.deepEqual(calls, [['answerQuestion', 'qs', 'resultat.txt', '']]);
  // A refusal of the server is shown under the button.
  const refused = await interactive('backlog/DecisionCards.tsx', 'QuestionBlock', props, [
    undefined,
    '',
    '',
    false,
    'Réponse refusée',
  ]);
  assert.match(text(findAll(refused.tree, (node) => node.props?.role === 'alert')), /Réponse refusée/);
});

// The head of the inspector, run as plain functions: `states` feed the useState calls of the head (« … », the reason of a
// launch that did not start, the question to replace a splitting).
const headProps = (over = {}) => {
  const candidate = over.task ?? task({ triage: triage({ openQuestions: 0 }) });
  return {
    task: candidate,
    state: taskState(candidate, { sessions: [], tasks: store.tasks, launching: new Set(), commandActive: false }),
    hasQuestion: false,
    confirmOpen: false,
    correcting: false,
    onCorrect: () => calls.push(['correct']),
    onEdit: () => calls.push(['edit']),
    onClose: undefined,
    ...over,
  };
};
const head = (over, states = [true]) => interactive('backlog/TaskHead.tsx', 'TaskHead', headProps(over), states);
const labels = (tree) =>
  findAll(tree, (node) => node.type === 'button').map((node) => text(node) || node.props['aria-label']);

test('the head leads with « Répondre » to a question that waits, then the launch, then the analysis gestures', async () => {
  full();
  const waiting = await head({ hasQuestion: true }, [false]);
  assert.deepEqual(labels(waiting.tree), ['Répondre', 'Lancer', 'Ré-analyser', 'Corriger le verdict', '…']);
  const [first] = findAll(waiting.tree, (node) => node.type === 'button');
  assert.equal(first.props.className, 'btn sm primary', 'the first gesture leads');
  assert.equal(
    findAll(waiting.tree, (node) => String(node.props?.className) === 'btn sm primary').length,
    1,
    'one only',
  );
  // The confirmation holds the launch: it is not offered a second time, nor with the review.
  const confirming = await head({ hasQuestion: true, confirmOpen: true }, [true]);
  assert.ok(!labels(confirming.tree).includes('Lancer'));
  assert.ok(!labels(confirming.tree).includes('Lancer, relecture à la fin'));
  // A task that the queue can start alone leads with « Planifier… ».
  const autonomous = task({ triage: triage({ verdict: 'autonomous', confidence: 0.95, openQuestions: 0 }) });
  assert.deepEqual(labels((await head({ task: autonomous }, [false])).tree).slice(0, 3), [
    'Planifier…',
    'Lancer',
    'Ré-analyser',
  ]);
});

test('the head says that the session waits for its owner, leads to it and puts the analysis gestures behind « … » [SPEC-PL-10]', async () => {
  full();
  const started = task({ status: 'started', sessionId: 's1', triage: triage({ openQuestions: 0 }) });
  const session = (over = {}) => ({
    id: 's1',
    title: 'Paiement ·4',
    status: 'waiting',
    attentionReason: 'Antigravity CLI needs tool confirmation',
    attentionDetail: null,
    updatedAt: 1,
    ...over,
  });
  const stateOf = (sessions) => taskState(started, { sessions, tasks: [], launching: new Set(), commandActive: false });
  const banner = (tree) => findAll(tree, (node) => node.props?.className === 'insp-wait');
  const shown = async (over, states = [false]) =>
    (await head({ task: started, state: stateOf([session(over)]) }, states)).tree;

  const shut = await shown();
  assert.equal(
    text(banner(shut)[0]),
    'La session attend ton autorisationAntigravity CLI needs tool confirmationOuvrir la session',
  );
  const [link] = findAll(banner(shut)[0], (node) => node.type === 'a');
  assert.equal(link.props.href, '#/s/s1');
  assert.equal(link.props.className, 'btn sm primary');
  assert.deepEqual(labels(shut), ['…'], 'nothing competes with the banner');

  const open = labels(await shown({}, [true]));
  assert.ok(!open.includes('Ré-analyser') && !open.includes('Corriger le verdict'), 'the verdict is behind it');

  const tool = await shown({ attentionDetail: { kind: 'permission', tool: 'Bash', summary: 'npm test\nsuite' } });
  assert.match(text(banner(tool)[0]), /^La session attend ton autorisationBash · npm test/);
  const asked = { question: 'Quelle permission donner ?', options: [], multiSelect: false };
  const question = await shown({
    attentionReason: 'Question',
    attentionDetail: { kind: 'questions', questions: [asked] },
  });
  assert.match(text(banner(question)[0]), /^La session attend ta réponse« Quelle permission donner \? »/);
  const notified = await shown({ attentionReason: 'Question : quelle permission donner ?' });
  assert.match(text(banner(notified)[0]), /^La session attend ta réponse/);

  for (const status of ['running', 'idle', 'exited']) {
    const other = await shown({ status, subtaskId: null, attentionReason: 'Tour terminé' });
    assert.equal(banner(other).length, 0, `no banner while the session is ${status}`);
    assert.ok(!labels(other).includes('Ré-analyser'), `no analysis of a task under way: ${status}`);
  }
});

test('a task whose run failed is « Bloquée » as in the Pipeline, with the reason and what lifts it [SPEC-PL-7]', async () => {
  full();
  const over = { triage: triage({ openQuestions: 0, subtasksDone: 1, subtasksTotal: 7 }) };
  const failedRun = { id: 'r1', reason: 'Agent introuvable' };
  for (const status of ['started', 'todo']) {
    const failed = task({ ...over, status, sessionId: null, failedRun });
    const state = taskState(failed, { sessions: [], tasks: [], launching: new Set(), commandActive: false });
    assert.equal(state.pill.label, 'Bloquée', status);
    assert.match(state.pill.title, /Agent introuvable/);
    assert.equal(state.start, null, 'a session by hand would leave the run behind');
    assert.equal(rowStatus(failed, state.pill, triageCell(failed, 0.9, [])).text, 'Bloquée');
    assert.equal(executionLabel(failed, null), 'exécution arrêtée');
    const { tree } = await head({ task: failed, state }, [false]);
    assert.match(text(tree), /La tâche s’est arrêtée\. Agent introuvable/);
    calls.length = 0;
    button(tree, 'Relancer').props.onClick();
    button(tree, 'Annuler l’exécution').props.onClick();
    await settle();
    assert.deepEqual(calls, [
      ['retryRun', 'r1'],
      ['cancelRun', 'r1'],
    ]);
    assert.ok(!labels(tree).includes('Lancer'), 'the server would refuse it');
  }
  const healthy = task({ ...over, status: 'started', sessionId: null, failedRun: null });
  assert.equal(
    taskState(healthy, { sessions: [], tasks: [], launching: new Set(), commandActive: false }).pill.label,
    'En cours',
  );
});

test('a session stopped before the end says why and how to go on; finished work waits for its validation [SPEC-PL-7] [SPEC-PL-10]', async () => {
  full();
  const at = async (session, triageOver) => {
    const started = task({
      status: 'started',
      sessionId: 's1',
      triage: triage({ openQuestions: 0, subtasksDone: 4, subtasksTotal: 6, ...triageOver }),
    });
    const sessions =
      session === null
        ? []
        : [{ id: 's1', title: 'Fenêtre ·5', attentionDetail: null, updatedAt: 1, subtaskId: 'x', ...session }];
    const state = taskState(started, { sessions, tasks: [], launching: new Set(), commandActive: false });
    const { tree } = await head({ task: started, state }, [false]);
    return {
      pill: state.pill.label,
      banner: findAll(tree, (node) => node.props?.className === 'insp-wait')
        .map(text)
        .join(''),
    };
  };
  const slept = 'Arrêt sur erreur : l’ordinateur s’est mis en veille pendant la réponse';
  const error = await at({ status: 'idle', attentionReason: slept }, { subtasksRunning: 1 });
  assert.equal(error.pill, 'Session arrêtée');
  assert.equal(
    error.banner,
    `La session s’est arrêtée avant la fin${slept}Pour qu’elle reprenne, ouvre-la et écris « continue ».Ouvrir la session`,
  );
  const silent = await at({ status: 'idle', attentionReason: 'Inactif (heuristique)' }, { subtasksRunning: 1 });
  assert.equal(silent.pill, 'Session arrêtée');
  assert.match(silent.banner, /Session silencieuse, sans fin de tour signalée/);
  const closed = await at({ status: 'exited', attentionReason: null }, { subtasksRunning: 1 });
  assert.equal(closed.pill, 'Session arrêtée');
  assert.match(closed.banner, /« Relancer » est sur sa carte du Pipeline/);
  const byHand = await at({ status: 'idle', attentionReason: slept, subtaskId: null }, { subtasksRunning: 0 });
  assert.equal(byHand.pill, 'Session arrêtée', 'an error stops a session opened by hand too');

  const toRead = await at({ status: 'idle', attentionReason: 'Tour terminé' }, { subtasksRunning: 0, subtasksDone: 6 });
  assert.deepEqual(toRead, { pill: 'À valider', banner: '' });
  assert.deepEqual(await at({ status: 'running', attentionReason: null }, { subtasksRunning: 1 }), {
    pill: 'En cours',
    banner: '',
  });
  assert.equal((await at(null, { subtasksRunning: 0 })).pill, 'En cours', 'between two sub-tasks');
  assert.equal((await at(null, { subtasksRunning: 0, subtasksDone: 6 })).pill, 'À valider', 'every sub-task is done');
});

test('the head names « Lancer quand même » for a dependency still open, and no launch for a task that cannot start', async () => {
  full();
  store.tasks = [{ id: 'dep1', status: 'todo', projectId: 'p', text: 'Autre', dependsOn: [] }];
  const waiting = await head({ task: task({ dependsOn: ['dep1'], triage: triage({ openQuestions: 0 }) }) }, [false]);
  assert.deepEqual(labels(waiting.tree), ['Lancer', 'Lancer quand même', 'Ré-analyser', 'Corriger le verdict', '…']);
  store.tasks = [{ id: 'dep1', status: 'done', projectId: 'p', text: 'Autre', dependsOn: [] }];
  const free = await head({ task: task({ dependsOn: ['dep1'] }) }, [false]);
  assert.ok(!labels(free.tree).includes('Lancer quand même'), 'its dependency is done');
  store.tasks = [];
  for (const over of [{ status: 'started' }, { status: 'done' }, { sessionId: 's1' }, { automation: 'manual' }]) {
    assert.ok(
      !labels((await head({ task: task(over) }, [true])).tree).includes('Lancer'),
      `no « Lancer » for ${JSON.stringify(over)}`,
    );
  }
  const validated = await head({ task: task({ validatedAt: Date.UTC(2026, 11, 20, 10, 0) }) }, [true]);
  assert.ok(labels(validated.tree).includes('Lancer'), 'a validated task that waits can still be started at once');
  assert.ok(
    !labels(validated.tree).includes('Lancer, relecture à la fin'),
    'the review was asked when it was validated',
  );
  const manual = await head({ task: task({ automation: 'manual' }) }, [true]);
  assert.ok(labels(manual.tree).includes('Remettre en automatique'));
  assert.ok(!labels(manual.tree).includes('Je m’en charge'), 'no « Je m’en charge » once taken over');
  const auto = await head({}, [true]);
  assert.ok(labels(auto.tree).includes('Je m’en charge'));
  assert.ok(!labels(auto.tree).includes('Remettre en automatique'));
});

test('the head of a command offers no launch and no analysis, and the inspector reads none for it', async () => {
  full();
  const command = task({ execution: { type: 'command', command: 'x.sh' } });
  const { tree } = await head({ task: command }, [true]);
  for (const label of [
    'Lancer',
    'Lancer, relecture à la fin',
    'Ré-analyser',
    'Corriger le verdict',
    'Je m’en charge',
  ]) {
    assert.ok(!labels(tree).includes(label), `no « ${label} » for a command`);
  }
  assert.ok(labels(tree).includes('Marquer terminée'));
  // A command has no analysis to lead with: its session by hand and its time on the Agenda are the gestures.
  assert.deepEqual(labels((await head({ task: command }, [false])).tree), [
    'Planifier…',
    'Traiter dans une session…',
    '…',
  ]);
  reads.length = 0;
  const markup = html(h(TaskInspector, { task: command }));
  assert.ok(!markup.includes('insp-verdict'), 'neither a verdict nor a question');
  assert.deepEqual(reads, [['c2d8aaaa', false]]);
  html(h(TaskInspector, { task: task({ status: 'done' }) }));
  assert.deepEqual(reads.at(-1), ['c2d8aaaa', false]);
  html(h(TaskInspector, { task: task() }));
  assert.deepEqual(reads.at(-1), ['c2d8aaaa', true]);
});

test('the decision of a task is read when there is something to read, and left alone otherwise', async () => {
  const read = async (...args) => {
    calls.length = 0;
    const fake = fakeReact([], { effects: true });
    const tree = await createTree(stubs, fake.react).load('backlog/useTaskDecision.ts');
    tree.useTaskDecision('c2d8aaaa', ...args);
    await settle();
    return calls.slice();
  };
  const both = [
    ['loadDecision', 'c2d8aaaa'],
    ['loadHistory', 'c2d8aaaa'],
  ];
  assert.deepEqual(await read(true), both);
  assert.deepEqual(await read(), both, 'read by default');
  assert.deepEqual(await read(false), []);
});

test('the gestures of the head ask the server to launch, take over, put back in automatic and analyse again', async () => {
  full();
  const { tree } = await head({}, [true]);
  button(tree, 'Lancer').props.onClick();
  button(tree, 'Lancer, relecture à la fin').props.onClick();
  button(tree, 'Je m’en charge').props.onClick();
  button(tree, 'Ré-analyser').props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['launchTask', 'c2d8aaaa', { review: false, force: false }],
    ['launchTask', 'c2d8aaaa', { review: true, force: false }],
    ['takeOverTask', 'c2d8aaaa'],
    ['analyzeTask', 'c2d8aaaa', false],
  ]);
  calls.length = 0;
  const manual = await head({ task: task({ automation: 'manual' }) }, [true]);
  button(manual.tree, 'Remettre en automatique').props.onClick();
  await settle();
  assert.deepEqual(calls, [['updateTask', 'c2d8aaaa', { automation: 'auto' }]]);
  calls.length = 0;
  store.tasks = [{ id: 'dep1', status: 'todo', projectId: 'p', text: 'Autre', dependsOn: [] }];
  const anyway = await head({ task: task({ dependsOn: ['dep1'] }) }, [false]);
  button(anyway.tree, 'Lancer quand même').props.onClick();
  await settle();
  store.tasks = [];
  assert.deepEqual(calls, [['launchTask', 'c2d8aaaa', { review: false, force: true }]]);
  calls.length = 0;
  button(tree, 'Corriger le verdict').props.onClick();
  assert.deepEqual(calls, [['correct']]);
  const correcting = await head({ correcting: true }, [false]);
  assert.equal(button(correcting.tree, 'Corriger le verdict').props.disabled, true, 'the form is already open');
});

test('« Répondre » takes the owner to the answer of the task, and says nothing when it is not there', async () => {
  full();
  const found = [];
  globalThis.document = {
    getElementById: (id) => {
      found.push(id);
      return id === 'insp-answer-c2d8aaaa'
        ? {
            scrollIntoView: (options) => calls.push(['scroll', options]),
            querySelector: () => ({ focus: () => calls.push(['focus']) }),
          }
        : null;
    },
  };
  try {
    const { tree } = await head({ hasQuestion: true }, [false]);
    button(tree, 'Répondre').props.onClick();
    assert.deepEqual(found, ['insp-answer-c2d8aaaa']);
    assert.deepEqual(calls, [['scroll', { block: 'nearest' }], ['focus']]);
    const other = await head({ hasQuestion: true, task: task({ id: 'elsewhere' }) }, [false]);
    button(other.tree, 'Répondre').props.onClick();
    assert.deepEqual(calls, [['scroll', { block: 'nearest' }], ['focus']], 'nothing to scroll to');
  } finally {
    delete globalThis.document;
  }
});

test('« Lancer » says why nothing started, and « Ré-analyser » asks before replacing a splitting edited by hand', async () => {
  full();
  Object.assign(launched, { started: false, reason: 'Attend 1 tâche(s) dont elle dépend' });
  const { tree, updates } = await head({}, [true]);
  button(tree, 'Lancer').props.onClick();
  await settle();
  assert.deepEqual(
    updates.filter((update) => typeof update.value === 'string'),
    [{ index: 1, value: 'Attend 1 tâche(s) dont elle dépend' }],
    'the reason is kept for the screen',
  );
  Object.assign(launched, { started: true, reason: null });
  assert.match(text((await head({}, [true, 'Un motif'])).tree), /Validée, mais rien n’est parti : Un motif/);
  assert.ok(!text((await head({}, [true])).tree).includes('rien n’est parti'));
  calls.length = 0;
  const started = await head({}, [true, 'Un ancien motif']);
  button(started.tree, 'Lancer').props.onClick();
  await settle();
  assert.deepEqual(
    started.updates.filter((update) => update.index === 1),
    [{ index: 1, value: null }],
    'a start clears it',
  );

  calls.length = 0;
  const edited = task({ subtasksEditedAt: 5, triage: triage({ openQuestions: 0 }) });
  const first = await head({ task: edited }, [true]);
  button(first.tree, 'Ré-analyser').props.onClick();
  await settle();
  assert.deepEqual(calls, [], 'nothing is asked of the server before the confirmation');
  assert.deepEqual(
    first.updates.filter((update) => update.index === 2),
    [{ index: 2, value: true }],
  );
  const asking = await head({ task: edited }, [true, undefined, true]);
  assert.match(text(asking.tree), /Le découpage a été modifié à la main/);
  button(asking.tree, 'Annuler').props.onClick();
  assert.deepEqual(
    asking.updates.filter((update) => update.index === 2),
    [{ index: 2, value: false }],
  );
  button(asking.tree, 'Remplacer le découpage').props.onClick();
  await settle();
  assert.deepEqual(calls, [['analyzeTask', 'c2d8aaaa', true]]);
  calls.length = 0;
  const plain = await head({}, [true]);
  button(plain.tree, 'Ré-analyser').props.onClick();
  await settle();
  assert.deepEqual(calls, [['analyzeTask', 'c2d8aaaa', false]], 'a splitting nobody edited is replaced without asking');
});

test('a refusal of the server is shown in the head, under the gestures', async () => {
  full();
  const refused = await head({}, [true, undefined, undefined, false, 'Lancement refusé']);
  assert.match(text(findAll(refused.tree, (node) => node.props?.role === 'alert')), /Lancement refusé/);
});

const tableProps = (over = {}) => ({
  task: task(),
  epics: [],
  questions: scripted.decision?.questions ?? [],
  subtasks: scripted.decision?.subtasks ?? [],
  threshold: 0.9,
  ...over,
});

test('« Exécution » is a table of the mode, the model, the account, the folder, what happens at the release, the due date', () => {
  full();
  store.agents = agents;
  try {
    const markup = html(h(TableOf, tableProps()));
    const rows = [...markup.matchAll(/<dt>([^<]+)<\/dt><dd>(.*?)<\/dd>/g)].map((match) => [
      match[1],
      match[2]
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    ]);
    assert.deepEqual(rows, [
      ['Mode', 'une session par sous-tâche'],
      ['Modèle', 'claude Sonnet 5.5 · high'],
      ['Compte', 'auto, le moins chargé'],
      ['Dossier', 'copie isolée de la tâche'],
      ['Au déblocage', 'attend ta réponse part seule ensuite'],
      ['Relecture', 'à la fin'],
      ['Échéance', 'aucune +1 j +1 sem. +1 mois'],
    ]);
    const [project] = store.projects;
    store.projects = [{ ...project, workspaceMode: 'shared' }];
    try {
      assert.match(html(h(TableOf, tableProps())), /<dt>Dossier<\/dt><dd>copie isolée de la tâche<\/dd>/);
    } finally {
      store.projects = [project];
    }
    assert.ok(!markup.includes('<select'));
    assert.ok(!markup.includes('data-stub="llm"'), 'the buttons of the model open on a click, not before');
    assert.ok(!markup.includes('propre à la tâche'));
    const own = html(
      h(TableOf, {
        ...tableProps(),
        task: task({ runSettings: { agent: 'claude', model: 'haiku', effort: 'low', review: true } }),
      }),
    );
    assert.match(own, /claude Haiku 5\.5 · low/);
    assert.match(own, /propre à la tâche/);
    assert.match(own, /<input type="checkbox" checked=""/);
    // Any of the three settings makes it the task’s own; the review alone does not.
    const withEffort = html(h(TableOf, { ...tableProps(), task: task({ runSettings: { effort: 'low' } }) }));
    assert.match(withEffort, /propre à la tâche/);
    const withModel = html(h(TableOf, { ...tableProps(), task: task({ runSettings: { model: 'haiku' } }) }));
    assert.match(withModel, /propre à la tâche/);
    const reviewOnly = html(h(TableOf, { ...tableProps(), task: task({ runSettings: { review: true } }) }));
    assert.ok(!reviewOnly.includes('propre à la tâche'));
    const late = html(h(TableOf, { ...tableProps(), task: task({ dueDate: '2000-01-01' }) }));
    assert.match(late, /class="insp-value overdue"[^>]*>[^<]*en retard/);
    const finished = html(h(TableOf, { ...tableProps(), task: task({ dueDate: '2000-01-01', status: 'done' }) }));
    assert.ok(!finished.includes('overdue') && !finished.includes('en retard'), 'a finished task is not late');
  } finally {
    store.agents = [];
  }
});

test('a click on the model opens its buttons under the table, and each change is saved; « Suivre le projet » gives the project’s back', async () => {
  full();
  const project = store.projects[0].sessionDefaults;
  assert.deepEqual(effectiveRunSelection({ sessionDefaults: project }, null), project);
  assert.deepEqual(effectiveRunSelection({ sessionDefaults: project }, { effort: 'low' }), {
    agent: 'claude',
    model: 'sonnet',
    effort: 'low',
  });
  assert.deepEqual(effectiveRunSelection({ sessionDefaults: project }, { agent: 'codex', model: null, effort: null }), {
    agent: 'codex',
    model: null,
    effort: null,
  });
  assert.deepEqual(effectiveRunSelection(undefined, null), { agent: 'claude', model: null, effort: null });
  const shut = await interactive('backlog/ExecutionTable.tsx', 'ExecutionTable', tableProps(), [null]);
  button(shut.tree, 'claude sonnet · high').props.onClick();
  assert.deepEqual(shut.updates, [{ index: 0, value: 'model' }]);
  // Open: the selector with the selection of the task; no « Suivre le projet » while it follows the project.
  const follow = await interactive('backlog/ExecutionTable.tsx', 'ExecutionTable', tableProps(), ['model']);
  const shown = findAll(follow.tree, (node) => node.props?.['data-stub'] === 'llm');
  assert.equal(shown.length, 1);
  button(follow.tree, 'claude sonnet · high').props.onClick();
  assert.deepEqual(follow.updates, [{ index: 0, value: null }], 'a second click closes it');
  assert.deepEqual(JSON.parse(shown[0].props['data-value']), project);
  assert.match(text(follow.tree), /Agent, modèle et effort suivent le projet\./);
  assert.ok(!text(follow.tree).includes('Suivre le projet'));
  assert.equal(button(follow.tree, 'claude sonnet · high').props['aria-expanded'], true);
  // With a setting of its own.
  const own = task({ runSettings: { agent: 'claude', model: 'haiku', effort: 'low', review: true } });
  const { tree } = await interactive('backlog/ExecutionTable.tsx', 'ExecutionTable', tableProps({ task: own }), [
    'model',
  ]);
  button(tree, 'Suivre le projet').props.onClick();
  const review = findAll(tree, (node) => node.type === 'input' && node.props.type === 'checkbox')[0];
  review.props.onChange({ target: { checked: false } });
  await settle();
  assert.deepEqual(calls, [
    ['updateTask', 'c2d8aaaa', { runSettings: { review: true } }],
    ['updateTask', 'c2d8aaaa', { runSettings: { agent: 'claude', model: 'haiku', effort: 'low', review: false } }],
  ]);
  // A change in the selector is saved on the task, over what it had.
  calls.length = 0;
  const fake = fakeReact(['model']);
  const loaded = await createTree(stubs, fake.react).load('backlog/ExecutionTable.tsx');
  const raw = loaded.ExecutionTable(tableProps({ task: own }));
  const [selector] = findAll(raw, (node) => typeof node.type === 'function' && node.type.name === 'LlmSelector');
  selector.props.onChange({ agent: 'codex', model: null, effort: null });
  await settle();
  assert.deepEqual(calls, [
    ['updateTask', 'c2d8aaaa', { runSettings: { agent: 'codex', model: null, effort: null, review: true } }],
  ]);
});

test('the due date opens its field in place, and its buttons push it back', async () => {
  full();
  const dated = task({ dueDate: '2031-02-03' });
  const shut = await interactive('backlog/ExecutionTable.tsx', 'ExecutionTable', tableProps({ task: dated }), [null]);
  button(shut.tree, '+1 j').props.onClick();
  await settle();
  assert.equal(calls[0][0], 'updateTask');
  assert.equal(calls[0][2].dueDate, '2031-02-04');
  button(shut.tree, '+1 sem.').props.onClick();
  button(shut.tree, '+1 mois').props.onClick();
  await settle();
  assert.deepEqual(
    calls.map((call) => call[2].dueDate),
    ['2031-02-04', '2031-02-10', '2031-03-03'],
  );
  calls.length = 0;
  const open = await interactive('backlog/ExecutionTable.tsx', 'ExecutionTable', tableProps({ task: dated }), ['due']);
  const [field] = findAll(open.tree, (node) => node.type === 'input' && node.props.type === 'date');
  assert.equal(field.props.value, '2031-02-03');
  field.props.onChange({ target: { value: '2032-01-01' } });
  button(open.tree, 'Effacer').props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['updateTask', 'c2d8aaaa', { dueDate: '2032-01-01' }],
    ['updateTask', 'c2d8aaaa', { dueDate: null }],
  ]);
  calls.length = 0;
  const failing = await interactive('backlog/ExecutionTable.tsx', 'ExecutionTable', tableProps(), [
    null,
    false,
    null,
    false,
    'Échéance refusée',
  ]);
  assert.match(text(findAll(failing.tree, (node) => node.props?.role === 'alert')), /Échéance refusée/);
});

test('the inspector gives the sections in the order of the mockup: the question, where to answer, what it relaunches, the dependencies, « Exécution », the description, the sub-tasks, the files, the history', () => {
  full();
  const markup = html(h(TaskInspector, { task: task() }));
  const order = [
    'class="insp-h"',
    'Attend ta réponse : 2 demandes',
    'aria-label="Où répondre"',
    'aria-label="Ce que la réponse relance"',
    'data-stub="relations"',
    'aria-label="Exécution"',
    'aria-label="Description"',
    'aria-label="Sous-tâches"',
    'aria-label="Fichiers prévus"',
    'aria-label="Historique de la décision"',
  ];
  const positions = order.map((marker) => markup.indexOf(marker));
  assert.ok(
    positions.every((at) => at >= 0),
    `every section is there: ${JSON.stringify(positions)}`,
  );
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
    'in that order',
  );
  assert.equal(
    [...markup.matchAll(/aria-label="Où répondre"/g)].length,
    2,
    'each question has its own place to answer',
  );
  assert.equal([...markup.matchAll(/id="insp-answer-c2d8aaaa"/g)].length, 1, '« Répondre » leads to the first one');
  assert.match(markup, /Note de test/);
  assert.match(markup, /<code>|src\/paiement\.js/);
  assert.match(
    markup,
    /<pre class="task-text">Page de paiement<\/pre>/,
    'the first line is the title, the rest the description',
  );
  assert.equal([...markup.matchAll(/<select/g)].length, 0);
  // Without a question, the verdict of the analysis leads; with every question answered, nothing is left to answer.
  scripted.decision.questions = scripted.decision.questions.map((entry) => ({
    ...entry,
    status: 'answered',
    answer: 'x',
  }));
  const analysed = html(h(TaskInspector, { task: task() }));
  assert.match(analysed, /aria-label="Analyse"/);
  assert.ok(!analysed.includes('Où répondre'));
  assert.match(analysed, /aria-label="Fichiers prévus"/);
  scripted.decision.analyses = [analysis({ result: { reasons: ['Raison'], files: [] } })];
  assert.ok(!html(h(TaskInspector, { task: task() })).includes('Fichiers prévus'), 'no file expected: no section');
  assert.ok(analysed.indexOf('aria-label="Analyse"') < analysed.indexOf('data-stub="relations"'));
  // A finished task and a command have no analysis to read.
  const done = html(h(TaskInspector, { task: task({ status: 'done' }) }));
  assert.ok(!done.includes('insp-verdict'));
  assert.match(
    html(h(TaskInspector, { task: task({ execution: { type: 'command', command: 'x.sh' } }) })),
    /data-stub="command-run"/,
  );
});

test('the inspector says that it is reading the analysis, and that it could not', () => {
  scripted.decision = null;
  scripted.error = null;
  assert.match(html(h(TaskInspector, { task: task({ triage: null }) })), /Lecture de l’analyse…/);
  scripted.error = 'Lecture de l’analyse impossible';
  const failed = html(h(TaskInspector, { task: task({ triage: null }) }));
  assert.match(failed, /role="alert">Lecture de l’analyse impossible/);
  assert.match(failed, />Réessayer<\/button>/);
});

test('the form of the correction opens under the verdict, and the head opens it', async () => {
  full();
  scripted.decision.questions = [];
  const open = await interactive('backlog/TaskInspector.tsx', 'TaskInspector', { task: task() }, [
    false,
    'Texte',
    true,
  ]);
  assert.equal(findAll(open.tree, (node) => node.type === 'form').length, 1, 'the form of the correction');
  assert.match(text(open.tree), /Corriger le verdict/);
  const idle = await interactive('backlog/TaskInspector.tsx', 'TaskInspector', { task: task() }, [false, 'Texte']);
  assert.equal(findAll(idle.tree, (node) => node.type === 'form').length, 0);
  button(idle.tree, 'Corriger le verdict').props.onClick();
  assert.deepEqual(
    idle.updates.filter((update) => update.index === 2),
    [{ index: 2, value: true }],
  );
});

test('a correction needs a note for « Humain » and a task for « Prérequis », and sends what was chosen', async () => {
  assert.equal(verdictProblem('autonomous', '', []), null);
  assert.match(verdictProblem('human', '  ', []), /ce que vous voulez faire/);
  assert.equal(verdictProblem('human', 'Je relis', []), null);
  assert.match(verdictProblem('prerequisite', '', []), /au moins une tâche/);
  assert.equal(verdictProblem('prerequisite', '', ['d41f']), null);
  store.tasks = [
    { id: 'd41f0000', projectId: 'p', text: 'Autre tâche', status: 'todo' },
    { id: 'z9990000', projectId: 'p', text: 'Terminée', status: 'done' },
    { id: 'o1', projectId: 'other', text: 'D’un autre projet', status: 'todo' },
  ];
  try {
    const verdict = await interactive(
      'backlog/VerdictForm.tsx',
      'VerdictForm',
      { task: task(), onClose: () => calls.push(['close']) },
      ['prerequisite', '', ['d41f0000']],
    );
    const chips = findAll(verdict.tree, (node) => node.type === 'button' && node.props['aria-pressed'] !== undefined);
    assert.deepEqual(
      chips.map((chip) => text(chip)),
      ['d41f · Autre tâche'],
      'open tasks of the project only',
    );
    assert.equal(chips[0].props['aria-pressed'], true);
    const form = findAll(verdict.tree, (node) => node.type === 'form')[0];
    calls.length = 0;
    form.props.onSubmit({ preventDefault() {} });
    await settle();
    assert.deepEqual(calls, [['correctVerdict', 'c2d8aaaa', 'prerequisite', '', ['d41f0000']], ['close']]);
    // A human verdict without a note sends nothing.
    const human = await interactive('backlog/VerdictForm.tsx', 'VerdictForm', { task: task(), onClose() {} }, [
      'human',
      '',
      [],
    ]);
    calls.length = 0;
    findAll(human.tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    await settle();
    assert.deepEqual(calls, []);
    const submit = findAll(human.tree, (node) => node.type === 'button' && node.props.type === 'submit')[0];
    assert.equal(submit.props.disabled, true);
  } finally {
    store.tasks = [];
  }
});
