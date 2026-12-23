import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';

// [SPEC-TP-9] The routes of the topics: what the owner reads and decides. Slack is configured (its reads are not made:
// the watches of the topics are the ones the notifier is asked for).
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-topic-routes-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
process.env.CEREBRO_SLACK_TOKEN = 'bot';
process.env.CEREBRO_SLACK_USER = 'UFRED';
process.env.CEREBRO_SLACK_USER_TOKEN = 'user';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { SlackNotifier, WatchError } = await import('../server/slack.ts');
const { buildServer } = await import('../server/index.ts');
const { relayableApiPath } = await import('../server/remotes.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { LOT_ERRORS_SHOWN, mergeErrors } = await import('../server/topic-routes.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
mock.method(SlackNotifier.prototype, 'poll', async () => {});
// What the notifier is asked for, with the real method behind it.
const watchCalls = [];
const originalAdd = SlackNotifier.prototype.addTopicWatch;
const originalRemove = SlackNotifier.prototype.removeTopicWatches;
mock.method(SlackNotifier.prototype, 'addTopicWatch', function (topicId, request) {
  watchCalls.push(['add', topicId, request.channel, request.threadTs]);
  return originalAdd.call(this, topicId, request);
});
mock.method(SlackNotifier.prototype, 'removeTopicWatches', function (topicId, ref) {
  watchCalls.push(['remove', topicId, ref]);
  return originalRemove.call(this, topicId, ref);
});

const THREAD = 'C0123ABC:1700000000.000100';
let app;
let db;
let store;
let project;

// Topics that were there before the server started: one active, one archived, each following a Slack thread.
let startCalls = [];
let restoredId;
let archivedId;

before(async () => {
  mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });
  const seed = new CerebroDatabase();
  const seeded = new TopicStore(seed);
  restoredId = seeded.createTopic({
    title: 'Déjà là',
    sources: [{ kind: 'slack', ref: 'C0RESTORED:1700000000.000200' }],
  }).id;
  archivedId = seeded.createTopic({ title: 'Rangé', sources: [{ kind: 'slack', ref: 'C0ARCHIVED' }] }).id;
  seeded.updateTopic(archivedId, { status: 'archived' });
  seed.close();
  app = await buildServer();
  startCalls = [...watchCalls];
  db = new CerebroDatabase();
  store = new TopicStore(db);
  project = db.createProject('Demo', root);
  db.createSession(
    {
      id: 'live',
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'live',
      status: 'idle',
      agentSessionId: 'fake',
    },
    'token-live',
  );
});

beforeEach(() => {
  for (const topic of store.listTopics()) store.deleteTopic(topic.id);
  db.connection.prepare('DELETE FROM topic_items').run();
  db.connection.prepare('DELETE FROM meeting_notes').run();
  db.setProjectTopicSettings(project.id, null);
  watchCalls.length = 0;
});

after(async () => {
  await app.close();
  db.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const call = async (method, url, payload) => {
  const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
  return { status: response.statusCode, body: response.body === '' ? null : response.json() };
};
const create = async (payload) => {
  const { status, body } = await call('POST', '/api/topics', payload);
  assert.equal(status, 201, JSON.stringify(body));
  return body;
};
const item = (over = {}) =>
  store.addItem({ source: 'slack', text: 'un message', occurredAt: 1000, ...over }, Date.now() + 100).item;

test('at start-up, the active topics get back their Slack watches, the archived ones none', () => {
  assert.deepEqual(startCalls, [['add', restoredId, 'C0RESTORED', '1700000000.000200']]);
  assert.notEqual(archivedId, undefined);
});

test('a topic is created with what the project asks of a new one, and listed with its counts', async () => {
  db.setProjectTopicSettings(project.id, {
    sources: ['slack', 'prompt'],
    threshold: 0.6,
    keepUnclassifiedDays: 10,
    injectNews: false,
  });
  const topic = await create({
    title: 'Agenda Outlook',
    description: ' Le flux ',
    projectId: project.id,
    keywords: ['ics', 'ics', ' agenda '],
  });
  assert.deepEqual(
    [
      topic.slug,
      topic.threshold,
      topic.accepts,
      topic.keywords,
      topic.status,
      topic.followed,
      topic.items,
      topic.unseen,
      topic.subscribers,
      topic.description,
    ],
    ['agenda-outlook', 0.6, ['slack', 'prompt'], ['ics', 'agenda'], 'active', true, 0, 0, [], 'Le flux'],
  );
  const own = await create({
    title: 'Choisi',
    projectId: project.id,
    threshold: 0.9,
    accepts: ['turn'],
    followed: false,
  });
  assert.deepEqual(
    [own.threshold, own.accepts, own.followed],
    [0.9, ['turn'], false],
    'what is given wins over the project',
  );
  const bare = await create({ title: 'Sans projet' });
  assert.deepEqual([bare.threshold, bare.projectId, bare.accepts.length], [0.75, null, 5]);
  const list = await call('GET', '/api/topics');
  assert.deepEqual(list.body.topics.map((entry) => entry.title).sort(), ['Agenda Outlook', 'Choisi', 'Sans projet']);
  assert.equal(list.body.unclassified, 0);
});

test('a request that is wrong is refused with what is wrong, and creates nothing', async () => {
  const refused = async (payload, status, pattern) => {
    const { status: got, body } = await call('POST', '/api/topics', payload);
    assert.equal(got, status, JSON.stringify(payload));
    assert.match(body.error, pattern);
  };
  await refused({}, 400, /titre est requis/);
  await refused({ title: '  ' }, 400, /titre compte/);
  await refused({ title: 'x'.repeat(121) }, 400, /titre compte/);
  await refused({ title: 'A', colour: 'red' }, 400, /Champ inconnu : colour/);
  await refused({ title: 'A', threshold: 0 }, 400, /seuil/);
  await refused({ title: 'A', accepts: ['file'] }, 400, /sources acceptées/);
  await refused({ title: 'A', keywords: 'x' }, 400, /mots-clés/);
  await refused({ title: 'A', sources: [{ kind: 'slack', ref: 'pas un canal' }] }, 400, /Source Slack|source Slack/);
  await refused({ title: 'A', sources: [{ kind: 'file', ref: '../secret' }] }, 400, /chemin relatif/);
  await refused({ title: 'A', sources: [{ kind: 'file', ref: 'SPEC.md' }] }, 400, /sans projet/);
  await refused({ title: 'A', projectId: 'inconnu' }, 404, /Projet introuvable/);
  await refused({ title: 'A', sources: [{ kind: 'task', ref: 'inconnue' }] }, 404, /Tâche introuvable/);
  assert.deepEqual(store.listTopics(), []);
});

test('a Slack thread followed from the creation is watched for the topic, and a Slack that cannot be read refuses it', async () => {
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'slack', ref: THREAD }] });
  assert.deepEqual(watchCalls, [['add', topic.id, 'C0123ABC', '1700000000.000100']]);
  assert.deepEqual(topic.sources, [{ kind: 'slack', ref: THREAD }]);
  const requiring = mock.method(SlackNotifier.prototype, 'requireWatches', () => {
    throw new WatchError(503, 'Slack n’est pas configuré');
  });
  try {
    const refused = await call('POST', '/api/topics', { title: 'Autre', sources: [{ kind: 'slack', ref: 'C9' }] });
    assert.equal(refused.status, 503);
    assert.match(refused.body.error, /Slack/);
  } finally {
    requiring.mock.restore();
  }
  assert.deepEqual(
    store.listTopics().map((entry) => entry.title),
    ['Agenda'],
    'the topic that could not follow its source was not created',
  );
});

