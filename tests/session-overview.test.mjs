import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as format from '../web/src/format.ts';
import * as model from '../web/src/session-view/overview-model.ts';

// [SPEC-UI-5] The sections under the sub-tasks of the Suivi tab: backlog entrusted to the session, table « Contexte »,
// files, topics. The model is tested as it is; the component is rendered in memory with the Vite transformer.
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
const getUsage = async () => [];
const pollings = [];
let peer = null;
const { SessionOverview } = await (
  await compile('session-view/SessionOverview')
)({
  react,
  'react/jsx-runtime': jsx,
  '../api.ts': { getUsage },
  '../backlog/tasks.ts': { taskLabel: (task, max) => task.text.slice(0, max) },
  '../format.ts': format,
  '../polling.tsx': { usePolling: (fetcher, ms) => void pollings.push({ fetcher, ms }) },
  '../route.ts': { href: (hash) => hash, topicHash: (project, topic) => `#/p/${project}/topics/${topic}` },
  '../SessionPeerName.tsx': { usePeerName: () => peer },
  '../topics/topic-list-model.ts': { lastContribution: () => 'dernière contribution hier' },
  './overview-model.ts': model,
});

const workspace = (overrides = {}) => ({
  sessionId: 's1',
  mode: 'shared',
  path: '/work/fournil',
  root: '/work/fournil',
  source: '/work/fournil',
  base: null,
  branch: null,
  initialDirty: [],
  baseline: {},
  reason: '',
  createdAt: 0,
  ...overrides,
});
const session = (overrides = {}) => ({
  id: 's1',
  projectId: 'p1',
  agent: 'claude',
  claudeAccount: null,
  extensionIds: [],
  status: 'running',
  ...overrides,
});
const usage = (overrides = {}) => ({
  agent: 'claude',
  windows: [{ label: '5 h', percent: 2.4, minutes: 300, resetsAt: null }],
  auth: null,
  updatedAt: null,
  error: null,
  ...overrides,
});

test('branchName reads a ref or a name, and nothing for a detached folder', () => {
  assert.equal(model.branchName('refs/heads/feat/stockage'), 'feat/stockage');
  assert.equal(model.branchName('master'), 'master');
  assert.equal(model.branchName(null), null);
  assert.equal(model.branchName(undefined), null);
  assert.equal(model.branchName(''), null);
});

test('branchText counts the modified files, in the singular up to one', () => {
  assert.equal(model.branchText('master', null), 'master');
  assert.equal(model.branchText('master', 0), 'master · 0 modifié');
  assert.equal(model.branchText('master', 1), 'master · 1 modifié');
  assert.equal(model.branchText('master', 3), 'master · 3 modifiés');
});

test('shortPath keeps the last folders of a long path and the whole of a short one', () => {
  assert.equal(model.shortPath('~/Code/Cerebro'), '~/Code/Cerebro');
  assert.equal(model.shortPath('/private/tmp/claude/scratchpad/al-data/repos/fournil'), '…/al-data/repos/fournil');
  assert.equal(model.shortPath('/home/dev/projects/client-portal/backend'), '…/client-portal/backend');
  // The shortened form, « …/ » included, may take exactly the room.
  assert.equal(model.shortPath('/aa/xxxxxxxxxx/yyyyyyyy/zzzzzzzz'), '…/xxxxxxxxxx/yyyyyyyy/zzzzzzzz');
  // A path of exactly the room is whole; one more character shortens it.
  assert.equal(model.shortPath('/home/dev/projects/client/api1'), '/home/dev/projects/client/api1');
  assert.equal(model.shortPath('/home/dev/projects/client/api12'), '…/dev/projects/client/api12');
  // One folder name longer than the room: it is kept whole, the row cuts it.
  assert.equal(
    model.shortPath('/x/une-tres-longue-racine-de-projet-nommee'),
    '…/une-tres-longue-racine-de-projet-nommee',
  );
});

test('usageOf finds the account of the session, or the first one of its agent when it follows the default', () => {
  const main = usage({ account: { id: null, label: 'principal' } });
  const second = usage({
    account: { id: 'labo', label: 'labo' },
    windows: [{ label: 'Semaine', percent: 80, minutes: null, resetsAt: null }],
  });
  const codex = usage({ agent: 'codex' });
  const all = [codex, main, second];
  assert.equal(model.usageOf(all, { agent: 'claude', claudeAccount: null }), main);
  assert.equal(model.usageOf(all, { agent: 'claude', claudeAccount: 'labo' }), second);
  assert.equal(
    model.usageOf(all, { agent: 'claude', claudeAccount: 'absent' }),
    null,
    'an account that reports nothing',
  );
  assert.equal(model.usageOf(all, { agent: 'codex', claudeAccount: null }), codex);
  assert.equal(model.usageOf([], { agent: 'claude', claudeAccount: null }), null);
});

