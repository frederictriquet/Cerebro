import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as format from '../web/src/format.ts';
import * as ci from '../web/src/git/ci.ts';
import * as copies from '../web/src/git/copies.ts';
import * as copyHold from '../web/src/git/copy-hold.ts';
import * as integrationModel from '../web/src/integrations/integration-model.ts';
import * as copyChanges from '../web/src/git/copy-changes.ts';
import * as sharedWorktrees from '../shared/worktrees.ts';
import * as sharedBacklog from '../shared/backlog.ts';
import * as pipelines from '../web/src/git/pipelines.ts';
import * as repositories from '../web/src/git/repositories.ts';
import * as route from '../web/src/route.ts';
import * as model from '../web/src/worktrees/model.ts';
import { view } from './fixtures/worktree-view.mjs';

// [SPEC-UI-8] The Git space rendered in memory with the Vite transformer: no DOM, no server. The stubs stand for the
// modules that read the server or open dialogs; what is checked is what the tables and the inspector draw.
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
      (exportName, get) => Object.defineProperty(exports, exportName, { get }),
    );
    return exports;
  };
}

const h = react.createElement;
const html = (element) => renderToStaticMarkup(element);
const marker = (name) => (props) => h('div', { 'data-stub': name, 'data-props': JSON.stringify(props) });

const { PROVIDER_LABEL, targetRef } = await (
  await compile('PipelineWatches')
)({
  react,
  'react/jsx-runtime': jsx,
  './api.ts': {},
  './async-action.ts': {},
  './DelayedActionButton.tsx': {},
  './format.ts': format,
  './polling.tsx': {},
  './SessionIcons.tsx': {},
  './store.tsx': {},
  './pipeline-watches.css': {},
});
const { Step } = await (await compile('worktrees/Step'))({ 'react/jsx-runtime': jsx });
const integration = {
  '../integrations/IntegrationHold.tsx': {
    IntegrationHold: ({ copy }) => h('div', { 'data-stub': 'hold', 'data-copy': copy.id }),
  },
  '../integrations/context.ts': {
    useIntegrations: () => ({ pending: [], error: null, refresh: async () => {}, commit() {} }),
  },
  '../integrations/integration-model.ts': integrationModel,
  './copy-hold.ts': copyHold,
};
const { CopiesTable, INSPECTOR_ID } = await (
  await compile('git/CopiesTable')
)({
  'react/jsx-runtime': jsx,
  ...integration,
  '../route.ts': { href: (path) => path },
  '../worktrees/model.ts': model,
  './copies.ts': copies,
});
const { CopyInspector } = await (
  await compile('git/CopyInspector')
)({
  react,
  'react/jsx-runtime': jsx,
  '../CodeEditor.tsx': { copyEditor: (copy, name) => ({ key: `copy:${copy.id}`, name, path: copy.path }) },
  ...integration,
  '../format.ts': format,
  '../GitActions.tsx': { SessionReviewDialog: marker('review-dialog') },
  '../route.ts': { href: (path) => path },
  './CopyChanges.tsx': {
    CopyChangesPanel: (props) => h('div', { 'data-stub': 'changes', 'data-copy': props.view.id }),
  },
  './CopyReview.tsx': {
    CopyReview: (props) =>
      h('span', {
        'data-stub': 'review',
        'data-session': String(props.sessionId),
        'data-key': String(props.refreshKey),
      }),
  },
  '../worktrees/IntegrateStep.tsx': {
    IntegrateStep: (props) => h('li', { 'data-step': 'integrate', 'data-title': props.integrateTitle }),
  },
  '../worktrees/model.ts': model,
  '../worktrees/SaveStep.tsx': {
    SaveStep: (props) =>
      h('li', {
        'data-step': 'save',
        'data-details': String(props.showDetails),
        'data-blocked': String(props.commitBlocked),
      }),
  },
  '../worktrees/Step.tsx': { Step },
  '../worktrees/UpdateStep.tsx': {
    UpdateStep: (props) => h('li', { 'data-step': 'update', 'data-disabled': String(props.disabled) }),
  },
  './copies.ts': copies,
  './CopiesTable.tsx': { INSPECTOR_ID },
});
let loaded = { status: 'loading' };
let loadedDiff = { status: 'loading' };
const requested = [];
const { ChangedFiles, DiffView, CopyChangesPanel } = await (
  await compile('git/CopyChanges')
)({
  react,
  'react/jsx-runtime': jsx,
  '../../../shared/worktrees.ts': sharedWorktrees,
  '../api.ts': {
    apiPath: (strings, ...params) =>
      strings.reduce((path, part, i) => `${path}${encodeURIComponent(params[i - 1])}${part}`),
  },
  './copy-changes.ts': copyChanges,
  './copies.ts': copies,
  './use-loaded.ts': {
    useLoaded: (path, _parse, refreshKey) => {
      requested.push([path, refreshKey]);
      return path === null ? { status: 'loading' } : path.includes('/diff?') ? loadedDiff : loaded;
    },
  },
});
const { CopyReview } = await (
  await compile('git/CopyReview')
)({
  'react/jsx-runtime': jsx,
  '../../../shared/backlog.ts': sharedBacklog,
  '../api.ts': {
    apiPath: (strings, ...params) =>
      strings.reduce((path, part, i) => `${path}${encodeURIComponent(params[i - 1])}${part}`),
  },
  '../route.ts': { href: (path) => path },
  './copy-changes.ts': copyChanges,
  './use-loaded.ts': { useLoaded: (path) => (path === null ? { status: 'loading' } : loaded) },
});
const { RepositoriesTable } = await (
  await compile('git/RepositoriesTable')
)({
  react,
  'react/jsx-runtime': jsx,
  '../AutomaticCommitDialog.tsx': { AutomaticCommitDialog: marker('commit-dialog') },
  '../format.ts': format,
  '../GitActions.tsx': {
    PullDialog: marker('pull-dialog'),
    PushDialog: marker('push-dialog'),
    RepoReviewDialog: marker('review-dialog'),
  },
  '../PipelineWatches.tsx': { targetRef },
  '../route.ts': { href: (path) => path, scopeHash: route.scopeHash },
  './ci.ts': ci,
  './PullAllDialog.tsx': { PullAllDialog: marker('pull-all-dialog') },
  './repositories.ts': repositories,
  './RepositoryDetails.tsx': { RepositoryDetails: marker('details') },
});
// What `RepositoryDetails` asked the polling hook for, and what its loader reads.
const polls = [];
const { RepositoryDetails, RepositoryDetailsView, workingInProjectFolder } = await (
  await compile('git/RepositoryDetails')
)({
  react,
  'react/jsx-runtime': jsx,
  '../ActivityStatus.tsx': { ActivityStatus: ({ children }) => h('span', null, children) },
  '../format.ts': format,
  '../polling.tsx': {
    usePolling: (load, interval, options) => {
      polls.push({ load, interval, enabled: options.enabled });
      return async () => {};
    },
  },
  './repositories.ts': repositories,
  './useProjectGits.ts': { readGitPreviews: async (projectId, want) => ({ projectId, want }) },
});
const { WatchedPipelines } = await (
  await compile('git/WatchedPipelines')
)({
  'react/jsx-runtime': jsx,
  '../format.ts': format,
  '../PipelineWatches.tsx': { PROVIDER_LABEL, targetRef },
  '../route.ts': { href: (path) => path },
  './pipelines.ts': pipelines,
});
const { PullAllDialog } = await (
  await compile('git/PullAllDialog')
)({
  'react/jsx-runtime': jsx,
  '../Dialog.tsx': { Modal: ({ title, children }) => h('section', { 'aria-label': title }, children) },
  '../GitActions.tsx': {
    PullReport: ({ pull }) => h('p', { 'data-report': pull.projectId }),
    usePullOperation: (projectId) => ({ projectId }),
  },
});
const gitSpaceCalls = { scope: [] };
const gitSpaceCss = await readFile(new URL('../web/src/git/git-space.css', import.meta.url), 'utf8');
const { GitSpace } = await (
  await compile('git/GitSpace')
)({
  react,
  'react/jsx-runtime': jsx,
  '../CodeEditor.tsx': { CodeEditor: marker('editor'), projectEditor: (project) => ({ key: project.id }) },
  '../ErrorBoundary.tsx': { ErrorBoundary: ({ zone, children }) => h('section', { 'data-zone': zone }, children) },
  '../PipelineWatches.tsx': { usePipelineWatchList: () => ({ list: null, error: null }) },
  '../polling.tsx': { useNow: () => now },
  '../store.tsx': {
    useStore: () => ({ projects: [project('p1', 'Fournil'), project('p2', 'Potager')], sessions: [] }),
  },
  '../worktrees/Worktrees.tsx': {
    Worktrees: (props) =>
      h('div', {
        'data-stub': 'copies',
        'data-project': props.projectId ?? '',
        'data-mode': props.workspaceMode ?? '',
      }),
  },
  './ci.ts': ci,
  './git-space.css': {},
  './RepositoriesTable.tsx': {
    RepositoriesTable: (props) =>
      h('div', { 'data-stub': 'repositories', 'data-names': props.projects.map((p) => p.name).join(',') }),
  },
  './useProjectGits.ts': {
    useProjectGits: (scope) => {
      gitSpaceCalls.scope.push(scope.map((entry) => entry.id));
      return { states: {}, refresh: async () => {} };
    },
  },
  './WatchedPipelines.tsx': {
    WatchedPipelines: (props) => h('div', { 'data-stub': 'pipelines', 'data-project': String(props.projectId) }),
  },
});