test('a Slack that cannot be read refuses a Slack source before anything is changed, and does not matter for the others', async () => {
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'branch', ref: 'main' }] });
  const requiring = mock.method(SlackNotifier.prototype, 'requireWatches', () => {
    throw new WatchError(503, 'Slack n’est pas configuré');
  });
  try {
    const refused = await call('PATCH', `/api/topics/${topic.id}`, { sources: [{ kind: 'slack', ref: THREAD }] });
    assert.equal(refused.status, 503);
    assert.deepEqual(
      store.getTopic(topic.id).sources,
      [{ kind: 'branch', ref: 'main' }],
      'the sources are as they were',
    );
    assert.deepEqual(watchCalls, []);
    const fine = await call('POST', '/api/topics', { title: 'Sans Slack', sources: [{ kind: 'branch', ref: 'dev' }] });
    assert.equal(fine.status, 201);
    const edited = await call('PATCH', `/api/topics/${topic.id}`, { sources: [{ kind: 'branch', ref: 'dev' }] });
    assert.equal(edited.status, 200);
  } finally {
    requiring.mock.restore();
  }
});

test('a source the topic already follows is not asked again: a branch is stopped while Slack cannot be read', async () => {
  const topic = await create({
    title: 'Agenda',
    sources: [
      { kind: 'slack', ref: THREAD },
      { kind: 'branch', ref: 'main' },
    ],
  });
  const requiring = mock.method(SlackNotifier.prototype, 'requireWatches', () => {
    throw new WatchError(503, 'Slack n’est pas configuré');
  });
  try {
    const stopped = await call('PATCH', `/api/topics/${topic.id}`, { sources: [{ kind: 'slack', ref: THREAD }] });
    assert.equal(stopped.status, 200);
    assert.deepEqual(store.getTopic(topic.id).sources, [{ kind: 'slack', ref: THREAD }]);
    const added = await call('PATCH', `/api/topics/${topic.id}`, {
      sources: [
        { kind: 'slack', ref: THREAD },
        { kind: 'slack', ref: 'C9' },
      ],
    });
    assert.equal(added.status, 503, 'a Slack source that is new still needs a Slack that can be read');
    assert.deepEqual(store.getTopic(topic.id).sources, [{ kind: 'slack', ref: THREAD }]);
  } finally {
    requiring.mock.restore();
  }
});

test('a topic can be archived and deleted when Slack cannot be read, but not brought back with its Slack sources', async () => {
  const kept = await create({ title: 'Gardé', sources: [{ kind: 'slack', ref: THREAD }] });
  const gone = await create({ title: 'Supprimé', sources: [{ kind: 'slack', ref: 'C0123ABD' }] });
  const requiring = mock.method(SlackNotifier.prototype, 'requireWatches', () => {
    throw new WatchError(503, 'Slack n’est pas configuré');
  });
  try {
    const archived = await call('PATCH', `/api/topics/${kept.id}`, { status: 'archived' });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.status, 'archived');
    const back = await call('PATCH', `/api/topics/${kept.id}`, { status: 'active' });
    assert.equal(back.status, 503);
    assert.equal(store.getTopic(kept.id).status, 'archived', 'nothing was changed');
    assert.equal((await call('PATCH', `/api/topics/${kept.id}`, { description: 'x' })).status, 200);
    assert.equal((await call('DELETE', `/api/topics/${gone.id}`)).status, 204);
  } finally {
    requiring.mock.restore();
  }
  assert.deepEqual(store.getTopic(gone.id), null);
});

test('a source whose watch cannot be made leaves nothing behind', async () => {
  const adding = mock.method(SlackNotifier.prototype, 'addTopicWatch', () => {
    throw new WatchError(502, 'Slack ne répond pas');
  });
  try {
    const refused = await call('POST', '/api/topics', { title: 'Perdu', sources: [{ kind: 'slack', ref: 'C9' }] });
    assert.equal(refused.status, 502);
  } finally {
    adding.mock.restore();
  }
  assert.deepEqual(store.listTopics(), []);
});

test('the list takes the topics of one status, counts what is new since the owner opened a topic, and lists its sessions', async () => {
  const first = await create({ title: 'Premier' });
  const second = await create({ title: 'Second' });
  await call('PATCH', `/api/topics/${second.id}`, { status: 'archived' });
  store.subscribe(first.id, 'live', 0, 10);
  item({ sourceRef: 'a', topicId: first.id });
  item({ sourceRef: 'b', topicId: first.id, source: 'prompt' });
  item({ sourceRef: 'c' });
  const active = (await call('GET', '/api/topics')).body;
  assert.deepEqual(active.topics[0].bySource, { slack: 1, prompt: 1 }, 'the contributions by source');
  assert.deepEqual(
    active.topics.map((entry) => [entry.title, entry.items, entry.unseen, entry.subscribers]),
    [['Premier', 2, 2, ['live']]],
  );
  assert.equal(active.unclassified, 1);
  assert.deepEqual(
    (await call('GET', '/api/topics?status=archived')).body.topics.map((entry) => entry.title),
    ['Second'],
  );
  assert.equal((await call('GET', '/api/topics?status=all')).body.topics.length, 2);
  assert.equal((await call('GET', '/api/topics?status=oops')).status, 400);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const seen = await call('POST', `/api/topics/${first.id}/seen`);
  assert.deepEqual([seen.status, seen.body.unseen, seen.body.items], [200, 0, 2]);
  assert.equal((await call('POST', '/api/topics/inconnu/seen')).status, 404);
});

test('a topic is read, and one that is not there is 404', async () => {
  const topic = await create({ title: 'Agenda' });
  const read = await call('GET', `/api/topics/${topic.id}`);
  assert.deepEqual([read.status, read.body.title], [200, 'Agenda']);
  assert.equal((await call('GET', '/api/topics/inconnu')).status, 404);
});

test('a topic is edited field by field; a wrong field or an empty request is refused', async () => {
  const topic = await create({ title: 'Agenda', projectId: project.id });
  const patched = await call('PATCH', `/api/topics/${topic.id}`, {
    title: 'Agenda Outlook',
    description: 'Le flux ICS',
    keywords: ['ics'],
    threshold: 0.9,
    followed: false,
    accepts: ['slack'],
  });
  assert.equal(patched.status, 200);
  assert.deepEqual(
    [
      patched.body.title,
      patched.body.description,
      patched.body.keywords,
      patched.body.threshold,
      patched.body.followed,
      patched.body.accepts,
    ],
    ['Agenda Outlook', 'Le flux ICS', ['ics'], 0.9, false, ['slack']],
  );
  assert.equal((await call('PATCH', `/api/topics/${topic.id}`, {})).status, 400);
  assert.equal((await call('PATCH', `/api/topics/${topic.id}`, { status: 'gone' })).status, 400);
  assert.equal((await call('PATCH', `/api/topics/${topic.id}`, { id: 'x' })).status, 400);
  assert.equal((await call('PATCH', '/api/topics/inconnu', { title: 'x' })).status, 404);
});

