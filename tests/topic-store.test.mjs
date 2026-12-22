import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { makeSession } from './fixtures/topic-fixtures.mjs';

// [SPEC-TP-2] [SPEC-TP-3] [SPEC-TP-10] The store of the topics: topics and what they follow, the items stored before
// any classification, what attaches by rule and what waits.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-topic-store-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { TopicStore } = await import('../server/topic-store.ts');

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

let counter = 0;
function setup() {
  const db = new CerebroDatabase(join(root, `store-${counter++}.db`));
  const project = db.createProject('Topics', root);
  return { db, project, store: new TopicStore(db) };
}
const message = (over = {}) => ({ source: 'slack', text: 'un message', occurredAt: 1000, ...over });

test('a topic takes a slug from its title, and the next one with the same title a numbered slug', () => {
  const { db, store } = setup();
  try {
    const first = store.createTopic({ title: 'Agenda Outlook' }, 10);
    const second = store.createTopic({ title: 'Agenda  Outlook!' }, 11);
    const third = store.createTopic({ title: 'agenda outlook' }, 12);
    assert.deepEqual([first.slug, second.slug, third.slug], ['agenda-outlook', 'agenda-outlook-2', 'agenda-outlook-3']);
    assert.equal(store.getTopicBySlug('agenda-outlook-2').id, second.id);
    assert.equal(store.getTopicBySlug('nobody'), null);
    assert.equal(store.getTopic('nobody'), null);
    assert.deepEqual(
      [first.status, first.followed, first.threshold, first.description, first.keywords, first.synthesis],
      ['active', true, 0.75, '', [], null],
    );
    assert.deepEqual(first.accepts, ['slack', 'ci', 'prompt', 'turn', 'meeting']);
    assert.deepEqual([first.createdAt, first.updatedAt, first.seenAt, first.lastContributionAt], [10, 10, 10, null]);
    assert.deepEqual(first.sources, []);
  } finally {
    db.close();
  }
});

test('a topic created with its own settings keeps them, and one created from a proposal has everything to read', () => {
  const { db, project, store } = setup();
  try {
    const topic = store.createTopic(
      {
        title: 'Pipeline',
        projectId: project.id,
        description: 'Ce qui touche la file',
        keywords: ['file', 'plafond'],
        threshold: 0.6,
        followed: false,
        accepts: ['ci', 'slack'],
        seenAt: null,
        sources: [
          { kind: 'slack', ref: 'C1:1.1' },
          { kind: 'branch', ref: 'main' },
        ],
      },
      50,
    );
    assert.equal(topic.projectId, project.id);
    assert.equal(topic.description, 'Ce qui touche la file');
    assert.deepEqual(topic.keywords, ['file', 'plafond']);
    assert.equal(topic.threshold, 0.6);
    assert.equal(topic.followed, false);
    assert.deepEqual(topic.accepts, ['slack', 'ci'], 'in the order of the vocabulary');
    assert.equal(topic.seenAt, null, 'every contribution is news until it is opened');
    assert.deepEqual(topic.sources, [
      { kind: 'slack', ref: 'C1:1.1' },
      { kind: 'branch', ref: 'main' },
    ]);
  } finally {
    db.close();
  }
});

test('the list orders the topics by their latest contribution, and filters by status', () => {
  const { db, store } = setup();
  try {
    const old = store.createTopic({ title: 'Ancien' }, 10);
    const recent = store.createTopic({ title: 'Récent' }, 20);
    const quiet = store.createTopic({ title: 'Calme' }, 30);
    assert.deepEqual(
      store.listTopics().map((topic) => topic.title),
      ['Calme', 'Récent', 'Ancien'],
      'by creation when nothing arrived',
    );
    store.addItem(message({ topicId: old.id, attachMode: 'manual' }), 100);
    store.addItem(message({ topicId: recent.id, attachMode: 'manual', occurredAt: 5 }), 50);
    assert.deepEqual(
      store.listTopics().map((topic) => topic.title),
      ['Ancien', 'Récent', 'Calme'],
    );
    store.updateTopic(quiet.id, { status: 'archived' });
    assert.deepEqual(
      store.listTopics({ status: 'active' }).map((topic) => topic.title),
      ['Ancien', 'Récent'],
    );
    assert.deepEqual(
      store.listTopics({ status: 'archived' }).map((topic) => topic.title),
      ['Calme'],
    );
    store.addSource(recent.id, { kind: 'file', ref: 'SPEC.md' });
    assert.deepEqual(store.listTopics().find((topic) => topic.id === recent.id).sources, [
      { kind: 'file', ref: 'SPEC.md' },
    ]);
    assert.deepEqual(store.listTopics().find((topic) => topic.id === old.id).sources, []);
  } finally {
    db.close();
  }
});

test('an edit changes the fields it names, stamps the time and says nothing was found for a missing topic', () => {
  const { db, project, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Avant' }, 10);
    const edited = store.updateTopic(
      topic.id,
      {
        title: 'Après',
        description: 'd',
        keywords: ['a'],
        threshold: 0.8,
        followed: false,
        accepts: ['turn'],
        projectId: project.id,
      },
      99,
    );
    assert.deepEqual(
      [
        edited.title,
        edited.description,
        edited.keywords,
        edited.threshold,
        edited.followed,
        edited.accepts,
        edited.projectId,
        edited.updatedAt,
      ],
      ['Après', 'd', ['a'], 0.8, false, ['turn'], project.id, 99],
    );
    assert.equal(edited.slug, topic.slug, 'a slug names the topic for good');
    const untouched = store.updateTopic(topic.id, {}, 120);
    assert.equal(untouched.title, 'Après');
    assert.equal(untouched.updatedAt, 120);
    assert.equal(store.updateTopic('nobody', { title: 'x' }), null);
    assert.equal(store.markSeen('nobody'), null);
    assert.equal(store.markSeen(topic.id, 777).seenAt, 777);
    assert.equal(store.deleteTopic('nobody'), false);
  } finally {
    db.close();
  }
});