const now = Date.parse('2026-12-20T12:00:00Z');
const minutes = (count) => count * 60_000;
const hours = (count) => count * 3_600_000;
const project = (id, name, overrides = {}) => ({
  id,
  name,
  path: `/projets/${id}`,
  paused: false,
  color: null,
  autoPush: false,
  commitSettings: { agent: 'claude', model: null, effort: null, strategy: 'single' },
  ...overrides,
});
const clean = { repository: true, branch: 'main', dirty: 0, ahead: 0, behind: 0, hasCommits: true, hasUpstream: true };
const session = (id, overrides = {}) => ({
  id,
  projectId: 'p1',
  title: `Session ${id}`,
  status: 'idle',
  attention: false,
  pendingFindings: 0,
  updatedAt: now - minutes(10),
  ...overrides,
});
const noop = async () => {};
const actions = {
  prepare: noop,
  act: noop,
  chooseTarget: noop,
  discard() {},
  commit() {},
  open() {},
  toggle() {},
  resolving() {},
};
const count = (markup, pattern) => (markup.match(pattern) ?? []).length;
const button = (markup, label) => {
  const found = [...markup.matchAll(/<button\b[^>]*>[^<]*<\/button>/g)].find((entry) =>
    entry[0].includes(`>${label}<`),
  );
  assert.ok(found, `bouton « ${label} » absent`);
  return found[0];
};

const watch = (overrides = {}) => ({
  id: 'w1',
  sessionId: 's1',
  provider: 'gitlab',
  project: 'atelier/fournil',
  kind: 'merge_request',
  number: 12,
  url: 'https://gitlab.example/atelier/fournil/-/merge_requests/12',
  link: null,
  state: 'MR !12 : en cours',
  failures: 0,
  lastError: null,
  createdAt: now - minutes(30),
  expiresAt: now + hours(23),
  ...overrides,
});
const finished = (overrides = {}) => ({
  id: 'f1',
  sessionId: 's1',
  provider: 'gitlab',
  project: 'atelier/fournil',
  kind: 'merge_request',
  number: 12,
  url: 'https://gitlab.example/atelier/fournil/-/merge_requests/12',
  link: null,
  state: 'MR !12 : échec',
  outcome: 'failure',
  createdAt: now - hours(3),
  endedAt: now - hours(2),
  durationMs: minutes(14),
  failedJobs: [],
  delivery: { status: 'done', at: now - minutes(40) },
  ...overrides,
});