test('the sources of a topic are the list it is given: added ones are followed, removed ones stop, Slack ones are watched', async () => {
  const topic = await create({ title: 'Agenda', projectId: project.id, sources: [{ kind: 'branch', ref: 'feat/a' }] });
  const task = db.createTask(project.id, 'Lire le flux', null);
  const changed = await call('PATCH', `/api/topics/${topic.id}`, {
    sources: [
      { kind: 'slack', ref: THREAD },
      { kind: 'file', ref: 'SPEC.md' },
      { kind: 'task', ref: task.id },
    ],
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.sources.map((source) => source.kind).sort(), ['file', 'slack', 'task']);
  assert.deepEqual(watchCalls, [['add', topic.id, 'C0123ABC', '1700000000.000100']]);
  assert.deepEqual(
    store.topicItems(topic.id).map((entry) => [entry.source, entry.text, entry.attachMode]),
    [['task', 'Tâche liée : Lire le flux', 'task']],
    'linking a task is a contribution',
  );
  watchCalls.length = 0;
  const trimmed = await call('PATCH', `/api/topics/${topic.id}`, { sources: [{ kind: 'branch', ref: 'feat/b' }] });
  assert.deepEqual(trimmed.body.sources, [{ kind: 'branch', ref: 'feat/b' }]);
  assert.equal(watchCalls.length, 1);
  assert.equal(watchCalls[0][0], 'remove');
});

test('a project that does not exist is refused when a topic is moved to it', async () => {
  const topic = await create({ title: 'Agenda' });
  const refused = await call('PATCH', `/api/topics/${topic.id}`, { projectId: 'inconnu' });
  assert.equal(refused.status, 404);
  assert.match(refused.body.error, /Projet introuvable/);
  assert.equal(store.getTopic(topic.id).projectId, null);
  const moved = await call('PATCH', `/api/topics/${topic.id}`, { projectId: project.id });
  assert.equal(moved.body.projectId, project.id);
});

test('a source is the same as another only by its kind and its reference together', async () => {
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'branch', ref: 'x' }] });
  const sameKind = await call('PATCH', `/api/topics/${topic.id}`, { sources: [{ kind: 'branch', ref: 'y' }] });
  assert.deepEqual(sameKind.body.sources, [{ kind: 'branch', ref: 'y' }]);
  const sameRef = await call('PATCH', `/api/topics/${topic.id}`, { sources: [{ kind: 'meeting', ref: 'y' }] });
  assert.deepEqual(sameRef.body.sources, [{ kind: 'meeting', ref: 'y' }]);
});

test('only a task source links a task: another source whose reference is a task id links nothing', async () => {
  const task = db.createTask(project.id, 'Lire le flux', null);
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'meeting', ref: task.id }] });
  assert.deepEqual(store.topicItems(topic.id), []);
});

test('a source that cannot be followed refuses the whole change', async () => {
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'branch', ref: 'main' }] });
  const refused = await call('PATCH', `/api/topics/${topic.id}`, {
    sources: [
      { kind: 'branch', ref: 'dev' },
      { kind: 'file', ref: 'SPEC.md' },
    ],
  });
  assert.equal(refused.status, 400);
  assert.deepEqual(store.getTopic(topic.id).sources, [{ kind: 'branch', ref: 'main' }], 'nothing was changed');
  const withProject = await create({
    title: 'Avec projet',
    projectId: project.id,
    sources: [{ kind: 'file', ref: 'A.md' }],
  });
  const detached = await call('PATCH', `/api/topics/${withProject.id}`, { projectId: null });
  assert.equal(detached.status, 400, 'a topic that follows a file keeps its project');
  assert.equal(store.getTopic(withProject.id).projectId, project.id);
  const listed = await call('PATCH', `/api/topics/${withProject.id}`, {
    projectId: null,
    sources: [{ kind: 'file', ref: 'A.md' }],
  });
  assert.equal(listed.status, 400, 'a file already followed is asked again when the project goes');
  assert.equal(store.getTopic(withProject.id).projectId, project.id);
});

test('a channel followed as a whole is watched once, however often the topic is changed', async () => {
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'slack', ref: 'C0123ABC' }] });
  await call('PATCH', `/api/topics/${topic.id}`, { description: 'un' });
  await call('PATCH', `/api/topics/${topic.id}`, { description: 'deux' });
  assert.deepEqual(watchCalls, [['add', topic.id, 'C0123ABC', null]]);
});

test('archiving a topic stops its watches, and bringing it back starts them again', async () => {
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'slack', ref: THREAD }] });
  watchCalls.length = 0;
  const archived = await call('PATCH', `/api/topics/${topic.id}`, { status: 'archived' });
  assert.equal(archived.body.status, 'archived');
  assert.equal(watchCalls[0][0], 'remove');
  watchCalls.length = 0;
  await call('PATCH', `/api/topics/${topic.id}`, { status: 'active' });
  assert.deepEqual(watchCalls, [['add', topic.id, 'C0123ABC', '1700000000.000100']]);
});

test('deleting a topic stops its watches and removes its contributions', async () => {
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'slack', ref: THREAD }] });
  item({ sourceRef: 'a', topicId: topic.id });
  watchCalls.length = 0;
  assert.equal((await call('DELETE', `/api/topics/${topic.id}`)).status, 204);
  assert.equal(watchCalls[0][0], 'remove');
  assert.equal(store.getTopic(topic.id), null);
  assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM topic_items').get().n, 0);
  assert.equal((await call('DELETE', `/api/topics/${topic.id}`)).status, 404);
});

test('merging passes the contributions, sources and subscribers to the other topic and archives this one with a link', async () => {
  const from = await create({
    title: 'Ancien',
    sources: [
      { kind: 'slack', ref: THREAD },
      { kind: 'branch', ref: 'feat/a' },
    ],
  });
  const into = await create({ title: 'Nouveau', sources: [{ kind: 'branch', ref: 'feat/a' }] });
  item({ sourceRef: 'a', topicId: from.id });
  store.subscribe(from.id, 'live', 3, 10);
  watchCalls.length = 0;
  const merged = await call('POST', `/api/topics/${from.id}/merge`, { into: into.id });
  assert.equal(merged.status, 200);
  assert.deepEqual(
    [
      merged.body.id,
      merged.body.items,
      merged.body.subscribers,
      merged.body.sources.map((source) => source.kind).sort(),
    ],
    [into.id, 1, ['live'], ['branch', 'slack']],
  );
  const old = store.getTopic(from.id);
  assert.deepEqual([old.status, old.mergedInto, old.sources], ['archived', into.id, []]);
  assert.deepEqual(
    watchCalls.map((entry) => [entry[0], entry[1]]),
    [
      ['remove', from.id],
      ['add', into.id],
    ],
  );
});

test('a merge that makes no sense is refused', async () => {
  const first = await create({ title: 'Premier' });
  const second = await create({ title: 'Second' });
  await call('PATCH', `/api/topics/${second.id}`, { status: 'archived' });
  assert.equal((await call('POST', `/api/topics/${first.id}/merge`, {})).status, 400);
  assert.equal((await call('POST', `/api/topics/${first.id}/merge`, { into: first.id })).status, 409);
  assert.equal((await call('POST', `/api/topics/${first.id}/merge`, { into: second.id })).status, 409);
  assert.equal((await call('POST', `/api/topics/${first.id}/merge`, { into: 'inconnu' })).status, 404);
  assert.equal((await call('POST', '/api/topics/inconnu/merge', { into: first.id })).status, 404);
});

