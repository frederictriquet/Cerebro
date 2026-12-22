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
  './close-guard.ts': { CloseGuardContext: react.createContext(null), settleThenClose() {} },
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
  renameSession: async () => {},
};
const { SessionHeader, sessionDetails } = await (
  await compile('session-view/SessionHeader')
)({
  react,
  'react/jsx-runtime': jsx,
  '../../../shared/git.ts': git,
  '../api.ts': { apiParsed: async () => null },
  '../AgentLabel.tsx': {
    AgentLabel: ({ agent }) => h('span', { className: 'agent-label' }, format.AGENT_LABEL[agent]),
  },
  '../async-action.ts': { useAsyncAction: (fn) => ({ run: fn }) },
  '../ClaimControls.tsx': {
    ClaimTaskButton: () => h('button', { type: 'button', 'data-part': 'claim' }, 'Rattacher une tâche…'),
  },
  '../ExtensionControls.tsx': { SessionExtensionsPill: () => null },
  '../format.ts': format,
  '../frame/Popover.tsx': { Popover },
  '../GitActions.tsx': { SessionGitActions: marker('git') },
  '../ModeIcon.tsx': { ModeText: ({ text }) => h('span', { className: 'mode-text' }, text) },
  '../SessionActions.tsx': { SessionActions: marker('actions') },
  '../SessionCouncil.tsx': { SessionCouncilButton: marker('council') },
  '../SessionEpicBadge.tsx': { SessionEpicBadge: () => null },
  '../SessionIcons.tsx': {
    FilesIcon: () => h('svg'),
    InspectorPanelIcon: () => h('svg'),
    ListPanelIcon: () => h('svg'),
    MoreIcon: () => h('svg'),
    ResizeIcon: () => h('svg'),
  },
  '../SessionPeerName.tsx': { SessionPeerName: marker('peer') },
  '../SessionPin.tsx': { SessionPin: marker('pin') },
  '../SessionProtection.tsx': { SessionProtection: marker('protection') },
  '../StatusDot.tsx': { StatusDot },
  '../store.tsx': { useStore: () => store },
  '../WorktreeLabel.tsx': { WorktreeLabel: () => null },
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
  session: session('s1', {
    title: 'Migrer le stockage',
    status: 'running',
    model: 'opus',
    effort: 'high',
    mode: 'plan',
    claudeAccount: 'labo',
    pinned: true,
  }),
  now,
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
  folderBranch: null,
  backlogTasks: [],
  filesOpen: false,
  onToggleFiles() {},
  canResize: true,
  onResize() {},
  onOpenBacklog() {},
  drawer: null,
  onDrawer() {},
  onKill() {},
  onResume() {},
  onError() {},
  ...overrides,
});
const header = (overrides) => renderToStaticMarkup(h(SessionHeader, headerProps(overrides)));