test('« Dépôts » : une ligne par projet avec Git, les sessions et la CI, et les boutons du projet', () => {
  const projects = [project('p1', 'Fournil'), project('p2', 'Potager'), project('p3', 'Cadran')];
  const states = {
    p1: {
      git: {
        ...clean,
        dirty: 3,
        ahead: 1,
        behind: 2,
        lastCommit: { subject: 'fix: hydratation', date: new Date(now - hours(3)).toISOString() },
      },
      error: null,
    },
    p2: { git: { ...clean, branch: 'trunk', hasUpstream: false }, error: null },
  };
  const list = {
    watches: [watch({ createdAt: now - minutes(5) })],
    finished: [
      finished({ id: 'f2', sessionId: 's1', number: 7, createdAt: now - hours(2) }),
      finished({ id: 'f3', sessionId: 's1', number: 8, createdAt: now - hours(1) }),
    ],
  };
  const markup = html(
    h(RepositoriesTable, {
      projects,
      states,
      sessions: [session('s1', { status: 'running' }), session('s2', { attention: true, status: 'waiting' })],
      targets: ci.latestTargets(list, now),
      now,
      refresh: noop,
      onCode() {},
    }),
  );
  const rows = markup.split('<tr class="git-repository">').slice(1);
  assert.equal(rows.length, 3);
  for (const header of ['Projet', 'Branche', 'Écart', 'Modif.', 'Dernier commit', 'Quand', 'Sessions', 'CI']) {
    assert.match(markup, new RegExp(`<th scope="col"[^>]*>${header.replace('.', '\\.')}</th>`), header);
  }
  // First repository: its branch, the gap in both directions, the dirty files, the last commit and when.
  assert.match(rows[0], /<code class="git-branch" title="main">main<\/code>/);
  assert.match(rows[0], /class="git-gap diverged" title="1 commit à pousser, 2 commits à tirer">↑1 ↓2</);
  assert.match(rows[0], /class="git-num git-dirty"[^>]*>3</);
  assert.match(rows[0], /<td title="fix: hydratation">fix: hydratation<\/td>/);
  assert.match(rows[0], />il y a 3 h</);
  // Two sessions at work or waiting, one of them waiting for the user: a warning mark.
  assert.match(rows[0], />2 actives<\/a>/);
  assert.match(rows[0], /role="img"[^>]*aria-label="1 session à traiter"/);
  // The CI cell shows the most serious target (the failure created last), then « +N » for the other failures.
  assert.match(rows[0], /class="git-ci-link failure"[^>]*>[^<]*<span aria-hidden="true">✕<\/span> MR !8</);
  assert.match(rows[0], /class="git-ci-more"[^>]*>\+1</);
  // A repository that served no last commit and has no watched pipeline has dashes in all three cells.
  assert.equal(count(rows[1], /<td(?: class="git-optional")?(?: title="[^"]*")?>—<\/td>/g), 3);
  assert.match(rows[1], />0 active<\/a>/);
  // The row that was not read yet says so and keeps VS Code.
  assert.match(rows[2], /aria-busy="true">Lecture de l’état Git…</);
  assert.equal(count(markup, />VS Code</g), 3);
});

test('« Dépôts » : les boutons d’une ligne portent la raison de leur état', () => {
  const projects = [project('p1', 'Fournil'), project('p2', 'Potager'), project('p3', 'Cadran')];
  const states = {
    p1: { git: { ...clean }, error: null },
    p2: { git: { ...clean, dirty: 2, ahead: 1, behind: 1 }, error: null },
    p3: { git: { ...clean, branch: null, hasUpstream: false }, error: null },
  };
  const markup = html(
    h(RepositoriesTable, { projects, states, sessions: [], targets: [], now, refresh: noop, onCode() {} }),
  );
  const rows = markup.split('<tr class="git-repository">').slice(1);
  assert.equal(rows.length, 3);
  // A clean repository on its upstream: nothing to push, nothing to commit, review and pull stay open.
  assert.match(
    button(rows[0], 'Push'),
    /disabled=""[^>]*title="Rien à pousser"|title="Rien à pousser"[^>]*disabled=""/,
  );
  assert.match(button(rows[0], 'Commit…'), /disabled=""/);
  assert.doesNotMatch(button(rows[0], 'Pull'), /disabled=""/);
  assert.doesNotMatch(button(rows[0], 'Review'), /disabled=""/);
  // Files waiting: the commit is open, the pull is not, and the title tells what to do first.
  assert.doesNotMatch(button(rows[1], 'Commit…'), /disabled=""/);
  assert.match(button(rows[1], 'Pull'), /disabled=""/);
  assert.match(rows[1], /Modifications en attente : commitez ou annulez-les avant de tirer/);
  assert.doesNotMatch(button(rows[1], 'Push'), /disabled=""/);
  // A detached HEAD blocks both.
  assert.match(rows[2], /HEAD détachée : choisissez une branche pour pousser/);
  assert.match(rows[2], /HEAD détachée : choisissez une branche pour tirer/);
});

test('« Dépôts » : une flèche déplie la ligne, et « Commit… » dit le découpage du projet', () => {
  const projects = [
    project('p1', 'Fournil'),
    project('p2', 'Potager', {
      autoPush: true,
      commitSettings: { agent: 'claude', model: null, effort: null, strategy: 'atomic' },
    }),
    project('p3', 'Cadran'),
    project('p4', 'Verger'),
  ];
  const states = {
    p1: { git: { ...clean, dirty: 1 }, error: null },
    p2: { git: { ...clean, dirty: 2 }, error: null },
    p3: { git: null, error: 'Dépôt hors de portée' },
  };
  const render = (props = {}) =>
    html(
      h(RepositoriesTable, { projects, states, sessions: [], targets: [], now, refresh: noop, onCode() {}, ...props }),
    );
  const folded = render();
  const rows = folded.split('<tr class="git-repository">').slice(1);
  // Only the rows that were read carry the arrow; the one that failed and the one not read yet do not.
  assert.equal(count(folded, /class="git-fold"/g), 2);
  assert.match(
    rows[0],
    /<button type="button" class="git-fold" aria-expanded="false" title="Fichiers modifiés, commits à pousser et à tirer"><span aria-hidden="true">▸<\/span><span class="sr-only">Détails de Fournil<\/span><\/button>/,
  );
  assert.doesNotMatch(rows[2], /git-fold/);
  assert.doesNotMatch(rows[3], /git-fold/);
  assert.equal(count(folded, /git-details-row/g), 0);
  // The tooltip of « Commit… » names the split of the project and whether the commits are pushed.
  assert.match(button(rows[0], 'Commit…'), /title="Commiter les changements : un seul commit, sans pousser"/);
  assert.match(
    button(rows[1], 'Commit…'),
    /title="Commiter les changements : un commit par intention, puis pousser \(push auto\)"/,
  );
  // An unfolded row has its details under it, across the nine columns, and its arrow says so.
  const open = render({ initiallyUnfolded: 'p2' });
  assert.equal(count(open, /git-details-row/g), 1);
  assert.match(open, /aria-expanded="true" aria-controls="git-details-p2"[^>]*><span aria-hidden="true">▾</);
  assert.match(
    open,
    /<tr class="git-details-row"><td colSpan="9"><div data-stub="details" data-props="[^"]*git-details-p2/,
  );
  assert.ok(open.indexOf('git-details-row') > open.indexOf('Potager'), 'the details come under their row');
  assert.ok(open.indexOf('git-details-row') < open.indexOf('Cadran'), 'and before the next row');
});

test('« Tout tirer » ne s’ouvre que s’il y a un dépôt à tirer et nomme ceux qu’il tire', () => {
  const projects = [project('p1', 'Fournil'), project('p2', 'Potager'), project('p3', 'Cadran')];
  const render = (states) =>
    html(h(RepositoriesTable, { projects, states, sessions: [], targets: [], now, refresh: noop, onCode() {} }));
  const none = render({
    p1: { git: { ...clean }, error: null },
    p2: { git: { ...clean, behind: 2, dirty: 1 }, error: null },
    p3: { git: { ...clean, behind: 1, hasUpstream: false }, error: null },
  });
  assert.match(button(none, 'Tout tirer'), /disabled=""/);
  assert.match(button(none, 'Tout tirer'), /Aucun dépôt n’a de commits à tirer avec un pull permis/);
  const two = render({
    p1: { git: { ...clean, behind: 3 }, error: null },
    p2: { git: { ...clean, behind: 2, dirty: 1 }, error: null },
    p3: { git: { ...clean, behind: 1 }, error: null },
  });
  assert.doesNotMatch(button(two, 'Tout tirer'), /disabled=""/);
  assert.match(button(two, 'Tout tirer'), /title="Tirer 2 dépôts : Fournil, Cadran"/);
});

test('« Dépôts » dit pourquoi une ligne n’a pas d’état Git et vaut aussi pour une portée vide', () => {
  const projects = [project('p1', 'Fournil'), project('p2', 'Potager'), project('p3', 'Cadran')];
  const markup = html(
    h(RepositoriesTable, {
      projects,
      states: {
        p1: { git: null, error: 'Lecture Git impossible' },
        p2: { git: { repository: false, branch: null }, error: null },
      },
      sessions: [],
      targets: [],
      now,
      refresh: noop,
      onCode() {},
    }),
  );
  assert.match(markup, /role="alert">Lecture Git impossible</);
  assert.match(markup, /class="meta">Pas un dépôt Git</);
  assert.match(markup, /aria-busy="true">Lecture de l’état Git…</);
  assert.equal(count(markup, />VS Code</g), 3, 'VS Code opens the folder of any row');
  const empty = html(
    h(RepositoriesTable, { projects: [], states: {}, sessions: [], targets: [], now, refresh: noop, onCode() {} }),
  );
  assert.match(empty, /Aucun projet dans cette portée\./);
});

const preview = (upstream, hashes, truncated = false) => ({
  upstream,
  truncated,
  commits: hashes.map((hash, index) => ({
    hash: `${hash}0123456789abcdef`,
    subject: `commit ${index + 1}`,
    author: 'Ada Lovelace',
  })),
});

test('le détail d’un dépôt dit les blocages, les fichiers modifiés, puis les commits à tirer et à pousser', () => {
  const git = {
    ...clean,
    dirty: 3,
    staged: 2,
    ahead: 2,
    behind: 1,
    dirtyFiles: { paths: ['src/four.ts', 'README.md'], truncated: true },
  };
  const previews = {
    ...git,
    pendingCommits: preview('origin/main', ['aaaaaaaa', 'bbbbbbbb']),
    incomingCommits: preview('origin/main', ['cccccccc'], true),
  };
  const busy = [session('s1', { title: 'Refonte du four', status: 'running', worktree: null })];
  const markup = html(h(RepositoryDetailsView, { id: 'git-details-p1', git, busy, previews, failed: false }));
  assert.match(markup, /<div class="git-details" id="git-details-p1">/);
  assert.match(
    markup,
    /<ul class="commit-blockers" aria-label="Avant de commiter"><li>« Refonte du four » travaille encore dans ce dossier : le commit automatique sera refusé jusqu’à la fin de leur tour\.<\/li><li>2 fichiers déjà indexés : le commit automatique s’arrêtera s’il touche les mêmes lignes\.<\/li><\/ul>/,
  );
  assert.match(
    markup,
    /<section class="git-preview" aria-label="Fichiers modifiés"><p class="meta">3 fichiers modifiés<\/p>/,
  );
  assert.match(markup, /<li><code>src\/four\.ts<\/code><\/li><li><code>README\.md<\/code><\/li>/);
  assert.match(markup, /<p class="meta">Les 2 premiers fichiers sont affichés sur 3\.<\/p>/);
  // The commits to pull come before the commits to push, with their hash cut to eight characters, and the notes.
  assert.match(markup, /<section id="git-details-p1-incoming" class="git-preview" aria-label="Commits à tirer">/);
  assert.match(markup, /<section id="git-details-p1-pending" class="git-preview" aria-label="Commits à pousser">/);
  assert.match(markup, /Commits distants sur <strong>origin\/main<\/strong> absents localement/);
  assert.match(markup, /Commits locaux absents de <strong>origin\/main<\/strong>/);
  assert.match(
    markup,
    /<code title="cccccccc0123456789abcdef">cccccccc<\/code><span class="git-commit-subject">commit 1<\/span>/,
  );
  assert.match(markup, /Auteur : Ada Lovelace/);
  assert.match(markup, /Les 1 commits les plus récents sont affichés sur 1\./);
  const order = ['Avant de commiter', 'Fichiers modifiés', 'Commits à tirer', 'Commits à pousser'].map((label) =>
    markup.indexOf(`aria-label="${label}"`),
  );
  assert.ok(
    order.every((index) => index > 0),
    'the four blocks are there',
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
    'in this order',
  );
  assert.doesNotMatch(markup, /Rien à signaler/);
});

test('une session travaille dans le dossier du projet quand elle n’a pas de copie et que son tour n’est pas fini', () => {
  const at = (status, worktree) => workingInProjectFolder(session('s', { status, worktree }));
  assert.equal(at('running', null), true);
  assert.equal(at('waiting', null), true);
  assert.equal(at('idle', null), false);
  assert.equal(at('exited', null), false);
  assert.equal(at('running', { id: 'w1', path: '/copies/w1' }), false);
});

test('le détail d’un dépôt ne relit les listes de commits que s’il y en a, toutes les 10 secondes', async () => {
  polls.length = 0;
  const render = (git, sessions = []) =>
    html(h(RepositoryDetails, { id: 'd', project: project('p1', 'Fournil'), git, sessions }));
  render({ ...clean, ahead: 1 });
  render({ ...clean, behind: 2 });
  render({ ...clean, ahead: 1, behind: 2 });
  render(clean);
  assert.deepEqual(
    polls.map((poll) => [poll.enabled, poll.interval]),
    [
      [true, 10_000],
      [true, 10_000],
      [true, 10_000],
      [false, 10_000],
    ],
  );
  // What it reads: the list of the direction that has commits, nothing for the other.
  assert.deepEqual(await polls[0].load(), { projectId: 'p1', want: { push: true, pull: false } });
  assert.deepEqual(await polls[1].load(), { projectId: 'p1', want: { push: false, pull: true } });
  assert.deepEqual(await polls[2].load(), { projectId: 'p1', want: { push: true, pull: true } });
  // The sessions that block a commit are those of this project working in its folder.
  const sessions = [
    session('s1', { title: 'Refonte du four', status: 'running', worktree: null }),
    session('s2', { projectId: 'p2', status: 'running', worktree: null }),
    session('s3', { status: 'idle', worktree: null }),
    session('s4', { status: 'running', worktree: { id: 'w', path: '/c/w' } }),
  ];
  const markup = render(clean, sessions);
  assert.match(markup, /« Refonte du four » travaille encore dans ce dossier/);
  assert.doesNotMatch(markup, /sessions travaillent/);
});

test('le détail d’un dépôt dit pourquoi une liste de commits manque, et quand il n’y a rien à dire', () => {
  const ahead = { ...clean, ahead: 1, hasUpstream: true };
  const view = (git, previews, failed = false) =>
    html(h(RepositoryDetailsView, { id: 'd', git, busy: [], previews, failed }));
  // Before the answer: the list is loading, not an error.
  const loading = view(ahead, null);
  assert.match(loading, /<span>Chargement des commits…<\/span>/);
  assert.doesNotMatch(loading, /role="alert"/);
  // The read failed: the error is next to the list.
  assert.match(
    view(ahead, null, true),
    /<p class="form-error" role="alert">Impossible de charger les commits\. Nouvelle tentative dans quelques instants\.<\/p>/,
  );
  // An older machine answers without the list.
  assert.match(view(ahead, { ...ahead }), /role="alert">Aperçu indisponible sur cette machine\.</);
  // The server gives its own reason.
  assert.match(
    view(ahead, { ...ahead, pendingCommitsError: 'Impossible de lire les commits à pousser.' }),
    /role="alert">Impossible de lire les commits à pousser\.</,
  );
  // Files already staged are a blocker of their own, even with nothing else to say.
  const staged = view({ ...clean, staged: 1 }, null);
  assert.match(staged, /1 fichier déjà indexé : le commit automatique s’arrêtera/);
  assert.doesNotMatch(staged, /Rien à signaler/);
  // One file is not plural.
  assert.match(view({ ...clean, dirty: 1 }, null), /<p class="meta">1 fichier modifié<\/p>/);
  // Files that the server did not list: said once, without breaking the block.
  assert.match(view({ ...clean, dirty: 2 }, null), /<p class="meta">Liste indisponible sur cette machine\.<\/p>/);
  // A clean repository on its upstream has nothing to unfold.
  const nothing = view(clean, null);
  assert.match(
    nothing,
    /<p class="meta">Rien à signaler : aucun fichier modifié, aucun commit à pousser ni à tirer\.<\/p>/,
  );
  assert.doesNotMatch(nothing, /git-preview|commit-blockers/);
  // One session at work is named; several are counted.
  const two = html(
    h(RepositoryDetailsView, {
      id: 'd',
      git: clean,
      busy: [session('s1', { status: 'running' }), session('s2', { status: 'waiting' })],
      previews: null,
      failed: false,
    }),
  );
  assert.match(two, /<li>2 sessions travaillent encore dans ce dossier : le commit automatique sera refusé/);
  assert.doesNotMatch(two, /Rien à signaler/);
});

test('« Pipelines surveillés » : les surveillances en cours, puis les terminées des 48 dernières heures', () => {
  const list = {
    watches: [
      watch({
        id: 'w1',
        sessionId: 's1',
        createdAt: now - minutes(20),
        startedAt: now - minutes(12),
        failures: 2,
        lastError: 'HTTP 502',
      }),
      watch({
        id: 'w2',
        sessionId: 's2',
        provider: 'github',
        project: 'atelier/potager-web',
        kind: 'run',
        number: 3301,
        url: 'https://github.example/atelier/potager-web/actions/runs/3301',
      }),
    ],
    finished: [
      finished({
        id: 'f1',
        sessionId: 's1',
        failedJobs: [
          { name: 'tests-unitaires', url: 'https://gitlab.example/j/1', stage: 'test' },
          { name: 'lint', url: 'https://gitlab.example/j/2' },
          { name: 'build', url: 'https://gitlab.example/j/3' },
        ],
      }),
      finished({
        id: 'f2',
        sessionId: 's2',
        outcome: 'success',
        state: 'MR !9 : réussi',
        number: 9,
        delivery: { status: 'pending' },
      }),
      finished({
        id: 'f3',
        sessionId: 'gone',
        provider: 'github',
        project: 'atelier/potager-web',
        kind: 'run',
        number: 5,
        delivery: { status: 'lost' },
      }),
    ],
  };
  const markup = html(
    h(WatchedPipelines, {
      state: { list, error: null },
      sessions: [session('s1', { title: 'Relire le code' }), session('s2', { title: 'Rédiger la fiche' })],
      projectId: null,
      now,
    }),
  );
  assert.match(markup, /<h2>Pipelines surveillés<\/h2>/);
  assert.match(markup, /<h3>Terminées · dernières 48 h<\/h3>/);
  for (const header of ['Session', 'Hébergeur', 'Cible', 'État', 'Durée', 'Jobs en échec', 'Notifiée']) {
    assert.match(markup, new RegExp(`<th scope="col"[^>]*>${header}</th>`), header);
  }
  // The table of the watches in progress, then the one of the finished watches whose result still has to be given.
  assert.equal(count(markup, /class="st-table git-table git-pipelines"/g), 2);
  assert.match(markup, /<a href="#\/s\/s1"[^>]*>Relire le code<\/a>/);
  assert.match(markup, />GitLab</);
  assert.match(markup, />GitHub</);
  assert.match(markup, /atelier\/fournil · MR !12 ↗/);
  assert.match(markup, /atelier\/potager-web · run #3301 ↗/);
  // A running watch reads its elapsed time from the start of the pipeline, dashes where nothing is known yet.
  assert.match(markup, /class="git-state running">[^<]*</);
  assert.match(markup, />12 min</);
  assert.match(markup, /class="git-read-failure"[^>]*aria-label="[^"]*502/);
  // A finished watch: failed jobs are links (two shown, then a count), the delivery says where the message stands.
  assert.match(markup, /<a href="https:\/\/gitlab\.example\/j\/1"[^>]*>tests-unitaires<\/a>/);
  assert.match(markup, /<a href="https:\/\/gitlab\.example\/j\/2"[^>]*>lint<\/a>/);
  assert.doesNotMatch(markup, />build<\/a>/);
  assert.match(markup, /\+1/);
  assert.match(markup, /il y a 40 min/);
  assert.match(markup, /en attente/);
  assert.match(markup, /non remise/);
  assert.match(markup, /session supprimée/);
});

test('« Pipelines surveillés » sans bloc « Terminées » quand la machine ne sert pas `finished`', () => {
  const markup = html(
    h(WatchedPipelines, {
      state: { list: { watches: [watch()] }, error: null },
      sessions: [session('s1')],
      projectId: null,
      now,
    }),
  );
  assert.doesNotMatch(markup, /Terminées/);
  assert.match(markup, /atelier\/fournil · MR !12/);
  const empty = html(
    h(WatchedPipelines, {
      state: { list: { watches: [], finished: [] }, error: null },
      sessions: [],
      projectId: null,
      now,
    }),
  );
  assert.match(empty, /Aucun pipeline surveillé : une session en ajoute avec « cerebro-pipeline-watch add »\./);
  assert.match(empty, /Aucune surveillance terminée depuis 48 h\./);
});

test('« Pipelines surveillés » d’un projet ne montre que les sessions de ce projet, et dit une erreur de lecture', () => {
  const list = {
    watches: [watch({ id: 'w1', sessionId: 's1' }), watch({ id: 'w2', sessionId: 's2', number: 99 })],
    finished: [],
  };
  const sessions = [session('s1', { projectId: 'p1' }), session('s2', { projectId: 'p2' })];
  const scoped = html(h(WatchedPipelines, { state: { list, error: null }, sessions, projectId: 'p1', now }));
  assert.match(scoped, /MR !12/);
  assert.doesNotMatch(scoped, /MR !99/);
  const loading = html(h(WatchedPipelines, { state: { list: null, error: null }, sessions, projectId: null, now }));
  assert.match(loading, /Lecture des surveillances…/);
  const failed = html(
    h(WatchedPipelines, { state: { list: null, error: 'Surveillances illisibles' }, sessions, projectId: null, now }),
  );
  assert.match(failed, /role="alert">Surveillances illisibles</);
  assert.doesNotMatch(failed, /Lecture des surveillances…/);
});

test('« Copies de travail » : le cycle en quatre marques, l’état, le diff, les conflits et l’action de la ligne', () => {
  const ready = view({
    id: 'a',
    session: { id: 's-a', title: 'Grille hebdomadaire', status: 'idle' },
    sessionTitle: 'Grille hebdomadaire',
  });
  const conflicting = view({
    id: 'b',
    session: { id: 's-b', title: 'Récurrence', status: 'idle' },
    sessionTitle: 'Récurrence',
    mergeInProgress: true,
    dirty: 2,
    conflicts: ['x.ts', 'y.ts'],
    remainingMarkers: ['y.ts'],
    changesSinceCreation: { count: 2, files: ['x.ts', 'y.ts'], inheritedCount: 0, needsReviewCount: 0 },
  });
  const markup = html(
    h(CopiesTable, { copies: [ready, conflicting], showProject: true, selectedId: null, locked: false, actions }),
  );
  assert.equal(count(markup, /<tr class="git-copy"/g), 2);
  for (const header of ['Tâche ou session', 'Projet', 'Branche', 'Cycle', 'État', 'Diff', 'Conflits']) {
    assert.match(markup, new RegExp(`<th scope="col"[^>]*>\\s*${header}\\s*</th>`), header);
  }
  assert.match(markup, /<a class="git-copy-title" href="#\/s\/s-a">Grille hebdomadaire<\/a>/);
  assert.match(markup, />Atelier</);
  assert.match(markup, /<code class="git-branch" title="cerebro\/grille">cerebro\/grille<\/code>/);
  // Four marks per row, each named for screen readers.
  assert.equal(count(markup, /class="git-mark /g), 8);
  assert.match(markup, /class="git-mark done"[^>]*title="Commit : fait"/);
  assert.match(markup, /class="git-mark todo"[^>]*title="Intégration : à faire"/);
  assert.match(markup, /Publication : en attente\. </);
  // The state pill, the diff counted in files and the conflicts in progress.
  assert.match(markup, /class="pill git-copy-state pending"[^>]*>Prêt à intégrer</);
  // Diff: the commits ahead for the first copy, the files then the commits for the second.
  assert.match(
    markup,
    /<td class="git-num" title="2 commits d’avance sur main"><span class="git-diff-part">2 commits<\/span><\/td>/,
  );
  assert.match(
    markup,
    /class="git-diff-part">2 fichiers<\/span><span class="git-diff-part"><span class="git-diff-sep"> · <\/span>2 commits</,
  );
  assert.match(markup, /class="git-conflicts [^"]*"[^>]*>aucun</);
  assert.match(markup, /class="git-conflicts conflict"[^>]*>2 fichiers</);
  // The action of the row follows the journey: integrate for the first copy, resolve for the one being updated.
  assert.match(button(markup, 'Intégrer'), /class="btn primary"/);
  assert.match(button(markup, 'Résoudre…'), /class="btn primary"/);
  assert.equal(count(markup, />Diff</g), 2 + 1, 'the button of each row, and the heading of the column');
});

test('« Copies de travail » : la colonne Projet n’existe que pour la portée « Tous », la ligne choisie se referme', () => {
  const copiesList = [view({ id: 'a' }), view({ id: 'b', session: null, sessionTitle: null })];
  const open = (showProject, selectedId) =>
    html(h(CopiesTable, { copies: copiesList, showProject, selectedId, locked: false, actions }));
  const all = open(true, null);
  const one = open(false, null);
  assert.match(all, /<th scope="col" class="git-optional">\s*Projet\s*<\/th>/);
  assert.doesNotMatch(one, />Projet</);
  assert.equal(count(all, /<col\b/g), count(one, /<col\b/g) + 1);
  const selected = open(false, 'b');
  assert.equal(count(selected, /aria-expanded="true"/g), 1);
  assert.equal(count(selected, /aria-expanded="false"/g), 1);
  assert.match(selected, /<tr class="git-copy selected">/);
  assert.match(selected, new RegExp(`aria-controls="${INSPECTOR_ID}"`));
  assert.match(button(selected, 'Fermer'), /title="Fermer l’inspecteur de la copie"/);
  // The copy of a task leads to the task: its first session is over while the next ones work there.
  const ofTask = html(
    h(CopiesTable, {
      copies: [view({ taskId: 't1', session: { id: 's1', title: 'Injection ·1', status: 'exited' } })],
      showProject: false,
      selectedId: null,
      locked: false,
      actions,
    }),
  );
  assert.match(ofTask, /<a class="git-copy-title" href="#\/p\/p1\/tasks\/t1">Injection<\/a>/);
  // A copy whose conversation is gone is not a link.
  assert.match(one, /<span class="git-copy-title">Conversation supprimée/);
});

test('« Copies de travail » : l’action de la ligne est grisée avec sa raison quand une autre action tient la copie', () => {
  const copy = view({ id: 'a' });
  const markup = html(h(CopiesTable, { copies: [copy], showProject: false, selectedId: null, locked: true, actions }));
  const integrate = button(markup, 'Intégrer');
  assert.match(integrate, /disabled=""/);
  const blocked = html(
    h(CopiesTable, {
      copies: [view({ id: 'a', mergeBlockers: ['Des conflits sont prévus avec la cible.'] })],
      showProject: false,
      selectedId: null,
      locked: false,
      actions,
    }),
  );
  assert.match(
    button(blocked, 'Intégrer'),
    /disabled=""[^>]*title="Des conflits sont prévus avec la cible\."|title="Des conflits sont prévus avec la cible\."[^>]*disabled=""/,
  );
});

function inspector(overrides = {}, props = {}) {
  return html(
    h(CopyInspector, {
      view: view(overrides),
      locked: false,
      result: undefined,
      resolver: undefined,
      actions,
      onClose() {},
      onEditor() {},
      ...props,
    }),
  );
}

test('l’inspecteur d’une copie prête : l’ordre de la maquette, puis les quatre étapes repliées', () => {
  const markup = inspector({
    session: { id: 's-a', title: 'Grille hebdomadaire', status: 'idle' },
    sessionTitle: 'Grille hebdomadaire',
    fingerprint: 'fp-9',
  });
  assert.match(
    markup,
    new RegExp(`<aside class="git-inspector" id="${INSPECTOR_ID}" aria-label="Copie : Grille hebdomadaire"`),
  );
  assert.match(markup, /<a href="#\/s\/s-a">Grille hebdomadaire<\/a>/);
  assert.match(markup, /Prêt à intégrer/);
  assert.match(markup, /<span class="git-inspector-project" title="Atelier">Atelier<\/span>/);
  assert.match(
    markup,
    /<span class="git-inspector-branches"><code>cerebro\/grille<\/code> → <code>main<\/code><\/span>/,
  );
  assert.match(markup, /Créée le [^<]+ · <span class="path">\/copies\/grille<\/span>/);
  assert.match(button(markup, 'Intégrer dans main'), /class="btn primary"/);
  assert.doesNotMatch(button(markup, 'Intégrer dans main'), /disabled=""/);
  assert.doesNotMatch(button(markup, 'Code review'), /disabled=""/);
  assert.match(button(markup, 'Mettre à jour avec main'), /disabled=""/);
  assert.match(button(markup, 'VS Code'), /Ouvrir le dossier de la copie dans VS Code/);
  // What the server already checks, as pills on one line, and no test, type or lint line.
  assert.match(markup, /<dt>Vérifications<\/dt><dd><ul class="git-checks" aria-label="Vérifications">/);
  assert.match(
    markup,
    /<span class="pill git-check ok" title="Fusion en cours : Aucune mise à jour en cours dans la copie\."><span class="git-check-mark" aria-hidden="true">✓<\/span><span class="sr-only">Vérifié : <\/span>Sans fusion<\/span>/,
  );
  assert.match(
    markup,
    /class="pill git-check info" title="Intégration : 2 commits à intégrer dans main\.">[^]*?2 à intégrer<\/span>/,
  );
  assert.doesNotMatch(markup, /lint|Types|tests? verts?/i);
  // The review of the conversation, the files and their diff come between the checks and the steps.
  assert.match(markup, /<dt>Review<\/dt><dd><span data-stub="review" data-session="s-a" data-key="fp-9"/);
  assert.match(markup, /data-stub="changes" data-copy="/);
  // The four steps, folded, the commit step with its details, and the publication that goes through the project Push.
  assert.match(markup, /<details class="git-journey"><summary>Parcours en quatre étapes<\/summary>/);
  assert.ok(markup.indexOf('data-stub="changes"') < markup.indexOf('git-journey'), 'the steps come after the files');
  assert.ok(markup.indexOf('git-inspector-actions') < markup.indexOf('<dt>Vérifications'), 'the actions come first');
  assert.doesNotMatch(markup, /<details class="git-journey" open/);
  assert.match(markup, /data-step="save" data-details="true"/);
  assert.match(markup, /data-step="update"/);
  assert.match(markup, /data-step="integrate"/);
  assert.match(markup, /Publier/);
  assert.match(markup, /« Push » du projet, dans Git › Dépôts \(main\)/);
  assert.match(markup, /<summary>Retirer cette copie<\/summary>/);
});

test('l’inspecteur dit ce qui bloque : fusion en cours, session au travail, conflits, copie illisible', () => {
  const merging = inspector({
    mergeInProgress: true,
    dirty: 2,
    conflicts: ['x.ts'],
    remainingMarkers: ['x.ts'],
    mergeBlockers: ['Une mise à jour est en cours dans la copie.'],
    files: ['x.ts', 'y.ts'],
  });
  // The merge in progress is not drawn as a verified line: the blockers of the server say it.
  assert.doesNotMatch(merging, /Fusion en cours/);
  assert.match(merging, /class="pill git-check error" title="Blocage : Une mise à jour est en cours dans la copie\.">/);
  assert.match(merging, /<p class="git-check-reason">Une mise à jour est en cours dans la copie\.<\/p>/);
  assert.match(button(merging, 'Intégrer dans main'), /disabled=""/);
  assert.match(merging, /data-blocked="true"/);
  const working = inspector({
    activeSessions: [{ id: 's9', title: 'Autre session', status: 'running' }],
    mergeBlockers: ['Une session travaille dans la copie : Autre session.'],
  });
  // The satisfied line is not drawn; the blocker of the server is, and the steps cannot take work.
  assert.doesNotMatch(working, /Sessions actives/);
  assert.match(working, /<p class="git-check-reason">Une session travaille dans la copie : Autre session\.<\/p>/);
  assert.match(working, /data-blocked="true"/);
  const broken = inspector({ error: 'Dossier introuvable' });
  // The block « État de la copie » says the error, with « Réessayer » ; it is not said twice.
  assert.match(broken, /data-stub="hold"/);
  assert.doesNotMatch(broken, /role="alert"/);
  assert.match(
    broken,
    /class="pill git-check error" title="État de la copie : Dossier introuvable">[^]*?État illisible<\/span>/,
  );
  assert.doesNotMatch(broken, /git-check-reason/, 'the error is said once, in the alert');
  const orphan = inspector({ session: null, sessionTitle: null });
  assert.match(button(orphan, 'Code review'), /disabled=""/);
  assert.match(orphan, /La conversation de cette copie n’existe plus/);
});

test('l’inspecteur : « Mettre à jour avec la cible » s’ouvre quand la cible a avancé, le retrait dit ce qui bloque', () => {
  const behind = inspector({ behind: 2, ahead: 1 });
  assert.doesNotMatch(button(behind, 'Mettre à jour avec main'), /disabled=""/);
  const removal = inspector({ removeBlockers: ['Des fichiers ne sont pas commités.'] });
  assert.match(removal, /<li>Des fichiers ne sont pas commités\.<\/li>/);
});

const change = (path, overrides = {}) => ({
  path,
  status: 'modified',
  added: 1,
  removed: 0,
  uncommitted: false,
  ...overrides,
});
const ready = (value) => ({ status: 'ready', value });

test('« Fichiers » : une ligne par fichier avec ses lignes, le choix, ce qui n’est pas commité et ce qui est recopié du projet', () => {
  const changes = {
    target: 'main',
    files: [
      change('server/scheduler/recurrence.ts', { status: 'added', added: 412, removed: 0 }),
      change('shared/types.ts', { added: 38, removed: 6, uncommitted: true }),
      change('docs/schema.png', { added: null, removed: null }),
    ],
    count: 3,
    added: 450,
    removed: 6,
  };
  const markup = html(
    h(ChangedFiles, {
      state: ready(changes),
      selected: 'shared/types.ts',
      origins: new Map([['docs/schema.png', 'départ']]),
      onSelect() {},
    }),
  );
  assert.match(markup, /<h3>Fichiers <span class="git-section-total">3 · \+450 −6<\/span><\/h3>/);
  assert.equal(count(markup, /<button type="button" class="git-file/g), 3);
  assert.match(
    markup,
    /<button type="button" class="git-file" aria-pressed="false" title="server\/scheduler\/recurrence\.ts : ajouté"><code class="git-file-path">server\/scheduler\/recurrence\.ts<\/code><span class="git-file-count"><span class="plus">\+412<\/span> <span class="minus">−0<\/span><\/span>/,
  );
  // The file whose diff is below is marked, and a change that is not committed says so.
  assert.match(
    markup,
    /class="git-file on" aria-pressed="true" title="shared\/types\.ts : modifié, pas encore commité"/,
  );
  assert.match(
    markup,
    /<span class="git-file-flag" title="Changement non commité"><span aria-hidden="true">●<\/span><span class="sr-only">non commité<\/span>/,
  );
  assert.equal(count(markup, /git-file-flag/g), 1);
  // A binary file has no count, and a file that came with the copy says where its content comes from.
  assert.match(markup, /<span class="plus">—<\/span> <span class="minus">—<\/span>/);
  assert.match(
    markup,
    /<span class="pill" title="Changements recopiés du projet à la création de la copie">recopié du projet<\/span>/,
  );
  assert.match(
    html(
      h(ChangedFiles, {
        state: ready({ ...changes, files: [changes.files[0]], count: 40 }),
        selected: null,
        origins: new Map(),
        onSelect() {},
      }),
    ),
    /3 · |40 \(1 listés\) · \+450 −6/,
  );
});

test('« Fichiers » dit qu’il lit, ce qu’il n’a pas pu lire, et qu’aucun fichier ne diffère', () => {
  const none = (state) => html(h(ChangedFiles, { state, selected: null, origins: new Map(), onSelect() {} }));
  assert.match(none({ status: 'loading' }), /<p class="meta">Lecture des fichiers…<\/p>/);
  assert.match(
    none({ status: 'error', message: 'Not Found' }),
    /role="alert">Les fichiers de la copie ne sont pas lus : Not Found</,
  );
  assert.doesNotMatch(none({ status: 'error', message: 'x' }), /git-file/);
  assert.match(
    none(ready({ target: 'main', files: [], count: 0, added: 0, removed: 0 })),
    /Aucun fichier ne diffère de main\./,
  );
});

test('le diff d’un fichier : lignes numérotées, ajouts et suppressions marqués, binaire, mode, coupure', () => {
  const diff = (state) => html(h(DiffView, { path: 'src/a.ts', state }));
  const patch = '@@ -3,3 +3,3 @@\n keep\n-old\n+new\n+more\n\\ No newline at end of file\n';
  const markup = diff(ready({ path: 'src/a.ts', binary: false, truncated: false, patch }));
  assert.match(markup, /<h3 title="src\/a\.ts"><code class="git-diff-path">src\/a\.ts<\/code><\/h3>/);
  assert.match(
    markup,
    /<div class="dl hunk" role="row"><span role="cell"><\/span><span role="cell">@@ -3,3 \+3,3 @@<\/span>/,
  );
  assert.match(markup, /<div class="dl ctx" role="row"><span role="cell">3<\/span><span role="cell">keep<\/span>/);
  assert.match(
    markup,
    /<div class="dl del" role="row"><span role="cell">4<\/span><span role="cell"><span class="sr-only">supprimée : <\/span>old<\/span>/,
  );
  assert.match(
    markup,
    /<div class="dl add" role="row"><span role="cell">4<\/span><span role="cell"><span class="sr-only">ajoutée : <\/span>new<\/span>/,
  );
  assert.match(markup, /<div class="dl add" role="row"><span role="cell">5<\/span>/);
  assert.match(
    markup,
    /<div class="dl note" role="row"><span role="cell"><\/span><span role="cell">Pas de retour à la ligne final<\/span>/,
  );
  assert.doesNotMatch(markup, /Le diff est coupé/);
  assert.match(
    diff(ready({ path: 'src/a.ts', binary: true, truncated: false, patch: '' })),
    /Fichier binaire : pas d’aperçu/,
  );
  assert.match(
    diff(ready({ path: 'src/a.ts', binary: false, truncated: false, patch: '' })),
    /seul le mode du fichier change/,
  );
  assert.match(
    diff(ready({ path: 'src/a.ts', binary: false, truncated: true, patch })),
    /Le diff est coupé : le fichier change sur plus de 512 Ko\./,
  );
  assert.match(diff({ status: 'loading' }), /Lecture du diff…/);
  assert.match(
    diff({ status: 'error', message: 'Ce fichier n’a pas de différence avec la cible.' }),
    /role="alert">Le diff n’est pas lu : Ce fichier n’a pas de différence/,
  );
  // A long diff stops at the limit and says how many lines it leaves out.
  const long = `@@ -0,0 +1,${copyChanges.DIFF_LINES_SHOWN + 5} @@\n${Array.from({ length: copyChanges.DIFF_LINES_SHOWN + 5 }, (_, i) => `+l${i}`).join('\n')}\n`;
  const cut = diff(ready({ path: 'src/a.ts', binary: false, truncated: false, patch: long }));
  assert.equal(count(cut, /class="dl add"/g), copyChanges.DIFF_LINES_SHOWN - 1);
  assert.match(cut, /… et 6 lignes de plus, non affichées\./);
});

test('le panneau lit les changements de la copie et montre le diff du fichier choisi, le premier au départ', () => {
  const files = [change('a.ts'), change('b.ts')];
  loaded = ready({ target: 'main', files, count: 2, added: 2, removed: 0 });
  loadedDiff = ready({ path: 'a.ts', binary: false, truncated: false, patch: '@@ -0,0 +1 @@\n+x\n' });
  const markup = html(h(CopyChangesPanel, { view: view({ id: 'c1', fingerprint: 'fp-9' }) }));
  assert.match(markup, /class="git-file on" aria-pressed="true" title="a\.ts : modifié"/);
  assert.match(markup, /class="git-file" aria-pressed="false" title="b\.ts : modifié"/);
  assert.match(markup, /aria-label="Diff de a\.ts"/);
  assert.match(markup, /<div class="dl add" role="row"><span role="cell">1<\/span>/);
  // Both reads are made again when the copy changes, and the diff is read once there is a file to read.
  assert.deepEqual(requested.at(-2), ['/api/worktrees/c1/changes', 'fp-9']);
  assert.deepEqual(requested.at(-1), ['/api/worktrees/c1/diff?path=a.ts', 'fp-9']);
  loaded = { status: 'loading' };
  loadedDiff = { status: 'loading' };
  requested.length = 0;
  assert.doesNotMatch(
    html(h(CopyChangesPanel, { view: view({ id: 'c1', fingerprint: 'fp-9' }) })),
    /Diff de/,
    'no diff before the list',
  );
  assert.deepEqual(requested, [
    ['/api/worktrees/c1/changes', 'fp-9'],
    [null, 'fp-9'],
  ]);
  loaded = ready({ target: 'main', files: [change('dir/é.ts')], count: 1, added: 1, removed: 0 });
  requested.length = 0;
  html(h(CopyChangesPanel, { view: view({ id: 'c1', fingerprint: 'fp-9' }) }));
  assert.equal(requested.at(-1)[0], '/api/worktrees/c1/diff?path=dir%2F%C3%A9.ts', 'the name is encoded once');
  loaded = { status: 'loading' };
  loadedDiff = { status: 'loading' };
});

test('le fichier montré : le choix fait dans cette copie tant qu’il est listé, sinon le premier', () => {
  const files = [change('a.ts'), change('b.ts')];
  assert.equal(copyChanges.selectedFile(files, null, 'c1'), 'a.ts');
  assert.equal(copyChanges.selectedFile(files, { copy: 'c1', path: 'b.ts' }, 'c1'), 'b.ts');
  assert.equal(copyChanges.selectedFile(files, { copy: 'c1', path: 'gone.ts' }, 'c1'), 'a.ts', 'no longer listed');
  assert.equal(copyChanges.selectedFile(files, { copy: 'c2', path: 'b.ts' }, 'c1'), 'a.ts', 'chosen in another copy');
  assert.equal(copyChanges.selectedFile([], { copy: 'c1', path: 'b.ts' }, 'c1'), null);
});

test('un résultat gardé pour un chemin ne répond pas à un autre', () => {
  const kept = { path: '/a', result: ready(1) };
  assert.deepEqual(copyChanges.resultFor(kept, '/a'), ready(1));
  assert.deepEqual(copyChanges.resultFor(kept, '/b'), { status: 'loading' });
  assert.deepEqual(copyChanges.resultFor(null, '/a'), { status: 'loading' });
});

test('« Review » : le dernier rapport de la conversation, lié à ses findings, ou ce qui manque', () => {
  const report = (id, createdAt, findings, imported = {}) => ({
    id,
    sessionId: 's-a',
    createdAt,
    epicId: null,
    imported,
    title: 'Relecture',
    findings: findings.map((findingId) => ({
      id: findingId,
      title: findingId,
      severity: 'low',
      file: 'x',
      line: 1,
      problem: '',
      scenario: '',
      expectedFix: '',
      dependsOn: [],
      taskDependencies: [],
    })),
  });
  const review = (props) => html(h(CopyReview, { refreshKey: null, ...props }));
  assert.match(review({ sessionId: null }), /La conversation de cette copie n’existe plus\./);
  loaded = { status: 'loading' };
  assert.match(review({ sessionId: 's-a' }), />Lecture…</);
  loaded = { status: 'error', message: 'Not Found' };
  assert.match(review({ sessionId: 's-a' }), /role="alert">Les reviews ne sont pas lues : Not Found</);
  loaded = ready([]);
  assert.match(review({ sessionId: 's-a' }), /Aucune review de cette conversation\./);
  loaded = ready([
    report('old', Date.now() - 3 * 3600_000, ['f1']),
    report('new', Date.now() - 25 * 60_000, ['f2', 'f3', 'f4'], { f2: 't1' }),
  ]);
  assert.match(
    review({ sessionId: 's-a' }),
    /<a href="#\/s\/s-a\/findings">3 findings, 2 à traiter · il y a 25 min<\/a>/,
  );
  loaded = ready([report('clean', Date.now() - 60_000, [])]);
  assert.match(review({ sessionId: 's-a' }), /aucun finding · il y a 1 min/);
  loaded = { status: 'loading' };
});

test('les lignes d’un diff : numéros de la copie pour les ajouts, de la cible pour les suppressions', () => {
  assert.deepEqual(copyChanges.diffLines('@@ -10,2 +20,3 @@ fn\n a\n-b\n+c\n+d\n'), [
    { kind: 'hunk', number: null, text: '@@ -10,2 +20,3 @@ fn' },
    { kind: 'ctx', number: 20, text: 'a' },
    { kind: 'del', number: 11, text: 'b' },
    { kind: 'add', number: 21, text: 'c' },
    { kind: 'add', number: 22, text: 'd' },
  ]);
  // A second hunk restarts the numbers; an empty context line keeps its place.
  assert.deepEqual(
    copyChanges.diffLines('@@ -1 +1 @@\n-x\n+y\n@@ -9,2 +9,2 @@\n \n z\n').map((line) => [line.kind, line.number]),
    [
      ['hunk', null],
      ['del', 1],
      ['add', 1],
      ['hunk', null],
      ['ctx', 9],
      ['ctx', 10],
    ],
  );
  assert.deepEqual(copyChanges.diffLines(''), []);
  assert.equal(copyChanges.signed(12, '+'), '+12');
  assert.equal(copyChanges.signed(null, '−'), '—');
  assert.equal(copyChanges.signed(0, '−'), '−0');
});

test('« Tout tirer » ouvre une section par dépôt, chacune avec le compte rendu de son pull', () => {
  const markup = html(
    h(PullAllDialog, {
      projects: [project('p1', 'Fournil'), project('p2', 'Potager')],
      onSettled() {},
      onClose() {},
    }),
  );
  assert.match(markup, /<section aria-label="Tout tirer">/);
  assert.match(
    markup,
    /<section class="git-pull-line" aria-label="Pull de Fournil"><h3>Fournil<\/h3><p data-report="p1">/,
  );
  assert.match(
    markup,
    /<section class="git-pull-line" aria-label="Pull de Potager"><h3>Potager<\/h3><p data-report="p2">/,
  );
  assert.match(button(markup, 'Fermer'), /class="btn"/);
});

test('l’espace Git assemble les dépôts, les copies et les pipelines de sa portée', () => {
  gitSpaceCalls.scope.length = 0;
  const all = html(h(GitSpace, {}));
  assert.match(all, /<h1 class="sr-only">Git<\/h1>/);
  // [SPEC-UI-8] The three sections stand in one column; the inspector of a copy has a column of its own beside them in a
  // wide window, which a render with no window to measure does not draw.
  assert.match(all, /<div class="git-split"><div class="git-main">.*<\/div><\/div><\/div>$/s);
  assert.doesNotMatch(all, /git-side/);
  assert.deepEqual(gitSpaceCalls.scope.at(-1), ['p1', 'p2'], 'the scope « Tous » reads every project');
  assert.match(all, /data-names="Fournil,Potager"/);
  assert.match(all, /data-stub="copies" data-project="" data-mode=""/);
  assert.match(all, /data-stub="pipelines" data-project="null"/);
  assert.deepEqual(
    [...all.matchAll(/data-zone="([^"]+)"/g)].map((entry) => entry[1]),
    ['Dépôts', 'Copies de travail', 'Pipelines surveillés'],
    'each part fails alone',
  );
  const one = html(h(GitSpace, { project: project('p2', 'Potager', { workspaceMode: 'shared' }) }));
  assert.deepEqual(gitSpaceCalls.scope.at(-1), ['p2']);
  assert.match(one, /data-names="Potager"/);
  assert.match(one, /data-stub="copies" data-project="p2" data-mode="shared"/);
  assert.match(one, /data-stub="pipelines" data-project="p2"/);
});

test('[SPEC-UI-8] the inspector column is drawn only while a copy is selected, and the narrow window keeps it under the table', () => {
  assert.match(gitSpaceCss, /\.git-split:has\(\.git-side > \*\) \{\s*grid-template-columns: minmax\(0, 1fr\) 400px;/);
  assert.match(gitSpaceCss, /\.git-side:empty \{\s*display: none;/);
  assert.match(gitSpaceCss, /\.git-main \{[^}]*container: gitmain \/ inline-size;/s);
  assert.match(
    gitSpaceCss,
    /@container gitmain \(max-width: 1000px\) \{[^@]*?\.git-table col\.git-optional \{\s*width: 0;\s*\}\s*\.git-main \.git-table tr > \.git-optional \{\s*padding: 0;\s*visibility: hidden;/,
  );
  // « Quand » of a repository is one of the columns that leave the table in a narrow column; the others take its width.
  assert.match(gitSpaceCss, /\.git-main \.git-repositories \{\s*min-width: 0;/);
  assert.match(gitSpaceCss, /\.git-main \.git-pipelines \{\s*min-width: 0;/);
  assert.match(
    gitSpaceCss,
    /\.git-copies-body\.has-inspector \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\);/,
  );
});