test('quotaText gives the first window, then the reason, then nothing', () => {
  assert.equal(model.quotaText(usage()), '2 % de la fenêtre de 5 h');
  assert.equal(
    model.quotaText(usage({ windows: [], error: 'Identifiants introuvables' })),
    'indisponible : Identifiants introuvables',
  );
  assert.equal(model.quotaText(usage({ windows: [] })), null);
  assert.equal(model.quotaText(null), null);
});

test('folderState takes the branch where each kind of folder records it', () => {
  const changes = [
    { path: 'a', certainty: 'workspace', reason: '' },
    { path: 'b', certainty: 'uncertain', reason: '' },
  ];
  assert.deepEqual(model.folderState(undefined, [], null), { branch: null, modified: null });
  // A copy of its own: its branch and the changes the provenance counts.
  assert.deepEqual(model.folderState(workspace({ mode: 'isolated', branch: 'refs/heads/feat/x' }), changes, null), {
    branch: 'feat/x',
    modified: 2,
  });
  // The project's own folder: the Git state says both, and nothing before it is read.
  assert.deepEqual(model.folderState(workspace(), [], { branch: 'master', dirty: 3 }), {
    branch: 'master',
    modified: 3,
  });
  assert.deepEqual(model.folderState(workspace(), [], null), { branch: null, modified: null });
  assert.deepEqual(model.folderState(workspace({ mode: 'unknown' }), [], { branch: 'master', dirty: 3 }), {
    branch: null,
    modified: null,
  });
});

test('contextRows lists what applies to the agent, in the order of the mockup', () => {
  const input = {
    session: session({ extensionIds: ['chrome', 'docs'] }),
    workspace: workspace({ path: '/private/tmp/claude/scratchpad/al-data/repos/fournil' }),
    branch: 'master',
    modified: 3,
    peerName: 'cerebro-aa71',
    quota: '2 % de la fenêtre de 5 h',
  };
  assert.deepEqual(model.contextRows(input), [
    {
      name: 'Dossier',
      value: '…/al-data/repos/fournil',
      title: '/private/tmp/claude/scratchpad/al-data/repos/fournil',
    },
    { name: 'Branche', value: 'master · 3 modifiés' },
    { name: 'Compte', value: 'principal (auto)' },
    { name: 'Extensions', value: 'chrome, docs' },
    { name: 'Nom', value: 'cerebro-aa71' },
    { name: 'Quota', value: '2 % de la fenêtre de 5 h' },
  ]);
  // Not a Claude session: no account, no peer name. An exited one has no process to name either.
  const names = (over) => model.contextRows({ ...input, ...over }).map((row) => row.name);
  assert.deepEqual(names({ session: session({ agent: 'codex' }) }), ['Dossier', 'Branche', 'Extensions', 'Quota']);
  assert.ok(!names({ session: session({ status: 'exited' }) }).includes('Nom'));
  // Facts that are not known leave their row out; a name not yet carried by a process reads « — ».
  assert.deepEqual(names({ workspace: undefined, branch: null, quota: null }), ['Compte', 'Extensions', 'Nom']);
  assert.equal(model.contextRows({ ...input, peerName: null }).find((row) => row.name === 'Nom').value, '—');
  assert.equal(
    model.contextRows({ ...input, session: session() }).find((row) => row.name === 'Extensions').value,
    'aucune',
  );
  assert.equal(model.contextRows({ ...input, session: session({ claudeAccount: 'labo' }) })[2].value, 'labo');
});

test('touchedFiles lists the changes of a copy, or the modified files of the shared folder and says whose they are', () => {
  const changes = [
    { path: 'src/a.js', certainty: 'workspace', reason: '' },
    { path: 'src/b.js', certainty: 'uncertain', reason: '' },
  ];
  assert.deepEqual(model.touchedFiles(workspace({ mode: 'isolated' }), changes, null), {
    title: 'Fichiers touchés',
    paths: [
      { path: 'src/a.js', note: null },
      { path: 'src/b.js', note: 'auteur incertain' },
    ],
    truncated: false,
  });
  const dirtyFiles = { paths: ['README.md', 'src/livraison.js'], truncated: true };
  assert.deepEqual(model.touchedFiles(workspace(), [], { dirtyFiles }), {
    title: 'Fichiers modifiés du dossier',
    paths: [
      { path: 'README.md', note: null },
      { path: 'src/livraison.js', note: null },
    ],
    truncated: true,
  });
  assert.equal(
    model.touchedFiles(workspace(), [], { dirtyFiles: undefined }),
    null,
    'a machine that does not list them',
  );
  assert.equal(model.touchedFiles(workspace(), [], null), null, 'the Git state is not read yet');
  assert.equal(model.touchedFiles(workspace({ mode: 'unknown' }), changes, { dirtyFiles }), null);
  assert.equal(model.touchedFiles(undefined, changes, { dirtyFiles }), null);
});

