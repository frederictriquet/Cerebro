import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';

// [SPEC-PW] glab et gh simulés : scripts en tête du PATH qui répondent selon un fichier de fixtures
// (« outil arg1 arg2… » → JSON rendu, ou {__exit, stdout, stderr}) ; une commande absente répond 404.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-pipeline-watch-'));
const bin = join(root, 'bin');
const fixtureFile = join(root, 'fixture.json');
const callLog = join(root, 'calls.log');
mkdirSync(bin);
mkdirSync(join(root, 'data'));
const fake = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const { basename } = require('node:path');
const tool = basename(process.argv[1]);
const key = [tool, ...process.argv.slice(2)].join(' ');
appendFileSync(process.env.FAKE_CI_LOG, key + '\\n');
const entry = JSON.parse(readFileSync(process.env.FAKE_CI_FIXTURE, 'utf8'))[key];
if (entry === undefined) {
  process.stdout.write('{"message":"404 Not found"}');
  process.stderr.write(tool + ': 404 Not found (HTTP 404)\\n');
  process.exit(1);
}
if (entry !== null && typeof entry === 'object' && '__exit' in entry) {
  process.stdout.write(entry.stdout ?? '');
  process.stderr.write(entry.stderr ?? '');
  process.exit(entry.__exit);
}
process.stdout.write(JSON.stringify(entry));
`;
for (const tool of ['glab', 'gh']) {
  writeFileSync(join(bin, tool), fake);
  chmodSync(join(bin, tool), 0o755);
}
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
process.env.FAKE_CI_FIXTURE = fixtureFile;
process.env.FAKE_CI_LOG = callLog;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CEREBRO_BIND_TOKEN = 'browser-token';
for (const name of [
  'CEREBRO_SLACK_TOKEN',
  'CEREBRO_SLACK_USER',
  'CEREBRO_SLACK_USER_TOKEN',
  'CEREBRO_SESSION_ID',
  'CEREBRO_TOKEN',
  'CEREBRO_URL',
])
  delete process.env[name];
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { PipelineWatcher, execTool, outcomeOf, FINISHED_WATCH_TTL_MS, PIPELINE_FAILURE_THRESHOLD } =
  await import('../server/pipeline-watches.ts');
const { parsePipelineUrl } = await import('../server/pipeline-url.ts');
const { parsePipelineWatchList } = await import('../shared/machine.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});

const GITLAB_AUTH = {
  'glab auth status': {
    __exit: 0,
    stderr:
      'git.test\n  ✓ Logged in to git.test as fred (keyring)\n  ✓ API calls for git.test are made over https protocol.\n',
  },
  // Liens web sur git-ci.test, glab connecté à git.test : le projet privé répond 404 sur l'hôte web.
  'glab api --hostname git.test projects/grp%2Fapp': { id: 1, web_url: 'https://git-ci.test/grp/app' },
};
let fixture = {};
const setFixture = (entries) => {
  fixture = { ...GITLAB_AUTH, ...entries };
  writeFileSync(fixtureFile, JSON.stringify(fixture));
};
const patchFixture = (entries) => setFixture({ ...fixture, ...entries });
const calls = () => readFileSync(callLog, 'utf8').trim().split('\n');

let db;
const sessionIds = {};
// SessionManager réduit à ce qu'utilise la remise : saisie, brouillon, dialogue.
const typed = [];
const drafts = new Set();
// false: the session refuses the input (its process is gone), so the message falls back to the Slack modes.
let writeAccepted = true;
const sessions = {
  writeInput: (sessionId, data) => {
    if (!writeAccepted) return false;
    if (data !== '\r') typed.push({ sessionId, data });
    return true;
  },
  hasDraft: (sessionId) => drafts.has(sessionId),
  setPendingQuestions: () => {},
};
const posts = [];
let modes = { live: ['inject'], ended: [] };
// A Slack post can be held until `postGate` settles, or made to fail with `postError`.
let postGate = null;
let postError = null;
const delivery = {
  modes: () => modes,
  post: async (sessionId, mode, text) => {
    if (postGate !== null) await postGate;
    if (postError !== null) throw postError;
    posts.push({ sessionId, mode, text });
  },
};
const watcher = (options = {}) =>
  new PipelineWatcher(db, sessions, delivery, { intervalMs: 0, file: join(root, 'watches.json'), ...options });

function createSession(status) {
  const project = db.listProjects()[0] ?? db.createProject('Demo', root);
  return db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: status,
      status,
      agentSessionId: 'fake',
    },
    'token',
  );
}

before(() => {
  db = new CerebroDatabase();
  sessionIds.live = createSession('idle').id;
});

beforeEach(() => {
  typed.length = 0;
  posts.length = 0;
  drafts.clear();
  writeAccepted = true;
  postGate = null;
  postError = null;
  modes = { live: ['inject'], ended: [] };
  rmSync(join(root, 'watches.json'), { force: true });
  setFixture({});
});

after(() => {
  db.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const pipeline = (id, status, extra = {}) => ({
  id,
  status,
  web_url: `https://git-ci.test/grp/app/-/pipelines/${id}`,
  created_at: '2026-12-18T10:00:00Z',
  ...extra,
});
const glab = (path) => `glab api --hostname git.test projects/grp%2Fapp/${path}`;
const gh = (path) => `gh api --hostname github.com repos/o/r/${path}`;

test('les quatre formes d’URL sont reconnues, les autres refusées', () => {
  assert.deepEqual(parsePipelineUrl('https://git-ci.test/grp/sub/app/-/pipelines/7/failures'), {
    provider: 'gitlab',
    webHost: 'git-ci.test',
    project: 'grp/sub/app',
    kind: 'pipeline',
    number: 7,
  });
  assert.equal(parsePipelineUrl('https://git-ci.test/grp/app/-/merge_requests/3/diffs?view=x').kind, 'merge_request');
  assert.equal(parsePipelineUrl('https://github.com/o/r/actions/runs/55/job/9').number, 55);
  assert.equal(parsePipelineUrl('https://github.com/o/r/pull/9/checks').kind, 'pull_request');
  for (const url of [
    'https://github.com/o/r',
    'https://git-ci.test/grp/app/-/pipelines/abc',
    'pipeline 7',
    'ftp://h/a/-/pipelines/1',
  ])
    assert.equal(parsePipelineUrl(url), null, url);
});