test('the chronology of a topic is served by pages, newest first, from where the last page stopped, by source', async () => {
  const topic = await create({ title: 'Agenda' });
  for (let i = 0; i < 5; i++) item({ sourceRef: `s${i}`, topicId: topic.id, occurredAt: 1000 + (i < 2 ? 0 : i) });
  item({ source: 'ci', sourceRef: 'ci', topicId: topic.id, occurredAt: 500 });
  const first = (await call('GET', `/api/topics/${topic.id}/items?limit=2`)).body;
  assert.deepEqual(
    first.items.map((entry) => entry.sourceRef),
    ['s4', 's3'],
  );
  assert.ok(first.next);
  const second = (await call('GET', `/api/topics/${topic.id}/items?limit=2&before=${first.next}`)).body;
  assert.deepEqual(
    second.items.map((entry) => entry.sourceRef),
    ['s2', 's1'],
  );
  const third = (await call('GET', `/api/topics/${topic.id}/items?limit=2&before=${second.next}`)).body;
  assert.deepEqual(
    third.items.map((entry) => entry.sourceRef),
    ['s0', 'ci'],
  );
  assert.equal(third.next, null);
  const ci = (await call('GET', `/api/topics/${topic.id}/items?source=ci`)).body;
  assert.deepEqual(
    ci.items.map((entry) => entry.sourceRef),
    ['ci'],
  );
  assert.equal((await call('GET', `/api/topics/${topic.id}/items?source=mail`)).status, 400);
  assert.equal((await call('GET', `/api/topics/${topic.id}/items?limit=0`)).status, 400);
  assert.equal((await call('GET', `/api/topics/${topic.id}/items?limit=201`)).status, 400);
  assert.equal((await call('GET', `/api/topics/${topic.id}/items?before=abc`)).status, 400);
  assert.equal((await call('GET', '/api/topics/inconnu/items')).status, 404);
});

test('the items to classify are listed, attached by hand to a topic, or ignored', async () => {
  const topic = await create({ title: 'Agenda' });
  const archived = await create({ title: 'Archivé' });
  await call('PATCH', `/api/topics/${archived.id}`, { status: 'archived' });
  const loose = item({ sourceRef: 'a' });
  const other = item({ sourceRef: 'b' });
  const held = item({ sourceRef: 'c', topicId: topic.id });
  assert.equal((await call('GET', '/api/topic-items')).status, 400);
  const waiting = (await call('GET', '/api/topic-items?unclassified=1')).body;
  assert.deepEqual(waiting.map((entry) => entry.id).sort(), [loose.id, other.id].sort());
  assert.equal((await call('POST', `/api/topic-items/${loose.id}/attach`, {})).status, 400);
  assert.equal((await call('POST', `/api/topic-items/${loose.id}/attach`, { topicId: 'inconnu' })).status, 404);
  assert.equal((await call('POST', `/api/topic-items/${loose.id}/attach`, { topicId: archived.id })).status, 409);
  assert.equal((await call('POST', '/api/topic-items/inconnu/attach', { topicId: topic.id })).status, 404);
  const attached = await call('POST', `/api/topic-items/${loose.id}/attach`, { topicId: topic.id });
  assert.deepEqual([attached.status, attached.body.topicId, attached.body.attachMode], [200, topic.id, 'manual']);
  assert.equal((await call('POST', `/api/topic-items/${loose.id}/attach`, { topicId: topic.id })).status, 409);
  assert.equal((await call('DELETE', `/api/topic-items/${held.id}`)).status, 409, 'a contribution is not ignored');
  assert.equal((await call('DELETE', `/api/topic-items/${other.id}`)).status, 204);
  assert.equal((await call('DELETE', `/api/topic-items/${other.id}`)).status, 404);
  assert.deepEqual((await call('GET', '/api/topic-items?unclassified=1')).body, []);
});

test('the note of a meeting is written, read back by its key, and edited in place', async () => {
  assert.equal((await call('GET', '/api/meetings/notes')).status, 400);
  assert.equal((await call('GET', '/api/meetings/notes?eventKey=cal-1')).status, 404);
  const topic = await create({ title: 'Agenda', sources: [{ kind: 'meeting', ref: 'cal-1' }] });
  const written = await call('POST', '/api/meetings/notes', {
    eventKey: 'cal-1',
    title: 'Point',
    start: 1_800_000_000_000,
    text: 'D1 : lundi',
  });
  assert.equal(written.status, 200);
  assert.deepEqual([written.body.note.text, written.body.topicId], ['D1 : lundi', topic.id]);
  const edited = await call('POST', '/api/meetings/notes', {
    eventKey: 'cal-1',
    title: 'Point',
    start: 1_800_000_000_000,
    text: 'D1 : mardi',
  });
  assert.equal(edited.body.note.id, written.body.note.id);
  assert.equal((await call('GET', '/api/meetings/notes?eventKey=cal-1')).body.note.text, 'D1 : mardi');
  assert.equal((await call('GET', '/api/meetings/notes?eventKey=%20cal-1%20')).status, 200, 'the key is trimmed');
  assert.equal((await call('GET', '/api/meetings/notes?eventKey=%20')).status, 400);
  assert.equal(store.topicItems(topic.id).length, 1);
  const refused = async (payload) =>
    assert.equal((await call('POST', '/api/meetings/notes', payload)).status, 400, JSON.stringify(payload));
  await refused({ title: 'x', start: 1, text: '' });
  await refused({ eventKey: 'k', start: 1, text: '' });
  await refused({ eventKey: 'k', title: 'x', start: -1, text: '' });
  await refused({ eventKey: 'k', title: 'x', start: 1.5, text: '' });
  await refused({ eventKey: 'k', title: 'x', start: 1 });
  await refused({ eventKey: 'k', title: 'x', start: 1, text: 'y'.repeat(20_001) });
  await refused({ eventKey: 'k', title: 'x', start: 1, text: '', extra: 1 });
});