test('a topic follows a source once, and only the active topics that follow it are returned for a rule', () => {
  const { db, store } = setup();
  try {
    const one = store.createTopic({ title: 'Un' });
    const two = store.createTopic({ title: 'Deux' });
    const gone = store.createTopic({ title: 'Archivé' });
    const thread = { kind: 'slack', ref: 'C1:1.1' };
    assert.equal(store.addSource(one.id, thread), true);
    assert.equal(store.addSource(one.id, thread), false, 'already followed');
    store.addSource(two.id, thread);
    store.addSource(gone.id, thread);
    store.addSource(two.id, { kind: 'branch', ref: 'main' });
    store.updateTopic(gone.id, { status: 'archived' });
    assert.deepEqual(
      store.following('slack', 'C1:1.1').map((topic) => topic.title),
      ['Un', 'Deux'],
      'an archived topic follows nothing',
    );
    assert.deepEqual(store.following('slack', 'C1').length, 0, 'a thread is not its channel');
    assert.deepEqual(
      store.following('branch', 'main').map((topic) => topic.title),
      ['Deux'],
    );
    assert.equal(store.removeSource(one.id, thread), true);
    assert.equal(store.removeSource(one.id, thread), false);
    assert.deepEqual(
      store.following('slack', 'C1:1.1').map((topic) => topic.title),
      ['Deux'],
    );
  } finally {
    db.close();
  }
});

test('an item is stored with its text cut at 4 000 characters, and stays « À classer » without a topic', () => {
  const { db, project, store } = setup();
  try {
    const session = makeSession(db, project);
    const { item, created } = store.addItem(
      message({
        sourceRef: 'C1:1.1',
        projectId: project.id,
        sessionId: session.id,
        author: 'Ada',
        url: 'https://example.invalid/m',
        text: 'x'.repeat(5000),
        occurredAt: 42,
      }),
      100,
    );
    assert.equal(created, true);
    assert.equal(item.text.length, 4000);
    assert.deepEqual(
      [
        item.source,
        item.sourceRef,
        item.projectId,
        item.sessionId,
        item.author,
        item.url,
        item.occurredAt,
        item.collectedAt,
      ],
      ['slack', 'C1:1.1', project.id, session.id, 'Ada', 'https://example.invalid/m', 42, 100],
    );
    assert.deepEqual(
      [item.topicId, item.attachMode, item.score, item.nearestTopicId, item.nearestScore, item.lotId],
      [null, null, null, null, null, null],
    );
    assert.deepEqual(
      store.unclassifiedItems().map((entry) => entry.id),
      [item.id],
    );
    assert.deepEqual(
      store.pendingItems(10).map((entry) => entry.id),
      [item.id],
    );
    assert.equal(store.getItem(item.id).id, item.id);
    assert.equal(store.getItem('nobody'), null);
  } finally {
    db.close();
  }
});

test('an item with a reference is stored once, the second copy returns the first and changes nothing', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Fil' }, 10);
    const first = store.addItem(message({ sourceRef: 'C1:1.1', author: 'Ada' }), 100);
    const again = store.addItem(
      message({ sourceRef: 'C1:1.1', author: 'Bob', topicId: topic.id, attachMode: 'thread' }),
      200,
    );
    assert.equal(again.created, false);
    assert.equal(again.item.id, first.item.id);
    assert.equal(again.item.author, 'Ada');
    assert.equal(again.item.topicId, null, 'the second read does not attach what the first stored');
    assert.equal(store.getTopic(topic.id).lastContributionAt, null, 'and the topic received nothing');
    const other = store.addItem(message({ source: 'ci', sourceRef: 'C1:1.1' }), 300);
    assert.equal(other.created, true, 'the reference belongs to its source');
    const loose = [store.addItem(message(), 400), store.addItem(message(), 400)];
    assert.deepEqual(
      loose.map(({ created }) => created),
      [true, true],
      'no reference, never the same item',
    );
    assert.equal(store.unclassifiedItems().length, 4);
  } finally {
    db.close();
  }
});

test('an item attached by rule when it is stored joins its topic at once and tells the topic', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Fil' }, 10);
    const { item } = store.addItem(message({ topicId: topic.id, attachMode: 'thread', sourceRef: 'C1:2.2' }), 500);
    assert.deepEqual([item.topicId, item.attachMode, item.score, item.lotId], [topic.id, 'thread', null, null]);
    assert.equal(store.getTopic(topic.id).lastContributionAt, 500);
    assert.deepEqual(store.unclassifiedItems(), [], 'it is not « À classer »');
    assert.deepEqual(store.pendingItems(10), [], 'nor waiting for a batch');
    assert.deepEqual(
      store.topicItems(topic.id).map((entry) => entry.id),
      [item.id],
    );
    assert.equal(
      db.connection.prepare('SELECT attached_at AS a FROM topic_items WHERE id = ?').get(item.id).a,
      500,
      'the arrival is what makes it news',
    );
    const manual = store.addItem(message({ topicId: topic.id }), 600);
    assert.equal(manual.item.attachMode, 'manual', 'an attachment without a mode is by hand');
  } finally {
    db.close();
  }
});

test('the waiting items come oldest first, limited, and an attached or tried one no longer waits', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const ids = [30, 10, 20, 40].map((at) => store.addItem(message({ text: `m${at}` }), at).item.id);
    assert.deepEqual(
      store.pendingItems(3).map((item) => item.text),
      ['m10', 'm20', 'm30'],
    );
    assert.equal(store.attachItem(ids[1], topic.id, 'classified', 0.8, 900), true);
    db.connection.prepare('INSERT INTO topic_lots (started_at) VALUES (1)').run();
    db.connection.prepare('UPDATE topic_items SET lot_id = 1 WHERE id = ?').run(ids[2]);
    assert.deepEqual(
      store.pendingItems(10).map((item) => item.text),
      ['m30', 'm40'],
    );
    assert.deepEqual(
      store.unclassifiedItems().map((item) => item.text),
      ['m40', 'm30', 'm20'],
      'tried and waiting items are both « À classer », the latest collected first',
    );
  } finally {
    db.close();
  }
});

