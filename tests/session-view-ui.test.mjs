import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as git from '../shared/git.ts';
import * as attentionItems from '../web/src/attention-items.ts';
import * as format from '../web/src/format.ts';
import * as sessionGroups from '../web/src/session-groups.ts';
import * as model from '../web/src/sessions/model.ts';
import * as drawers from '../web/src/session-view/drawers.ts';
import * as findingsTab from '../web/src/session-view/findings-tab.ts';
import * as modelLabel from '../web/src/session-view/model-label.ts';
import * as overviewModel from '../web/src/session-view/overview-model.ts';
import * as shownTabsModel from '../web/src/session-view/shown-tabs.ts';

// [SPEC-UI-5] The session view (list of the scope, one-line header, inspector) rendered in memory with the Vite
// transformer: no DOM, no server.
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

// What the browser storage holds for the list filter, and whether the epic groups are folded.
let storedFilter = null;
let foldedGroups = false;
const writes = [];
// The last run of each epic that the list reads for its steps, the error of that read, and the epics it asked for.
let epicRuns = new Map();
let runsError = null;
const requestedRuns = [];

const { StatusDot } = await (await compile('StatusDot'))({ 'react/jsx-runtime': jsx, './format.ts': format });
const { ChoiceGroup } = await (await compile('ChoiceGroup'))({ 'react/jsx-runtime': jsx });
const { Popover } = await (
  await compile('frame/Popover')
)({
  react,
  'react/jsx-runtime': jsx,
  '../focus-return.ts': { FOCUSABLE: 'button', returnFocus() {} },
});
const { SessionListPanel } = await (
  await compile('session-view/SessionListPanel')
)({
  react,
  'react/jsx-runtime': jsx,
  '../attention-items.ts': attentionItems,
  '../ChoiceGroup.tsx': { ChoiceGroup },
  '../epic-runs.ts': {
    useEpicRuns: (epicIds) => {
      requestedRuns.push([...epicIds]);
      return { runs: epicRuns, error: runsError, loaded: true, refresh: async () => {} };
    },
  },
  '../format.ts': format,
  '../route.ts': { href: (path) => path, parseMachine: () => null },
  '../session-groups.ts': sessionGroups,
  '../sessions/model.ts': model,
  '../sessions/sessions.css': {},
  '../StatusDot.tsx': { StatusDot },
  '../store.tsx': { useStore: () => store },
  '../storage.ts': {
    readStored: () => storedFilter,
    writeStored: (key, value) => {
      writes.push([key, value]);
      return null;
    },
    useStoredFlag: (_key, fallback) => [
      foldedGroups ? false : typeof fallback === 'function' ? fallback() : fallback,
      () => {},
    ],
  },
  './model-label.ts': modelLabel,
  './session-view.css': {},
});

const { Inspector } = await (
  await compile('session-view/Inspector')
)({ 'react/jsx-runtime': jsx, './session-view.css': {} });

// Children of the header reduced to a marker that carries the props the header gives them.
const marker = (part) => (props) =>
  h(
    'i',
    {
      'data-part': part,
      'data-flags': Object.entries(props)
        .filter(([, value]) => value === true)
        .map(([name]) => name)
        .join(' '),
    },
    props.part ?? null,
  );