test('the clients are told of each change that was made, and of none that was refused', async () => {
  const messages = [];
  const socket = await app.injectWS(
    '/ws/events',
    {},
    { onInit: (ws) => ws.on('message', (data) => messages.push(JSON.parse(data.toString()))) },
  );
  const told = async (action) => {
    const before = messages.filter((message) => message.type === 'topics').length;
    const answer = await action();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return [answer.status, messages.filter((message) => message.type === 'topics').length - before];
  };
  try {
    let topic;
    assert.deepEqual(
      await told(async () => {
        const answer = await call('POST', '/api/topics', { title: 'Agenda' });
        topic = answer.body;
        return answer;
      }),
      [201, 1],
      'create',
    );
    const other = await create({ title: 'Autre' });
    const loose = item({ sourceRef: 'a' });
    const ignored = item({ sourceRef: 'b' });
    assert.deepEqual(
      await told(() => call('POST', `/api/topic-items/${loose.id}/attach`, { topicId: topic.id })),
      [200, 1],
      'attach',
    );
    assert.deepEqual(await told(() => call('DELETE', `/api/topic-items/${ignored.id}`)), [204, 1], 'ignore');
    assert.deepEqual(
      await told(() => call('PATCH', `/api/topics/${topic.id}`, { description: 'x' })),
      [200, 1],
      'patch',
    );
    assert.deepEqual(await told(() => call('POST', `/api/topics/${topic.id}/seen`)), [200, 1], 'seen');
    assert.deepEqual(
      await told(() => call('POST', '/api/meetings/notes', { eventKey: 'cal-9', title: 'Point', start: 1, text: 'x' })),
      [200, 1],
      'note',
    );
    assert.deepEqual(
      await told(() => call('POST', `/api/topics/${topic.id}/merge`, { into: other.id })),
      [200, 1],
      'merge',
    );
    assert.deepEqual(await told(() => call('DELETE', `/api/topics/${topic.id}`)), [204, 1], 'delete');
    const proposed = (title) =>
      store.createProposal(
        { projectId: null, title, description: '', itemIds: [item({ sourceRef: `${title}-a` }).id], score: 0.8 },
        5,
      );
    const toCreate = proposed('Créée');
    const toAttach = proposed('Rattachée');
    const toIgnore = proposed('Ignorée');
    assert.deepEqual(
      await told(() => call('POST', `/api/topic-proposals/${toCreate.id}/create`)),
      [201, 1],
      'create from a proposal',
    );
    assert.deepEqual(
      await told(() => call('POST', `/api/topic-proposals/${toAttach.id}/attach`, { topicId: other.id })),
      [200, 1],
      'attach a proposal',
    );
    assert.deepEqual(
      await told(() => call('POST', `/api/topic-proposals/${toIgnore.id}/ignore`)),
      [204, 1],
      'ignore a proposal',
    );
    assert.deepEqual(
      await told(() => call('POST', `/api/topic-proposals/${toIgnore.id}/ignore`)),
      [409, 0],
      'settled already',
    );
    const linked = await create({ title: 'Lié', projectId: project.id });
    const [linkedStatus, linkedTold] = await told(() =>
      call('POST', `/api/topics/${linked.id}/tasks`, { text: 'Faire' }),
    );
    assert.equal(linkedStatus, 201);
    assert.ok(linkedTold >= 1, 'a task linked to the topic changes the topic: its sources and its contributions');
    assert.deepEqual(
      await told(() => call('POST', `/api/topics/${other.id}/tasks`, { text: 'Faire' })),
      [201, 0],
      'a task of the global backlog is not linked to a topic',
    );
    assert.deepEqual(await told(() => call('POST', `/api/topics/${linked.id}/tasks`, {})), [400, 0], 'refused');
    assert.deepEqual(await told(() => call('PATCH', '/api/topics/inconnu', { description: 'x' })), [404, 0], 'refused');
    assert.deepEqual(await told(() => call('POST', '/api/topics', { title: '' })), [400, 0], 'refused');
  } finally {
    socket.terminate();
  }
});

test('the machine settings are read with the hold and what waits, saved by a patch that may lift the hold or put it back', async () => {
  const file = join(process.env.CEREBRO_DATA_DIR, 'topics.json');
  const view = async () => (await call('GET', '/api/topic-settings')).body;
  try {
    item({ sourceRef: 'w1' });
    item({ sourceRef: 'w2' });
    const tried = item({ sourceRef: 'w3' });
    db.connection.prepare('INSERT INTO topic_lots (id, started_at) VALUES (1, 1)').run();
    db.connection.prepare('UPDATE topic_items SET lot_id = 1 WHERE id = ?').run(tried.id);
    const open = await view();
    assert.deepEqual([open.held, open.error, open.pending, open.settings.batchMinutes], [false, null, 2, 2]);
    writeFileSync(file, JSON.stringify({ held: true }));
    assert.equal((await view()).held, true);
    const saved = await call('PATCH', '/api/topic-settings', { batchMinutes: 7 });
    assert.deepEqual([saved.status, saved.body.settings.batchMinutes, saved.body.held], [200, 7, true]);
    assert.equal((await call('PATCH', '/api/topic-settings', { batchMinutes: 0 })).status, 400);
    assert.equal((await call('PATCH', '/api/topic-settings', { held: 'no' })).status, 400, 'only a boolean says it');
    assert.equal((await view()).held, true, 'a refused patch changes nothing');
    // The switch of the settings: the hold is lifted, the other keys of the file stay, the count of what waits is still read.
    const lifted = await call('PATCH', '/api/topic-settings', { held: false });
    assert.deepEqual(
      [lifted.status, lifted.body.held, lifted.body.settings.batchMinutes, lifted.body.pending],
      [200, false, 7, 2],
    );
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).held, false);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).batchMinutes, 7);
    assert.equal((await view()).held, false, 'the next reading says it too');
    const back = await call('PATCH', '/api/topic-settings', { held: true });
    assert.deepEqual([back.status, back.body.held, back.body.settings.batchMinutes], [200, true, 7]);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).held, true);
    writeFileSync(file, '{ not json');
    const broken = await view();
    assert.equal(broken.held, true, 'a file that cannot be read holds');
    assert.match(broken.error, /topics\.json/);
    assert.equal((await call('PATCH', '/api/topic-settings', { batchMinutes: 5 })).status, 400);
    const refused = await call('PATCH', '/api/topic-settings', { held: false });
    assert.equal(refused.status, 400, 'the hold is not lifted in a file nobody can read');
    assert.match(refused.body.error, /topics\.json est illisible/);
    assert.equal(readFileSync(file, 'utf8'), '{ not json', 'the file is left as it is');
    assert.equal((await view()).held, true);
  } finally {
    rmSync(file, { force: true });
    db.connection.prepare('DELETE FROM topic_items').run();
    db.connection.prepare('DELETE FROM topic_lots').run();
  }
});

test('the proposals are listed by status, with their items that still exist', async () => {
  const kept = item({ sourceRef: 'k' });
  const gone = item({ sourceRef: 'g' });
  const open = store.createProposal(
    { projectId: null, title: 'Ouverte', description: 'd', itemIds: [kept.id, gone.id], score: 0.8 },
    5,
  );
  const settled = store.createProposal(
    { projectId: null, title: 'Réglée', description: '', itemIds: [], score: 0.7 },
    6,
  );
  store.settleProposal(settled.id, 'ignored');
  store.deleteItem(gone.id);
  const listed = (await call('GET', '/api/topic-proposals')).body;
  assert.deepEqual(
    listed.map((entry) => [entry.id, entry.title, entry.items.map((i) => i.id)]),
    [[open.id, 'Ouverte', [kept.id]]],
  );
  assert.deepEqual(
    (await call('GET', '/api/topic-proposals?status=ignored')).body
      .map((entry) => entry.title)
      .filter((title) => title === 'Réglée' || title === 'Ouverte'),
    ['Réglée'],
  );
  assert.equal((await call('GET', '/api/topic-proposals?status=all')).status, 400);
});