test('attaching an item records the mode and the score, forgets the nearest topic, and refuses an item that already has a topic', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Cible' }, 1);
    const near = store.createTopic({ title: 'Voisin' }, 1);
    const { item } = store.addItem(message(), 5);
    db.connection
      .prepare('UPDATE topic_items SET nearest_topic_id = ?, nearest_score = 0.4 WHERE id = ?')
      .run(near.id, item.id);
    assert.equal(store.attachItem(item.id, topic.id, 'classified', 0.82, 700), true);
    const attached = store.getItem(item.id);
    assert.deepEqual(
      [attached.topicId, attached.attachMode, attached.score, attached.nearestTopicId, attached.nearestScore],
      [topic.id, 'classified', 0.82, null, null],
    );
    assert.equal(store.getTopic(topic.id).lastContributionAt, 700);
    assert.equal(store.attachItem(item.id, near.id, 'manual', null, 800), false, 'already attached');
    assert.equal(store.getItem(item.id).topicId, topic.id);
    assert.equal(store.getTopic(near.id).lastContributionAt, null);
    assert.equal(store.attachItem('nobody', topic.id, 'manual'), false);
  } finally {
    db.close();
  }
});

test('the contributions of a topic come the latest occurrence first, and go with the topic', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    for (const at of [3, 9, 6])
      store.addItem(message({ text: `m${at}`, occurredAt: at, topicId: topic.id, attachMode: 'thread' }), 100);
    store.addItem(message({ text: 'ailleurs' }), 100);
    assert.deepEqual(
      store.topicItems(topic.id).map((item) => item.text),
      ['m9', 'm6', 'm3'],
    );
    assert.equal(store.deleteTopic(topic.id), true);
    assert.deepEqual(store.topicItems(topic.id), []);
    assert.deepEqual(
      store.unclassifiedItems().map((item) => item.text),
      ['ailleurs'],
      'what was not attached stays',
    );
  } finally {
    db.close();
  }
});

test('the topic settings of a project are stored, read back and given up for the defaults', () => {
  const { db, project } = setup();
  try {
    const own = { sources: ['slack', 'ci'], threshold: 0.6, keepUnclassifiedDays: 10, injectNews: false };
    assert.deepEqual(db.setProjectTopicSettings(project.id, own).topicSettings, own);
    assert.deepEqual(db.getProject(project.id).topicSettings, own, 'read from the stored row');
    assert.deepEqual(db.listProjects()[0].topicSettings, own);
    assert.equal(db.setProjectTopicSettings(project.id, null).topicSettings.threshold, 0.75);
    assert.equal(db.setProjectTopicSettings('nobody', own), null);
  } finally {
    db.close();
  }
});

test('an item is ignored by deleting it, once', () => {
  const { db, store } = setup();
  try {
    const { item } = store.addItem(message({ sourceRef: 'C1:5.5' }), 5);
    assert.equal(store.deleteItem(item.id), true);
    assert.equal(store.deleteItem(item.id), false);
    assert.equal(store.getItem(item.id), null);
    assert.equal(store.addItem(message({ sourceRef: 'C1:5.5' }), 6).created, true, 'the reference is free again');
  } finally {
    db.close();
  }
});

test('a list stored by an older or broken write reads as empty instead of throwing', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Cassé', keywords: ['x'] });
    db.connection.prepare("UPDATE topics SET keywords = 'pas du json', accepts = '{}' WHERE id = ?").run(topic.id);
    const read = store.getTopic(topic.id);
    assert.deepEqual(read.keywords, []);
    assert.deepEqual(read.accepts, []);
    db.connection.prepare('UPDATE topics SET keywords = \'[1, "a", null]\' WHERE id = ?').run(topic.id);
    assert.deepEqual(store.getTopic(topic.id).keywords, ['a'], 'only the words are kept');
  } finally {
    db.close();
  }
});

test('a session subscribes once to a topic; the active topics it follows are listed by subscription order', () => {
  const { db, project, store } = setup();
  try {
    makeSession(db, project, { id: 's1' });
    makeSession(db, project, { id: 's2' });
    const first = store.createTopic({ title: 'Premier' }, 1);
    const second = store.createTopic({ title: 'Second' }, 2);
    const archived = store.createTopic({ title: 'Archivé' }, 3);
    assert.equal(store.subscribe(second.id, 's1', 4, 10), true);
    assert.equal(store.subscribe(first.id, 's1', 2, 11), true);
    assert.equal(store.subscribe(second.id, 's1', 9, 12), false, 'subscribed already: nothing changes');
    store.subscribe(archived.id, 's1', 0, 13);
    store.subscribe(first.id, 's2', 0, 14);
    store.updateTopic(archived.id, { status: 'archived' }, 15);
    assert.deepEqual(
      store.subscribedTopics('s1').map((topic) => topic.title),
      ['Second', 'Premier'],
    );
    assert.equal(
      db.connection
        .prepare('SELECT last_version FROM topic_subscriptions WHERE topic_id = ? AND session_id = ?')
        .get(second.id, 's1').last_version,
      4,
      'the version received is the one of the first subscription',
    );
    assert.equal(store.unsubscribe(second.id, 's1'), true);
    assert.equal(store.unsubscribe(second.id, 's1'), false);
    assert.deepEqual(
      store.subscribedTopics('s1').map((topic) => topic.title),
      ['Premier'],
    );
    assert.deepEqual(store.subscribedTopics('inconnue'), []);
  } finally {
    db.close();
  }
});