const store = {
  agents: [
    { agent: 'claude', models: [{ value: 'opus', label: 'Opus' }] },
    { agent: 'codex', models: [{ value: 'gpt-5.5', label: 'GPT-5.5' }] },
  ],
  epics: [],
  extensions: [{ id: 'ext-a', name: 'Chrome' }],
  renameSession: async () => {},
};
const { SessionHeader } = await (
  await compile('session-view/SessionHeader')
)({
  react,
  'react/jsx-runtime': jsx,
  '../../../shared/git.ts': git,
  '../api.ts': { apiParsed: async () => null },
  '../async-action.ts': { useAsyncAction: (fn) => ({ run: fn }) },
  '../format.ts': format,
  '../frame/Popover.tsx': { Popover },
  '../SessionActions.tsx': { SessionActions: marker('actions') },
  '../SessionIcons.tsx': { ListPanelIcon: () => h('svg'), MoreIcon: () => h('svg') },
  '../StatusDot.tsx': { StatusDot },
  '../store.tsx': { useStore: () => store },
  './overview-model.ts': overviewModel,
  './shown-tabs.ts': shownTabsModel,
  './session-view.css': {},
});
// The real button and the real refusals: the menu is tested with what the lists use.
const { DelayedActionButton } = await (await compile('DelayedActionButton'))({ react, 'react/jsx-runtime': jsx });
const { deletionBlock, deletionHint } = await (
  await compile('SessionActions')
)({
  'react/jsx-runtime': jsx,
  './DelayedActionButton.tsx': { DelayedActionButton },
  './SessionIcons.tsx': {},
  './SessionProtection.tsx': { SESSION_PROTECTED_HINT: 'Session protégée.' },
  './format.ts': format,
  './WorktreeLabel.tsx': { RELEASE_HINT: '', removedCopyNotice: () => null },
});
const { SessionMenu } = await (
  await compile('session-view/SessionMenu')
)({
  react,
  'react/jsx-runtime': jsx,
  '../api.ts': { getUsage: async () => [] },
  '../ClaimControls.tsx': {
    ClaimTaskButton: () => h('button', { type: 'button', 'data-part': 'claim' }, 'Rattacher une tâche…'),
  },
  '../DelayedActionButton.tsx': { DelayedActionButton },
  '../format.ts': format,
  '../GitActions.tsx': { SessionGitActions: marker('git') },
  '../polling.tsx': { usePolling() {} },
  '../session-groups.ts': sessionGroups,
  '../SessionActions.tsx': { deletionBlock, deletionHint },
  '../SessionCouncil.tsx': { SessionCouncilButton: marker('council') },
  '../SessionIcons.tsx': { FilesIcon: () => h('svg'), ResizeIcon: () => h('svg'), TrashIcon: () => h('svg') },
  '../SessionPeerName.tsx': { SessionPeerName: marker('peer') },
  '../SessionPin.tsx': { SessionPin: marker('pin') },
  '../SessionProtection.tsx': { SessionProtection: ({ label }) => h('i', { 'data-part': 'protection' }, label) },
  '../store.tsx': { useStore: () => store },
  './model-label.ts': modelLabel,
  './overview-model.ts': overviewModel,
  './session-view.css': {},
});

function session(id, overrides = {}) {
  return {
    id,
    projectId: 'p1',
    agent: 'claude',
    mode: 'auto',
    model: null,
    effort: null,
    prompt: id,
    title: id,
    status: 'idle',
    attention: false,
    protected: false,
    pinned: false,
    attentionReason: null,
    attentionDetail: null,
    agentSessionId: null,
    exitCode: null,
    createdAt: now - minutes(500),
    updatedAt: now - minutes(10),
    worktree: null,
    epic: null,
    subtaskId: null,
    pendingFindings: 0,
    openSubtasks: 0,
    extensionIds: [],
    claudeAccount: null,
    ...overrides,
  };
}

const panel = (sessions, { currentId = sessions[0]?.id ?? 'none', epics = [] } = {}) =>
  renderToStaticMarkup(h(SessionListPanel, { sessions, epics, currentId, scopeName: 'Fournil', now }));
