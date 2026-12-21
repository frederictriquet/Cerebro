import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-10] The decision view of the inspector of a task: what it shows of the analysis, and what each button asks.
const calls = [];
const scripted = { decision: null, events: [], error: null };
const store = {
  pipelineVersion: 0,
  agents: [],
  projects: [
    {
      id: 'p',
      automationSettings: { threshold: 0.9 },
      sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high' },
    },
  ],
  tasks: [],
  updateTask: async (id, patch) => calls.push(['updateTask', id, patch]),
};
const api = Object.fromEntries(
  ['answerQuestion', 'validateTask', 'takeOverTask', 'analyzeTask', 'correctVerdict'].map((name) => [
    name,
    async (...args) => calls.push([name, ...args]),
  ]),
);
const stubs = {
  'store.tsx': { useStore: () => store },
  'backlog/useTaskDecision.ts': {
    useTaskDecision: () => ({ ...scripted, retry: () => calls.push(['retry']) }),
  },
  'backlog/decision-api.ts': api,
  'LlmSelector.tsx': {
    LlmSelector: (props) => h('div', { 'data-stub': 'llm', 'data-value': JSON.stringify(props.value) }),
  },
};
const real = createTree(stubs);
const { DecisionPanel, isAnalyzable } = await real.load('backlog/DecisionPanel.tsx');
const { verdictProblem } = await real.load('backlog/VerdictForm.tsx');
const { effectiveRunSelection } = await real.load('backlog/ExecutionSettings.tsx');

/** Runs the components of `Component(props)` as plain functions, so the handlers of the host elements can be called. */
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

test('an open task that an agent does has an analysis to read; a finished one and a command have none', () => {
  assert.equal(isAnalyzable(task()), true);
  assert.equal(isAnalyzable(task({ status: 'done' })), false);
  assert.equal(isAnalyzable(task({ execution: { type: 'command', command: 'x.sh' } })), false);
});

test('the panel shows the verdict, the reasons, the questions with their options, the sub-tasks, the files and the history', () => {
  full();
  const markup = html(h(DecisionPanel, { task: task() }));
  assert.match(markup, /Humain · 2 questions/);
  assert.match(markup, /Un choix de produit manque\./);
  assert.match(markup, /haiku low/);
  // Questions: kind, text, what it holds, one button per option, the proposed one marked.
  assert.match(markup, /Question<\/span> Quel prestataire de paiement utiliser \?/);
  assert.match(markup, /Retient c2d8·1/);
  assert.match(markup, />Prestataire A \(proposé\)<\/button>/);
  assert.match(markup, />Prestataire B<\/button>/);
  // Until the scheduler of lot 5, « Lancer » is « Valider », in the question as in the actions.
  assert.match(markup, />Valider \(proposé\)<\/button>/);
  assert.match(markup, />Valider, relecture à la fin<\/button>/);
  assert.match(markup, />Je m’en charge<\/button>/);
  assert.ok(!markup.includes('>Lancer'), 'no « Lancer » before the scheduler');
  // The confirmation question holds the validation: the actions do not offer it a second time.
  assert.equal([...markup.matchAll(/>Valider, relecture à la fin<\/button>/g)].length, 1);
  assert.ok(!markup.includes('quand même'), 'no second « Valider » beside the question that holds it');
  // Sub-tasks.
  assert.match(markup, /c2d8·1<\/span><span class="decision-subtask-title">Sous-tâche 1/);
  assert.match(markup, /Attend la réponse à « Quel prestataire de paiement utiliser \? », votre validation/);
  assert.match(markup, /Attend après c2d8·1/);
  assert.match(markup, /class="decision-confidence under"[^>]*>0,40</);
  assert.match(markup, /class="decision-confidence">0,95</);
  assert.match(markup, /Terminée quand : Un test passe/);
  assert.match(markup, /<code>src\/paiement\.js<\/code>/);
  assert.match(markup, /Analyse \(à la création\) : Humain · 0,40/);
  assert.match(markup, /Note de test/);
  assert.equal([...markup.matchAll(/<select/g)].length, 0);
});

