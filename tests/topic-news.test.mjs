import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';

// [SPEC-TP-5] What a session reads of the topics it follows: the formatter shared by the hook, the launch message and
// `cerebro-topic show`; what the store says is not received yet; what the collector hands over and when it moves the
// session on; the topics of a task for a launch.
const root = mkdtempSync(join(tmpdir(), 'cerebro-topic-news-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
const { DEFAULT_TOPIC_MACHINE_SETTINGS } = await import('../shared/topic-settings.ts');
const { NEWS_MAX, NEWS_TYPED_MAX, newsText, synthesisLines } = await import('../shared/topic-news.ts');
const { topicSlug } = await import('../shared/topics.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { TopicCollector } = await import('../server/topic-collector.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { makeSession } = await import('./fixtures/topic-fixtures.mjs');

const db = new CerebroDatabase(':memory:');
const store = new TopicStore(db);
const project = db.createProject('Demo', root);
let changes = 0;
const logged = [];
let clock = 10_000;
const collector = new TopicCollector(db, store, {
  settings: () => ({ ...DEFAULT_TOPIC_MACHINE_SETTINGS }),
  onChange: () => changes++,
  log: (cause, message) => logged.push({ cause, message }),
  now: () => clock,
});

beforeEach(() => {
  for (const row of store.listTopics()) store.deleteTopic(row.id);
  db.connection.prepare('DELETE FROM sessions').run();
  db.setProjectTopicSettings(project.id, null);
  changes = 0;
  logged.length = 0;
  collector.errors.length = 0;
  clock = 10_000;
  mock.restoreAll();
});
after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const synthesis = (text = 'Le point.', over = {}) => ({
  text,
  decisions: [],
  questions: [],
  facts: [],
  actions: [],
  ...over,
});
const decision = (n, statement) => ({ kind: 'decision', ref: `D${n}`, text: statement });
const fact = (label, text) => ({ kind: 'fact', ref: label, text });
const topic = (title = 'Migration', sources = [], over = {}) =>
  store.createTopic({ title, projectId: project.id, sources, ...over }, clock);
/** The next version of the synthesis of `topicRow`, adding `added`. */
const publish = (topicRow, added = [], text = 'Le point.', content = {}) =>
  store.saveSynthesis(topicRow.id, { synthesis: synthesis(text, content), added }, [], clock++);
const follow = (topicRow, session, at = 0) => store.subscribe(topicRow.id, session.id, at, clock++);

// The formatter

test('the news of a topic: the header of the spec, one line per addition, then where to read all of it', () => {
  const text = newsText([
    {
      slug: 'migration',
      title: 'Migration',
      kind: 'news',
      additions: [decision(6, 'On garde SQLite'), fact('flux ICS', 'Le flux met 5 min à se rafraîchir')],
    },
  ]);
  assert.equal(
    text,
    [
      '[Topic « Migration » · nouveautés depuis ton dernier tour]',
      '- D6 : On garde SQLite',
      '- Fait · flux ICS : Le flux met 5 min à se rafraîchir',
      'Synthèse complète : `cerebro_topic` avec `action: "show"` et `slug: "migration"` (sans cet outil : cerebro-topic show migration)',
    ].join('\n'),
  );
});

test('the whole synthesis: the text, then decisions, open questions and facts, each section only when it has lines', () => {
  const full = synthesis('Premier paragraphe.\nSecond paragraphe.', {
    decisions: [{ id: 'D1', date: '2026-12-20', statement: 'On passe à Node 24', itemIds: ['a'] }],
    questions: ['Qui relit ?'],
    facts: [{ label: 'CI', text: 'Verte depuis lundi', itemIds: ['a'] }],
    actions: [{ kind: 'task', label: 'Créer la tâche' }],
  });
  assert.deepEqual(synthesisLines(full), [
    'Premier paragraphe.',
    'Second paragraphe.',
    'Décisions :',
    '- D1 (2026-12-20) : On passe à Node 24',
    'Questions ouvertes :',
    '- Qui relit ?',
    'Faits :',
    '- CI : Verte depuis lundi',
  ]);
  assert.deepEqual(synthesisLines(synthesis('Seulement le texte.')), ['Seulement le texte.']);
  assert.deepEqual(synthesisLines(synthesis('  ', { questions: ['Q ?'] })), ['Questions ouvertes :', '- Q ?']);
  assert.equal(
    newsText([{ slug: 'migration', title: 'Migration', kind: 'full', synthesis: synthesis('Le point.') }]),
    '[Topic « Migration » · synthèse]\nLe point.',
  );
});

test('several topics make one paragraph each, in the order given; none makes no text', () => {
  const text = newsText([
    { slug: 'a', title: 'A', kind: 'news', additions: [decision(1, 'x')] },
    { slug: 'b', title: 'B', kind: 'full', synthesis: synthesis('Le point B.') },
  ]);
  assert.equal(
    text,
    [
      '[Topic « A » · nouveautés depuis ton dernier tour]',
      '- D1 : x',
      'Synthèse complète : `cerebro_topic` avec `action: "show"` et `slug: "a"` (sans cet outil : cerebro-topic show a)',
      '',
      '[Topic « B » · synthèse]',
      'Le point B.',
    ].join('\n'),
  );
  assert.equal(newsText([]), null);
});

const crowded = (topics, additions) =>
  Array.from({ length: topics }, (_, t) => ({
    slug: `topic-${t}`,
    title: `Topic ${t}`,
    kind: 'news',
    additions: Array.from({ length: additions }, (_, a) => decision(a + 1, `Décision ${t}.${a} ${'x'.repeat(60)}`)),
  }));

test('a block over the limit stops at the end of a line, says where to read on, and never exceeds the limit', () => {
  const topics = crowded(30, 20);
  const text = newsText(topics);
  assert.ok(text.length <= NEWS_MAX, `${text.length} characters`);
  const whole = newsText(topics, 1_000_000).split('\n');
  const lines = text.split('\n');
  const reference = lines.pop();
  assert.deepEqual(lines, whole.slice(0, lines.length), 'what is kept is the beginning, whole lines only');
  assert.match(
    reference,
    /^… Suite coupée \(8000 caractères\) : `cerebro_topic` avec `action: "show"` et le `slug` topic-\d+(, topic-\d+){0,4}/,
  );
  assert.match(
    reference,
    / et \d+ autre\(s\), donnés par `action: "list"` \(sans cet outil : cerebro-topic show <slug>, cerebro-topic list\)$/,
  );
  // The topic that was being read when the text stopped is the first one named.
  const lastHeader = lines.filter((line) => line.startsWith('[Topic « ')).at(-1);
  assert.ok(reference.includes(`\`slug\` topic-${lastHeader.match(/Topic (\d+)/)[1]}`), reference);
  assert.ok(lines.length > 50, 'most of the room is used');
});

test('the text of a synthesis is trimmed before it is split into lines', () => {
  assert.deepEqual(synthesisLines(synthesis('  Le point.\n  \n')), ['Le point.']);
});

// A first topic whose lines leave exactly `room` characters used, then a long line that does not fit.
const edge = (extra) => {
  const header = '[Topic « A » · synthèse]';
  const max = 1_000;
  const room = max - 600;
  const second = room - (header.length + 1) - 1 + extra;
  const topics = [
    {
      slug: 'a',
      title: 'A',
      kind: 'full',
      synthesis: synthesis(`${'x'.repeat(second)}\n${'y'.repeat(900)}`),
    },
  ];
  return { text: newsText(topics, max), second };
};

test('a line that ends exactly where the room ends is kept; one character more and it is dropped', () => {
  const fits = edge(0);
  assert.ok(fits.text.includes('x'.repeat(fits.second)), 'exactly the room: kept');
  assert.ok(!fits.text.includes('yyyy'), 'the next line did not fit');
  const over = edge(1);
  assert.ok(!over.text.includes('x'.repeat(over.second)), 'one character over: dropped');
  assert.match(over.text, /^\[Topic « A » · synthèse\]\n… Suite coupée/);
});

test('a block that fits exactly is not cut; one more character cuts it', () => {
  const topics = crowded(1, 3);
  const whole = newsText(topics);
  assert.equal(newsText(topics, whole.length), whole);
  const cut = newsText(topics, whole.length - 1);
  assert.notEqual(cut, whole);
  assert.match(cut, /Suite coupée/);
});

test('the reference names at most five topics and counts the others', () => {
  const text = newsText(crowded(12, 4), 900);
  const reference = text.split('\n').at(-1);
  assert.equal(reference.match(/topic-\d+/g).length, 5, reference);
  assert.match(reference, / et 7 autre\(s\), donnés par `action: "list"`/);
  const few = newsText(crowded(2, 12), 1500).split('\n').at(-1);
  assert.doesNotMatch(few, /autre\(s\)/, 'no count when every topic left is named');
});

test('a cut text never exceeds the limit, even with five slugs of the longest kind and the count of the others', () => {
  const longest = topicSlug('x'.repeat(200));
  assert.equal(longest.length, 60);
  // The store adds a suffix to a slug already taken. The text stops in the first topic, whose lines fill the room.
  const topics = Array.from({ length: 1_000 }, (_, n) => ({
    slug: `${longest}-${1_000 + n}`,
    title: 'T',
    kind: 'full',
    synthesis: synthesis(Array(NEWS_MAX).fill('x').join('\n')),
  }));
  for (const max of [NEWS_MAX, NEWS_MAX - 1, NEWS_TYPED_MAX, NEWS_TYPED_MAX - 1]) {
    const text = newsText(topics, max);
    assert.ok(text.length <= max, `${text.length} characters for ${max}`);
    const reference = text.split('\n').at(-1);
    assert.equal(text.length - reference.length >= max - 601, true, 'the room is full');
    for (const { slug } of topics.slice(0, 5)) assert.ok(reference.includes(slug), reference);
    assert.match(reference, / et 995 autre\(s\)/);
  }
});

test('the reference counts the topics after the one where the text stopped', () => {
  const topics = crowded(12, 1);
  const text = newsText(topics, 1_800);
  const lines = text.split('\n');
  const reference = lines.pop();
  const stopped = Number(
    lines
      .filter((line) => line.startsWith('[Topic « '))
      .at(-1)
      .match(/Topic (\d+)/)[1],
  );
  assert.ok(stopped > 1 && stopped < 7, `stopped in topic ${stopped}`);
  assert.match(reference, new RegExp(`\`slug\` topic-${stopped}, topic-${stopped + 1}`));
  assert.match(reference, new RegExp(` et ${12 - stopped - 5} autre\\(s\\), donnés par `));
});

test('a first line too long for the room leaves only the reference', () => {
  const huge = [
    { slug: 'long', title: 'Long', kind: 'full', synthesis: synthesis('y'.repeat(NEWS_MAX)) },
    { slug: 'short', title: 'Short', kind: 'full', synthesis: synthesis('court') },
  ];
  const text = newsText(huge);
  assert.ok(text.length <= NEWS_MAX);
  assert.match(text, /`slug` long, short \(sans cet outil : cerebro-topic show <slug>\)$/);
});

// The store

test('a session that received nothing is owed the whole synthesis, then the additions of each later version', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  follow(row, session);
  assert.deepEqual(store.pendingNews(session.id), [], 'a topic without synthesis has nothing to say');
  publish(row, [decision(1, 'Un')], 'Premier point.');
  let pending = store.pendingNews(session.id);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].version, 1);
  assert.equal(pending[0].topic.kind, 'full');
  assert.equal(pending[0].topic.synthesis.text, 'Premier point.');
  assert.deepEqual([pending[0].topic.slug, pending[0].topic.title], [row.slug, 'Migration']);

  store.markReceived(session.id, pending);
  assert.deepEqual(store.pendingNews(session.id), []);
  publish(row, [decision(2, 'Deux')]);
  publish(row, [fact('CI', 'Verte'), decision(3, 'Trois')]);
  pending = store.pendingNews(session.id);
  assert.equal(pending[0].version, 3);
  assert.equal(pending[0].topic.kind, 'news');
  assert.deepEqual(
    pending[0].topic.additions.map((addition) => addition.ref),
    ['D2', 'CI', 'D3'],
    'every version after the last received, in order',
  );
  store.markReceived(session.id, pending);
  publish(row, [decision(4, 'Quatre')]);
  assert.deepEqual(
    store.pendingNews(session.id)[0].topic.additions.map((addition) => addition.ref),
    ['D4'],
    'a version already received is not repeated',
  );
});