test('a proposal is turned into a topic with the settings of its project, or attached to one, or ignored', async () => {
  db.setProjectTopicSettings(project.id, {
    sources: ['slack'],
    threshold: 0.6,
    keepUnclassifiedDays: 30,
    injectNews: true,
  });
  const make = (title, projectId = project.id) => {
    const a = item({ sourceRef: `${title}-a`, projectId });
    const b = item({ sourceRef: `${title}-b`, projectId });
    return {
      a,
      b,
      proposal: store.createProposal(
        { projectId, title, description: 'Le sujet', itemIds: [a.id, b.id], score: 0.8 },
        5,
      ),
    };
  };
  const first = make('Première');
  const created = await call('POST', `/api/topic-proposals/${first.proposal.id}/create`);
  assert.equal(created.status, 201);
  assert.deepEqual(
    [
      created.body.title,
      created.body.description,
      created.body.projectId,
      created.body.threshold,
      created.body.accepts,
      created.body.items,
    ],
    ['Première', 'Le sujet', project.id, 0.6, ['slack'], 2],
  );
  assert.deepEqual(
    [store.getItem(first.a.id).topicId, store.getItem(first.a.id).attachMode],
    [created.body.id, 'manual'],
  );
  assert.equal(store.getProposal(first.proposal.id).status, 'created');
  assert.equal((await call('POST', `/api/topic-proposals/${first.proposal.id}/create`)).status, 409, 'settled once');

  const second = make('Seconde');
  const renamed = await call('POST', `/api/topic-proposals/${second.proposal.id}/create`, {
    title: 'Autre titre',
    description: 'Autre',
    keywords: ['k'],
    projectId: null,
  });
  assert.deepEqual(
    [renamed.body.title, renamed.body.description, renamed.body.keywords, renamed.body.projectId],
    ['Autre titre', 'Autre', ['k'], null],
  );
  assert.equal(
    (await call('POST', `/api/topic-proposals/${make('Tierce').proposal.id}/create`, { status: 'x' })).status,
    400,
  );
  assert.equal(
    (await call('POST', `/api/topic-proposals/${make('Quarte').proposal.id}/create`, { projectId: 'inconnu' })).status,
    404,
  );

  const third = make('Rattachée');
  const target = await create({ title: 'Cible' });
  assert.equal((await call('POST', `/api/topic-proposals/${third.proposal.id}/attach`, {})).status, 400);
  assert.equal(
    (await call('POST', `/api/topic-proposals/${third.proposal.id}/attach`, { topicId: 'inconnu' })).status,
    404,
  );
  await call('PATCH', `/api/topics/${(await create({ title: 'Rangé' })).id}`, { status: 'archived' });
  const archived = store.listTopics({ status: 'archived' })[0];
  assert.equal(
    (await call('POST', `/api/topic-proposals/${third.proposal.id}/attach`, { topicId: archived.id })).status,
    409,
  );
  const attached = await call('POST', `/api/topic-proposals/${third.proposal.id}/attach`, { topicId: target.id });
  assert.deepEqual([attached.status, attached.body.items], [200, 2]);
  assert.deepEqual(
    [store.getItem(third.a.id).topicId, store.getProposal(third.proposal.id).status],
    [target.id, 'attached'],
  );
  assert.equal(store.getItem(third.a.id).attachMode, 'manual');

  const fourth = make('Ignorée');
  assert.equal((await call('POST', `/api/topic-proposals/${fourth.proposal.id}/ignore`)).status, 204);
  assert.equal(store.getProposal(fourth.proposal.id).status, 'ignored');
  assert.equal(store.getItem(fourth.a.id).topicId, null, 'the items stay « À classer »');
  assert.equal((await call('POST', `/api/topic-proposals/${fourth.proposal.id}/ignore`)).status, 409);
  assert.equal((await call('POST', '/api/topic-proposals/inconnue/ignore')).status, 404);
  assert.equal((await call('POST', '/api/topic-proposals/inconnue/create')).status, 404);
  db.setProjectTopicSettings(project.id, null);
});

test('a proposal whose items were forgotten cannot become a topic, one whose items were taken elsewhere attaches what is left', async () => {
  const a = item({ sourceRef: 'fa' });
  const b = item({ sourceRef: 'fb' });
  const proposal = store.createProposal(
    { projectId: null, title: 'Vide', description: '', itemIds: [a.id, b.id], score: 0.8 },
    5,
  );
  const target = await create({ title: 'Cible' });
  store.attachItem(a.id, target.id, 'manual', null, Date.now());
  store.deleteItem(b.id);
  const refused = await call('POST', `/api/topic-proposals/${proposal.id}/create`);
  assert.equal(refused.status, 409);
  assert.equal(store.listTopics().length, 1, 'no empty topic');
  assert.equal(store.getProposal(proposal.id).status, 'open');
  const attached = await call('POST', `/api/topic-proposals/${proposal.id}/attach`, { topicId: target.id });
  assert.equal(attached.status, 200);
  assert.equal(store.getProposal(proposal.id).status, 'attached');
});

test('the versions of the synthesis of a topic are listed, the latest first, with what each added', async () => {
  const topic = await create({ title: 'Agenda' });
  assert.deepEqual((await call('GET', `/api/topics/${topic.id}/versions`)).body, []);
  const a = item({ sourceRef: 'va', topicId: topic.id, attachMode: 'thread' });
  const empty = { text: 'Un', decisions: [], questions: [], facts: [], actions: [] };
  store.saveSynthesis(
    topic.id,
    { synthesis: empty, added: [{ kind: 'decision', ref: 'D1', text: 'Flux ICS' }] },
    [a],
    100,
  );
  store.saveSynthesis(topic.id, { synthesis: { ...empty, text: 'Deux' }, added: [] }, [], 200);
  const versions = (await call('GET', `/api/topics/${topic.id}/versions`)).body;
  assert.deepEqual(
    versions.map((v) => [v.version, v.createdAt, v.contributions, v.added]),
    [
      [2, 200, 1, []],
      [1, 100, 1, [{ kind: 'decision', ref: 'D1', text: 'Flux ICS' }]],
    ],
  );
  assert.equal((await call('GET', '/api/topics/inconnu/versions')).status, 404);
  assert.equal(JSON.parse((await call('GET', `/api/topics/${topic.id}`)).body.synthesis).text, 'Deux');
});

test('the errors of the collection and of the batches make one list, the latest first, thirty at most', () => {
  const entry = (source, at) => ({ source, message: `${source} ${at}`, at });
  assert.deepEqual(mergeErrors([], []), []);
  assert.deepEqual(
    mergeErrors([entry('slack', 10), entry('ci', 30)], [entry('batch', 20), entry('files', 40)]).map((e) => e.at),
    [40, 30, 20, 10],
  );
  const many = mergeErrors(
    Array.from({ length: 20 }, (_, i) => entry('slack', i)),
    Array.from({ length: 20 }, (_, i) => entry('batch', 100 + i)),
  );
  assert.equal(many.length, LOT_ERRORS_SHOWN);
  assert.equal(LOT_ERRORS_SHOWN, 30);
  assert.deepEqual([many[0].at, many[19].at, many[20].at, many[29].at], [119, 100, 19, 10]);
});

test('the lots and what the batches and the collection could not do are served for « Collecte et classement »', async () => {
  const empty = (await call('GET', '/api/topic-lots')).body;
  assert.deepEqual(empty.lots, []);
  assert.deepEqual(empty.status, { running: false, waitingQuota: false, nextPassAt: null, failures: 0 });
  assert.deepEqual(empty.errors, []);
  const lot = store.startLot(10);
  store.finishLot(lot, { items: 4, byRule: 1, classified: 3, unclassified: 1, proposals: 0 }, 20);
  const failed = store.startLot(30);
  store.failLot(failed, 'quota atteint', 40);
  const lots = (await call('GET', '/api/topic-lots')).body.lots;
  assert.deepEqual(
    lots.map((entry) => [entry.id, entry.items, entry.classified, entry.error]),
    [
      [failed, 0, 0, 'quota atteint'],
      [lot, 4, 3, null],
    ],
  );
  db.connection.prepare('DELETE FROM topic_lots').run();
});