test('the panel says that it is reading, that it could not, and why an analysis failed', () => {
  scripted.decision = null;
  scripted.error = null;
  assert.match(html(h(DecisionPanel, { task: task({ triage: null }) })), /Lecture de l’analyse…/);
  scripted.error = 'Lecture de l’analyse impossible';
  const failed = html(h(DecisionPanel, { task: task({ triage: null }) }));
  assert.match(failed, /role="alert">Lecture de l’analyse impossible/);
  assert.match(failed, />Réessayer<\/button>/);
  scripted.error = null;
  scripted.decision = { task: task(), analyses: [], subtasks: [], questions: [] };
  const analysisFailed = html(
    h(DecisionPanel, {
      task: task({
        triage: triage({ verdict: null, analysis: { status: 'failed', trigger: 'created', error: 'Délai dépassé' } }),
      }),
    }),
  );
  assert.match(analysisFailed, /Analyse échouée/);
  assert.match(analysisFailed, /L’analyse a échoué : Délai dépassé/);
});

test('the actions follow the state of the task: validate, take over, put back in automatic', () => {
  full();
  scripted.decision.questions = [question('q1')];
  const actions = (over) => html(h(DecisionPanel, { task: task(over) }));
  const fresh = actions({ triage: triage({ openQuestions: 0 }) });
  assert.match(fresh, />Valider<\/button>/);
  assert.match(
    actions({ triage: triage({ openQuestions: 1 }) }),
    />Valider quand même<\/button>/,
    'a question is open',
  );
  assert.match(fresh, />Je m’en charge<\/button>/);
  assert.match(fresh, />Corriger le verdict<\/button>/);
  assert.match(fresh, />Ré-analyser<\/button>/);
  const validated = actions({ validatedAt: Date.UTC(2026, 11, 20, 10, 0) });
  assert.match(validated, /Validée le /);
  assert.ok(!/>Valider<\/button>/.test(validated) && !validated.includes('>Valider quand même<'), 'already validated');
  const manual = actions({ automation: 'manual' });
  assert.match(manual, /Vous vous en chargez/);
  assert.match(manual, />Remettre en automatique<\/button>/);
  assert.ok(!/>Je m’en charge<\/button><button[^>]*>Corriger/.test(manual), 'no « Je m’en charge » once taken over');
});

test('a click on an option answers with that option and the precision typed above it', async () => {
  full();
  const { tree } = await interactive(
    'backlog/DecisionQuestions.tsx',
    'DecisionQuestions',
    { questions: scripted.decision.questions, subtasks: scripted.decision.subtasks },
    ['Pour la v1'],
  );
  button(tree, 'Prestataire B').props.onClick();
  await settle();
  assert.deepEqual(calls, [['answerQuestion', 'q1', 'Prestataire B', 'Pour la v1']]);
  calls.length = 0;
  // The server keeps « Lancer » as the label of the answer: only the button says « Valider ».
  button(tree, 'Valider (proposé)').props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1)?.slice(0, 2), ['answerQuestion', 'q2']);
  assert.equal(calls.at(-1)?.[2], 'Lancer');
});