const hrefs = (html) => [...html.matchAll(/class="sl-item[^"]*" href="([^"]+)"/g)].map((match) => match[1]);

test('la liste réduite montre les sessions du projet par parties, la session ouverte marquée', () => {
  storedFilter = null;
  foldedGroups = false;
  const html = panel(
    [
      session('en-cours', { status: 'running' }),
      session('question', { status: 'waiting', attention: true, attentionReason: 'Autorisation demandée' }),
      session('repos'),
      session('dort', { updatedAt: now - minutes(300) }),
    ],
    { currentId: 'repos' },
  );
  assert.match(html, /<aside class="session-list" aria-label="Sessions">/);
  assert.match(html, /<span class="sl-scope" title="Fournil">Fournil<\/span>/);
  // Order of the parts: À traiter, En cours, Inactives, En sommeil.
  assert.deepEqual(hrefs(html), ['#/s/question', '#/s/en-cours', '#/s/repos', '#/s/dort']);
  const heads = [...html.matchAll(/class="sl-section-head">([^<]+) <span/g)].map((match) => match[1]);
  assert.deepEqual(heads, ['À traiter', 'En cours', 'Inactives', 'En sommeil']);
  assert.match(html, /<a class="sl-item active" href="#\/s\/repos" aria-current="page"/);
  assert.equal(html.match(/aria-current="page"/g).length, 1);
});

test('[SPEC-PL-7] the counts of the list leave out the closed sessions of the sub-tasks', () => {
  storedFilter = null;
  foldedGroups = false;
  const html = panel([session('a'), session('closed', { status: 'exited', subtaskId: 'st1' })]);
  assert.match(html, /<h2>Sessions<\/h2><span class="st-count">1<\/span>/);
  assert.match(html, />Actives 1</);
  assert.deepEqual(hrefs(html), ['#/s/a']);
});

test('le contrôle À traiter, Actives, Toutes porte les décomptes et le filtre mémorisé s’applique', () => {
  const sessions = [
    session('a', { status: 'waiting', attention: true }),
    session('b', { status: 'running' }),
    session('c', { updatedAt: now - minutes(300) }),
  ];
  storedFilter = null;
  let html = panel(sessions, { currentId: 'a' });
  assert.match(html, /role="radiogroup" aria-label="Sessions à afficher"/);
  assert.match(html, /aria-checked="true"[^>]*>Toutes</);
  assert.match(html, />À traiter 1</);
  assert.match(html, />Actives 2</);
  assert.deepEqual(hrefs(html), ['#/s/a', '#/s/b', '#/s/c']);

  storedFilter = 'attention';
  html = panel(sessions, { currentId: 'a' });
  assert.match(html, /aria-checked="true"[^>]*>À traiter 1</);
  assert.deepEqual(hrefs(html), ['#/s/a']);

  storedFilter = 'active';
  html = panel(sessions, { currentId: 'a' });
  assert.deepEqual(hrefs(html), ['#/s/a', '#/s/b']);
  assert.doesNotMatch(html, /En sommeil/);

  storedFilter = 'valeur inconnue';
  assert.deepEqual(hrefs(panel(sessions, { currentId: 'a' })), ['#/s/a', '#/s/b', '#/s/c']);
  storedFilter = null;
});

test('un filtre sans résultat le dit', () => {
  storedFilter = 'attention';
  assert.match(panel([session('a')]), /Rien à traiter\./);
  storedFilter = 'active';
  assert.match(panel([session('a', { updatedAt: now - minutes(300) })]), /Aucune session active\./);
  storedFilter = null;
  assert.match(panel([]), /Aucune session\./);
});

test('chaque raison d’attention a son ton, sa phrase et son chip de findings', () => {
  storedFilter = null;
  const html = panel(
    [
      session('q', {
        status: 'waiting',
        attention: true,
        attentionReason: 'Autorisation demandée',
        attentionDetail: { kind: 'permission', tool: 'Bash', input: 'ls' },
      }),
      session('t', { attention: true, attentionReason: 'Tour terminé' }),
      session('f', { pendingFindings: 2 }),
      session('s', { subtasks: { done: 2, total: 5 } }),
    ],
    { currentId: 'f' },
  );
  assert.match(html, /<a class="sl-item attention waiting" href="#\/s\/q" title="q\nAutorisation demandée : Bash"/);
  assert.match(html, /<a class="sl-item attention turn" href="#\/s\/t" title="t\nTour terminé"/);
  assert.match(html, /<a class="sl-item active attention findings" href="#\/s\/f"/);
  assert.match(html, /<span class="sl-chip review" title="Findings de review à importer">2 findings<\/span>/);
  assert.match(html, /<span class="sl-suivi" title="Sous-tâches terminées sur le total">2\/5 sous-tâches<\/span>/);
  // A session with nothing to say has no headline and no attention class.
  assert.match(html, /<a class="sl-item" href="#\/s\/s"/);
});

const metaOf = (html, id) => {
  const row = new RegExp(`<a [^>]*href="#/s/${id}"[^>]*>[\\s\\S]*?</a>`).exec(html)?.[0] ?? '';
  return /<span class="sl-meta">([\s\S]*?)<\/span><\/a>$/.exec(row)?.[1] ?? '';
};

test('la seconde ligne dit l’agent dans sa couleur, le modèle, puis l’état [SPEC-UI-5]', () => {
  storedFilter = null;
  const html = panel(
    [
      session('o', { model: 'opus', subtasks: { done: 4, total: 7 } }),
      session('x', { agent: 'codex', model: 'gpt-5.5', pendingFindings: 4 }),
      session('r', { model: 'modèle-inconnu' }),
      session('n', { agent: 'gemini' }),
    ],
    { currentId: 'o' },
  );
  assert.equal(
    metaOf(html, 'o'),
    '<span class="sl-agent claude">claude</span><span class="sl-model">Opus</span><span class="sl-suivi" title="Sous-tâches terminées sur le total">4/7 sous-tâches</span>',
  );
  assert.match(
    metaOf(html, 'x'),
    /^<span class="sl-agent codex">codex<\/span><span class="sl-model">GPT-5\.5<\/span><span class="sl-chip review"[^>]*>4 findings<\/span>$/,
  );
  assert.match(
    metaOf(html, 'r'),
    /<span class="sl-model">modèle-inconnu<\/span>/,
    'a model the agent does not list is written as it is',
  );
  assert.equal(
    metaOf(html, 'n'),
    '<span class="sl-agent gemini">gemini</span>',
    'no model, nothing between the agent and the end',
  );
  assert.doesNotMatch(html, /agent-logo/, 'the name, not the logo');
});

test('la seconde ligne dit ce que la session attend : Autorisation, Question, étape à valider, ou le tour terminé [SPEC-UI-5]', () => {
  storedFilter = null;
  const waiting = (id, detail) =>
    session(id, { status: 'waiting', attention: true, attentionReason: 'Attend', attentionDetail: detail });
  const step = session('e', {
    epic: { id: 'e1', title: 'Refonte' },
    attention: true,
    attentionReason: 'Tour terminé',
    status: 'idle',
  });
  epicRuns = new Map([
    ['e1', { id: 'r1', epicId: 'e1', sessionId: 'e', currentTaskId: 't1', status: 'waiting-validation' }],
  ]);
  requestedRuns.length = 0;
  const html = panel(
    [
      waiting('p', { kind: 'permission', tool: 'Bash', input: 'ls' }),
      waiting('q', { kind: 'questions', questions: [{ question: 'Quel prestataire ?', options: [] }] }),
      step,
      session('t', { attention: true, attentionReason: 'Tour terminé' }),
    ],
    { currentId: 'p', epics: [{ id: 'e1', projectId: 'p1', title: 'Refonte' }] },
  );
  assert.match(metaOf(html, 'p'), /<span class="sl-chip warn">Autorisation<\/span>/);
  assert.match(metaOf(html, 'q'), /<span class="sl-chip warn">Question<\/span>/);
  assert.match(metaOf(html, 'e'), /<span class="sl-chip accent">étape à valider<\/span>/);
  assert.match(metaOf(html, 't'), /<span class="sl-reason">Tour terminé<\/span>/);
  // The long sentence stays in the tooltip, the line keeps room for the state.
  assert.match(html, /href="#\/s\/q" title="q\nQuestion : Quel prestataire \?"/);
  assert.doesNotMatch(metaOf(html, 'q'), /Quel prestataire/);
  assert.deepEqual(requestedRuns.at(-1), ['e1'], 'the runs are read for the epics of the sessions that wait');
  // Without the run, the step is only a turn that ended.
  epicRuns = new Map();
  assert.doesNotMatch(
    metaOf(panel([step], { epics: [{ id: 'e1', projectId: 'p1', title: 'Refonte' }] }), 'e'),
    /étape à valider/,
  );
});

test('la lecture des exécutions d’epic qui échoue est dite au pied de la liste [SPEC-UI-5]', () => {
  storedFilter = null;
  runsError = 'Lecture des exécutions impossible';
  try {
    assert.match(
      panel([session('a')]),
      /<p class="form-error sl-error" role="alert">Lecture des exécutions impossible<\/p>/,
    );
  } finally {
    runsError = null;
  }
  assert.doesNotMatch(panel([session('a')]), /sl-error/);
});

test('les sous-tâches se disent au singulier ou au pluriel, ou en ouvertes quand la machine n’en sait pas plus [SPEC-UI-5]', () => {
  storedFilter = null;
  const html = panel(
    [
      session('a', { subtasks: { done: 1, total: 1 } }),
      session('b', { subtasks: { done: 0, total: 3 } }),
      session('c', { openSubtasks: 2 }),
      session('d', { openSubtasks: 1 }),
      session('e', { subtasks: { done: 0, total: 0 } }),
    ],
    { currentId: 'a' },
  );
  const suivi = (id) => /<span class="sl-suivi"[^>]*>([^<]*)</.exec(metaOf(html, id))?.[1] ?? null;
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(suivi), [
    '1/1 sous-tâche',
    '0/3 sous-tâches',
    '2 ouvertes',
    '1 ouverte',
    null,
  ]);
});