test('a meeting has one note: saving again replaces its text and keeps its id and its creation time', () => {
  const { db, store } = setup();
  try {
    assert.equal(store.getNote('cal-1'), null);
    const first = store.saveNote({ eventKey: 'cal-1', title: 'Point', start: 100, text: 'un' }, 10);
    assert.deepEqual(
      [first.eventKey, first.title, first.start, first.text, first.createdAt, first.updatedAt],
      ['cal-1', 'Point', 100, 'un', 10, 10],
    );
    const again = store.saveNote({ eventKey: 'cal-1', title: 'Point v2', start: 200, text: 'un, deux' }, 20);
    assert.deepEqual(
      [again.id, again.title, again.start, again.text, again.createdAt, again.updatedAt],
      [first.id, 'Point v2', 200, 'un, deux', 10, 20],
    );
    assert.equal(store.saveNote({ eventKey: 'cal-2', title: 'Autre', start: 1, text: '' }, 30).id === first.id, false);
    assert.equal(store.getNote('cal-1').text, 'un, deux');
  } finally {
    db.close();
  }
});

test('an item is found by its source and reference, and its text can be replaced, cut and counted as a contribution', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Agenda' }, 1);
    const { item } = store.addItem(message({ source: 'meeting', sourceRef: 'note:1', topicId: topic.id }), 5);
    assert.equal(store.findItem('meeting', 'note:1').id, item.id);
    assert.equal(store.findItem('slack', 'note:1'), null, 'the source is part of the key');
    assert.equal(store.findItem('meeting', 'note:2'), null);
    assert.equal(store.setItemText(item.id, 'x'.repeat(5000), 50), true);
    assert.equal(store.getItem(item.id).text.length <= 4000, true);
    assert.equal(store.getTopic(topic.id).lastContributionAt, 50);
    assert.equal(store.setItemText('inconnu', 'y', 60), false);
    const loose = store.addItem(message({ sourceRef: 'C1:9.9' }), 7).item;
    store.setItemText(loose.id, 'seul', 70);
    assert.equal(store.getItem(loose.id).text, 'seul');
    assert.equal(store.getTopic(topic.id).lastContributionAt, 50, 'an item of no topic touches no topic');
  } finally {
    db.close();
  }
});

test('the sources an active topic follows are listed with their topic, its project and when they were added', () => {
  const { db, project, store } = setup();
  try {
    const first = store.createTopic({ title: 'Premier', projectId: project.id }, 1);
    const second = store.createTopic({ title: 'Second' }, 2);
    const archived = store.createTopic({ title: 'Archivé' }, 3);
    store.addSource(second.id, { kind: 'file', ref: 'B.md' }, 30);
    store.addSource(first.id, { kind: 'file', ref: 'A.md' }, 20);
    store.addSource(first.id, { kind: 'branch', ref: 'main' }, 21);
    store.addSource(archived.id, { kind: 'file', ref: 'C.md' }, 22);
    store.updateTopic(archived.id, { status: 'archived' }, 40);
    assert.deepEqual(store.followedSources('file'), [
      { topicId: first.id, projectId: project.id, ref: 'A.md', since: 20 },
      { topicId: second.id, projectId: null, ref: 'B.md', since: 30 },
    ]);
    assert.equal(store.addSource(first.id, { kind: 'file', ref: 'A.md' }, 99), false);
    assert.equal(store.followedSources('file')[0].since, 20, 'following again does not change the date');
  } finally {
    db.close();
  }
});

test('the counts of a topic are its contributions and those that became its own after the owner opened it', () => {
  const { db, store } = setup();
  try {
    const first = store.createTopic({ title: 'Premier' }, 1);
    const second = store.createTopic({ title: 'Second' }, 2);
    store.createTopic({ title: 'Vide' }, 3);
    store.addItem(message({ sourceRef: 'a', topicId: first.id }), 10);
    store.addItem(message({ sourceRef: 'b', topicId: first.id }), 20);
    store.addItem(message({ sourceRef: 'c', topicId: second.id, source: 'turn' }), 30);
    store.addItem(message({ sourceRef: 'd' }), 40);
    store.addItem(message({ sourceRef: 'f', topicId: first.id }), 15);
    store.markSeen(first.id, 15);
    const counts = store.counts();
    assert.deepEqual(
      counts.get(first.id),
      { items: 3, unseen: 1, bySource: { slack: 3 } },
      'what arrived at the very moment of the visit was seen',
    );
    assert.deepEqual(
      counts.get(second.id),
      { items: 1, unseen: 1, bySource: { turn: 1 } },
      'a topic never opened since it exists: all new',
    );
    assert.equal(counts.size, 2, 'a topic without contribution has no count');
    const loose = store.addItem(message({ sourceRef: 'e' }), 5).item;
    store.attachItem(loose.id, first.id, 'manual', null, 50);
    assert.deepEqual(
      store.counts().get(first.id),
      { items: 4, unseen: 2, bySource: { slack: 4 } },
      'attached after the visit: new',
    );
    const firstPrompt = store.addItem(message({ sourceRef: 'p1', topicId: first.id, source: 'prompt' }), 51).item;
    store.addItem(message({ sourceRef: 'p2', topicId: first.id, source: 'prompt' }), 52);
    assert.deepEqual(
      store.counts().get(first.id).bySource,
      { slack: 4, prompt: 2 },
      'by source, an item that waits is no one’s',
    );
    store.deleteItem(firstPrompt.id);
    assert.deepEqual(store.counts().get(first.id).bySource, { slack: 4, prompt: 1 });
    store.markSeen(first.id, 60);
    assert.equal(store.counts().get(first.id).unseen, 0);
    const proposed = store.createTopic({ title: 'Proposé', seenAt: null }, 70);
    store.addItem(message({ sourceRef: 'g', topicId: proposed.id }), 0);
    assert.deepEqual(
      store.counts().get(proposed.id),
      { items: 1, unseen: 1, bySource: { slack: 1 } },
      'a topic never opened: all is new',
    );
    assert.equal(store.unclassifiedCount(), 1);
    store.deleteItem(store.unclassifiedItems()[0].id);
    assert.equal(store.unclassifiedCount(), 0);
  } finally {
    db.close();
  }
});