test('un pipeline GitLab suivi jusqu’à son échec : état, durée, jobs en échec et liens remis à la session', async () => {
  setFixture({ [glab('pipelines/7')]: pipeline(7, 'running') });
  let changes = 0;
  const pipelines = watcher({ onChange: () => (changes += 1) });
  const added = await pipelines.add(sessionIds.live, {
    url: 'https://git-ci.test/grp/app/-/pipelines/7',
    label: 'G131',
  });
  assert.equal(added.finished, false);
  assert.equal(added.renewed, false);
  // L'hôte d'API est celui où glab est connecté, qui sert bien les liens de git-ci.test.
  assert.equal(added.watch.target.apiHost, 'git.test');
  assert.equal(added.watch.state, 'pipeline #7 : en cours');
  assert.ok(calls().includes('glab auth status'));
  assert.equal(changes, 1);

  await pipelines.poll();
  assert.deepEqual(typed, []);
  // Même état relu : rien de nouveau pour l'interface.
  assert.equal(changes, 1);

  patchFixture({
    [glab('pipelines/7')]: pipeline(7, 'failed', { duration: 125 }),
    [glab('pipelines/7/jobs?scope[]=failed&per_page=100')]: [
      {
        name: 'unit',
        stage: 'test',
        status: 'failed',
        allow_failure: false,
        web_url: 'https://git-ci.test/grp/app/-/jobs/1',
      },
      {
        name: 'lint',
        stage: 'test',
        status: 'failed',
        allow_failure: true,
        web_url: 'https://git-ci.test/grp/app/-/jobs/2',
      },
    ],
    [glab('pipelines/7/bridges?per_page=100')]: [
      {
        name: 'deploy',
        stage: 'deploy',
        status: 'failed',
        allow_failure: false,
        web_url: 'https://git-ci.test/grp/app/-/jobs/3',
        downstream_pipeline: { id: 70, web_url: 'https://git-ci.test/grp/child/-/pipelines/70' },
      },
      { name: 'docs', stage: 'deploy', status: 'success', allow_failure: false, web_url: 'https://git-ci.test/x' },
    ],
  });
  await pipelines.poll();
  assert.equal(typed.length, 1);
  assert.equal(typed[0].sessionId, sessionIds.live);
  assert.equal(
    typed[0].data,
    [
      '[Pipeline GitLab grp/app · pipeline #7 · G131] échec en 2 min 5 s',
      'https://git-ci.test/grp/app/-/pipelines/7',
      'Jobs en échec :',
      '- unit (test) https://git-ci.test/grp/app/-/jobs/1',
      '- deploy (deploy) https://git-ci.test/grp/child/-/pipelines/70',
    ].join('\n'),
  );
  // Fini : la surveillance est retirée du fichier et gardée comme terminée ; l'interface est prévenue de la fin, puis
  // de la remise à la session ([SPEC-UI-8]).
  assert.equal(changes, 3);
  assert.deepEqual(pipelines.list(sessionIds.live), []);
  const saved = JSON.parse(readFileSync(join(root, 'watches.json'), 'utf8'));
  assert.deepEqual([saved.watches, saved.pending], [[], []]);
  assert.equal(saved.finished.length, 1);
  assert.equal(saved.finished[0].delivery.status, 'done');
  await pipelines.poll();
  assert.equal(typed.length, 1);
  assert.equal(changes, 3);
});

test('un pipeline déjà terminé est résumé sans créer de surveillance ; la même URL renouvelle', async () => {
  setFixture({ [glab('pipelines/8')]: pipeline(8, 'success', { duration: 3_725 }) });
  const pipelines = watcher();
  const result = await pipelines.add(sessionIds.live, { url: 'https://git-ci.test/grp/app/-/pipelines/8' });
  assert.deepEqual(result, {
    finished: true,
    summary: '[Pipeline GitLab grp/app · pipeline #8] réussi en 1 h 02 min\nhttps://git-ci.test/grp/app/-/pipelines/8',
  });
  assert.deepEqual(pipelines.list(sessionIds.live), []);

  setFixture({ [glab('pipelines/9')]: pipeline(9, 'pending') });
  const first = await pipelines.add(sessionIds.live, { url: 'https://git-ci.test/grp/app/-/pipelines/9' });
  const again = await pipelines.add(sessionIds.live, { url: 'https://git-ci.test/grp/app/-/pipelines/9/', label: 'X' });
  assert.equal(again.renewed, true);
  assert.equal(again.watch.id, first.watch.id);
  assert.equal(again.watch.label, 'X');
  assert.equal(pipelines.list(sessionIds.live).length, 1);
  assert.equal(pipelines.remove(sessionIds.live, 'https://git-ci.test/grp/app/-/pipelines/9')[0].id, first.watch.id);
  assert.deepEqual(pipelines.remove(sessionIds.live, first.watch.id), []);
});

test('une merge request suit le pipeline de son dernier commit', async () => {
  setFixture({
    [glab('merge_requests/3')]: {
      iid: 3,
      sha: 'new0000000',
      head_pipeline: { id: 10, sha: 'old0000000', status: 'failed' },
    },
  });
  const pipelines = watcher();
  const added = await pipelines.add(sessionIds.live, { url: 'https://git-ci.test/grp/app/-/merge_requests/3' });
  // Le pipeline de tête est celui de l'ancien commit : on attend celui du nouveau, sans remettre l'ancien échec.
  assert.equal(added.finished, false);
  assert.equal(added.watch.state, 'aucun pipeline pour le commit new00000');
  // [SPEC-UI-8] Rien n'est suivi encore : pas de début à servir.
  assert.equal(pipelines.all()[0].startedAt, undefined);
  await pipelines.poll();
  assert.deepEqual(typed, []);

  patchFixture({
    [glab('merge_requests/3')]: { iid: 3, sha: 'new0000000', head_pipeline: { id: 11, sha: 'new0000000' } },
    [glab('pipelines/11')]: pipeline(11, 'running'),
  });
  await pipelines.poll();
  assert.equal(pipelines.list(sessionIds.live)[0].state, 'pipeline #11 : en cours');
  // Le début du pipeline suivi arrive dès qu'il existe.
  assert.equal(pipelines.all()[0].startedAt, Date.parse('2026-12-18T10:00:00Z'));
  patchFixture({ [glab('pipelines/11')]: pipeline(11, 'success', { duration: 42 }) });
  await pipelines.poll();
  assert.equal(
    typed[0].data,
    '[Pipeline GitLab grp/app · MR !3 · pipeline #11] réussi en 42 s\nhttps://git-ci.test/grp/app/-/pipelines/11',
  );
});