const props = (overrides = {}) => ({
  session: session(),
  provenance: { data: { workspace: workspace(), changes: [] }, error: null, refresh: async () => {} },
  folderGit: {
    git: {
      repository: true,
      branch: 'master',
      dirty: 2,
      dirtyFiles: { paths: ['README.md', 'src/panier.js'], truncated: false },
    },
    error: null,
  },
  backlogTasks: [],
  subscribed: [],
  now: 0,
  onOpenTab() {},
  ...overrides,
});
const render = (overrides) => renderToStaticMarkup(h(SessionOverview, props(overrides)));

test('[SPEC-UI-5] the sections come in the order of the mockup: backlog, context, files, topics', () => {
  pollings.length = 0;
  const html = render({
    backlogTasks: [{ id: 't1', text: 'Page de paiement\nDétail', status: 'started' }],
    subscribed: [
      { id: 'topic1', title: 'Agenda', status: 'active', synthesisVersion: 2 },
      { id: 'topic2', title: 'Vieux sujet', status: 'archived', synthesisVersion: 0 },
    ],
  });
  const heads = [
    ...html.matchAll(/<h3 class="sv-sec-head">([^<]*)(?:<span class="sv-sec-count">([^<]*)<\/span>)?/g),
  ].map((match) => [match[1], match[2]]);
  assert.deepEqual(heads, [
    ['Backlog rattaché', '1 tâche'],
    ['Contexte', undefined],
    ['Fichiers modifiés du dossier', '2'],
    ['Topic suivi', '2'],
  ]);
  assert.match(
    html,
    /<span class="sv-row-title">Page de paiement\nDétail<\/span><span class="pill task-status started">En cours<\/span>/,
  );
  assert.match(html, /<dt>Branche<\/dt><dd title="master · 2 modifiés">master · 2 modifiés<\/dd>/);
  assert.match(html, /<dt>Nom<\/dt><dd title="—">—<\/dd>/);
  assert.match(html, /<span class="sv-file-path" title="README.md">README.md<\/span>/);
  assert.match(html, /<a href="#\/p\/p1\/topics\/topic1">Agenda<\/a><span class="pill">abonnée<\/span>/);
  assert.match(html, /synthèse n° 2 · dernière contribution hier/);
  assert.match(
    html,
    /Vieux sujet<\/a><span class="pill">archivé<\/span>[\s\S]*pas encore de synthèse · dernière contribution hier/,
  );
  // The usage is read again every 30 seconds, from the same call as the status bar.
  assert.deepEqual(
    pollings.map(({ fetcher, ms }) => [fetcher === getUsage, ms]),
    [[true, 30_000]],
  );
});

test('[SPEC-UI-5] a section that has nothing to say is not drawn, and a read that failed says so', () => {
  const bare = render({ folderGit: null, provenance: { data: null, error: null, refresh: async () => {} } });
  assert.doesNotMatch(bare, /Backlog rattaché|Topic suivi|Fichiers/);
  assert.match(bare, /<h3 class="sv-sec-head">Contexte<\/h3>/);
  const failing = render({
    provenance: { data: null, error: 'Provenance illisible', refresh: async () => {} },
    folderGit: { git: null, error: 'Dépôt illisible' },
  });
  assert.match(failing, /<p class="form-error" role="alert">Dossier : Provenance illisible<\/p>/);
  assert.match(failing, /<p class="form-error" role="alert">Branche : Dépôt illisible<\/p>/);
  // A folder with no modified file says it, under its title.
  const clean = render({
    folderGit: {
      git: { repository: true, branch: 'master', dirty: 0, dirtyFiles: { paths: [], truncated: false } },
      error: null,
    },
  });
  assert.match(
    clean,
    /Fichiers modifiés du dossier<span class="sv-sec-count">0<\/span><\/h3><p class="empty-hint">Aucun fichier modifié\./,
  );
});

test('the peer name shows once a process carries the session', () => {
  peer = 'cerebro-aa71';
  try {
    assert.match(render(), /<dt>Nom<\/dt><dd title="cerebro-aa71">cerebro-aa71<\/dd>/);
  } finally {
    peer = null;
  }
});