test('the routes of the topics are relayed to a remote machine, the ones of an agent are not', () => {
  for (const path of [
    'topics',
    'topics/abc/items',
    'topics/abc/subscriptions',
    'topic-items',
    'topic-proposals/p/create',
    'topic-lots',
    'topic-settings',
    'meetings/notes',
  ])
    assert.equal(relayableApiPath(path), true, path);
  assert.equal(relayableApiPath('topic-session/abc'), false);
  assert.equal(relayableApiPath('meetings/other'), false);
});

// [SPEC-TP-5] A session follows a topic from the topic: its next turn reads the synthesis, then the news.
const follow = (topicId, sessionId) => call('POST', `/api/topics/${topicId}/subscriptions`, { sessionId });
const unfollow = (topicId, sessionId) => call('DELETE', `/api/topics/${topicId}/subscriptions`, { sessionId });

test('a session follows a topic, once: nothing received yet, and the answer lists who follows', async () => {
  const topic = await create({ title: 'Agenda' });
  const first = await follow(topic.id, 'live');
  assert.equal(first.status, 201);
  assert.deepEqual(
    first.body.subscribers.map((entry) => [entry.sessionId, entry.lastVersion]),
    [['live', 0]],
  );
  assert.equal(typeof first.body.subscribers[0].createdAt, 'number');
  const again = await follow(topic.id, 'live');
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, first.body);
  assert.deepEqual(store.subscribersOf(topic.id).length, 1);
  assert.deepEqual((await call('GET', `/api/topics/${topic.id}`)).body.subscribers, ['live']);
});

test('a session that already received a version keeps it when it follows the topic again', async () => {
  const topic = await create({ title: 'Agenda' });
  store.subscribe(topic.id, 'live', 4);
  assert.equal((await follow(topic.id, 'live')).status, 200);
  assert.equal(store.receivedVersion(topic.id, 'live'), 4);
});

test('following is refused for a topic or a session that does not exist, an archived topic, or a body without a session', async () => {
  const topic = await create({ title: 'Agenda' });
  const unknownTopic = await follow('absent', 'live');
  assert.deepEqual([unknownTopic.status, unknownTopic.body.error], [404, 'Topic introuvable']);
  const unknownSession = await follow(topic.id, 'absent');
  assert.deepEqual([unknownSession.status, unknownSession.body.error], [404, 'Session introuvable']);
  for (const payload of [undefined, {}, { sessionId: '' }, { sessionId: '  ' }, { sessionId: 3 }, ['live']]) {
    const refused = await call('POST', `/api/topics/${topic.id}/subscriptions`, payload);
    assert.deepEqual([refused.status, refused.body.error], [400, 'sessionId attendu'], JSON.stringify(payload));
  }
  store.updateTopic(topic.id, { status: 'archived' });
  const archived = await follow(topic.id, 'live');
  assert.equal(archived.status, 409);
  assert.match(archived.body.error, /archivé/);
  assert.deepEqual(store.subscribersOf(topic.id), []);
});

test('a session stops following a topic; one that did not is not found', async () => {
  const topic = await create({ title: 'Agenda' });
  db.createSession(
    {
      id: 'other',
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'other',
      status: 'idle',
      agentSessionId: 'fake',
    },
    'token-other',
  );
  store.subscribe(topic.id, 'live', 0);
  store.subscribe(topic.id, 'other', 0, Date.now() + 1);
  const removed = await unfollow(topic.id, 'live');
  assert.equal(removed.status, 200);
  assert.deepEqual(
    removed.body.subscribers.map((entry) => entry.sessionId),
    ['other'],
  );
  const missing = await unfollow(topic.id, 'live');
  assert.deepEqual([missing.status, missing.body.error], [404, 'Cette session n’est pas abonnée à ce topic']);
  assert.equal((await unfollow('absent', 'live')).status, 404);
  const blank = await call('DELETE', `/api/topics/${topic.id}/subscriptions`, {});
  assert.deepEqual([blank.status, blank.body.error], [400, 'sessionId attendu']);
});

test('the clients are told when a session starts or stops following a topic, not when nothing changed', async () => {
  const messages = [];
  const socket = await app.injectWS(
    '/ws/events',
    {},
    { onInit: (ws) => ws.on('message', (data) => messages.push(JSON.parse(data.toString()))) },
  );
  const told = async (action) => {
    const before = messages.filter((message) => message.type === 'topics').length;
    const answer = await action();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return [answer.status, messages.filter((message) => message.type === 'topics').length - before];
  };
  try {
    const topic = await create({ title: 'Agenda' });
    assert.deepEqual(await told(() => follow(topic.id, 'live')), [201, 1], 'follow');
    assert.deepEqual(await told(() => follow(topic.id, 'live')), [200, 0], 'follow again');
    assert.deepEqual(await told(() => follow(topic.id, 'absent')), [404, 0], 'unknown session');
    assert.deepEqual(await told(() => unfollow(topic.id, 'live')), [200, 1], 'stop');
    assert.deepEqual(await told(() => unfollow(topic.id, 'live')), [404, 0], 'stop again');
  } finally {
    socket.terminate();
  }
});

test('the neighbours of a topic come with the topic, the score and why, and an archived topic has none', async () => {
  const base = await create({
    title: 'Flux agenda',
    keywords: ['ics'],
    sources: [{ kind: 'slack', ref: THREAD }],
  });
  const close = await create({ title: 'Agenda ics', sources: [{ kind: 'slack', ref: THREAD }] });
  await create({ title: 'Facturation' });
  item({ sourceRef: 'n1', topicId: close.id });
  const answer = await call('GET', `/api/topics/${base.id}/neighbours`);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.length, 1);
  const [entry] = answer.body;
  assert.deepEqual(
    [entry.topic.id, entry.topic.title, entry.topic.items, entry.sharedWords, entry.sharedSources, entry.score],
    [close.id, 'Agenda ics', 1, ['agenda', 'ics'], 1, 2 / 3],
  );
  assert.equal('topicId' in entry, false);
  assert.equal((await call('GET', '/api/topics/inconnu/neighbours')).status, 404);
  await call('PATCH', `/api/topics/${base.id}`, { status: 'archived' });
  assert.deepEqual((await call('GET', `/api/topics/${base.id}/neighbours`)).body, []);
});

test('a topic that was merged already is not merged again', async () => {
  const first = await create({ title: 'Premier' });
  const second = await create({ title: 'Second' });
  const third = await create({ title: 'Troisième' });
  assert.equal((await call('POST', `/api/topics/${first.id}/merge`, { into: second.id })).status, 200);
  const again = await call('POST', `/api/topics/${first.id}/merge`, { into: third.id });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /déjà fusionné/);
  assert.equal(store.getTopic(first.id).mergedInto, second.id);
});

