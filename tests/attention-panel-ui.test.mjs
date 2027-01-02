import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as backlog from '../shared/backlog.ts';
import * as attentionItems from '../web/src/attention-items.ts';
import * as integrationModel from '../web/src/integrations/integration-model.ts';
import { view as copyView } from './fixtures/worktree-view.mjs';
import * as format from '../web/src/format.ts';
import * as routeModule from '../web/src/route.ts';

// [SPEC-UI-3] The « À traiter » panel (bell and home) rendered in memory with the Vite transformer: no DOM, no server.
async function compile(name) {
  const url = new URL(`../web/src/${name}.tsx`, import.meta.url);
  const source = await readFile(url, 'utf8');
  const { code } = await transformWithOxc(source, url.pathname, { jsx: { runtime: 'automatic' } });
  const transformed = await moduleRunnerTransform(code, null, url.pathname, source);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('__vite_ssr_import__', '__vite_ssr_exportName__', transformed.code);
  return async (modules) => {
    const exports = {};
    await execute(
      (id) => {
        assert.ok(Object.hasOwn(modules, id), `Import inattendu : ${id}`);
        return modules[id];
      },
      (exported, get) => Object.defineProperty(exports, exported, { get }),
    );
    return exports;
  };
}

const h = react.createElement;
const now = 1_800_000_000_000;
const minutes = (count) => count * 60_000;
globalThis.window = { location: { hash: '' } };

const projects = [
  { id: 'fournil', name: 'Fournil', path: '/fournil', color: '#e5484d' },
  { id: 'potager', name: 'Potager', path: '/potager', color: null },
];
const epic = { id: 'ep', title: 'Tournées de livraison' };

function session(id, patch = {}) {
  return {
    id,
    projectId: 'fournil',
    agent: 'claude',
    title: `Session ${id}`,
    status: 'idle',
    attention: false,
    attentionReason: null,
    attentionDetail: null,
    pendingFindings: 0,
    epic: null,
    updatedAt: now,
    worktree: null,
    ...patch,
  };
}

const sessions = [
  session('tour', {
    attention: true,
    attentionReason: 'Tour terminé',
    attentionDetail: { kind: 'turn', message: 'La fiche est prête : trois sections et deux tableaux.' },
    updatedAt: now - minutes(60),
  }),
  session('revue', { pendingFindings: 3, updatedAt: now - minutes(30) }),
  session('autorisation', {
    status: 'waiting',
    attentionDetail: { kind: 'permission', tool: 'Bash', summary: 'npm run build' },
    updatedAt: now - minutes(10),
  }),
  session('question', {
    projectId: 'potager',
    status: 'waiting',
    attentionDetail: {
      kind: 'questions',
      questions: [
        {
          question: 'Quelle exposition pour les tomates ?',
          header: 'Exposition',
          multiSelect: false,
          options: [
            { label: 'Plein soleil', description: 'Six heures ou plus.', preview: null },
            { label: 'Mi-ombre', description: 'Entre trois et six heures.', preview: null },
          ],
        },
      ],
    },
    updatedAt: now - minutes(5),
  }),
  session('etape', { epic, attention: true, updatedAt: now - minutes(1) }),
  session('actif', { status: 'running' }),
];
const stepRun = {
  id: 'run1',
  epicId: 'ep',
  status: 'waiting-validation',
  sessionId: 'etape',
  currentTaskId: 'task-1',
  validationReason: '42 tests passent.',
  waitingSince: now - minutes(3),
};

let current = sessions;
let runs = new Map([['ep', stepRun]]);
let runsError = null;
let runsLoaded = true;
const store = {
  get sessions() {
    return current;
  },
  projects,
  tasks: [],
  markSeen: async () => {},
  sendSessionInput: async () => {},
  answerSessionQuestions: async () => {},
  importFindings: async () => {},
  updateTask: async () => ({}),
};