test('a version that added nothing is listed with no text so that the session still moves on', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  publish(row, [decision(1, 'Un')]);
  follow(row, session, 1);
  publish(row, []);
  const pending = store.pendingNews(session.id);
  assert.deepEqual(pending, [{ topicId: row.id, version: 2, topic: null }]);
  store.markReceived(session.id, pending);
  assert.deepEqual(store.pendingNews(session.id), []);
});

test('an archived topic and the topics of another session are left out', () => {
  const kept = topic('Gardé');
  const archived = topic('Rangé');
  const mine = makeSession(db, project, { id: 'mine' });
  const other = makeSession(db, project, { id: 'other' });
  follow(kept, mine);
  follow(archived, mine);
  follow(topic('Autre'), other);
  publish(kept, [decision(1, 'a')]);
  publish(archived, [decision(1, 'b')]);
  for (const row of store.listTopics()) if (row.title === 'Autre') publish(row, [decision(1, 'c')]);
  store.updateTopic(archived.id, { status: 'archived' });
  assert.deepEqual(
    store.pendingNews(mine.id).map((entry) => entry.topicId),
    [kept.id],
  );
});

test('the topics come in the order the session subscribed to them', () => {
  const first = topic('Premier');
  const second = topic('Second');
  const session = makeSession(db, project, { id: 's1' });
  store.subscribe(second.id, session.id, 0, 200);
  store.subscribe(first.id, session.id, 0, 100);
  publish(first, [decision(1, 'a')]);
  publish(second, [decision(1, 'b')]);
  assert.deepEqual(
    store.pendingNews(session.id).map((entry) => entry.topic.title),
    ['Premier', 'Second'],
  );
});