test('les étapes d’un epic forment un groupe replié ou non, ouvert quand il porte la session ouverte', () => {
  storedFilter = null;
  const step = (id, n, overrides = {}) =>
    session(id, {
      prompt: `[CEREBRO_EPIC_STEP run task-${n}]\nTraite uniquement cette étape…`,
      title: `Epic « Refonte du stockage » · étape ${n}/3 : Migrer la table ${n}`,
      epic: { id: 'e1', title: 'Refonte du stockage' },
      status: 'running',
      ...overrides,
    });
  const epics = [{ id: 'e1', projectId: 'p1', title: 'Refonte du stockage' }];
  const sessions = [step('s2', 2), step('s1', 1), session('libre')];

  foldedGroups = false;
  let html = panel(sessions, { currentId: 'libre', epics });
  assert.match(html, /class="sl-group-head" aria-expanded="true"/);
  assert.match(html, /<span class="epic-badge">Epic<\/span><span class="sl-group-title">Refonte du stockage<\/span>/);
  assert.match(html, /<span class="sl-title">étape 2\/3 : Migrer la table 2<\/span>/);
  assert.match(html, /<span class="sl-title">étape 1\/3 : Migrer la table 1<\/span>/);
  assert.match(html, /<span class="pill status running">2<\/span>/);

  // Folded: the steps disappear, unless one of them is the open session.
  foldedGroups = true;
  html = panel(sessions, { currentId: 'libre', epics });
  assert.match(html, /class="sl-group-head" aria-expanded="false"/);
  assert.doesNotMatch(html, /étape 1\/3/);
  html = panel(sessions, { currentId: 's1', epics });
  assert.match(html, /class="sl-group-head" aria-expanded="true"[^>]*disabled=""/);
  assert.match(html, /étape 1\/3 : Migrer la table 1/);
  foldedGroups = false;
});