test('a question takes an answer of the owner’s own, a confirmation does not', async () => {
  full();
  const own = await interactive(
    'backlog/DecisionQuestions.tsx',
    'DecisionQuestions',
    { questions: scripted.decision.questions, subtasks: scripted.decision.subtasks },
    ['Pour la v1', 'Un autre prestataire'],
  );
  const forms = findAll(own.tree, (node) => node.type === 'form' && node.props.className === 'decision-other');
  assert.equal(forms.length, 1, 'only the question has one: a confirmation answers with its three buttons');
  forms[0].props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(calls, [['answerQuestion', 'q1', 'Un autre prestataire', 'Pour la v1']]);
  calls.length = 0;
  const blank = await interactive(
    'backlog/DecisionQuestions.tsx',
    'DecisionQuestions',
    { questions: scripted.decision.questions, subtasks: scripted.decision.subtasks },
    ['', '   '],
  );
  findAll(blank.tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(calls, [], 'a blank answer is not sent');
  const submit = findAll(blank.tree, (node) => node.type === 'button' && node.props.type === 'submit')[0];
  assert.equal(submit.props.disabled, true);
  assert.match(html(h(DecisionPanel, { task: task() })), /placeholder="Autre réponse…"/);
});

test('a question already answered is not offered again', async () => {
  full();
  const answered = [{ ...question('q1'), status: 'answered', answer: 'Prestataire A' }];
  assert.equal(
    html(
      h(real.load ? (await real.load('backlog/DecisionQuestions.tsx')).DecisionQuestions : null, {
        questions: answered,
        subtasks: [],
      }),
    ),
    '',
  );
});

test('the buttons of the actions ask the server for validation, taking over, automatic and a new analysis', async () => {
  full();
  scripted.decision.questions = [];
  const fresh = task({ triage: triage({ openQuestions: 0 }) });
  const { tree } = await interactive('backlog/DecisionPanel.tsx', 'DecisionPanel', { task: fresh });
  button(tree, 'Valider').props.onClick();
  button(tree, 'Valider, relecture à la fin').props.onClick();
  button(tree, 'Je m’en charge').props.onClick();
  button(tree, 'Ré-analyser').props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['validateTask', 'c2d8aaaa', false],
    ['validateTask', 'c2d8aaaa', true],
    ['takeOverTask', 'c2d8aaaa'],
    ['analyzeTask', 'c2d8aaaa'],
  ]);
  calls.length = 0;
  const manual = await interactive('backlog/DecisionPanel.tsx', 'DecisionPanel', {
    task: task({ automation: 'manual' }),
  });
  button(manual.tree, 'Remettre en automatique').props.onClick();
  await settle();
  assert.deepEqual(calls, [['updateTask', 'c2d8aaaa', { automation: 'auto' }]]);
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

test('the execution settings show the project’s unless the task has its own, and save each change', async () => {
  const project = { sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high' } };
  assert.deepEqual(effectiveRunSelection(project, null), { agent: 'claude', model: 'sonnet', effort: 'high' });
  assert.deepEqual(effectiveRunSelection(project, { effort: 'low' }), {
    agent: 'claude',
    model: 'sonnet',
    effort: 'low',
  });
  assert.deepEqual(effectiveRunSelection(project, { agent: 'codex', model: null, effort: null }), {
    agent: 'codex',
    model: null,
    effort: null,
  });
  assert.deepEqual(effectiveRunSelection(undefined, null), { agent: 'claude', model: null, effort: null });
  full();
  const follow = html(h(DecisionPanel, { task: task() }));
  assert.match(follow, /Agent, modèle et effort suivent le projet\./);
  assert.ok(!follow.includes('Suivre le projet'));
  assert.match(
    follow,
    /data-value="{&quot;agent&quot;:&quot;claude&quot;,&quot;model&quot;:&quot;sonnet&quot;,&quot;effort&quot;:&quot;high&quot;}"/,
  );
  const own = task({ runSettings: { agent: 'claude', model: 'haiku', effort: 'low', review: true } });
  assert.match(html(h(DecisionPanel, { task: own })), />Suivre le projet<\/button>/);
  const { tree } = await interactive('backlog/DecisionPanel.tsx', 'DecisionPanel', { task: own });
  button(tree, 'Suivre le projet').props.onClick();
  const review = findAll(tree, (node) => node.type === 'input' && node.props.type === 'checkbox')[0];
  review.props.onChange({ target: { checked: false } });
  await settle();
  assert.deepEqual(calls, [
    ['updateTask', 'c2d8aaaa', { runSettings: { review: true } }],
    ['updateTask', 'c2d8aaaa', { runSettings: { agent: 'claude', model: 'haiku', effort: 'low', review: false } }],
  ]);
});