const { ChoiceGroup } = await (await compile('ChoiceGroup'))({ 'react/jsx-runtime': jsx });
const { StatusDot } = await (await compile('StatusDot'))({ 'react/jsx-runtime': jsx, './format.ts': format });
const AgentLabel = ({ agent }) => h('span', { className: 'agent-label' }, agent);
const { Markdown } = await (await compile('Markdown'))({ 'react/jsx-runtime': jsx });
const { PermissionKeys, QuestionsForm, ValidateStepButton } = await (
  await compile('AttentionDetail')
)({
  react,
  'react/jsx-runtime': jsx,
  './epic-runs.ts': { useEpicRun: () => ({ run: null, refresh: async () => {} }) },
  './format.ts': format,
  './Markdown.tsx': { Markdown },
  './store.tsx': { useStore: () => store },
});
const { AttentionRow } = await (
  await compile('attention/AttentionRow')
)({
  react,
  'react/jsx-runtime': jsx,
  '../AgentLabel.tsx': { AgentLabel },
  '../AttentionDetail.tsx': { PermissionKeys, QuestionsForm, ValidateStepButton },
  '../api.ts': { apiParsed: async () => [], apiPath: String.raw },
  '../attention-items.ts': attentionItems,
  '../format.ts': format,
  '../Markdown.tsx': { Markdown },
  // Its own test is tests/quota-proposal-ui.test.mjs.
  '../QuotaProposalNotice.tsx': { QuotaProposalNotice: () => null },
  // Its own test is tests/attention-tasks-ui.test.mjs.
  '../pipeline/QuestionRow.tsx': { QuestionRow: () => null },
  '../pipeline/pipeline.css': {},
  './DeleteTask.tsx': { DeleteTask: () => null },
  '../route.ts': { href: (path) => path, scopeHash: routeModule.scopeHash },
  '../StatusDot.tsx': { StatusDot },
  '../store.tsx': { useStore: () => store },
  '../../../shared/backlog.ts': backlog,
});
let heldIntegrations = [];
let integrationsError = null;
const { AttentionPanel } = await (
  await compile('attention/AttentionPanel')
)({
  react,
  'react/jsx-runtime': jsx,
  '../ChoiceGroup.tsx': { ChoiceGroup },
  '../epic-runs.ts': {
    useEpicRuns: () => ({ runs, error: runsError, loaded: runsLoaded, refresh: async () => {} }),
  },
  '../format.ts': format,
  '../polling.tsx': { useNow: () => now },
  '../store.tsx': { useStore: () => store },
  '../attention-items.ts': attentionItems,
  './AttentionRow.tsx': { AttentionRow },
  './IntegrationRow.tsx': {
    IntegrationRow: ({ entry }) => h('li', { className: 'at-row', 'data-kind': 'integration' }, entry.title),
  },
  // What the tasks ask has its own test, tests/attention-tasks-ui.test.mjs.
  './TaskRow.tsx': { TaskRow: () => null },
  './useWaiting.ts': {
    useWaiting: (projectId) => {
      const held = integrationModel.integrationsToSettle(heldIntegrations, projectId, now);
      const answers = { questions: new Map(), answered: new Set() };
      const rows = heldIntegrations.filter(
        (entry) => held.includes(entry) || integrationModel.workTitle(entry) !== null,
      );
      return { held, rows, tasks: [], answers, count: held.length, error: null, loading: false };
    },
  },
  '../integrations/context.ts': { useIntegrations: () => ({ pending: heldIntegrations, error: integrationsError }) },
  './attention.css': {},
});