test('the subscribers of each topic are listed, the oldest subscription first', () => {
  const { db, project, store } = setup();
  try {
    for (const id of ['s1', 's2', 's3']) makeSession(db, project, { id });
    const first = store.createTopic({ title: 'Premier' }, 1);
    const second = store.createTopic({ title: 'Second' }, 2);
    store.subscribe(first.id, 's2', 0, 10);
    store.subscribe(first.id, 's1', 0, 11);
    store.subscribe(second.id, 's3', 0, 12);
    assert.deepEqual(store.subscribers().get(first.id), ['s2', 's1']);
    assert.deepEqual(store.subscribers().get(second.id), ['s3']);
    assert.equal(store.subscribers().size, 2);
  } finally {
    db.close();
  }
});

test('a page of the chronology is cut at the cursor of the last item, keeps items of the same moment apart and filters by source', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Agenda' }, 1);
    const other = store.createTopic({ title: 'Autre' }, 2);
    for (const [ref, at] of [
      ['a', 100],
      ['b', 200],
      ['c', 200],
      ['d', 200],
      ['e', 300],
    ])
      store.addItem(message({ sourceRef: ref, occurredAt: at, topicId: topic.id }), 10);
    store.addItem(message({ source: 'ci', sourceRef: 'ci', occurredAt: 250, topicId: topic.id }), 10);
    store.addItem(message({ sourceRef: 'x', occurredAt: 999, topicId: other.id }), 10);
    const refs = (page) => page.items.map((item) => item.sourceRef);
    const first = store.topicItemsPage(topic.id, { before: null, limit: 3, source: null });
    assert.deepEqual(refs(first), ['e', 'ci', 'd']);
    assert.match(first.next, /^200\.\d+$/);
    const second = store.topicItemsPage(topic.id, { before: first.next, limit: 3, source: null });
    assert.deepEqual(refs(second), ['c', 'b', 'a']);
    assert.equal(second.next, null, 'exactly the last page: no cursor');
    const third = store.topicItemsPage(topic.id, { before: first.next, limit: 2, source: null });
    assert.deepEqual(refs(third), ['c', 'b']);
    assert.ok(third.next);
    assert.deepEqual(refs(store.topicItemsPage(topic.id, { before: third.next, limit: 2, source: null })), ['a']);
    assert.deepEqual(refs(store.topicItemsPage(topic.id, { before: null, limit: 10, source: 'ci' })), ['ci']);
    assert.deepEqual(store.topicItemsPage('nobody', { before: null, limit: 10, source: null }), {
      items: [],
      next: null,
    });
  } finally {
    db.close();
  }
});

test('merging a topic into another passes what it holds and archives it with a link', () => {
  const { db, project, store } = setup();
  try {
    makeSession(db, project, { id: 's1' });
    makeSession(db, project, { id: 's2' });
    const from = store.createTopic(
      {
        title: 'Ancien',
        sources: [
          { kind: 'branch', ref: 'a' },
          { kind: 'slack', ref: 'C1' },
        ],
      },
      1,
    );
    const into = store.createTopic({ title: 'Nouveau', sources: [{ kind: 'branch', ref: 'a' }] }, 2);
    const third = store.createTopic({ title: 'Voisin' }, 3);
    store.addItem(message({ sourceRef: 'a', topicId: from.id }), 10);
    store.addItem(message({ sourceRef: 'b' }), 11);
    const proposed = store.addItem(message({ sourceRef: 'c' }), 12).item;
    db.connection.prepare('UPDATE topic_items SET nearest_topic_id = ? WHERE id = ?').run(from.id, proposed.id);
    store.subscribe(from.id, 's1', 1, 20);
    store.subscribe(from.id, 's2', 1, 21);
    store.subscribe(into.id, 's2', 5, 22);
    db.connection.prepare('UPDATE topics SET synthesis_version = 7 WHERE id = ?').run(into.id);
    const merged = store.mergeTopics(from.id, into.id, 100);
    assert.deepEqual([merged.id, merged.updatedAt, merged.lastContributionAt], [into.id, 100, 100]);
    assert.deepEqual(merged.sources.map((source) => `${source.kind}:${source.ref}`).sort(), ['branch:a', 'slack:C1']);
    assert.equal(store.topicItems(into.id).length, 1);
    assert.equal(store.topicItems(from.id).length, 0);
    assert.equal(store.getItem(proposed.id).nearestTopicId, into.id);
    const old = store.getTopic(from.id);
    assert.deepEqual([old.status, old.mergedInto, old.sources, old.updatedAt], ['archived', into.id, [], 100]);
    assert.deepEqual(store.subscribers().get(into.id), ['s1', 's2'], 'by date of subscription, not by arrival');
    assert.equal(store.subscribers().get(from.id), undefined);
    const versions = db.connection
      .prepare('SELECT session_id, last_version FROM topic_subscriptions WHERE topic_id = ? ORDER BY session_id')
      .all(into.id)
      .map((row) => [row.session_id, row.last_version]);
    assert.deepEqual(
      versions,
      [
        ['s1', 7],
        ['s2', 5],
      ],
      'a new subscriber has the synthesis as it stands; an old one keeps its own',
    );
    assert.equal(store.getTopic(third.id).updatedAt, 3);
  } finally {
    db.close();
  }
});

// [SPEC-TP-3] [SPEC-TP-6] What the batches and the housekeeping read and write.
test('a batch stamps the items it looked at and the closest topic of an item, but never changes an item that has a topic', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const other = store.createTopic({ title: 'Autre' }, 2);
    const lot = store.startLot(5);
    const waiting = store.addItem(message({ sourceRef: 'w' }), 10).item;
    const owned = store.addItem(message({ sourceRef: 'o' }), 11).item;
    store.attachItem(owned.id, topic.id, 'manual', null, 12);
    store.markTried([waiting.id, owned.id, 'unknown'], lot);
    store.setNearest(waiting.id, other.id, 0.4);
    store.setNearest(owned.id, other.id, 0.4);
    const read = (item) => store.getItem(item.id);
    assert.deepEqual(
      [read(waiting).lotId, read(waiting).nearestTopicId, read(waiting).nearestScore],
      [lot, other.id, 0.4],
    );
    assert.deepEqual(
      [read(owned).lotId, read(owned).nearestTopicId, read(owned).nearestScore],
      [null, null, null],
      'an item attached meanwhile is left as it is',
    );
    assert.equal(store.pendingCount(), 0);
  } finally {
    db.close();
  }
});