test('l’inspecteur ne monte que l’onglet choisi et signale ce qui demande de l’attention', () => {
  const tabs = [
    { id: 'tasks', label: 'Suivi', badge: '2/5', title: 'Sous-tâches' },
    { id: 'backlog', label: 'Backlog' },
    { id: 'ci', label: 'CI', badge: '1', tone: 'alert' },
    { id: 'findings', label: 'Findings', badge: '3', tone: 'alert' },
  ];
  const html = renderToStaticMarkup(
    h(Inspector, { tabs, active: 'ci', onSelect() {} }, h('p', { className: 'contenu' }, 'Pipelines')),
  );
  assert.match(html, /<aside class="inspector" aria-label="Inspecteur de la session">/);
  assert.match(html, /role="tablist"/);
  assert.equal(html.match(/aria-selected="true"/g).length, 1);
  assert.match(
    html,
    /<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*class="inspector-tab active alert"[^>]*>CI<span class="inspector-badge">1<\/span>/,
  );
  assert.match(html, /class="inspector-tab alert"[^>]*>Findings<span class="inspector-badge">3<\/span>/);
  assert.match(html, /class="inspector-tab"[^>]*>Backlog<\/button>/);
  assert.match(html, /role="tabpanel" aria-labelledby="inspector-tab-ci"><p class="contenu">Pipelines<\/p>/);
  assert.equal(html.match(/class="contenu"/g).length, 1);
});

const headerProps = (overrides = {}) => ({
  session: session('s1', { title: 'Migrer le stockage', status: 'running' }),
  now,
  drawer: null,
  onDrawer() {},
  tabs: [{ id: 'tasks', label: 'Suivi' }],
  inspectorOpen: false,
  onToggleInspector() {},
  menu: () => h('p', null, 'contenu du menu'),
  onKill() {},
  onResume() {},
  ...overrides,
});
const header = (overrides) => renderToStaticMarkup(h(SessionHeader, headerProps(overrides)));

const menuProps = (overrides = {}) => ({
  session: session('s1', { model: 'opus', effort: 'high', mode: 'plan', claudeAccount: 'labo' }),
  provenance: {
    data: {
      workspace: {
        mode: 'isolated',
        path: '/demo/copie',
        branch: 'refs/heads/feat/stockage',
        initialDirty: [],
        reason: '',
      },
      warning: '',
      changes: [],
      commits: [],
    },
    error: null,
    refresh: async () => {},
  },
  branch: 'feat/stockage',
  modified: 2,
  backlogTasks: [],
  filesOpen: false,
  onToggleFiles() {},
  onResize() {},
  addable: [],
  onOpenTab() {},
  onDelete() {},
  onError() {},
  close() {},
  ...overrides,
});
const menu = (overrides) => renderToStaticMarkup(h(SessionMenu, menuProps(overrides)));