test('the topic settings of a project are saved part by part through the project, and null gives the defaults again', async () => {
  const url = `/api/projects/${project.id}`;
  const defaults = {
    sources: ['slack', 'ci', 'prompt', 'turn', 'meeting'],
    threshold: 0.75,
    keepUnclassifiedDays: 30,
    injectNews: true,
  };
  assert.deepEqual((await call('GET', url)).body?.topicSettings ?? defaults, defaults);
  const set = await call('PATCH', url, { topicSettings: { sources: ['turn', 'slack'], threshold: 0.6 } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.body.topicSettings, { ...defaults, sources: ['slack', 'turn'], threshold: 0.6 });
  assert.deepEqual(db.getProject(project.id).topicSettings, set.body.topicSettings, 'kept in the database');
  const more = await call('PATCH', url, { topicSettings: { keepUnclassifiedDays: 7, injectNews: false } });
  assert.deepEqual(more.body.topicSettings, {
    sources: ['slack', 'turn'],
    threshold: 0.6,
    keepUnclassifiedDays: 7,
    injectNews: false,
  });
  const other = await call('PATCH', url, { name: 'Demo' });
  assert.equal(other.status, 200);
  assert.deepEqual(other.body.topicSettings, more.body.topicSettings, 'a patch without the key leaves them');
  for (const bad of [
    { sources: ['mail'] },
    { sources: 'slack' },
    { threshold: 0 },
    { threshold: 1.2 },
    { keepUnclassifiedDays: 0 },
    { keepUnclassifiedDays: 366 },
    { keepUnclassifiedDays: 1.5 },
    { injectNews: 'oui' },
    { unknown: 1 },
    [],
    'slack',
  ]) {
    const refused = await call('PATCH', url, { topicSettings: bad });
    assert.equal(refused.status, 400, JSON.stringify(bad));
    assert.ok(refused.body.error.length > 0);
  }
  assert.deepEqual(db.getProject(project.id).topicSettings, more.body.topicSettings, 'a refusal changes nothing');
  const back = await call('PATCH', url, { topicSettings: null });
  assert.equal(back.status, 200);
  assert.deepEqual(back.body.topicSettings, defaults);
});

// [SPEC-TP-7] « Résumer sur Slack » and « Poser sur Slack »: a direct message to the owner, and a refusal that is told.
test('a summary or a question of a topic goes to the owner by Slack, and what stops it is answered', async () => {
  const sent = [];
  const send = mock.method(SlackNotifier.prototype, 'topicMessage', async (text) => {
    sent.push(text);
  });
  const empty = { text: 'Le flux est lu.', decisions: [], questions: [], facts: [], actions: [] };
  const topic = await create({ title: 'Agenda & co', projectId: project.id });
  const post = (id, payload) => call('POST', `/api/topics/${id}/slack`, payload);

  assert.equal((await post(topic.id, { kind: 'summary' })).status, 409, 'nothing to summarise before a synthesis');
  store.saveSynthesis(topic.id, { synthesis: empty, added: [] }, [], 100);
  const summary = await post(topic.id, { kind: 'summary' });
  assert.equal(summary.status, 204);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^:memo: \*Agenda &amp; co\* · Demo\nLe flux est lu\./);
  assert.match(sent[0], new RegExp(`/#/p/${project.id}/topics/${topic.id}\\|Ouvrir le topic dans Cerebro>$`));

  const question = await post(topic.id, { kind: 'question', question: '  Quel fuseau <UTC> ?  ' });
  assert.equal(question.status, 204);
  assert.equal(sent[1].split('\n')[1], '> Quel fuseau &lt;UTC&gt; ?', 'trimmed and escaped');

  const alone = await create({ title: 'Sans projet' });
  assert.equal((await post(alone.id, { kind: 'question', question: 'Q' })).status, 204);
  assert.match(sent[2], new RegExp(`/#/topics/${alone.id}\\|`), 'a topic of no project has the address of « Tous »');
  assert.doesNotMatch(sent[2].split('\n')[0], / · Demo/);

  sent.length = 0;
  for (const bad of [{}, { kind: 'autre' }, { kind: 'question' }, { kind: 'question', question: '   ' }]) {
    assert.equal((await post(topic.id, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await post(topic.id, { kind: 'question', question: 'x'.repeat(501) })).status, 400);
  assert.equal((await post('inconnu', { kind: 'summary' })).status, 404);
  assert.deepEqual(sent, [], 'a refused request sends nothing');

  send.mock.mockImplementation(async () => {
    throw new Error('channel_not_found');
  });
  const refused = await post(topic.id, { kind: 'summary' });
  assert.equal(refused.status, 502);
  assert.equal(refused.body.error, 'Slack n’a pas reçu le message : channel_not_found');

  send.mock.restore();
  const off = mock.method(SlackNotifier.prototype, 'status', () => ({ enabled: false, watchEnabled: false }));
  const unset = await post(topic.id, { kind: 'summary' });
  assert.equal(unset.status, 409);
  assert.match(unset.body.error, /Slack n’est pas configuré sur cette machine/);
  off.mock.restore();
});

// [SPEC-TP-7] « Créer une tâche » from a topic: a task of its project, linked to it; of the global backlog without one.
test('a task made from a topic is one of its project, linked to it, or of the global backlog when it has no project', async () => {
  const topic = await create({ title: 'Agenda', projectId: project.id });
  const before = db.listTasks(project.id).length;
  const made = await call('POST', `/api/topics/${topic.id}/tasks`, { text: '  Lire le flux ICS  ' });
  assert.equal(made.status, 201);
  assert.equal(made.body.global, false);
  assert.equal(made.body.task.text, 'Lire le flux ICS');
  assert.equal(made.body.task.projectId, project.id);
  assert.equal(db.getTask(made.body.task.id).text, 'Lire le flux ICS');
  const entry = (await call('GET', `/api/topics/${topic.id}`)).body;
  assert.deepEqual(
    entry.sources.map((source) => [source.kind, source.ref]),
    [['task', made.body.task.id]],
    'the task is a source of the topic',
  );
  const items = (await call('GET', `/api/topics/${topic.id}/items`)).body.items;
  assert.deepEqual(
    items.map((entry) => entry.text),
    ['Tâche liée : Lire le flux ICS'],
  );

  const alone = await create({ title: 'Sans projet' });
  const global = await call('POST', `/api/topics/${alone.id}/tasks`, { text: 'Trancher' });
  assert.equal(global.status, 201);
  assert.equal(global.body.global, true);
  assert.equal(global.body.task.text, 'Trancher (topic « Sans projet »)');
  assert.ok(db.getGlobalTask(global.body.task.id) !== null);
  assert.deepEqual((await call('GET', `/api/topics/${alone.id}`)).body.sources, [], 'nothing to link it from');
  const long = await call('POST', `/api/topics/${alone.id}/tasks`, { text: 'x'.repeat(20_000) });
  assert.equal(
    long.body.task.text,
    'x'.repeat(20_000),
    'a text that fills the limit is not cut to make room for the title',
  );

  for (const body of [{}, { text: '' }, { text: '   ' }, { text: 'x'.repeat(20_001) }, { text: 4 }]) {
    assert.equal((await call('POST', `/api/topics/${topic.id}/tasks`, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call('POST', '/api/topics/inconnu/tasks', { text: 'a' })).status, 404);
  assert.equal(db.listTasks(project.id).length, before + 1, 'a refused request creates nothing');
});