test('l’en-tête tient sur deux lignes avec tout ce que la spec y met', () => {
  const html = header();
  assert.equal(html.match(/<header /g).length, 1);
  // First line: title and tools. Second line: the facts and the task, at the right end.
  assert.match(
    html,
    /<div class="sv-line">.*<h1[ >].*sv-tools.*<\/div><div class="sv-meta">.*sv-p1.*sv-more.*sv-task.*<\/div><\/header>/,
  );
  assert.doesNotMatch(html.slice(0, html.indexOf('class="sv-meta"')), /sv-p1|sv-task/);
  assert.equal(html.match(/<h1[ >]/g).length, 1);
  assert.match(html, /<h1 title="Double-clic pour renommer">Migrer le stockage<\/h1>/);
  assert.match(html, /aria-label="Renommer"/);
  // Stop or resume, without deletion (it lives in the lists).
  assert.match(html, /data-part="actions" data-flags="emphasizeResume hideDelete"/);
  // Agent, model, effort, mode, account, folder and branch, start.
  assert.match(html, /<span class="pill sv-p1"><span class="agent-label">claude<\/span><\/span>/);
  assert.match(html, /<span class="pill sv-p2 sv-cut">Opus<\/span>/);
  assert.match(html, /<span class="pill sv-p3 sv-cut">effort high<\/span>/);
  assert.match(html, /<span class="mode-text">/);
  assert.match(html, /<span class="pill sv-p4 sv-cut" title="Compte Claude de la session">labo<\/span>/);
  assert.match(html, /copie isolée · feat\/stockage<\/button>/);
  assert.match(html, /<span class="pill sv-p4" title="Démarrée le /);
  // The task, then the tools.
  assert.match(html, /data-part="claim">Rattacher une tâche…</);
  for (const part of ['protection', 'pin', 'peer', 'council']) assert.match(html, new RegExp(`data-part="${part}"`));
  assert.match(html, /data-part="git" data-flags="">review</);
  assert.match(html, /data-part="git" data-flags="">commit</);
  assert.match(html, /aria-label="Fichiers"/);
  assert.match(html, /aria-label="Redimensionner"/);
});

test('[SPEC-UI-5] en fenêtre étroite, l’en-tête ouvre la liste et l’inspecteur en tiroirs', async () => {
  const html = header();
  assert.match(
    html,
    /<button type="button" class="icon-btn sv-drawer-btn sv-list-btn" aria-label="Sessions du projet" aria-expanded="false"/,
  );
  assert.match(
    html,
    /<button type="button" class="icon-btn sv-drawer-btn sv-inspector-btn" aria-label="Inspecteur de la session" aria-expanded="false"/,
  );
  // The button of the drawer that is open says so.
  assert.match(header({ drawer: 'list' }), /sv-list-btn active" aria-label="Sessions du projet" aria-expanded="true"/);
  assert.match(
    header({ drawer: 'inspector' }),
    /sv-inspector-btn active" aria-label="Inspecteur de la session" aria-expanded="true"/,
  );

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
  // Each button shows only below the width where its panel leaves the grid.
  // The header prefix keeps `.icon-btn` (styles.css, as specific as one class) from winning whatever the load order.
  assert.match(css, /\.sv-head \.sv-drawer-btn \{[^}]*display: none/);
  assert.match(css, /@media \(max-width: 1200px\) \{[^@]*\.sv-head \.sv-list-btn \{\s*display: inline-flex/);
  assert.match(css, /@media \(max-width: 800px\) \{[^@]*\.sv-head \.sv-inspector-btn \{\s*display: inline-flex/);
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

test('le popover de détails énumère tout ce que l’en-tête retire faute de place', () => {
  const props = headerProps();
  const workspace = props.provenance.data.workspace;
  assert.deepEqual(sessionDetails(props.session, 'Opus', workspace, 'feat/stockage', '15 janv., 00:40'), [
    ['Agent', 'claude'],
    ['Modèle', 'Opus'],
    ['Effort', 'high'],
    ['Mode', 'plan mode on'],
    ['Compte Claude', 'labo'],
    ['Dossier', 'copie isolée · /demo/copie'],
    ['Branche', 'feat/stockage'],
    ['Démarrage', '15 janv., 00:40'],
  ]);
  // Nothing known yet: defaults are named, no account and no folder rows.
  const bare = session('s3', { model: null, effort: null, claudeAccount: null });
  assert.deepEqual(
    sessionDetails(bare, null, undefined, null, 'hier').map(([name]) => name),
    ['Agent', 'Modèle', 'Effort', 'Mode', 'Démarrage'],
  );
  assert.deepEqual(sessionDetails(bare, null, undefined, null, 'hier')[1], ['Modèle', 'par défaut']);
  // Shared folder: the folder row says it, and the branch row exists only when the branch is known.
  const shared = { ...workspace, mode: 'shared' };
  assert.deepEqual(sessionDetails(bare, null, shared, null, 'hier').slice(-2), [
    ['Dossier', 'dossier du projet · /demo/copie'],
    ['Démarrage', 'hier'],
  ]);
  assert.deepEqual(sessionDetails(bare, null, shared, 'main', 'hier').slice(-3), [
    ['Dossier', 'dossier du projet · /demo/copie'],
    ['Branche', 'main'],
    ['Démarrage', 'hier'],
  ]);
  assert.ok(!sessionDetails(bare, null, shared, null, 'hier').some(([name]) => name === 'Branche'));
  // What the header shows as pills of its own (copy, epic, extensions, exit code) is listed too.
  const rich = session('s4', {
    status: 'exited',
    exitCode: 2,
    worktree: { name: 'copie-stockage' },
    epic: { id: 'e1', title: 'Refonte du stockage' },
    extensionIds: ['ext-a', 'ext-b'],
  });
  assert.deepEqual(sessionDetails(rich, null, undefined, null, 'hier').slice(-4), [
    ['Copie de travail', 'copie-stockage'],
    ['Epic', 'Refonte du stockage'],
    ['Extensions', 'ext-a, ext-b'],
    ['Code de sortie', '2'],
  ]);
  // The button that opens it is part of the header, closed by default.
  const html = header();
  assert.match(html, /<button type="button" class="icon-btn sv-more-btn" aria-label="Détails de la session"/);
  assert.doesNotMatch(html, /class="sv-details"/);
});

test('l’en-tête propose le backlog de la session quand des tâches lui sont confiées, « Fichiers » reflète son état', () => {
  const tasks = [
    { id: 't1', status: 'done' },
    { id: 't2', status: 'started' },
    { id: 't3', status: 'done' },
  ];
  const html = header({ backlogTasks: tasks, filesOpen: true });
  assert.match(html, /Backlog · 2\/3/);
  assert.doesNotMatch(html, /Rattacher une tâche…/);
  assert.match(html, /class="icon-btn session-files-toggle active" aria-pressed="true"/);
  assert.match(header(), /class="icon-btn session-files-toggle" aria-pressed="false"/);
});

test('[SPEC-UI-5] la pastille du dossier du projet porte la branche lue dans son état Git', () => {
  const shared = {
    data: {
      workspace: { mode: 'shared', path: '/demo/projet', branch: null, initialDirty: [], reason: '' },
      warning: '',
      changes: [],
      commits: [],
    },
    error: null,
    refresh: async () => {},
  };
  assert.match(header({ provenance: shared, folderBranch: 'master' }), /dossier du projet · master<\/button>/);
  // The state of the folder is not read yet: the pill says the folder and no branch.
  assert.match(header({ provenance: shared }), /dossier du projet<\/button>/);
  // A copy of its own records its branch: the folder's is not used.
  assert.match(header({ folderBranch: 'master' }), /copie isolée · feat\/stockage<\/button>/);
});

test('une session terminée garde son code de sortie et perd « Redimensionner »', () => {
  const html = header({
    session: session('s2', { status: 'exited', exitCode: 2 }),
    canResize: false,
    provenance: { data: null, error: null, refresh: async () => {} },
  });
  assert.match(html, /<span class="pill">code 2<\/span>/);
  assert.doesNotMatch(html, /Redimensionner/);
  // Provenance not read yet: no folder pill rather than an empty one.
  assert.doesNotMatch(html, /copie isolée|dossier du projet|provenance inconnue/);
});