test('[SPEC-UI-5] l’en-tête tient sur une ligne : état, titre, Suivi, « … », Arrêter', () => {
  const html = header();
  assert.equal(html.match(/<header /g).length, 1);
  assert.match(
    html,
    /<div class="sv-line">.*<h1 title="Double-clic pour renommer">Migrer le stockage<\/h1>.*aria-label="Renommer".*<span class="sv-state">En cours<\/span>.*sv-inspector-btn.*sv-more.*data-part="actions" data-flags="emphasizeResume hideDelete".*<\/div><\/header>$/,
  );
  assert.equal(html.match(/<button /g).length, 4, 'list drawer (narrow window), rename, Suivi, « … »');
  // The menu is closed: nothing of what it holds is drawn.
  assert.doesNotMatch(html, /contenu du menu|class="pill/);
  assert.match(html, /aria-label="Actions et détails de la session" aria-expanded="false"/);
});

test('[SPEC-UI-5] le bouton Suivi porte le décompte des sous-tâches et nomme ce qui attend l’utilisateur', () => {
  assert.match(
    header(),
    /class="btn sv-inspector-btn" aria-expanded="false" title="Ouvrir le panneau : Suivi">Suivi<\/button>/,
  );
  const tabs = [
    { id: 'tasks', label: 'Suivi', badge: '2/5' },
    { id: 'backlog', label: 'Backlog', badge: '0/1' },
    { id: 'findings', label: 'Findings', badge: '3', tone: 'alert' },
  ];
  assert.match(
    header({ tabs }),
    />Suivi<span class="inspector-badge">2\/5<\/span><span class="inspector-badge alert">Findings 3<\/span><\/button>/,
  );
  // Open, its own tabs say it: the button does not repeat them.
  assert.match(
    header({ tabs, inspectorOpen: true }),
    /class="btn sv-inspector-btn active" aria-expanded="true" title="Fermer le panneau : Suivi, Backlog, Findings">Suivi<span class="inspector-badge">2\/5<\/span><\/button>/,
  );
});

test('[SPEC-UI-5] le panneau ne montre que les onglets qui ont un contenu, et celui que l’on demande', () => {
  const { shownTabs, activeTab, alertTabs } = shownTabsModel;
  const candidates = [
    { id: 'tasks', label: 'Suivi', filled: false },
    { id: 'backlog', label: 'Backlog', filled: true, badge: '0/1' },
    { id: 'slack', label: 'Slack', filled: false },
    { id: 'ci', label: 'CI', filled: true, tone: 'alert' },
    { id: 'topics', label: 'Topics', filled: false },
  ];
  const ids = (asked) => shownTabs(candidates, asked).map((tab) => tab.id);
  assert.deepEqual(ids(null), ['tasks', 'backlog', 'ci'], 'Suivi is always there');
  assert.deepEqual(ids('topics'), ['tasks', 'backlog', 'ci', 'topics']);
  const shown = shownTabs(candidates, null);
  assert.equal('filled' in shown[0], false);
  assert.equal(activeTab(shown, 'ci'), 'ci');
  assert.equal(activeTab(shown, 'slack'), 'tasks', 'the session opened since then has no such tab');
  assert.deepEqual(
    alertTabs(shown).map((tab) => tab.id),
    ['ci'],
  );
});

test('[SPEC-UI-5] l’état à côté du titre ; une raison qui se lit garde sa ligne', () => {
  const state = (overrides) => overviewModel.headerState(session('s', overrides), now);
  assert.deepEqual(state({ status: 'running' }), { text: 'En cours', reason: null });
  assert.deepEqual(state({ attentionReason: 'Tour terminé' }), { text: 'Tour terminé', reason: null });
  assert.deepEqual(state({ attentionReason: 'Inactif (heuristique)' }), { text: 'Inactif', reason: null });
  assert.deepEqual(state({ status: 'waiting', attentionReason: 'Autorisation demandée' }), {
    text: 'En attente',
    reason: 'Autorisation demandée',
  });
  assert.deepEqual(state({ attentionReason: 'API en erreur' }), { text: 'Inactif', reason: 'API en erreur' });
  assert.equal(state({ status: 'exited', exitCode: 2 }).text, 'Terminé · code 2');
  assert.equal(state({ status: 'exited', exitCode: 0 }).text, 'Terminé');
});

test('[SPEC-UI-5] en fenêtre étroite, l’en-tête ouvre la liste et l’inspecteur en tiroirs', async () => {
  const html = header();
  assert.match(
    html,
    /<button type="button" class="icon-btn sv-drawer-btn sv-list-btn" aria-label="Sessions du projet" aria-expanded="false"/,
  );
  // The button of the drawer that is open says so.
  assert.match(header({ drawer: 'list' }), /sv-list-btn active" aria-label="Sessions du projet" aria-expanded="true"/);

  // A drawer is shown only while its panel is out of the grid.
  const narrow = (list, inspector) => ({ list, inspector });
  assert.equal(drawers.visibleDrawer('list', narrow(true, false)), 'list');
  assert.equal(drawers.visibleDrawer('list', narrow(false, false)), null, 'the list is back in the grid');
  assert.equal(drawers.visibleDrawer('inspector', narrow(true, false)), null);
  assert.equal(drawers.visibleDrawer('inspector', narrow(true, true)), 'inspector');
  assert.equal(drawers.visibleDrawer(null, narrow(true, true)), null);

  // The widths of the two media queries are those of the stylesheet, which draws the drawers.
  const css = await readFile(new URL('../web/src/session-view/session-view.css', import.meta.url), 'utf8');
  for (const query of Object.values(drawers.DRAWER_QUERY)) assert.ok(css.includes(`@media ${query} {`), query);
  assert.match(css, /\.session-screen\[data-drawer='list'\] \.session-list \{[^}]*position: absolute/);
  assert.match(css, /\.session-screen\[data-drawer='inspector'\] \.inspector \{[^}]*position: absolute/);
  // The button of the list shows only below the width where the list leaves the grid; « Suivi » is always there.
  // The header prefix keeps `.icon-btn` (styles.css, as specific as one class) from winning whatever the load order.
  assert.match(css, /\.sv-head \.sv-drawer-btn \{[^}]*display: none/);
  assert.match(css, /@media \(max-width: 1200px\) \{[^@]*\.sv-head \.sv-list-btn \{\s*display: inline-flex/);
});

test('[SPEC-UI-5] Échap ferme la couche la plus interne : le tiroir laisse la touche à une fenêtre modale et à ce qui se ferme seul', async () => {
  const { leavesEscapeToInnerLayer } = drawers;
  // An element of the page: `closest` finds the ancestor that closes itself on Escape, if any.
  const Element = (globalThis.Element = class Element {});
  try {
    const inside = Object.assign(new Element(), {
      closest: (selector) => (selector === '[data-closes-on-escape]' ? {} : null),
    });
    const outside = Object.assign(new Element(), { closest: () => null });
    assert.equal(leavesEscapeToInnerLayer(inside, false), true, 'the group of statuses closes first');
    assert.equal(leavesEscapeToInnerLayer(outside, false), false, 'nothing inside: the drawer closes');
    assert.equal(leavesEscapeToInnerLayer(outside, true), true, 'a modal window (the palette) is open over the drawer');
    assert.equal(leavesEscapeToInnerLayer(null, false), false);
    assert.equal(leavesEscapeToInnerLayer({}, false), false, 'a target that is no element (the document)');
  } finally {
    delete globalThis.Element;
  }

  // The drawer asks it before it takes the key, and the layers that close themselves say so, from their own file.
  const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
  const [hook, tasks, popover] = await Promise.all(
    ['session-view/drawers.ts', 'SessionTasks.tsx', 'frame/Popover.tsx'].map(read),
  );
  assert.match(
    hook,
    /if \(event\.key !== 'Escape'\) return;\s*if \(leavesEscapeToInnerLayer\(event\.target, document\.querySelector\('dialog\[open\]'\) !== null\)\) return;\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);/,
  );
  assert.match(tasks, /className="session-task-status-wrap"\s+data-closes-on-escape=\{open \? '' : undefined\}/);
  assert.match(popover, /role="dialog"\s+aria-label=\{label\}\s+data-closes-on-escape=""/);
});

test('[SPEC-UI-5] les onglets de l’inspecteur passent à la ligne au lieu d’être coupés au bord', async () => {
  const css = await readFile(new URL('../web/src/session-view/session-view.css', import.meta.url), 'utf8');
  const rule = /\.inspector-tabs \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /flex-wrap: wrap/);
  assert.doesNotMatch(rule, /overflow/, 'no strip that scrolls with its scrollbar hidden');
});

test('[SPEC-UI-5] l’onglet Findings ne s’affiche que s’il y a une review à lire, sinon les cinq autres tiennent sur une rangée', () => {
  assert.deepEqual(findingsTab.findingsTabs(0, 0, 'tasks'), [], 'no review: no tab');
  const pending = findingsTab.findingsTabs(3, 0, 'tasks');
  assert.deepEqual(
    pending.map(({ id, label, badge, tone }) => ({ id, label, badge, tone })),
    [{ id: 'findings', label: 'Findings', badge: '3', tone: 'alert' }],
  );
  // A report already imported keeps the tab, without the alert colour or a count.
  const read = findingsTab.findingsTabs(0, 2, 'tasks');
  assert.equal(read.length, 1);
  assert.equal(read[0].badge, undefined);
  assert.equal(read[0].tone, undefined);
  // The route `#/s/<id>/findings` shows it even when the session has no review yet.
  assert.equal(findingsTab.findingsTabs(0, 0, 'findings').length, 1);
  assert.equal(findingsTab.findingsTabs(0, 0, 'ci').length, 0);
});

test('[SPEC-UI-5] le menu « … » nomme chaque geste que l’en-tête ne montre plus', () => {
  const html = menu();
  for (const part of ['council', 'peer', 'pin', 'claim']) assert.match(html, new RegExp(`data-part="${part}"`));
  assert.match(html, /data-part="git" data-flags="">review</);
  assert.match(html, /data-part="git" data-flags="">commit</);
  assert.match(html, /data-part="protection">Protéger contre la suppression</);
  assert.match(html, /aria-pressed="false"><svg><\/svg>Afficher les fichiers</);
  assert.match(menu({ filesOpen: true }), /aria-pressed="true"><svg><\/svg>Masquer les fichiers</);
  assert.match(html, />Redimensionner le terminal</);
  assert.doesNotMatch(menu({ onResize: null }), /Redimensionner/, 'a session that is over');
  // An empty tab of the panel is reached from here.
  assert.match(menu({ addable: [{ tab: 'topics', label: 'Suivre un topic…' }] }), />Suivre un topic…<\/button>/);
  const tasks = ['done', 'started', 'done'].map((status, index) => ({ id: `t${index}`, status }));
  const entrusted = menu({ backlogTasks: tasks });
  assert.match(entrusted, />Backlog · 2\/3<\/button>/);
  assert.doesNotMatch(entrusted, /Rattacher une tâche…/);
  // A reading that failed says so without opening the provenance.
  const failed = menu({ provenance: { data: null, error: 'Provenance illisible', refresh: async () => {} } });
  assert.match(failed, /<p class="form-error" role="alert">Provenance illisible<\/p><details/);
});

test('[SPEC-UI-5] le menu « … » supprime la session, sauf protégée ou avec des sous-tâches à finir', () => {
  const button = (overrides, props = {}) =>
    /<button type="button" class="sv-menu-item delayed-btn"[^>]*>.*?<\/button>/.exec(
      menu({ session: session('s1', overrides), ...props }),
    )?.[0] ?? '';
  const idle = button({});
  assert.match(idle, /title="Arrête puis supprime la conversation"/);
  assert.match(idle, /<svg><\/svg>Supprimer la session</);
  assert.match(idle, />Annuler \(5 s\)</, 'the click can be taken back');
  assert.doesNotMatch(idle, / disabled=""/);
  assert.match(button({ status: 'exited' }), /title="Supprime la conversation"/);
  const isolated = button({ worktree: { name: 'c', path: '/c', branch: null, removed: false } });
  assert.match(isolated, /Sa copie de travail est nettoyée si elle ne contient rien à conserver/);
  assert.match(button({ protected: true }), / disabled="" title="Session protégée\."/);
  assert.match(button({ openSubtasks: 2 }), / disabled="" title="2 sous-tâches non terminées\. /);
});

test('[SPEC-UI-5] le menu « … » énumère les détails de la session, et seulement ceux qui s’appliquent', () => {
  const { sessionDetails } = overviewModel;
  const { session: full, provenance } = menuProps();
  const workspace = provenance.data.workspace;
  const input = {
    session: full,
    modelLabel: 'Opus',
    workspace,
    branch: 'feat/stockage',
    modified: 2,
    epicTitle: null,
    extensionNames: [],
    quota: '2 % de la fenêtre de 5 h',
  };
  const started = format.formatDateTime(full.createdAt);
  assert.deepEqual(sessionDetails(input), [
    ['Agent', 'claude'],
    ['Modèle', 'Opus'],
    ['Effort', 'high'],
    ['Mode', 'plan mode on'],
    ['Compte', 'labo'],
    ['Quota', '2 % de la fenêtre de 5 h'],
    ['Dossier', 'copie isolée · /demo/copie'],
    ['Branche', 'feat/stockage · 2 modifiés'],
    ['Démarrage', started],
  ]);
  const bare = {
    ...input,
    session: session('s3', { agent: 'codex' }),
    modelLabel: null,
    workspace: undefined,
    branch: null,
    quota: null,
  };
  assert.deepEqual(
    sessionDetails(bare).map(([name]) => name),
    ['Agent', 'Modèle', 'Effort', 'Mode', 'Démarrage'],
  );
  assert.deepEqual(sessionDetails(bare)[1], ['Modèle', 'par défaut']);
  assert.deepEqual(sessionDetails({ ...input, session: session('s4') })[4], ['Compte', 'principal (auto)']);
  const rich = {
    ...bare,
    session: session('s5', {
      agent: 'codex',
      status: 'exited',
      exitCode: 2,
      worktree: { name: 'copie', removed: true },
    }),
    epicTitle: 'Refonte du stockage',
    extensionNames: ['Chrome', 'Docs'],
  };
  assert.deepEqual(sessionDetails(rich).slice(4), [
    ['Copie de travail', 'copie (retirée)'],
    ['Epic', 'Refonte du stockage'],
    ['Extensions', 'Chrome, Docs'],
    ['Démarrage', started],
    ['Code de sortie', '2'],
  ]);
  // The menu draws them, with the extensions under their names.
  const html = menu({ session: session('s6', { extensionIds: ['ext-a', 'gone'] }) });
  assert.match(html, /<dt>Extensions<\/dt><dd>Chrome, supprimée<\/dd>/);
  assert.match(html, /<dt>Dossier<\/dt><dd>copie isolée · \/demo\/copie<\/dd>/);
});