test('a session is moved on to a version, never back, and only for the topics it follows', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  follow(row, session);
  store.markReceived(session.id, [{ topicId: row.id, version: 5 }]);
  assert.equal(store.receivedVersion(row.id, session.id), 5);
  store.markReceived(session.id, [{ topicId: row.id, version: 2 }]);
  assert.equal(store.receivedVersion(row.id, session.id), 5, 'never back');
  store.markReceived(session.id, [{ topicId: row.id, version: 5 }]);
  assert.equal(store.receivedVersion(row.id, session.id), 5);
  const stranger = makeSession(db, project, { id: 'stranger' });
  store.markReceived(stranger.id, [{ topicId: row.id, version: 9 }]);
  assert.equal(store.receivedVersion(row.id, stranger.id), null, 'no subscription is made by receiving');
});

test('the subscribers of a topic, the oldest first, and what a session has received', () => {
  const row = topic();
  const a = makeSession(db, project, { id: 'a' });
  const b = makeSession(db, project, { id: 'b' });
  store.subscribe(row.id, b.id, 0, 200);
  store.subscribe(row.id, a.id, 3, 100);
  assert.deepEqual(store.subscribersOf(row.id), [
    { sessionId: 'a', lastVersion: 3, createdAt: 100 },
    { sessionId: 'b', lastVersion: 0, createdAt: 200 },
  ]);
  assert.equal(store.receivedVersion(row.id, 'a'), 3);
  assert.equal(store.receivedVersion(row.id, 'absent'), null);
  assert.deepEqual(store.subscribersOf('absent'), []);
});