const panel = (props = {}) => renderToStaticMarkup(h(AttentionPanel, { onNavigate() {}, ...props }));
const rows = (html) => [...html.matchAll(/<li class="at-row[^"]*"[^>]*data-kind="([a-z-]+)"[\s\S]*?<\/li>/g)];
const rowOf = (html, kind) => rows(html).find((match) => match[1] === kind)?.[0] ?? '';
const labels = (markup) =>
  [...markup.matchAll(/<(?:button|a)[^>]*class="btn[^"]*"[^>]*>([^<]*)<\/(?:button|a)>/g)].map((match) => match[1]);

test('le panneau liste les sessions comptées, bloquantes d’abord puis de la plus ancienne à la plus récente', () => {
  current = sessions;
  const html = panel();
  assert.deepEqual(
    rows(html).map((match) => match[1]),
    ['permission', 'question', 'epic-step', 'turn', 'findings'],
  );
  assert.match(html, /<h2[^>]*>À traiter<span class="count">5<\/span><\/h2>/);
  assert.doesNotMatch(html, /Session actif/, 'une session qui travaille n’est pas à traiter');
  assert.match(
    html,
    /Session autorisation[\s\S]*Session question[\s\S]*Session etape[\s\S]*Session tour[\s\S]*Session revue/,
  );
});

test('le contrôle de filtre porte Tout, Bloquées et Terminées avec leurs décomptes', () => {
  current = sessions;
  const html = panel();
  assert.match(html, /role="radiogroup" aria-label="Éléments à afficher"/);
  assert.match(html, /aria-checked="true"[^>]*>Tout<\/button>/);
  assert.match(html, />Bloquées 2<\/button>/);
  assert.match(html, />Terminées 3<\/button>/);
});

test('chaque type de ligne porte ce qui est attendu, ses réponses directes et « Ouvrir la session »', () => {
  current = sessions;
  const html = panel();
  const permission = rowOf(html, 'permission');
  assert.deepEqual(labels(permission), ['Accepter ⏎', 'Refuser ⎋', 'Ouvrir la session']);
  assert.match(permission, /<p class="at-quote mono"[^>]*>Bash · npm run build<\/p>/);
  assert.match(permission, /<span class="at-kind permission">Bloqué : demande ton autorisation<\/span>/);

  const question = rowOf(html, 'question');
  assert.match(question, /Quelle exposition pour les tomates \?/);
  assert.match(question, /Plein soleil/);
  assert.match(question, /Mi-ombre/);
  assert.deepEqual(labels(question), ['Ouvrir la session']);
  assert.match(question, /Potager/);
  assert.match(question, /Bloqué : attend ta réponse<\/span>/);

  const step = rowOf(html, 'epic-step');
  assert.deepEqual(labels(step), ['Valider l’étape et poursuivre', 'Voir le diff', 'Ouvrir la session']);
  assert.match(step, /href="#\/p\/fournil\/git"[^>]*>Voir le diff/);
  assert.match(step, /42 tests passent\./);
  assert.match(step, /epic Tournées de livraison/);
  assert.match(step, /Étape terminée : à valider<\/span>/);

  const review = rowOf(html, 'findings');
  assert.deepEqual(labels(review), ['Voir les findings', 'Importer dans le backlog', 'Ouvrir la session']);
  assert.match(review, /href="#\/s\/revue\/findings"[^>]*>Voir les findings/);
  assert.match(review, /3 findings non importés/);
  assert.match(review, /Review terminée : findings à importer<\/span>/);
  assert.match(review, /title="Importe 3 findings non importés dans le backlog"/);

  const turn = rowOf(html, 'turn');
  assert.deepEqual(labels(turn), ['Répondre…', 'Marquer comme lu', 'Ouvrir la session']);
  assert.match(turn, /La fiche est prête/);
  assert.match(turn, /Terminé : réponse à lire<\/span>/);
  for (const open of html.matchAll(/class="btn at-open" href="(#\/s\/[^"]+)"/g)) assert.match(open[1], /^#\/s\//);
  assert.equal([...html.matchAll(/class="btn at-open"/g)].length, 5, '« Ouvrir la session » sur chaque ligne');
});

test('une fin de tour montre la demande de l’agent, mise en forme, et le reste à la demande', () => {
  const message =
    'La correction est faite.\n\n**Cause** : le mode.\n\nRien n’est commité. Veux-tu que je commite sur `master` ?';
  current = [session('demande', { attention: true, attentionDetail: { kind: 'turn', message } })];
  const turn = rowOf(panel(), 'turn');
  assert.match(turn, /<span class="at-kind turn answer">Terminé : attend ta réponse<\/span>/);
  assert.match(turn, /Veux-tu que je commite sur <code>master<\/code> \?/);
  assert.doesNotMatch(turn, /La correction est faite|\*\*/);
  assert.deepEqual(labels(turn), ['Répondre…', 'Tout lire', 'Marquer comme lu', 'Ouvrir la session']);
  assert.ok(
    turn.indexOf('at-kind') < turn.indexOf('at-title'),
    'ce qui est attendu vient avant le titre de la session',
  );
});

test('un seul finding à importer s’écrit au singulier', () => {
  current = [session('revue', { pendingFindings: 1 })];
  const html = panel();
  assert.match(rowOf(html, 'findings'), /1 finding non importé/);
  assert.match(html, /title="Importe 1 finding non importé dans le backlog"/);
  assert.doesNotMatch(html, /1 findings/);
});

test('ce qui dépend d’un lot à venir n’est pas affiché', () => {
  current = sessions;
  const html = panel();
  for (const hidden of ['Relancer', 'Annuler', 'Lancer', 'Sauter']) {
    assert.doesNotMatch(html, new RegExp(`>${hidden}<`), hidden);
  }
  assert.doesNotMatch(html, /<select/, 'aucun menu déroulant dans le panneau');
});

test('sans étape d’epic connue, la ligne est un tour terminé ; une lecture en échec est dite', () => {
  current = sessions;
  runs = new Map();
  runsError = 'HTTP 500';
  const html = panel();
  assert.deepEqual(
    rows(html).map((match) => match[1]),
    ['permission', 'question', 'turn', 'findings', 'turn'],
    'l’étape devient un tour terminé, rangée parmi les non bloquants',
  );
  assert.match(html, /<p class="form-error at-error">État des étapes d’epic indisponible : HTTP 500\./);
  runs = new Map([['ep', stepRun]]);
  runsError = null;
});

test('tant que l’état des epics n’est pas lu, la liste attend : une étape à valider ne change pas de place après l’ouverture', () => {
  current = sessions;
  runsLoaded = false;
  try {
    const html = panel();
    assert.equal(rows(html).length, 0, 'aucune ligne avant la lecture des runs');
    assert.match(html, /<p class="empty-hint at-empty" role="status">Chargement…<\/p>/);
    assert.match(html, /<h2[^>]*>À traiter<span class="count">5<\/span><\/h2>/, 'le décompte ne dépend pas des runs');
    assert.match(html, />Terminées 3<\/button>/);
  } finally {
    runsLoaded = true;
  }
  const loaded = panel();
  assert.doesNotMatch(loaded, /Chargement…/, 'lus, les runs laissent la place à la liste');
  assert.equal(rows(loaded).length, 5);
});

test('rien à traiter : le panneau le dit', () => {
  current = [session('actif', { status: 'running' })];
  const html = panel();
  assert.match(html, /<p class="empty-hint at-empty">Rien à traiter\.<\/p>/);
  assert.doesNotMatch(html, /<li class="at-row/);
  assert.doesNotMatch(html, /class="count"/);
});

test('l’accueil d’un projet ne liste que les éléments de ce projet, et ses décomptes suivent', () => {
  current = sessions;
  const potager = panel({ projectId: 'potager' });
  assert.deepEqual(
    rows(potager).map((match) => match[1]),
    ['question'],
  );
  assert.match(potager, /<h2[^>]*>À traiter<span class="count">1<\/span><\/h2>/);
  assert.match(potager, />Bloquées 1<\/button>/);
  assert.match(potager, />Terminées 0<\/button>/);

  const fournil = panel({ projectId: 'fournil' });
  assert.deepEqual(
    rows(fournil).map((match) => match[1]),
    ['permission', 'epic-step', 'turn', 'findings'],
  );
  assert.match(fournil, /<h2[^>]*>À traiter<span class="count">4<\/span><\/h2>/);
  assert.match(fournil, />Bloquées 1<\/button>/);
  assert.match(fournil, />Terminées 3<\/button>/);

  assert.match(panel({ projectId: 'sans-session' }), /<p class="empty-hint at-empty">Rien à traiter\.<\/p>/);
  // Without a project the panel lists everything, as the bell does.
  assert.equal(rows(panel({ projectId: null })).length, 5);
});

test('l’accueil pilote le filtre du panneau, qui devient une colonne pouvant recevoir le focus', () => {
  current = sessions;
  const questions = panel({ filter: 'questions', onFilterChange() {} });
  assert.deepEqual(
    rows(questions).map((match) => match[1]),
    ['permission', 'question'],
  );
  assert.match(questions, /aria-checked="true"[^>]*>Bloquées 2<\/button>/);
  assert.match(questions, /aria-checked="false"[^>]*>Tout<\/button>/);

  const reviews = panel({ filter: 'reviews', onFilterChange() {} });
  assert.deepEqual(
    rows(reviews).map((match) => match[1]),
    ['epic-step', 'turn', 'findings'],
  );

  // The bell keeps its own filter and its popover chrome; the home asks for the column variant.
  assert.match(panel(), /<section class="at-panel" aria-label="À traiter">/);
  assert.match(panel({ variant: 'home' }), /<section class="at-panel at-home" aria-label="À traiter" tabindex="-1">/);

  // On the home the filters stand in the header; in the bell they come under it. The order is in the tooltip of the title.
  const head = (html) => html.match(/<div class="at-panel-head">.*?<\/div>/)?.[0] ?? '';
  const home = head(panel({ variant: 'home' }));
  assert.match(
    home,
    /<h2 title="Ce qui bloque un agent ou un epic d’abord[^"]*">.*<\/h2><span class="at-tools"><div class="choice-group compact"/,
  );
  assert.match(home, />Tout<\/button>.*Bloquées 2<\/button>.*Terminées 3<\/button>/);
  assert.equal(panel({ variant: 'home' }).match(/choice-group/g).length, 1);
  const bell = panel();
  assert.doesNotMatch(head(bell), /choice-group|at-tools/);
  assert.equal(bell.match(/choice-group/g).length, 1);
  assert.ok(bell.indexOf('at-panel-head') < bell.indexOf('choice-group'));
});

test('la session ouverte est marquée et le popover de la cloche est plus large que les autres', async () => {
  current = sessions;
  const html = panel({ activeSessionId: 'tour' });
  assert.match(rowOf(html, 'turn'), /^<li class="at-row turn active( colored)?"/);
  const css = await readFile(new URL('../web/src/attention/attention.css', import.meta.url), 'utf8');
  assert.match(css, /\.bell \.popover-panel \{[^}]*width: min\(540px/);
});

test('[SPEC-UI-3] a held integration is listed first, counted in the title and among « Bloquées »', () => {
  current = sessions;
  heldIntegrations = [
    {
      taskId: 't1',
      projectId: 'p1',
      title: 'Outils de session',
      run: { id: 'r1', status: 'to-validate', review: false, reason: null },
      since: now,
      copy: copyView({
        behind: 1,
        integrationConflicts: ['a.txt'],
        integrationBlocks: [{ kind: 'conflicts', text: 'Des conflits sont prévus.', files: ['a.txt'], count: 1 }],
      }),
    },
  ];
  try {
    const html = panel();
    assert.equal(rows(html)[0][1], 'integration');
    assert.match(html, /<h2[^>]*>À traiter<span class="count">6<\/span><\/h2>/);
    assert.match(html, /Bloquées 3/);
    assert.equal(
      rows(panel({ filter: 'reviews' })).some((row) => row[1] === 'integration'),
      false,
    );
    integrationsError = 'Délai dépassé';
    assert.match(panel(), /Intégrations en attente indisponibles : Délai dépassé/);
  } finally {
    heldIntegrations = [];
    integrationsError = null;
  }
});
