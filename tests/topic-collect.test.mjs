import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

// [SPEC-TP-2] [SPEC-TP-3] What the server observes besides Slack becomes items: the end of a watched pipeline, the end
// of a turn of a subscribed session, a task done, a meeting note, a commit on a tracked file. The ones that name a source
// a topic follows are attached at once, by rule; the others wait for a batch, or are not kept at all.
const root = mkdtempSync(join(tmpdir(), 'cerebro-topic-collect-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
const { DEFAULT_TOPIC_MACHINE_SETTINGS } = await import('../shared/topic-settings.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { PipelineWatcher } = await import('../server/pipeline-watches.ts');
const { TopicCollector } = await import('../server/topic-collector.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { makeSession } = await import('./fixtures/topic-fixtures.mjs');

const repo = join(root, 'repo');
mkdirSync(repo);
const db = new CerebroDatabase(':memory:');
const store = new TopicStore(db);
const project = db.createProject('Demo', repo);
const other = db.createProject('Autre', join(root, 'other'));
makeSession(db, project, { id: 'live' });
let machine = { ...DEFAULT_TOPIC_MACHINE_SETTINGS };
let changes = 0;
const logged = [];
let clock = Date.now();
const collector = new TopicCollector(db, store, {
  settings: () => machine,
  onChange: () => changes++,
  log: (cause, message) => logged.push({ cause, message }),
  now: () => clock,
});

beforeEach(() => {
  for (const row of store.listTopics()) store.deleteTopic(row.id);
  db.connection.prepare('DELETE FROM topic_items').run();
  db.connection.prepare('DELETE FROM meeting_notes').run();
  db.connection.prepare("DELETE FROM settings WHERE key LIKE 'topic_files_checked:%'").run();
  machine = { ...DEFAULT_TOPIC_MACHINE_SETTINGS };
  changes = 0;
  logged.length = 0;
  collector.errors.length = 0;
  clock = Date.now();
});
after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const topic = (title, sources, fields = {}) =>
  store.createTopic({ title, projectId: project.id, sources, ...fields }, clock);
const ended = (over = {}) => ({
  id: 'w1',
  sessionId: 'live',
  url: 'https://git.test/grp/app/-/pipelines/11',
  link: 'https://git.test/grp/app/-/pipelines/11',
  text: '[Pipeline GitLab grp/app · pipeline #11] réussi en 42 s',
  branches: ['feat/agenda'],
  endedAt: 1_799_999_000_000,
  ...over,
});

test('the end of a pipeline joins the topic that follows its branch, with the text the session got', () => {
  const followed = topic('Agenda', [{ kind: 'branch', ref: 'feat/agenda' }]);
  const item = collector.pipelineEnded(ended());
  assert.deepEqual(
    [item.source, item.sourceRef, item.text, item.url, item.occurredAt, item.topicId, item.attachMode],
    ['ci', 'w1', ended().text, ended().link, 1_799_999_000_000, followed.id, 'branch'],
  );
  assert.deepEqual([item.projectId, item.sessionId], [project.id, 'live']);
  assert.equal(store.getTopic(followed.id).lastContributionAt !== null, true);
  assert.ok(changes > 0);
});

test('a pipeline on a branch nobody follows waits for a batch, and so does one the rule is switched off for', () => {
  topic('Agenda', [{ kind: 'branch', ref: 'feat/agenda' }]);
  const loose = collector.pipelineEnded(ended({ id: 'w2', branches: ['feat/autre'] }));
  assert.deepEqual([loose.topicId, loose.attachMode, loose.lotId], [null, null, null]);
  machine = { ...machine, ruleBranch: false };
  const held = collector.pipelineEnded(ended({ id: 'w3' }));
  assert.equal(held.topicId, null);
  assert.deepEqual(
    store.pendingItems(10).map((item) => item.sourceRef),
    ['w2', 'w3'],
  );
});

test('a pipeline without a branch is an item to classify', () => {
  const item = collector.pipelineEnded(ended({ id: 'w4', branches: [] }));
  assert.equal(item.topicId, null);
});

test('the branch of a topic is the one of its project: another project’s topic does not take it, a topic without project does', () => {
  store.createTopic({ title: 'Ailleurs', projectId: other.id, sources: [{ kind: 'branch', ref: 'main' }] }, 1);
  const shared = store.createTopic({ title: 'Commun', projectId: null, sources: [{ kind: 'branch', ref: 'main' }] }, 2);
  const item = collector.pipelineEnded(ended({ id: 'w5', branches: ['main'] }));
  assert.equal(item.topicId, shared.id);
});

test('the end of a watch is stored once, whoever asks twice', () => {
  topic('Agenda', [{ kind: 'branch', ref: 'feat/agenda' }]);
  assert.ok(collector.pipelineEnded(ended()));
  assert.equal(collector.pipelineEnded(ended()), null);
  assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM topic_items').get().n, 1);
});

test('a deleted session does not stop its pipeline end from being kept', () => {
  const item = collector.pipelineEnded(ended({ id: 'w6', sessionId: 'gone', branches: [] }));
  assert.deepEqual([item.sessionId, item.projectId], [null, null]);
});

// The watcher reads the branch of what it follows, from the four forms of target.
const GITLAB = {
  'glab auth status': { stderr: '' },
  'glab api --hostname git.test projects/grp%2Fapp': { web_url: 'https://git.test/grp/app' },
};
const runnerFor = (entries) => async (tool, args) => {
  const key = [tool, ...args].join(' ');
  const entry = { ...GITLAB, ...entries }[key];
  if (entry === undefined) throw Object.assign(new Error(`404 ${key}`), { stdout: '', stderr: `404 ${key}` });
  return { stdout: entry.stdout ?? JSON.stringify(entry), stderr: entry.stderr ?? '' };
};
const delivery = { modes: () => ({ live: ['inject'], ended: [] }), post: async () => {} };
const typed = [];
const sessions = {
  writeInput: (sessionId, data) => {
    if (data !== '\r') typed.push({ sessionId, data });
    return true;
  },
  hasDraft: () => false,
  setPendingQuestions: () => {},
};
const glab = (path) => `glab api --hostname git.test projects/grp%2Fapp/${path}`;
const gh = (path) => `gh api --hostname github.com repos/o/r/${path}`;

test('a GitLab pipeline ends: the topics are told its ref and its text before the session', async () => {
  const entries = {
    [glab('pipelines/11')]: { id: 11, status: 'running', ref: 'feat/agenda', created_at: '2026-12-18T10:00:00Z' },
  };
  const endings = [];
  const watcher = new PipelineWatcher(db, sessions, delivery, {
    run: runnerFor(entries),
    intervalMs: 0,
    file: join(root, 'watches-gl.json'),
    onEnded: (event) => endings.push({ event, typedBefore: typed.length }),
  });
  typed.length = 0;
  await watcher.add('live', { url: 'https://git.test/grp/app/-/pipelines/11' });
  await watcher.poll();
  assert.equal(endings.length, 0, 'not finished: nothing to tell');
  const finished = {
    id: 11,
    status: 'success',
    ref: 'feat/agenda',
    duration: 42,
    web_url: 'https://git.test/grp/app/-/pipelines/11',
  };
  const runner = runnerFor({ [glab('pipelines/11')]: finished });
  watcher.run = runner;
  await watcher.poll();
  assert.equal(endings.length, 1);
  const [{ event, typedBefore }] = endings;
  assert.deepEqual(event.branches, ['feat/agenda']);
  assert.equal(event.sessionId, 'live');
  assert.equal(event.url, 'https://git.test/grp/app/-/pipelines/11');
  assert.equal(event.text, typed[0].data, 'the text the session gets');
  assert.equal(typedBefore, 0, 'told before the session');
  assert.equal(event.id, watcher.allFinished()[0].id);
  assert.equal(event.endedAt, watcher.allFinished()[0].endedAt);
});

test('the branches of an observation come from the ref of a pipeline, the head of a run, the source of a request, the head of a pull request', async () => {
  const cases = [
    {
      url: 'https://git.test/grp/app/-/pipelines/11',
      running: { [glab('pipelines/11')]: { id: 11, status: 'running', ref: 'feat/pipeline' } },
      done: { [glab('pipelines/11')]: { id: 11, status: 'success', ref: 'feat/pipeline' } },
      branches: ['feat/pipeline'],
    },
    {
      url: 'https://git.test/grp/app/-/merge_requests/3',
      running: {
        [glab('merge_requests/3')]: {
          iid: 3,
          sha: 'abc',
          source_branch: 'feat/mr',
          head_pipeline: { id: 12, sha: 'abc' },
        },
        [glab('pipelines/12')]: { id: 12, status: 'running', ref: 'refs/merge-requests/3/head' },
      },
      done: { [glab('pipelines/12')]: { id: 12, status: 'success', ref: 'refs/merge-requests/3/head' } },
      branches: ['feat/mr'],
    },
    {
      url: 'https://github.com/o/r/actions/runs/5',
      running: { [gh('actions/runs/5')]: { id: 5, name: 'CI', status: 'in_progress', head_branch: 'feat/run' } },
      done: {
        [gh('actions/runs/5')]: {
          id: 5,
          name: 'CI',
          status: 'completed',
          conclusion: 'success',
          head_branch: 'feat/run',
        },
      },
      branches: ['feat/run'],
    },
    {
      url: 'https://github.com/o/r/pull/9',
      running: {
        [gh('pulls/9')]: { head: { sha: 'cafe000', ref: 'feat/pull' } },
        [gh('actions/runs?head_sha=cafe000&per_page=100')]: {
          workflow_runs: [{ id: 6, name: 'CI', status: 'in_progress', head_branch: 'feat/pull' }],
        },
      },
      done: {
        [gh('actions/runs?head_sha=cafe000&per_page=100')]: {
          workflow_runs: [{ id: 6, name: 'CI', status: 'completed', conclusion: 'success', head_branch: 'feat/pull' }],
        },
      },
      branches: ['feat/pull'],
    },
    {
      url: 'https://github.com/o/r/actions/runs/5',
      running: { [gh('actions/runs/5')]: { id: 5, name: 'CI', status: 'in_progress', head_branch: null } },
      done: {
        [gh('actions/runs/5')]: { id: 5, name: 'CI', status: 'completed', conclusion: 'success', head_branch: '' },
      },
      branches: [],
    },
  ];
  for (const { url, running, done, branches } of cases) {
    const endings = [];
    const watcher = new PipelineWatcher(db, sessions, delivery, {
      run: runnerFor(running),
      intervalMs: 0,
      file: join(root, `watches-${Math.random()}.json`),
      onEnded: (event) => endings.push(event),
    });
    const added = await watcher.add('live', { url });
    assert.equal(added.finished, false, url);
    watcher.run = runnerFor({ ...running, ...done });
    await watcher.poll();
    assert.equal(endings.length, 1, url);
    assert.deepEqual(endings[0].branches, branches, url);
  }
});

test('a turn end is one contribution of each active topic the session is subscribed to, whatever they accept from a batch', () => {
  const first = topic('Premier', [], { accepts: ['slack'] });
  const second = topic('Second', []);
  const archived = topic('Archivé', []);
  const unrelated = topic('Autre', []);
  for (const followed of [first, second, archived]) store.subscribe(followed.id, 'live', 0, clock);
  store.updateTopic(archived.id, { status: 'archived' }, clock);
  const items = collector.turnEnded('live', '  Terminé : le flux ICS lit tout.  ', 1_799_999_500_000);
  assert.deepEqual(
    items.map((item) => item.topicId),
    [first.id, second.id],
  );
  const [item] = items;
  assert.deepEqual(
    [item.source, item.text, item.attachMode, item.sessionId, item.projectId, item.occurredAt],
    ['turn', 'Terminé : le flux ICS lit tout.', 'session', 'live', project.id, 1_799_999_500_000],
  );
  assert.equal(new Set(items.map((entry) => entry.sourceRef)).size, 2, 'one reference per topic');
  assert.deepEqual(store.topicItems(unrelated.id), []);
  assert.equal(store.pendingItems(10).length, 0);
});

test('a turn end with no message, or of a session subscribed to nothing, is nothing', () => {
  const followed = topic('Premier', []);
  store.subscribe(followed.id, 'live', 0, clock);
  assert.deepEqual(collector.turnEnded('live', null), []);
  assert.deepEqual(collector.turnEnded('live', '   \n'), []);
  assert.deepEqual(collector.turnEnded('autre', 'dit quelque chose'), []);
  assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM topic_items').get().n, 0);
});

test('the same turn end told twice is stored once, and a later turn is another contribution', () => {
  const followed = topic('Premier', []);
  store.subscribe(followed.id, 'live', 0, clock);
  assert.equal(collector.turnEnded('live', 'un', 1000).length, 1);
  assert.equal(collector.turnEnded('live', 'un', 1000).length, 0);
  assert.equal(collector.turnEnded('live', 'deux', 2000).length, 1);
  assert.equal(store.topicItems(followed.id).length, 2);
});

test('a task done joins the topic it is linked to, and is not kept when no topic follows it', async () => {
  const unsubscribe = db.onTaskChange((change) => collector.taskChanged(change));
  try {
    const task = db.createTask(project.id, 'Lire le flux ICS', null);
    const lonely = db.createTask(project.id, 'Sans topic', null);
    const followed = topic('Agenda', [{ kind: 'task', ref: task.id }]);
    db.updateTask(task.id, { text: 'Lire le flux ICS (v2)' });
    assert.deepEqual(store.topicItems(followed.id), [], 'a change of text is no contribution');
    db.updateTask(task.id, { status: 'done' });
    db.updateTask(lonely.id, { status: 'done' });
    const [item] = store.topicItems(followed.id);
    assert.deepEqual(
      [item.source, item.text, item.attachMode, item.projectId],
      ['task', 'Tâche terminée : Lire le flux ICS (v2)', 'task', project.id],
    );
    assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM topic_items').get().n, 1, 'nothing left to classify');
    await new Promise((resolve) => setTimeout(resolve, 5));
    db.updateTask(task.id, { status: 'todo' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    db.updateTask(task.id, { status: 'done' });
    assert.equal(store.topicItems(followed.id).length, 2, 'done again is another contribution');
  } finally {
    unsubscribe();
  }
});

test('linking a task is a contribution of the topic, once', () => {
  const task = db.createTask(project.id, 'Écrire la spec', null);
  const followed = topic('Agenda', []);
  const item = collector.taskLinked(followed.id, task);
  assert.deepEqual([item.text, item.attachMode, item.topicId], ['Tâche liée : Écrire la spec', 'task', followed.id]);
  assert.equal(collector.taskLinked(followed.id, task), null);
  collector.taskChanged({ kind: 'done', task: { ...task, status: 'done' }, dependents: [] });
  assert.equal(store.topicItems(followed.id).length, 1, 'a task nobody follows by source is not kept when done');
  store.addSource(followed.id, { kind: 'task', ref: task.id }, clock);
  collector.taskChanged({ kind: 'done', task: { ...task, status: 'done' }, dependents: [] });
  assert.equal(store.topicItems(followed.id).length, 2, 'the link and the end are two contributions');
});

test('the note of a meeting is stored with its title, attached to the topic that follows the meeting', () => {
  const followed = topic('Agenda', [{ kind: 'meeting', ref: 'cal-1' }]);
  const { note, item } = collector.meetingNote({
    eventKey: 'cal-1',
    title: 'Point agenda',
    start: 1_799_000_000_000,
    text: 'D1 : lundi',
  });
  assert.deepEqual([note.eventKey, note.title, note.text], ['cal-1', 'Point agenda', 'D1 : lundi']);
  assert.deepEqual(
    [item.source, item.sourceRef, item.text, item.occurredAt, item.projectId, item.topicId, item.attachMode],
    ['meeting', `note:${note.id}`, 'Point agenda\nD1 : lundi', 1_799_000_000_000, null, followed.id, 'meeting'],
  );
});

test('the note of a meeting nobody follows waits for a batch', () => {
  const { item } = collector.meetingNote({ eventKey: 'cal-2', title: 'Revue', start: 1, text: 'rien' });
  assert.deepEqual([item.topicId, item.attachMode], [null, null]);
  assert.equal(store.pendingItems(10).length, 1);
});

test('a note written again keeps its item, changes its text, and counts as a new contribution of its topic', () => {
  const followed = topic('Agenda', [{ kind: 'meeting', ref: 'cal-1' }]);
  const first = collector.meetingNote({ eventKey: 'cal-1', title: 'Point', start: 5, text: 'un' });
  clock += 60_000;
  changes = 0;
  const again = collector.meetingNote({ eventKey: 'cal-1', title: 'Point', start: 5, text: 'un, deux' });
  assert.equal(again.note.id, first.note.id);
  assert.equal(again.item.id, first.item.id);
  assert.equal(again.item.text, 'Point\nun, deux');
  assert.equal(store.topicItems(followed.id).length, 1);
  assert.equal(store.getTopic(followed.id).lastContributionAt, clock);
  assert.ok(changes > 0);
  changes = 0;
  collector.meetingNote({ eventKey: 'cal-1', title: 'Point', start: 5, text: 'un, deux' });
  assert.equal(changes, 0, 'the same text is nothing new');
});

test('what fails while a pipeline end, a turn end or a note is read is kept for the screen and never thrown', () => {
  const followed = topic('Premier', []);
  store.subscribe(followed.id, 'live', 0, clock);
  const failing = (object, name) => {
    const original = object[name];
    object[name] = () => {
      throw new Error(`${name} en panne`);
    };
    return () => {
      object[name] = original;
    };
  };
  let restore = failing(db, 'getSession');
  try {
    assert.equal(collector.pipelineEnded(ended({ id: 'w9' })), null);
  } finally {
    restore();
  }
  restore = failing(store, 'subscribedTopics');
  try {
    assert.deepEqual(collector.turnEnded('live', 'dit quelque chose'), []);
  } finally {
    restore();
  }
  restore = failing(store, 'findItem');
  try {
    const { note, item } = collector.meetingNote({ eventKey: 'cal-9', title: 'x', start: 1, text: 'y' });
    assert.equal(item, null);
    assert.equal(note.eventKey, 'cal-9', 'the note itself was saved');
  } finally {
    restore();
  }
  assert.deepEqual(collector.errors.map((entry) => [entry.source, entry.message]).reverse(), [
    ['ci', 'getSession en panne'],
    ['turn', 'subscribedTopics en panne'],
    ['meeting', 'findItem en panne'],
  ]);
  assert.equal(logged.length, 3);
});

test('a note that cannot be saved is an error for the one who saves it', () => {
  const original = store.saveNote;
  store.saveNote = () => {
    throw new Error('disque plein');
  };
  try {
    assert.throws(() => collector.meetingNote({ eventKey: 'cal-3', title: 'x', start: 1, text: 'y' }), /disque plein/);
  } finally {
    store.saveNote = original;
  }
});

// Tracked files, with a real repository.
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.test', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    encoding: 'utf8',
  });
const commit = (file, content, message, date) => {
  writeFileSync(join(repo, file), content);
  git('add', file);
  execFileSync('git', ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.test', 'commit', '-q', '-m', message], {
    cwd: repo,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_COMMITTER_DATE: date,
      GIT_AUTHOR_DATE: date,
    },
  });
};
const commitsOn = (file) => git('log', '--format=%H', '--', file).trim().split('\n').length;
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();

test('the commits on a file a topic follows are its contributions; the ones on other files are not', async () => {
  git('init', '-q', '-b', 'master');
  const since = Date.now() - 10 * 3_600_000;
  const followed = topic('Agenda', [{ kind: 'file', ref: 'SPEC.md' }]);
  db.connection.prepare('UPDATE topic_sources SET created_at = ?').run(since);
  commit('SPEC.md', 'a', 'docs: first spec', ago(5));
  commit('OTHER.md', 'b', 'docs: unrelated', ago(4));
  commit('SPEC.md', 'c', 'docs: second spec', ago(3));
  assert.equal(await collector.collectFiles(), 2);
  const items = store.topicItems(followed.id);
  assert.deepEqual(items.map((item) => item.text.replace(/^Commit [0-9a-f]{8}/, 'Commit')).reverse(), [
    'Commit sur SPEC.md : docs: first spec',
    'Commit sur SPEC.md : docs: second spec',
  ]);
  assert.deepEqual(
    [items[0].source, items[0].author, items[0].attachMode, items[0].projectId, items[0].url],
    ['file', 'Alice', 'file', project.id, null],
  );
  assert.ok(items[0].occurredAt > since);
});

test('one commit that touches two followed files is two contributions', async () => {
  const followed = topic('Agenda', [
    { kind: 'file', ref: 'SPEC.md' },
    { kind: 'file', ref: 'OTHER.md' },
  ]);
  db.connection.prepare('UPDATE topic_sources SET created_at = ?').run(Date.now() - 20 * 3_600_000);
  writeFileSync(join(repo, 'SPEC.md'), 'both');
  writeFileSync(join(repo, 'OTHER.md'), 'both');
  git('add', 'SPEC.md', 'OTHER.md');
  execFileSync(
    'git',
    ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.test', 'commit', '-q', '-m', 'docs: both'],
    {
      cwd: repo,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    },
  );
  await collector.collectFiles();
  const both = store.topicItems(followed.id).filter((item) => item.text.endsWith('docs: both'));
  assert.deepEqual(both.map((item) => item.text.replace(/^Commit [0-9a-f]{8}/, 'Commit')).sort(), [
    'Commit sur OTHER.md : docs: both',
    'Commit sur SPEC.md : docs: both',
  ]);
});

test('reading again stores nothing twice, and a new commit is picked up', async () => {
  const followed = topic('Agenda', [{ kind: 'file', ref: 'SPEC.md' }]);
  db.connection.prepare('UPDATE topic_sources SET created_at = ?').run(Date.now() - 20 * 3_600_000);
  assert.equal(await collector.collectFiles(), commitsOn('SPEC.md'), 'the commits of the previous tests, now followed');
  assert.equal(await collector.collectFiles(), 0);
  commit('SPEC.md', 'd', 'docs: third spec', ago(0));
  assert.equal(await collector.collectFiles(), 1);
  assert.equal(store.topicItems(followed.id).length, commitsOn('SPEC.md'));
});

test('a file followed from now on does not bring in the commits that came before', async () => {
  const followed = topic('Agenda', [{ kind: 'file', ref: 'SPEC.md' }]);
  db.connection.prepare('UPDATE topic_sources SET created_at = ?').run(Date.now() + 60_000);
  assert.equal(await collector.collectFiles(), 0);
  assert.deepEqual(store.topicItems(followed.id), []);
});

test('the oldest topic of the project that follows the file since before the commit takes it, not one of another project', async () => {
  const abroad = store.createTopic(
    { title: 'Ailleurs', projectId: other.id, sources: [{ kind: 'file', ref: 'SPEC.md' }] },
    1,
  );
  const young = topic('Récent', [{ kind: 'file', ref: 'SPEC.md' }]);
  const old = topic('Ancien', [{ kind: 'file', ref: 'SPEC.md' }]);
  db.connection.prepare('UPDATE topic_sources SET created_at = ?').run(Date.now() - 20 * 3_600_000);
  db.connection
    .prepare('UPDATE topic_sources SET created_at = ? WHERE topic_id = ?')
    .run(Date.now() + 60_000, young.id);
  await collector.collectFiles();
  assert.equal(store.topicItems(old.id).length, commitsOn('SPEC.md'));
  assert.equal(store.topicItems(young.id).length, 0, 'it followed the file after those commits');
  assert.equal(store.topicItems(abroad.id).length, 0);
});

test('a topic without a project has no folder to read: its files are skipped, without error', async () => {
  store.createTopic({ title: 'Libre', projectId: null, sources: [{ kind: 'file', ref: 'SPEC.md' }] }, 1);
  assert.equal(await collector.collectFiles(), 0);
  assert.deepEqual(collector.errors, []);
});

test('a folder that is not a repository is an error kept for the screen, and the other projects are still read', async () => {
  const folder = join(root, 'plain');
  mkdirSync(folder);
  const plain = db.createProject('Brut', folder);
  store.createTopic({ title: 'Brut', projectId: plain.id, sources: [{ kind: 'file', ref: 'X.md' }] }, 1);
  const followed = topic('Agenda', [{ kind: 'file', ref: 'SPEC.md' }]);
  db.connection.prepare('UPDATE topic_sources SET created_at = ?').run(Date.now() - 20 * 3_600_000);
  assert.ok((await collector.collectFiles()) >= 3);
  assert.equal(collector.errors.length, 1);
  assert.equal(collector.errors[0].source, 'file');
  assert.equal(store.topicItems(followed.id).length >= 3, true);
  assert.equal(logged.length, 1);
});

test('the log is read from the last reading, less a day, and never before the file was followed', async () => {
  const seen = [];
  const watching = new TopicCollector(db, store, {
    settings: () => machine,
    now: () => clock,
    git: async (folder, args) => {
      seen.push({ folder, args });
      return '';
    },
  });
  topic('Agenda', [{ kind: 'file', ref: 'SPEC.md' }]);
  const followedAt = clock - 3 * 86_400_000;
  db.connection.prepare('UPDATE topic_sources SET created_at = ?').run(followedAt);
  await watching.collectFiles();
  assert.equal(seen[0].folder, repo);
  assert.equal(
    seen[0].args.find((arg) => arg.startsWith('--since=')),
    `--since=${new Date(followedAt).toISOString()}`,
  );
  assert.deepEqual(seen[0].args.slice(-2), ['--', 'SPEC.md']);
  clock += 2 * 3_600_000;
  await watching.collectFiles();
  assert.equal(
    seen[1].args.find((arg) => arg.startsWith('--since=')),
    `--since=${new Date(clock - 2 * 3_600_000 - 86_400_000).toISOString()}`,
  );
});