test('deleting a session takes its subscriptions with it', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  follow(row, session);
  assert.equal(store.subscribersOf(row.id).length, 1);
  assert.equal(db.deleteSession(session.id), true);
  assert.deepEqual(store.subscribersOf(row.id), []);
});

// The collector

test('the news are handed over with the way to commit them: nothing moves until the text is on its way', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  follow(row, session);
  publish(row, [decision(1, 'Un')], 'Le point.');
  const first = collector.readNews(session.id);
  assert.equal(first.text, '[Topic « Migration » · synthèse]\nLe point.');
  assert.equal(collector.readNews(session.id).text, first.text, 'read again before the commit: the same text');
  first.commit();
  assert.equal(collector.readNews(session.id), null);
  publish(row, [decision(2, 'Deux')]);
  assert.match(collector.readNews(session.id).text, /nouveautés depuis ton dernier tour\]\n- D2 : Deux/);
});

test('a text for the terminal of another agent holds what it is told to, and says where to read the rest', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  publish(row, []);
  follow(row, session, 1);
  const added = Array.from({ length: 60 }, (_, n) => decision(n + 1, `Décision numéro ${n + 1} ${'é'.repeat(80)}`));
  publish(row, added);
  const whole = collector.readNews(session.id).text;
  assert.ok(whole.length > NEWS_TYPED_MAX && whole.length <= NEWS_MAX, `${whole.length} characters`);
  assert.ok(!whole.includes('Suite coupée'));
  const typed = collector.readNews(session.id, NEWS_TYPED_MAX).text;
  assert.ok(typed.length <= NEWS_TYPED_MAX, `${typed.length} characters`);
  assert.match(
    typed,
    /Suite coupée \(3000 caractères\) : `cerebro_topic` avec `action: "show"` et le `slug` migration \(/,
  );
  assert.equal(NEWS_TYPED_MAX, 3000);
});