test('the items a batch may still gather are the tried ones that no proposal holds or refused, the latest first', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const lot = store.startLot(5);
    const add = (ref, at) => store.addItem(message({ sourceRef: ref }), at).item;
    const [old, held, refused, settled, _untried, owned, newest] = [
      add('old', 10),
      add('held', 11),
      add('refused', 12),
      add('settled', 13),
      add('untried', 14),
      add('owned', 15),
      add('newest', 16),
    ];
    store.markTried([old.id, held.id, refused.id, settled.id, owned.id, newest.id], lot);
    store.attachItem(owned.id, topic.id, 'manual', null, 20);
    const open = store.createProposal(
      { projectId: null, title: 'a', description: '', itemIds: [held.id], score: 0.5 },
      30,
    );
    const ignored = store.createProposal(
      { projectId: null, title: 'b', description: '', itemIds: [refused.id], score: 0.5 },
      31,
    );
    const done = store.createProposal(
      { projectId: null, title: 'c', description: '', itemIds: [settled.id], score: 0.5 },
      32,
    );
    store.settleProposal(ignored.id, 'ignored');
    store.settleProposal(done.id, 'attached');
    assert.equal(open.status, 'open');
    assert.deepEqual(
      store.leftoverItems(10).map((item) => item.sourceRef),
      ['newest', 'settled', 'old'],
    );
    assert.deepEqual(
      store.leftoverItems(2).map((item) => item.sourceRef),
      ['newest', 'settled'],
    );
  } finally {
    db.close();
  }
});

test('the retention reads the tried items of one project older than the cut-off, the cut-off itself being kept', () => {
  const { db, store, project } = setup();
  const other = db.createProject('Autre', root);
  try {
    const lot = store.startLot(5);
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const make = (ref, at, projectId = null, tried = true) => {
      const item = store.addItem(message({ sourceRef: ref, projectId }), at).item;
      if (tried) store.markTried([item.id], lot);
      return item;
    };
    make('old', 99);
    make('edge', 100);
    make('untried', 50, null, false);
    make('project', 50, project.id);
    const owned = make('owned', 50);
    store.attachItem(owned.id, topic.id, 'manual', null, 60);
    assert.deepEqual(
      store.unclassifiedBefore(null, 100).map((item) => item.sourceRef),
      ['old'],
    );
    assert.deepEqual(
      store.unclassifiedBefore(project.id, 100).map((item) => item.sourceRef),
      ['project'],
    );
    assert.deepEqual(store.unclassifiedBefore(other.id, 100), []);
  } finally {
    db.close();
  }
});

test('an active topic is idle when its last contribution, or its creation, is before the cut-off', () => {
  const { db, store } = setup();
  try {
    const edge = store.createTopic({ title: 'Au bord' }, 100);
    const never = store.createTopic({ title: 'Jamais' }, 50);
    const contributed = store.createTopic({ title: 'Contribué' }, 10);
    const archived = store.createTopic({ title: 'Rangé' }, 10);
    const item = store.addItem(message({ sourceRef: 'a' }), 90).item;
    store.attachItem(item.id, contributed.id, 'manual', null, 150);
    store.updateTopic(archived.id, { status: 'archived' }, 20);
    assert.deepEqual(
      store.idleTopics(100).map((topic) => topic.title),
      ['Jamais'],
    );
    assert.deepEqual(
      store
        .idleTopics(151)
        .map((topic) => topic.title)
        .sort(),
      ['Au bord', 'Contribué', 'Jamais'],
    );
    assert.equal(edge.lastContributionAt, null);
    assert.equal(never.lastContributionAt, null);
  } finally {
    db.close();
  }
});

test('the items the proposals hold are told for the statuses asked', () => {
  const { db, store } = setup();
  try {
    const open = store.createProposal(
      { projectId: null, title: 'a', description: '', itemIds: ['i1', 'i2'], score: 0.5 },
      1,
    );
    const ignored = store.createProposal(
      { projectId: null, title: 'b', description: '', itemIds: ['i3'], score: 0.5 },
      2,
    );
    store.settleProposal(ignored.id, 'ignored');
    assert.deepEqual([...store.proposedItemIds('open')].sort(), ['i1', 'i2']);
    assert.deepEqual([...store.proposedItemIds('ignored')], ['i3']);
    assert.deepEqual([...store.proposedItemIds('open', 'ignored')].sort(), ['i1', 'i2', 'i3']);
    assert.deepEqual([...store.proposedItemIds()], []);
    assert.equal(open.itemIds.length, 2);
  } finally {
    db.close();
  }
});

test('the items a rule attached are counted from a moment, whatever the rule, and not the ones a batch or the owner attached', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const modes = ['thread', 'branch', 'session', 'file', 'task', 'meeting'];
    modes.forEach((mode, index) =>
      store.addItem(message({ sourceRef: mode, topicId: topic.id, attachMode: mode }), 200 + index),
    );
    store.addItem(message({ sourceRef: 'edge', topicId: topic.id, attachMode: 'thread' }), 100);
    for (const mode of ['classified', 'manual'])
      store.addItem(message({ sourceRef: mode, topicId: topic.id, attachMode: mode }), 300);
    store.addItem(message({ sourceRef: 'free' }), 300);
    assert.equal(store.byRuleSince(0), 7);
    assert.equal(store.byRuleSince(100), 6, 'what was attached at the moment itself belongs to the lot before');
    assert.equal(store.byRuleSince(202), 3);
    assert.equal(store.byRuleSince(205), 0);
  } finally {
    db.close();
  }
});