test('un run GitHub annulé, puis une pull request dont un des runs échoue', async () => {
  const run = (id, status, conclusion, name = 'CI') => ({
    id,
    name,
    status,
    conclusion,
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    run_started_at: '2026-12-18T10:00:00Z',
    updated_at: '2026-12-18T10:03:20Z',
  });
  setFixture({ [gh('actions/runs/55')]: run(55, 'in_progress', null) });
  const pipelines = watcher();
  await pipelines.add(sessionIds.live, { url: 'https://github.com/o/r/actions/runs/55' });
  patchFixture({ [gh('actions/runs/55')]: run(55, 'completed', 'cancelled') });
  await pipelines.poll();
  assert.equal(
    typed[0].data,
    '[GitHub Actions o/r · run #55] annulé en 3 min 20 s\nhttps://github.com/o/r/actions/runs/55',
  );

  const sha = 'abcdef1234567890';
  setFixture({
    [gh('pulls/9')]: { number: 9, head: { sha } },
    [gh(`actions/runs?head_sha=${sha}&per_page=100`)]: { total_count: 0, workflow_runs: [] },
  });
  const added = await pipelines.add(sessionIds.live, { url: 'https://github.com/o/r/pull/9' });
  assert.equal(added.watch.state, 'aucun run GitHub Actions pour le commit abcdef12');
  patchFixture({
    [gh(`actions/runs?head_sha=${sha}&per_page=100`)]: {
      workflow_runs: [run(1, 'completed', 'failure'), run(2, 'in_progress', null, 'Lint')],
    },
  });
  await pipelines.poll();
  assert.equal(typed.length, 1);
  assert.equal(pipelines.list(sessionIds.live)[0].state, 'commit abcdef12 (2 runs), 1 terminé : en cours');
  patchFixture({
    [gh(`actions/runs?head_sha=${sha}&per_page=100`)]: {
      workflow_runs: [run(1, 'completed', 'failure'), run(2, 'completed', 'success', 'Lint')],
    },
    [gh('actions/runs/1/jobs?filter=latest&per_page=100')]: {
      jobs: [
        { name: 'build', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/1/job/11' },
        { name: 'test', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/1/job/12' },
      ],
    },
  });
  await pipelines.poll();
  assert.equal(
    typed[1].data,
    [
      '[GitHub Actions o/r · PR #9 · commit abcdef12 (2 runs)] échec en 3 min 20 s',
      'https://github.com/o/r/pull/9',
      '- CI (run 1) : échec https://github.com/o/r/actions/runs/1',
      '  Jobs en échec :',
      '  - build https://github.com/o/r/actions/runs/1/job/11',
      '- Lint (run 2) : réussi https://github.com/o/r/actions/runs/2',
    ].join('\n'),
  );
});

test('URL invalide, outil non authentifié, outil absent ou pipeline introuvable sont refusés à l’ajout', async () => {
  const pipelines = watcher();
  const refused = async (body, status, pattern, target = pipelines) => {
    await assert.rejects(target.add(sessionIds.live, body), (error) => {
      assert.equal(error.statusCode, status, error.message);
      assert.match(error.message, pattern);
      return true;
    });
  };
  await refused({ url: 'https://github.com/o/r' }, 400, /URL non reconnue/);
  await refused({}, 400, /url attendue/);
  await refused({ url: 'https://github.com/o/r/pull/1', label: 'x'.repeat(201) }, 400, /Libellé invalide/);
  setFixture({
    [gh('actions/runs/77')]: {
      __exit: 1,
      stderr: 'gh: Requires authentication (HTTP 401)\nTry authenticating with:  gh auth login\n',
    },
  });
  await refused(
    { url: 'https://github.com/o/r/actions/runs/77' },
    503,
    /gh n'est pas authentifié sur github.com : lance « gh auth login --hostname github.com »/,
  );
  // Projet privé sur un hôte où glab n'est pas connecté : 404 partout, signalé comme un défaut d'authentification.
  await refused(
    { url: 'https://other.test/grp/app/-/pipelines/1' },
    503,
    /glab n'est pas authentifié sur other.test.*\(git.test\).*glab auth login --hostname other.test/,
  );
  await refused({ url: 'https://git-ci.test/grp/app/-/pipelines/404' }, 404, /Introuvable sur git.test/);
  const missing = watcher({ run: (tool, args) => execTool(`cerebro-test-missing-${tool}`, args) });
  await refused({ url: 'https://github.com/o/r/actions/runs/1' }, 503, /est introuvable sur cette machine/, missing);
  await refused(
    { url: 'https://git-ci.test/grp/app/-/pipelines/1' },
    503,
    /est introuvable sur cette machine/,
    missing,
  );
  assert.deepEqual(pipelines.list(sessionIds.live), []);
});

test('des lectures en échec répétées sont signalées une fois à la session, puis réarmées après un succès', async () => {
  const running = { id: 60, name: 'CI', status: 'in_progress', html_url: 'https://github.com/o/r/actions/runs/60' };
  setFixture({ [gh('actions/runs/60')]: running });
  const pipelines = watcher();
  const { watch } = await pipelines.add(sessionIds.live, { url: 'https://github.com/o/r/actions/runs/60' });
  patchFixture({ [gh('actions/runs/60')]: { __exit: 1, stderr: 'gh: HTTP 502: Bad Gateway\n' } });
  for (let poll = 1; poll < PIPELINE_FAILURE_THRESHOLD; poll += 1) await pipelines.poll();
  assert.deepEqual(typed, []);
  await pipelines.poll();
  assert.equal(typed.length, 1);
  assert.match(
    typed[0].data,
    /^\[GitHub Actions o\/r\] lecture impossible 3 fois de suite : gh api .*HTTP 502: Bad Gateway/,
  );
  assert.ok(
    typed[0].data.includes(
      `\`cerebro_watch\` avec \`target: "pipeline"\`, \`action: "remove"\` et \`ref: "${watch.id}"\` (sans cet outil : cerebro-pipeline-watch remove ${watch.id})`,
    ),
    typed[0].data,
  );
  await pipelines.poll();
  assert.equal(typed.length, 1);
  assert.equal(pipelines.list(sessionIds.live)[0].failures, PIPELINE_FAILURE_THRESHOLD + 1);

  patchFixture({ [gh('actions/runs/60')]: running });
  await pipelines.poll();
  assert.equal(pipelines.list(sessionIds.live)[0].failures, 0);
  patchFixture({ [gh('actions/runs/60')]: { __exit: 1, stderr: 'gh: HTTP 502: Bad Gateway\n' } });
  for (let poll = 0; poll < PIPELINE_FAILURE_THRESHOLD; poll += 1) await pipelines.poll();
  assert.equal(typed.length, 2);
});

test('remise : attend un dialogue ou un brouillon, survit à un redémarrage, passe par Slack une fois la session terminée', async () => {
  const waiting = createSession('waiting');
  setFixture({ [glab('pipelines/20')]: pipeline(20, 'running') });
  const first = watcher();
  await first.add(waiting.id, { url: 'https://git-ci.test/grp/app/-/pipelines/20' });
  patchFixture({ [glab('pipelines/20')]: pipeline(20, 'success', { duration: 1 }) });
  await first.poll();
  // Dialogue ouvert : rien n'est tapé, le message attend dans le fichier.
  assert.deepEqual(typed, []);
  const saved = JSON.parse(readFileSync(join(root, 'watches.json'), 'utf8'));
  assert.deepEqual(saved.watches, []);
  assert.equal(saved.pending.length, 1);

  // Redémarrage : le nouveau lecteur reprend le message ; un brouillon le retient encore.
  first.stop();
  const second = watcher();
  db.updateSession(waiting.id, { status: 'idle' });
  drafts.add(waiting.id);
  await second.poll();
  assert.deepEqual(typed, []);
  drafts.delete(waiting.id);
  await second.poll();
  assert.equal(typed.length, 1);
  assert.match(typed[0].data, /^\[Pipeline GitLab grp\/app · pipeline #20\] réussi en 1 s/);

  // Session terminée : modes de fin de session (DM Slack) ; sans Slack, message journalisé comme perdu.
  const ended = createSession('exited');
  setFixture({ [glab('pipelines/21')]: pipeline(21, 'running') });
  await second.add(ended.id, { url: 'https://git-ci.test/grp/app/-/pipelines/21' });
  await second.add(ended.id, { url: 'https://git-ci.test/grp/app/-/pipelines/21' });
  patchFixture({ [glab('pipelines/21')]: pipeline(21, 'canceled') });
  modes = { live: ['inject'], ended: ['dm'] };
  await second.poll();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typed.length, 1);
  assert.deepEqual(
    posts.map(({ sessionId, mode }) => [sessionId, mode]),
    [[ended.id, 'dm']],
  );
  assert.match(posts[0].text, /pipeline #21\] annulé/);

  const errors = mock.method(console, 'error', () => {});
  try {
    setFixture({ [glab('pipelines/22')]: pipeline(22, 'running') });
    await second.add(ended.id, { url: 'https://git-ci.test/grp/app/-/pipelines/22' });
    patchFixture({ [glab('pipelines/22')]: pipeline(22, 'manual') });
    modes = { live: ['inject'], ended: [] };
    await second.poll();
    assert.equal(posts.length, 1);
    assert.ok(errors.mock.calls.some(({ arguments: [text] }) => /aucune remise pour la session/.test(String(text))));
  } finally {
    errors.mock.restore();
  }
});

// ---- [SPEC-UI-8] Surveillances terminées, gardées 48 h pour l'espace Git ----

const pipelineUrl = (id) => `https://git-ci.test/grp/app/-/pipelines/${id}`;
const watchesFile = () => JSON.parse(readFileSync(join(root, 'watches.json'), 'utf8'));
const tick = () => new Promise((resolve) => setImmediate(resolve));
const failedFixture = (id) => ({
  [glab(`pipelines/${id}`)]: pipeline(id, 'failed', { duration: 125 }),
  [glab(`pipelines/${id}/jobs?scope[]=failed&per_page=100`)]: [
    {
      name: 'unit',
      stage: 'test',
      status: 'failed',
      allow_failure: false,
      web_url: 'https://git-ci.test/grp/app/-/jobs/1',
    },
  ],
  [glab(`pipelines/${id}/bridges?per_page=100`)]: [
    {
      name: 'deploy',
      stage: 'deploy',
      status: 'failed',
      allow_failure: false,
      web_url: 'https://git-ci.test/grp/app/-/jobs/3',
      downstream_pipeline: { id: 70, web_url: 'https://git-ci.test/grp/child/-/pipelines/70' },
    },
  ],
});
const storedTarget = {
  provider: 'gitlab',
  webHost: 'git-ci.test',
  apiHost: 'git.test',
  project: 'grp/app',
  kind: 'pipeline',
  number: 1,
};
// An entry as the file stores it.
const storedEntry = (id, extra = {}) => {
  const now = Date.now();
  return {
    id,
    sessionId: sessionIds.live,
    url: pipelineUrl(1),
    target: storedTarget,
    link: null,
    state: 'pipeline #1 : réussi',
    outcome: 'success',
    createdAt: now - 1_000,
    endedAt: now - 500,
    durationMs: null,
    failedJobs: [],
    delivery: { status: 'done', at: now - 400 },
    ...extra,
  };
};

test('[SPEC-UI-8] une surveillance qui prend fin est gardée avec son état final, sa durée, ses jobs en échec et sa remise', async () => {
  setFixture({ [glab('pipelines/40')]: pipeline(40, 'running', { started_at: '2026-12-18T10:01:00Z' }) });
  const pipelines = watcher();
  const { watch } = await pipelines.add(sessionIds.live, { url: pipelineUrl(40), label: 'G140' });
  // En cours : le début du pipeline suivi est servi, la durée écoulée se calcule dans l'interface.
  assert.equal(pipelines.all()[0].startedAt, Date.parse('2026-12-18T10:01:00Z'));
  assert.deepEqual(pipelines.allFinished(), []);

  patchFixture(failedFixture(40));
  const before = Date.now();
  await pipelines.poll();
  const [entry] = pipelines.allFinished();
  assert.ok(entry.endedAt >= before && entry.endedAt <= Date.now());
  assert.ok(entry.delivery.at >= before && entry.delivery.at <= Date.now());
  assert.deepEqual(
    { ...entry, endedAt: undefined, delivery: { status: entry.delivery.status } },
    {
      id: watch.id,
      sessionId: sessionIds.live,
      url: pipelineUrl(40),
      link: pipelineUrl(40),
      label: 'G140',
      provider: 'gitlab',
      project: 'grp/app',
      kind: 'pipeline',
      number: 40,
      state: 'pipeline #40 : échec',
      outcome: 'failure',
      createdAt: watch.createdAt,
      endedAt: undefined,
      durationMs: 125_000,
      failedJobs: [
        { name: 'unit', stage: 'test', url: 'https://git-ci.test/grp/app/-/jobs/1' },
        { name: 'deploy', stage: 'deploy', url: 'https://git-ci.test/grp/child/-/pipelines/70' },
      ],
      delivery: { status: 'done' },
    },
  );
  // Le fichier garde la cible entière (hôte d'API compris) et la remise.
  const [saved] = watchesFile().finished;
  assert.equal(saved.target.apiHost, 'git.test');
  assert.deepEqual(saved.delivery, entry.delivery);
  // Ce que sert la route passe par l'analyseur partagé, sans la cible interne.
  const parsed = parsePipelineWatchList({ watches: pipelines.all(), finished: pipelines.allFinished() });
  assert.deepEqual(parsed.finished, [entry]);
});

test('[SPEC-UI-8] l’issue d’une fin : réussite, échec ou autre ; les jobs en échec de tous les runs d’une pull request', async () => {
  assert.deepEqual(['success', 'failed', 'failure', 'timed_out', 'startup_failure'].map(outcomeOf), [
    'success',
    'failure',
    'failure',
    'failure',
    'failure',
  ]);
  assert.deepEqual(
    ['canceled', 'cancelled', 'skipped', 'manual', 'neutral', 'action_required', 'stale', 'completed'].map(outcomeOf),
    new Array(8).fill('other'),
  );
  setFixture({ [glab('pipelines/41')]: pipeline(41, 'running'), [glab('pipelines/42')]: pipeline(42, 'running') });
  const pipelines = watcher();
  await pipelines.add(sessionIds.live, { url: pipelineUrl(41) });
  await pipelines.add(sessionIds.live, { url: pipelineUrl(42) });
  patchFixture({
    [glab('pipelines/41')]: pipeline(41, 'success', { duration: 42 }),
    [glab('pipelines/42')]: pipeline(42, 'canceled'),
  });
  await pipelines.poll();
  const ended = (number) => pipelines.allFinished().find((entry) => entry.number === number);
  assert.deepEqual(
    [ended(41).outcome, ended(41).state, ended(41).durationMs, ended(41).failedJobs],
    ['success', 'pipeline #41 : réussi', 42_000, []],
  );
  // Aucune durée lue pour un pipeline annulé : elle reste nulle, sans être inventée.
  assert.deepEqual(
    [ended(42).outcome, ended(42).state, ended(42).durationMs],
    ['other', 'pipeline #42 : annulé', null],
  );

  const run = (id, status, conclusion, name) => ({
    id,
    name,
    status,
    conclusion,
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    run_started_at: '2026-12-18T10:00:00Z',
    updated_at: '2026-12-18T10:03:20Z',
  });
  const sha = 'feedface12345678';
  const runsUrl = gh(`actions/runs?head_sha=${sha}&per_page=100`);
  setFixture({
    [gh('pulls/12')]: { number: 12, head: { sha } },
    [runsUrl]: { workflow_runs: [run(1, 'in_progress', null, 'CI'), run(2, 'in_progress', null, 'Lint')] },
  });
  await pipelines.add(sessionIds.live, { url: 'https://github.com/o/r/pull/12' });
  // Deux runs en cours : il n'y a pas un début unique à suivre.
  assert.equal(pipelines.all().find((watch) => watch.number === 12).startedAt, undefined);
  patchFixture({
    [runsUrl]: { workflow_runs: [run(1, 'completed', 'failure', 'CI'), run(2, 'completed', 'timed_out', 'Lint')] },
    [gh('actions/runs/1/jobs?filter=latest&per_page=100')]: {
      jobs: [{ name: 'build', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/1/job/11' }],
    },
    [gh('actions/runs/2/jobs?filter=latest&per_page=100')]: {
      jobs: [{ name: 'e2e', conclusion: 'timed_out', html_url: 'https://github.com/o/r/actions/runs/2/job/21' }],
    },
  });
  await pipelines.poll();
  assert.equal(ended(12).outcome, 'failure');
  assert.equal(ended(12).link, null);
  assert.deepEqual(
    ended(12).failedJobs.map((job) => job.name),
    ['build', 'e2e'],
  );

  // Un run unique en cours donne son début ; un état en attente de pipeline n'en donne aucun.
  setFixture({ [gh('actions/runs/56')]: run(56, 'in_progress', null, 'CI') });
  await pipelines.add(sessionIds.live, { url: 'https://github.com/o/r/actions/runs/56' });
  assert.equal(pipelines.all().find((watch) => watch.number === 56).startedAt, Date.parse('2026-12-18T10:00:00Z'));
  setFixture({ [glab('merge_requests/8')]: { iid: 8, sha: 'cafe000000', head_pipeline: null } });
  await pipelines.add(sessionIds.live, { url: 'https://git-ci.test/grp/app/-/merge_requests/8' });
  assert.equal(pipelines.all().find((watch) => watch.number === 8).startedAt, undefined);
});

test('[SPEC-UI-8] ne sont pas gardés : une surveillance retirée à la main ou avec sa session, un pipeline déjà fini à l’ajout', async () => {
  const doomed = createSession('idle');
  setFixture({
    [glab('pipelines/50')]: pipeline(50, 'running'),
    [glab('pipelines/51')]: pipeline(51, 'running'),
    [glab('pipelines/52')]: pipeline(52, 'success', { duration: 5 }),
    [glab('pipelines/53')]: pipeline(53, 'running'),
  });
  const pipelines = watcher();
  const { watch: byHand } = await pipelines.add(sessionIds.live, { url: pipelineUrl(50) });
  await pipelines.add(doomed.id, { url: pipelineUrl(51) });
  // Déjà fini à l'ajout : la commande a rendu son résultat.
  assert.equal((await pipelines.add(sessionIds.live, { url: pipelineUrl(52) })).finished, true);
  // Suivi, puis fini quand la commande est relancée : la surveillance est abandonnée sans être gardée.
  await pipelines.add(sessionIds.live, { url: pipelineUrl(53) });
  patchFixture({ [glab('pipelines/53')]: pipeline(53, 'success', { duration: 5 }) });
  assert.equal((await pipelines.add(sessionIds.live, { url: pipelineUrl(53) })).finished, true);

  pipelines.remove(sessionIds.live, byHand.id);
  patchFixture({ [glab('pipelines/51')]: pipeline(51, 'failed', { duration: 9 }) });
  db.deleteSession(doomed.id);
  await pipelines.poll();
  assert.deepEqual(pipelines.allFinished(), []);
  assert.deepEqual(pipelines.list(sessionIds.live), []);
  assert.deepEqual(watchesFile().finished, []);
  assert.deepEqual(typed, []);
});

test('[SPEC-UI-8] une entrée terminée sort du fichier 48 h après sa fin, ou avec sa session', async () => {
  const owner = createSession('idle');
  setFixture({ [glab('pipelines/60')]: pipeline(60, 'running'), [glab('pipelines/61')]: pipeline(61, 'running') });
  let changes = 0;
  const pipelines = watcher({ onChange: () => (changes += 1) });
  await pipelines.add(sessionIds.live, { url: pipelineUrl(60) });
  await pipelines.add(owner.id, { url: pipelineUrl(61) });
  patchFixture({
    [glab('pipelines/60')]: pipeline(60, 'success', { duration: 1 }),
    [glab('pipelines/61')]: pipeline(61, 'success', { duration: 1 }),
  });
  await pipelines.poll();
  assert.equal(pipelines.allFinished().length, 2);
  const endedAt = Math.max(...pipelines.allFinished().map((entry) => entry.endedAt));

  // Avec sa session.
  db.deleteSession(owner.id);
  await pipelines.poll();
  assert.deepEqual(
    pipelines.allFinished().map((entry) => entry.number),
    [60],
  );
  assert.deepEqual(
    watchesFile().finished.map((entry) => entry.target.number),
    [60],
  );

  // 48 h après sa fin : encore là une minute avant, partie dès l'échéance, fichier réécrit, interface prévenue.
  const entryEnd = pipelines.allFinished()[0].endedAt;
  assert.ok(entryEnd <= endedAt);
  const fortyEightHours = 48 * 3_600_000;
  assert.equal(FINISHED_WATCH_TTL_MS, fortyEightHours);
  const clock = mock.method(Date, 'now', () => entryEnd + fortyEightHours - 60_000);
  try {
    await pipelines.poll();
    assert.equal(pipelines.allFinished().length, 1);
    const told = changes;
    clock.mock.mockImplementation(() => entryEnd + fortyEightHours);
    await pipelines.poll();
    assert.deepEqual(pipelines.allFinished(), []);
    assert.deepEqual(watchesFile().finished, []);
    assert.equal(changes, told + 1);
  } finally {
    clock.mock.restore();
  }
});

test('[SPEC-UI-8] une surveillance arrêtée après 24 h est gardée avec le dernier état lu, sans durée', async () => {
  setFixture({ [glab('pipelines/70')]: pipeline(70, 'running') });
  const pipelines = watcher();
  const { watch } = await pipelines.add(sessionIds.live, { url: pipelineUrl(70) });
  const clock = mock.method(Date, 'now', () => watch.expiresAt + 1);
  try {
    await pipelines.poll();
  } finally {
    clock.mock.restore();
  }
  assert.match(typed[0].data, /surveillance arrêtée après 24 h/);
  const [entry] = pipelines.allFinished();
  assert.deepEqual(
    [entry.outcome, entry.state, entry.durationMs, entry.failedJobs, entry.endedAt],
    ['expired', 'pipeline #70 : en cours', null, [], watch.expiresAt + 1],
  );
  assert.equal(entry.delivery.status, 'done');
});

test('[SPEC-UI-8] la remise d’une fin est en attente jusqu’à la saisie ou l’acceptation par Slack, puis faite avec sa date, ou perdue', async () => {
  const errors = mock.method(console, 'error', () => {});
  try {
    const pipelines = watcher();
    let next = 100;
    const end = async (sessionId) => {
      const id = next++;
      setFixture({ [glab(`pipelines/${id}`)]: pipeline(id, 'running') });
      const { watch } = await pipelines.add(sessionId, { url: pipelineUrl(id) });
      patchFixture({ [glab(`pipelines/${id}`)]: pipeline(id, 'success', { duration: 1 }) });
      await pipelines.poll();
      return watch.id;
    };
    const deliveryOf = (id) => pipelines.allFinished().find((entry) => entry.id === id).delivery;

    // En attente tant que le message n'est pas tapé (dialogue ouvert), puis faite avec sa date.
    const busy = createSession('waiting');
    const typedLater = await end(busy.id);
    assert.deepEqual(deliveryOf(typedLater), { status: 'pending' });
    assert.equal(watchesFile().pending[0].finishedId, typedLater);
    db.updateSession(busy.id, { status: 'idle' });
    const before = Date.now();
    await pipelines.poll();
    assert.equal(typed.length, 1);
    assert.equal(deliveryOf(typedLater).status, 'done');
    assert.ok(deliveryOf(typedLater).at >= before);

    // Session terminée : en attente tant que Slack n'a pas accepté le message, puis faite.
    const gone = createSession('exited');
    modes = { live: ['inject'], ended: ['dm'] };
    let release;
    postGate = new Promise((resolve) => (release = resolve));
    const viaSlack = await end(gone.id);
    assert.deepEqual(deliveryOf(viaSlack), { status: 'pending' });
    release();
    await tick();
    assert.equal(deliveryOf(viaSlack).status, 'done');
    assert.equal(posts.length, 1);
    postGate = null;

    // Perdue : aucun mode de remise ne s'applique, ou l'envoi échoue.
    modes = { live: ['inject'], ended: [] };
    assert.deepEqual(deliveryOf(await end(gone.id)), { status: 'lost' });
    modes = { live: ['inject'], ended: ['dm'] };
    postError = new Error('slack indisponible');
    const refused = await end(gone.id);
    await tick();
    assert.deepEqual(deliveryOf(refused), { status: 'lost' });
    assert.ok(errors.mock.calls.some(({ arguments: [text] }) => /remise Slack impossible/.test(String(text))));
    postError = null;

    // Plusieurs modes : le message tapé compte même si le DM échoue ; le DM accepté suffit avant la saisie, et la
    // date ne bouge plus quand le message est tapé ensuite.
    modes = { live: ['inject', 'dm'], ended: [] };
    const stuck = createSession('waiting');
    postError = new Error('slack indisponible');
    const both = await end(stuck.id);
    await tick();
    assert.deepEqual(deliveryOf(both), { status: 'pending' });
    postError = null;
    db.updateSession(stuck.id, { status: 'idle' });
    await pipelines.poll();
    assert.equal(deliveryOf(both).status, 'done');

    const queued = createSession('waiting');
    const dmFirst = await end(queued.id);
    await tick();
    const first = deliveryOf(dmFirst);
    assert.equal(first.status, 'done');
    db.updateSession(queued.id, { status: 'idle' });
    const clock = mock.method(Date, 'now', () => first.at + 10_000);
    try {
      await pipelines.poll();
    } finally {
      clock.mock.restore();
    }
    assert.deepEqual(deliveryOf(dmFirst), first);

    // La saisie est refusée (le processus de la session n'existe plus) : le message passe par les modes de fin de
    // session ; il reste en attente tant que Slack n'a pas répondu, sans être déclaré perdu entre-temps.
    writeAccepted = false;
    modes = { live: ['inject'], ended: ['dm'] };
    const idle = createSession('idle');
    postGate = new Promise((resolve) => (release = resolve));
    const fallback = await end(idle.id);
    assert.deepEqual(deliveryOf(fallback), { status: 'pending' });
    release();
    await tick();
    assert.equal(deliveryOf(fallback).status, 'done');
    postGate = null;
    modes = { live: ['inject'], ended: [] };
    assert.deepEqual(deliveryOf(await end(idle.id)), { status: 'lost' });
  } finally {
    errors.mock.restore();
  }
});

test('[SPEC-UI-8] au redémarrage la remise en attente reprend ; une remise Slack en vol est perdue ; les entrées trop vieilles, orphelines ou invalides sont écartées', async () => {
  const errors = mock.method(console, 'error', () => {});
  try {
    const waiting = createSession('waiting');
    const first = watcher();
    setFixture({ [glab('pipelines/90')]: pipeline(90, 'running') });
    await first.add(waiting.id, { url: pipelineUrl(90) });
    patchFixture({ [glab('pipelines/90')]: pipeline(90, 'success', { duration: 1 }) });
    await first.poll();
    first.stop();
    assert.deepEqual(first.allFinished()[0].delivery, { status: 'pending' });

    const second = watcher();
    assert.deepEqual(second.allFinished()[0].delivery, { status: 'pending' });
    db.updateSession(waiting.id, { status: 'idle' });
    await second.poll();
    assert.equal(second.allFinished()[0].delivery.status, 'done');
    second.stop();

    writeFileSync(
      join(root, 'watches.json'),
      JSON.stringify({
        watches: [],
        pending: [],
        finished: [
          storedEntry('inflight', { delivery: { status: 'pending' } }),
          storedEntry('stale', { endedAt: Date.now() - FINISHED_WATCH_TTL_MS }),
          storedEntry('orphan', { sessionId: 'no-such-session' }),
          storedEntry('broken', { outcome: 'weird' }),
          storedEntry('fine'),
        ],
      }),
    );
    const third = watcher();
    assert.deepEqual(
      third
        .allFinished()
        .map((entry) => [entry.id, entry.delivery.status])
        .sort(),
      [
        ['fine', 'done'],
        ['inflight', 'lost'],
      ],
    );
    assert.ok(
      errors.mock.calls.some(({ arguments: [text] }) => /surveillance terminée invalide ignorée/.test(String(text))),
    );
  } finally {
    errors.mock.restore();
  }
});

test('[SPEC-UI-8] un fichier d’avant l’espace Git est relu sans erreur : ni surveillance terminée, ni début de pipeline', async () => {
  const errors = mock.method(console, 'error', () => {});
  try {
    writeFileSync(
      join(root, 'watches.json'),
      JSON.stringify({
        watches: [
          {
            id: 'old00001',
            sessionId: sessionIds.live,
            url: pipelineUrl(1),
            target: storedTarget,
            createdAt: 1,
            expiresAt: Date.now() + 3_600_000,
            state: 'pipeline #1 : en cours',
            link: null,
            failures: 0,
            lastError: null,
            failureReported: false,
          },
        ],
        pending: [],
      }),
    );
    const pipelines = watcher();
    assert.deepEqual(errors.mock.calls, []);
    assert.deepEqual(pipelines.allFinished(), []);
    assert.equal('startedAt' in pipelines.all()[0], false);
    // L'interface lit la réponse d'une machine qui n'a ni `finished` ni `startedAt`.
    assert.equal(parsePipelineWatchList({ watches: pipelines.all() }).finished, undefined);
    pipelines.remove(sessionIds.live, 'old00001');
    assert.deepEqual(watchesFile().finished, []);
  } finally {
    errors.mock.restore();
  }
});

test('[SPEC-UI-8] l’analyseur de la liste accepte la réponse d’une machine plus ancienne et refuse une fin mal formée', () => {
  const watch = {
    id: 'a',
    sessionId: 's',
    url: 'https://git-ci.test/g/p/-/pipelines/1',
    link: null,
    provider: 'gitlab',
    project: 'g/p',
    kind: 'pipeline',
    number: 1,
    state: null,
    failures: 0,
    lastError: null,
    createdAt: 1,
    expiresAt: 2,
  };
  assert.deepEqual(parsePipelineWatchList({ watches: [watch] }), { watches: [watch] });
  assert.equal(parsePipelineWatchList({ watches: [{ ...watch, startedAt: 5 }] }).watches[0].startedAt, 5);
  const served = {
    id: 'e1',
    sessionId: 's',
    url: 'https://git-ci.test/g/p/-/pipelines/1',
    link: null,
    provider: 'gitlab',
    project: 'g/p',
    kind: 'pipeline',
    number: 1,
    state: 'pipeline #1 : échec',
    outcome: 'failure',
    createdAt: 1,
    endedAt: 2,
    durationMs: 1_000,
    failedJobs: [{ name: 'unit', stage: null, url: 'https://git-ci.test/x' }],
    delivery: { status: 'done', at: 3 },
  };
  assert.deepEqual(parsePipelineWatchList({ watches: [], finished: [served] }).finished, [served]);
  for (const bad of [
    { ...served, outcome: 'weird' },
    { ...served, durationMs: '3' },
    { ...served, delivery: { status: 'later' } },
    { ...served, failedJobs: [{ name: 1, stage: null, url: 'u' }] },
    { ...served, endedAt: undefined },
  ])
    assert.equal(parsePipelineWatchList({ watches: [], finished: [bad] }), null);
});

test('[SPEC-UI-8] la route sert les surveillances terminées, sans la cible interne', async () => {
  const file = join(root, 'data', 'pipeline-watches.json');
  writeFileSync(file, JSON.stringify({ watches: [], pending: [], finished: [storedEntry('served1')] }));
  const app = await buildServer();
  try {
    const response = await app.inject({
      method: 'GET',
      url: '/api/pipelines/watches',
      headers: { authorization: 'Bearer browser-token' },
    });
    assert.equal(response.statusCode, 200);
    const list = parsePipelineWatchList(response.json());
    assert.deepEqual(
      list.finished.map((entry) => [entry.id, entry.provider, entry.project, entry.number, entry.outcome]),
      [['served1', 'gitlab', 'grp/app', 1, 'success']],
    );
    assert.equal(JSON.stringify(response.json()).includes('apiHost'), false);
  } finally {
    await app.close();
    rmSync(file, { force: true });
  }
});

test('routes et CLI : ajout, liste, retrait, erreurs affichées ; le jeton de session suffit avec un jeton de liaison', async () => {
  const app = await buildServer();
  try {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const session = createSession('idle');
    const { port } = app.server.address();
    const cli = (...args) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['bin/cerebro-pipeline-watch', ...args], {
          env: {
            ...process.env,
            CEREBRO_SESSION_ID: session.id,
            CEREBRO_TOKEN: 'token',
            CEREBRO_URL: `http://127.0.0.1:${port}`,
          },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, stdout, stderr }));
      });
    setFixture({ [glab('pipelines/30')]: pipeline(30, 'running'), [glab('pipelines/31')]: pipeline(31, 'skipped') });

    const added = await cli('add', 'https://git-ci.test/grp/app/-/pipelines/30', '--label', 'G131');
    assert.equal(added.code, 0, added.stderr);
    assert.match(
      added.stdout,
      /^Surveillance ajoutée : \w{8} {2}https:\/\/git-ci.test\/grp\/app\/-\/pipelines\/30 « G131 » : pipeline #30 : en cours, jusqu'au /,
    );
    // [SPEC-PW-6] Interface web : liste de toutes les sessions, protégée par le jeton de liaison.
    const browser = (method, url) => app.inject({ method, url, headers: { authorization: 'Bearer browser-token' } });
    assert.equal((await app.inject({ method: 'GET', url: '/api/pipelines/watches' })).statusCode, 401);
    const everything = (await browser('GET', '/api/pipelines/watches')).json();
    const shown = everything.watches;
    assert.equal(shown.length, 1);
    // [SPEC-UI-8] The response always carries the finished list, empty before any watch ended.
    assert.deepEqual(everything.finished, []);
    assert.deepEqual(
      { ...shown[0], id: undefined, createdAt: undefined, expiresAt: undefined },
      {
        id: undefined,
        sessionId: session.id,
        url: 'https://git-ci.test/grp/app/-/pipelines/30',
        link: 'https://git-ci.test/grp/app/-/pipelines/30',
        label: 'G131',
        provider: 'gitlab',
        project: 'grp/app',
        kind: 'pipeline',
        number: 30,
        state: 'pipeline #30 : en cours',
        failures: 0,
        lastError: null,
        createdAt: undefined,
        expiresAt: undefined,
        startedAt: Date.parse('2026-12-18T10:00:00Z'),
      },
    );
    const listed = await cli('list', '--json');
    assert.equal(JSON.parse(listed.stdout)[0].target.apiHost, 'git.test');
    const done = await cli('add', 'https://git-ci.test/grp/app/-/pipelines/31');
    assert.equal(
      done.stdout,
      'Déjà terminé, aucune surveillance ajoutée :\n[Pipeline GitLab grp/app · pipeline #31] ignoré\nhttps://git-ci.test/grp/app/-/pipelines/31\n',
    );
    const invalid = await cli('add', 'https://github.com/o/r');
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /^cerebro-pipeline-watch : URL non reconnue : https:\/\/github.com\/o\/r/);
    patchFixture({
      [gh('pulls/4')]: { __exit: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login\n' },
    });
    const unauthenticated = await cli('add', 'https://github.com/o/r/pull/4');
    assert.equal(unauthenticated.code, 1);
    assert.match(unauthenticated.stderr, /gh n'est pas authentifié sur github.com/);
    // Une URL longue, encodée en paramètre de route, retrouve sa surveillance (maxParamLength de Fastify).
    const deep = 'terraform/aws/projects/platform/development-environment';
    const deepUrl = `https://git-ci.test/${deep}/-/merge_requests/12`;
    patchFixture({
      [`glab api --hostname git.test projects/${encodeURIComponent(deep)}`]: { web_url: `https://git-ci.test/${deep}` },
      [`glab api --hostname git.test projects/${encodeURIComponent(deep)}/merge_requests/12`]: {
        sha: 'a1',
        head_pipeline: null,
      },
    });
    assert.equal((await cli('add', deepUrl)).code, 0);
    assert.ok(encodeURIComponent(deepUrl).length > 100);
    const removedDeep = await cli('remove', deepUrl);
    assert.equal(removedDeep.code, 0, removedDeep.stderr);
    assert.match(removedDeep.stdout, /merge_requests\/12/);
    assert.equal((await browser('DELETE', `/api/pipelines/watches/${session.id}/nope`)).statusCode, 404);
    const removed = await cli('remove', 'https://git-ci.test/grp/app/-/pipelines/30');
    assert.match(removed.stdout, /^Surveillance retirée : /);
    assert.equal((await cli('list')).stdout, 'Aucune surveillance de pipeline pour cette session.\n');
    assert.equal((await cli('add', 'https://git-ci.test/grp/app/-/pipelines/30')).code, 0);
    const [again] = (await browser('GET', '/api/pipelines/watches')).json().watches;
    const deleted = await browser('DELETE', `/api/pipelines/watches/${session.id}/${again.id}`);
    assert.equal(deleted.statusCode, 200);
    assert.equal(deleted.json().removed[0].id, again.id);
    assert.deepEqual((await browser('GET', '/api/pipelines/watches')).json().watches, []);
    assert.equal((await cli('remove', 'abc')).code, 1);

    const list = (token) =>
      app.inject({ method: 'GET', url: `/api/pipeline-watch/${session.id}`, headers: { 'x-cerebro-token': token } });
    assert.equal((await list('token')).statusCode, 200);
    assert.equal((await list('wrong')).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/api/slack/watches' })).statusCode, 401);
  } finally {
    await app.close();
  }
});

test('la consigne des agents renvoie vers cerebro_watch pour un pipeline', async () => {
  const { AGENT_INSTRUCTIONS } = await import('../server/agents.ts');
  assert.match(AGENT_INSTRUCTIONS, /`cerebro_watch` \(cible `pipeline`\) puis termine ton tour/);
});