test('a version made between the reading and the commit is left for the next turn', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  follow(row, session);
  publish(row, [decision(1, 'Un')]);
  const news = collector.readNews(session.id);
  publish(row, [decision(2, 'Deux')]);
  news.commit();
  assert.equal(store.receivedVersion(row.id, session.id), 1);
  assert.match(collector.takeNews(session.id), /- D2 : Deux/);
  assert.equal(collector.takeNews(session.id), null);
});

test('takeNews moves the session on when it hands the text over, and says nothing when nothing is new', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  assert.equal(collector.takeNews(session.id), null, 'not subscribed');
  follow(row, session);
  assert.equal(collector.takeNews(session.id), null, 'no synthesis yet');
  publish(row, [decision(1, 'Un')]);
  assert.ok(collector.takeNews(session.id).includes('Le point.'));
  assert.equal(store.receivedVersion(row.id, session.id), 1);
  assert.equal(collector.takeNews('absent'), null);
  assert.deepEqual(collector.errors, [], 'a session that is gone is not an error');
});

test('a version that added nothing moves the session on without a text', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  publish(row, [decision(1, 'Un')]);
  follow(row, session, 1);
  publish(row, []);
  assert.equal(collector.takeNews(session.id), null);
  assert.equal(store.receivedVersion(row.id, session.id), 2);
});

test('with the injection switched off for the project nothing is handed over and nothing moves', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  follow(row, session, 0);
  publish(row, [decision(1, 'Un')]);
  db.setProjectTopicSettings(project.id, {
    sources: ['slack'],
    threshold: 0.75,
    keepUnclassifiedDays: 30,
    injectNews: false,
  });
  assert.equal(collector.takeNews(session.id), null);
  assert.equal(collector.readNews(session.id), null);
  assert.equal(store.receivedVersion(row.id, session.id), 0, 'what was missed is still owed');
  db.setProjectTopicSettings(project.id, null);
  assert.ok(collector.takeNews(session.id).includes('Le point.'), 'switched on again: the whole synthesis comes');
});

test('a failure while the news are made is kept for the screen and the turn goes on without them', () => {
  const session = makeSession(db, project, { id: 's1' });
  mock.method(store, 'pendingNews', () => {
    throw new Error('base illisible');
  });
  assert.equal(collector.takeNews(session.id), null);
  assert.equal(collector.errors.length, 1);
  assert.equal(collector.errors[0].source, 'news');
  assert.match(collector.errors[0].message, /base illisible/);
  assert.match(logged[0].message, /\(news\)/);
});

test('a failure of the commit is kept for the screen and does not throw', () => {
  const row = topic();
  const session = makeSession(db, project, { id: 's1' });
  follow(row, session);
  publish(row, [decision(1, 'Un')]);
  const news = collector.readNews(session.id);
  mock.method(store, 'markReceived', () => {
    throw new Error('disque plein');
  });
  assert.doesNotThrow(() => news.commit());
  assert.equal(collector.errors[0].source, 'news');
});