test('a lot is started, finished with its figures or failed with its cause, and a lot a stop left running is told interrupted', () => {
  const { db, store } = setup();
  try {
    const first = store.startLot(10);
    const second = store.startLot(20);
    const third = store.startLot(30);
    store.finishLot(first, { items: 4, byRule: 1, classified: 3, unclassified: 1, proposals: 2 }, 15);
    store.failLot(second, 'quota atteint', 25);
    assert.deepEqual(
      store
        .lots(10)
        .map((lot) => [
          lot.id,
          lot.startedAt,
          lot.finishedAt,
          lot.items,
          lot.byRule,
          lot.classified,
          lot.unclassified,
          lot.proposals,
          lot.error,
        ]),
      [
        [third, 30, null, 0, 0, 0, 0, 0, null],
        [second, 20, 25, 0, 0, 0, 0, 0, 'quota atteint'],
        [first, 10, 15, 4, 1, 3, 1, 2, null],
      ],
    );
    assert.deepEqual(
      store.lots(2).map((lot) => lot.id),
      [third, second],
    );
    assert.equal(store.interruptOpenLots('interrompu', 40), 1);
    assert.equal(store.interruptOpenLots('interrompu', 41), 0);
    const lots = store.lots(10);
    assert.deepEqual([lots[0].finishedAt, lots[0].error], [40, 'interrompu']);
    assert.deepEqual([lots[1].finishedAt, lots[1].error], [25, 'quota atteint'], 'a lot that ended keeps its own end');
    assert.deepEqual([lots[2].finishedAt, lots[2].error], [15, null]);
  } finally {
    db.close();
  }
});

test('the end of the lot before is the end of the latest lot that went through, 0 when there is none', () => {
  const { db, store } = setup();
  try {
    const first = store.startLot(10);
    assert.equal(store.previousLotEnd(first), 0);
    store.finishLot(first, { items: 0, byRule: 0, classified: 0, unclassified: 0, proposals: 0 }, 15);
    const failed = store.startLot(20);
    store.failLot(failed, 'en panne', 25);
    const running = store.startLot(30);
    const current = store.startLot(40);
    assert.equal(store.previousLotEnd(failed), 15);
    assert.equal(store.previousLotEnd(current), 15, 'a lot that failed or is still running did not classify anything');
    assert.equal(store.previousLotEnd(first), 0, 'only the lots before count');
    store.finishLot(running, { items: 0, byRule: 0, classified: 0, unclassified: 0, proposals: 0 }, 35);
    assert.equal(store.previousLotEnd(current), 35);
  } finally {
    db.close();
  }
});

test('the proposals are listed newest first, of one status or of all, and settled once', () => {
  const { db, store, project } = setup();
  try {
    const first = store.createProposal(
      { projectId: null, title: 'Première', description: 'd', itemIds: ['a', 'b'], score: 0.7 },
      10,
    );
    const second = store.createProposal(
      { projectId: project.id, title: 'Seconde', description: '', itemIds: [], score: 0.9, status: 'created' },
      20,
    );
    const third = store.createProposal(
      { projectId: null, title: 'Tierce', description: '', itemIds: ['c'], score: 0.5 },
      30,
    );
    assert.deepEqual(
      [first.title, first.description, first.itemIds, first.score, first.status, first.projectId, first.createdAt],
      ['Première', 'd', ['a', 'b'], 0.7, 'open', null, 10],
    );
    assert.deepEqual(
      store.listProposals().map((proposal) => proposal.id),
      [third.id, second.id, first.id],
    );
    assert.deepEqual(
      store.listProposals('open').map((proposal) => proposal.id),
      [third.id, first.id],
    );
    assert.deepEqual(
      store.listProposals('created').map((proposal) => proposal.id),
      [second.id],
    );
    assert.equal(store.getProposal(second.id).projectId, project.id);
    assert.equal(store.getProposal('nobody'), null);
    assert.equal(store.settleProposal(first.id, 'ignored'), true);
    assert.equal(store.settleProposal(first.id, 'attached'), false, 'settled once');
    assert.equal(store.getProposal(first.id).status, 'ignored');
    assert.equal(store.settleProposal(second.id, 'ignored'), false);
    assert.equal(store.getProposal(second.id).status, 'created');
    assert.equal(store.settleProposal('nobody', 'ignored'), false);
  } finally {
    db.close();
  }
});

// [SPEC-TP-4] What the synthesis reads and writes.
const built = (text = 'Synthèse', added = []) => ({
  synthesis: { text, decisions: [], questions: [], facts: [], actions: [] },
  added,
});

test('the topics to synthesize are the active ones that hold an unread contribution, the one that waited longest first', () => {
  const { db, store } = setup();
  try {
    const late = store.createTopic({ title: 'Tard' }, 1);
    const early = store.createTopic({ title: 'Tôt' }, 2);
    const read = store.createTopic({ title: 'Lu' }, 3);
    const archived = store.createTopic({ title: 'Rangé' }, 4);
    const empty = store.createTopic({ title: 'Vide' }, 5);
    const add = (topic, ref, at) =>
      store.addItem(message({ sourceRef: ref, topicId: topic.id, attachMode: 'thread' }), at).item;
    add(late, 'l', 300);
    add(early, 'e', 100);
    const done = add(read, 'r', 50);
    add(archived, 'a', 10);
    store.updateTopic(archived.id, { status: 'archived' }, 20);
    store.saveSynthesis(read.id, built(), [done], 60);
    assert.deepEqual(
      store.topicsToSynthesize(10).map((topic) => topic.title),
      ['Tôt', 'Tard'],
    );
    assert.deepEqual(
      store.topicsToSynthesize(1).map((topic) => topic.title),
      ['Tôt'],
    );
    assert.equal(empty.synthesisVersion, 0);
    const attached = store.addItem(message({ sourceRef: 'x' }), 10).item;
    store.attachItem(attached.id, late.id, 'classified', 0.9, 40);
    assert.deepEqual(
      store.topicsToSynthesize(10).map((topic) => topic.title),
      ['Tard', 'Tôt'],
      'the arrival in the topic counts, not the collection: the oldest unread arrival comes first',
    );
  } finally {
    db.close();
  }
});

test('the topic that waits longest is the one whose oldest unread contribution arrived first, whatever the date it was collected', () => {
  const { db, store } = setup();
  try {
    const classifiedLate = store.createTopic({ title: 'Classé tard' }, 1);
    const ruled = store.createTopic({ title: 'Par règle' }, 2);
    const old = store.addItem(message({ sourceRef: 'old' }), 10).item;
    store.attachItem(old.id, classifiedLate.id, 'classified', 0.9, 500);
    store.addItem(message({ sourceRef: 'rule', topicId: ruled.id, attachMode: 'thread' }), 100);
    assert.deepEqual(
      store.topicsToSynthesize(10).map((topic) => topic.title),
      ['Par règle', 'Classé tard'],
    );
  } finally {
    db.close();
  }
});

test('the unread contributions of a topic come in the order they happened, limited, and an edit or a merge makes one unread again', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const other = store.createTopic({ title: 'Autre' }, 2);
    const add = (ref, at, owner = topic) =>
      store.addItem(message({ sourceRef: ref, topicId: owner.id, attachMode: 'thread', occurredAt: at, text: ref }), 10)
        .item;
    const second = add('second', 20);
    const first = add('first', 10);
    const third = add('third', 30);
    const foreign = add('foreign', 5, other);
    assert.deepEqual(
      store.unreadItems(topic.id, 10).map((item) => item.text),
      ['first', 'second', 'third'],
    );
    assert.deepEqual(
      store.unreadItems(topic.id, 2).map((item) => item.text),
      ['first', 'second'],
    );
    store.saveSynthesis(topic.id, built(), [first, second], 50);
    assert.deepEqual(
      store.unreadItems(topic.id, 10).map((item) => item.text),
      ['third'],
    );
    assert.equal(store.setItemText(first.id, 'first, edited', 60), true);
    assert.deepEqual(
      store.unreadItems(topic.id, 10).map((item) => item.text),
      ['first, edited', 'third'],
    );
    store.saveSynthesis(topic.id, built(), store.unreadItems(topic.id, 10), 70);
    store.saveSynthesis(other.id, built(), [foreign], 70);
    assert.equal(store.topicsToSynthesize(10).length, 0);
    store.mergeTopics(other.id, topic.id, 80);
    assert.deepEqual(
      store.unreadItems(topic.id, 10).map((item) => item.text),
      ['foreign'],
      'what passed to the topic that receives is unread there',
    );
    assert.equal(store.unreadItems(third.topicId, 10).length, 1);
  } finally {
    db.close();
  }
});

test('a synthesis is kept as the next version in one write, with what it added and the contributions read so far', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const a = store.addItem(message({ sourceRef: 'a', topicId: topic.id, attachMode: 'thread' }), 10).item;
    const b = store.addItem(message({ sourceRef: 'b', topicId: topic.id, attachMode: 'thread' }), 11).item;
    const c = store.addItem(message({ sourceRef: 'c', topicId: topic.id, attachMode: 'thread' }), 12).item;
    const added = [{ kind: 'decision', ref: 'D1', text: 'Flux ICS' }];
    assert.equal(store.saveSynthesis(topic.id, built('Un', added), [a, b], 100), 1);
    assert.equal(store.saveSynthesis(topic.id, built('Deux'), [c], 200), 2);
    const stored = store.getTopic(topic.id);
    assert.deepEqual([stored.synthesisVersion, JSON.parse(stored.synthesis).text, stored.updatedAt], [2, 'Deux', 200]);
    assert.deepEqual(
      store.synthesisVersions(topic.id).map((v) => [v.topicId, v.version, v.added, v.contributions, v.createdAt]),
      [
        [topic.id, 2, [], 3, 200],
        [topic.id, 1, added, 2, 100],
      ],
    );
    assert.deepEqual(store.synthesisVersions('nobody'), []);
    const row = db.connection
      .prepare('SELECT content FROM topic_syntheses WHERE topic_id = ? AND version = 1')
      .get(topic.id);
    assert.equal(JSON.parse(row.content).text, 'Un', 'every version keeps its content');
  } finally {
    db.close();
  }
});

test('a synthesis marks only the contributions as they were read, and writes nothing for a topic that is gone or archived', () => {
  const { db, store } = setup();
  try {
    const topic = store.createTopic({ title: 'Sujet' }, 1);
    const kept = store.addItem(
      message({ sourceRef: 'k', topicId: topic.id, attachMode: 'thread', text: 'avant' }),
      10,
    ).item;
    const edited = store.addItem(
      message({ sourceRef: 'e', topicId: topic.id, attachMode: 'thread', text: 'avant' }),
      11,
    ).item;
    const moved = store.addItem(message({ sourceRef: 'm', text: 'libre' }), 12).item;
    store.setItemText(edited.id, 'après', 20);
    assert.equal(store.saveSynthesis(topic.id, built(), [kept, edited, moved], 30), 1);
    assert.deepEqual(
      store.unreadItems(topic.id, 10).map((item) => item.text),
      ['après'],
      'the edited one was read as it was, it is read again',
    );
    assert.equal(
      db.connection.prepare('SELECT synthesized FROM topic_items WHERE id = ?').get(moved.id).synthesized,
      0,
    );
    assert.equal(store.synthesisVersions(topic.id)[0].contributions, 1);
    store.updateTopic(topic.id, { status: 'archived' }, 40);
    assert.equal(store.saveSynthesis(topic.id, built('Rangé'), [edited], 50), null);
    assert.equal(store.getTopic(topic.id).synthesisVersion, 1);
    assert.equal(store.synthesisVersions(topic.id).length, 1);
    assert.equal(store.saveSynthesis('nobody', built(), [], 60), null);
  } finally {
    db.close();
  }
});