test('the topics a task is linked to: their synthesis for the launch message, read once, subscribed at that version', () => {
  const linked = topic('Lié', [{ kind: 'task', ref: 'task-1' }]);
  topic('Autre tâche', [{ kind: 'task', ref: 'task-2' }]);
  topic('Branche', [{ kind: 'branch', ref: 'task-1' }]);
  const archived = topic('Rangé', [{ kind: 'task', ref: 'task-1' }]);
  publish(linked, [decision(1, 'Un')], 'Le point du lié.');
  publish(archived, [decision(1, 'Un')], 'Rangé.');
  store.updateTopic(archived.id, { status: 'archived' });

  const launch = collector.launchTopics('task-1');
  assert.equal(launch.text, '[Topic « Lié » · synthèse]\nLe point du lié.');
  publish(linked, [decision(2, 'Deux')]);
  const session = makeSession(db, project, { id: 's1' });
  launch.subscribe(session.id);
  assert.equal(store.receivedVersion(linked.id, session.id), 1, 'the version the message carries, not the one of now');
  assert.deepEqual(
    store.pendingNews(session.id).map((entry) => entry.version),
    [2],
    'the later one goes as news',
  );
  assert.equal(store.subscribersOf(archived.id).length, 0);
  assert.equal(changes, 1);
  launch.subscribe(session.id);
  assert.equal(changes, 1, 'subscribing again changes nothing');
});

test('a topic of the task that has no synthesis yet is followed from nothing, with no text', () => {
  const row = topic('Neuf', [{ kind: 'task', ref: 'task-1' }]);
  const launch = collector.launchTopics('task-1');
  assert.equal(launch.text, null);
  const session = makeSession(db, project, { id: 's1' });
  launch.subscribe(session.id);
  assert.equal(store.receivedVersion(row.id, session.id), 0);
  assert.equal(collector.launchTopics('task-without-topics').text, null);
});

test('the topics a session already follows are left out of its next launch message', () => {
  const known = topic('Connu', [{ kind: 'task', ref: 'task-1' }]);
  const fresh = topic('Nouveau', [{ kind: 'task', ref: 'task-1' }]);
  publish(known, [], 'Connu.');
  publish(fresh, [], 'Nouveau.');
  const session = makeSession(db, project, { id: 's1' });
  follow(known, session, 1);
  const launch = collector.launchTopics('task-1', session.id);
  assert.equal(launch.text, '[Topic « Nouveau » · synthèse]\nNouveau.');
  launch.subscribe(session.id);
  assert.equal(store.receivedVersion(known.id, session.id), 1, 'what it had received is kept');
  assert.equal(store.receivedVersion(fresh.id, session.id), 1);
});

test('a failure while the topics of a task are read is kept for the screen and the launch goes on without them', () => {
  mock.method(store, 'following', () => {
    throw new Error('lecture impossible');
  });
  const launch = collector.launchTopics('task-1');
  assert.equal(launch.text, null);
  assert.doesNotThrow(() => launch.subscribe('s1'));
  assert.equal(collector.errors[0].source, 'news');
  collector.subscribeTask('task-1', 's1');
  assert.equal(collector.errors.length, 2);
});

test('a failure while a session is subscribed is kept for the screen and does not stop the launch', () => {
  const row = topic('Lié', [{ kind: 'task', ref: 'task-1' }]);
  const launch = collector.launchTopics('task-1');
  mock.method(store, 'subscribe', () => {
    throw new Error('base verrouillée');
  });
  assert.doesNotThrow(() => launch.subscribe('s1'));
  assert.equal(collector.errors[0].source, 'news');
  assert.match(collector.errors[0].message, /base verrouillée/);
  assert.match(logged[0].message, /\(news\)/);
  assert.notEqual(row, null);
});

test('a session that takes a task follows its topics with nothing received, and keeps what it had received', () => {
  const a = topic('A', [{ kind: 'task', ref: 'task-1' }]);
  const b = topic('B', [{ kind: 'task', ref: 'task-1' }]);
  publish(b, [decision(1, 'Un')]);
  publish(b, [decision(2, 'Deux')]);
  const session = makeSession(db, project, { id: 's1' });
  follow(a, session, 4);
  collector.subscribeTask('task-1', session.id);
  assert.equal(store.receivedVersion(a.id, session.id), 4);
  assert.equal(store.receivedVersion(b.id, session.id), 0);
  assert.equal(changes, 1);
  collector.subscribeTask('task-1', session.id);
  assert.equal(changes, 1);
});
