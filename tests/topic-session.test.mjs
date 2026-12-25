import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { makeSession } from './fixtures/topic-fixtures.mjs';

// [SPEC-TP-5] Pure topic-session operations on `topicStore`, shared by `GET /api/topic-session/:id` and `cerebro_topic`,
// importable and usable without Fastify.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-topic-session-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { listSessionTopics, readSessionTopic } = await import('../server/topic-session.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { TopicStore } = await import('../server/topic-store.ts');

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

let counter = 0;
function setup() {
  const db = new CerebroDatabase(join(root, `topic-session-${counter++}.db`));
  const project = db.createProject('Topics', root);
  return { db, project, store: new TopicStore(db) };
}

test('server/topic-session.ts imports cleanly in a fresh Node process without loading Fastify', async () => {
  const check = [
    "const mod = await import('./server/topic-session.ts');",
    'const loaded = process.moduleLoadList.join("\\n");',
    'console.log(JSON.stringify({ exports: Object.keys(mod).sort(), fastifyLoaded: /fastify/i.test(loaded) }));',
  ].join(' ');
  const { stdout } = await new Promise((resolve, reject) => {
    execFile(process.execPath, ['--input-type=module', '-e', check], { cwd: process.cwd() }, (error, out) =>
      error ? reject(error) : resolve({ stdout: out }),
    );
  });
  assert.deepEqual(JSON.parse(stdout), {
    exports: ['listSessionTopics', 'readSessionTopic'],
    fastifyLoaded: false,
  });
});

test('listSessionTopics: active topics only, subscribed first (including received 0), then sorted by French title', () => {
  const { db, project, store } = setup();
  try {
    const s1 = makeSession(db, project, { id: 's1' });
    const zSub = store.createTopic({ title: 'Zoulou', projectId: project.id }, 100);
    const eSub = store.createTopic({ title: 'Équipe', projectId: project.id }, 110);
    store.createTopic({ title: 'Zèbre', projectId: null }, 120);
    store.createTopic({ title: 'Éclair', projectId: project.id }, 130);
    store.createTopic({ title: 'Alpha', projectId: null }, 140);
    store.createTopic({ title: 'Ez', projectId: null }, 150);
    const archived = store.createTopic({ title: 'Rangé', projectId: project.id }, 160);
    store.subscribe(archived.id, s1.id, 1, 165);
    store.updateTopic(archived.id, { status: 'archived' }, 170);

    store.saveSynthesis(
      zSub.id,
      {
        synthesis: { text: 'Synthèse Zoulou.', decisions: [], questions: [], facts: [], actions: [] },
        added: [],
      },
      [],
      200,
    );
    store.subscribe(zSub.id, s1.id, 1, 210);
    store.subscribe(eSub.id, s1.id, 0, 220);

    const topics = listSessionTopics(store, s1.id);
    assert.deepEqual(
      topics.map((entry) => ({
        slug: entry.slug,
        title: entry.title,
        version: entry.version,
        subscribed: entry.subscribed,
        received: entry.received,
      })),
      [
        { slug: 'equipe', title: 'Équipe', version: 0, subscribed: true, received: 0 },
        { slug: 'zoulou', title: 'Zoulou', version: 1, subscribed: true, received: 1 },
        { slug: 'alpha', title: 'Alpha', version: 0, subscribed: false, received: null },
        { slug: 'eclair', title: 'Éclair', version: 0, subscribed: false, received: null },
        { slug: 'ez', title: 'Ez', version: 0, subscribed: false, received: null },
        { slug: 'zebre', title: 'Zèbre', version: 0, subscribed: false, received: null },
      ],
    );
    assert.equal(topics[1].updatedAt, 200);
  } finally {
    db.close();
  }
});

test('readSessionTopic: 404 when absent or archived, advances markReceived for subscribers, formats synthesis text', () => {
  const { db, project, store } = setup();
  try {
    const sub = makeSession(db, project, { id: 'sub' });
    const free = makeSession(db, project, { id: 'free' });
    const agenda = store.createTopic({ title: 'Agenda', projectId: project.id }, 100);
    const archived = store.createTopic({ title: 'Ancien', projectId: project.id }, 110);
    store.subscribe(archived.id, sub.id, 0, 115);
    store.updateTopic(archived.id, { status: 'archived' }, 120);

    assert.deepEqual(readSessionTopic(store, sub.id, 'absent'), {
      ok: false,
      status: 404,
      message: 'Topic introuvable',
    });
    assert.deepEqual(readSessionTopic(store, sub.id, 'ancien'), {
      ok: false,
      status: 404,
      message: 'Topic introuvable',
    });
    assert.equal(store.receivedVersion(archived.id, sub.id), 0);

    store.subscribe(agenda.id, sub.id, 0, 130);
    const beforeSynthesis = readSessionTopic(store, sub.id, 'agenda');
    assert.deepEqual(beforeSynthesis, {
      ok: true,
      value: {
        topic: {
          slug: 'agenda',
          title: 'Agenda',
          version: 0,
          updatedAt: 100,
          subscribed: true,
          received: 0,
        },
        text: null,
      },
    });

    store.saveSynthesis(
      agenda.id,
      {
        synthesis: {
          text: 'Point de situation.',
          decisions: [{ id: 'D1', date: '2026-12-20', statement: 'Valider le flux', itemIds: ['i1'] }],
          questions: ['Quel fuseau horaire ?'],
          facts: [{ label: 'ICS', text: 'Rafraîchi toutes les 5 min', itemIds: ['i1'] }],
          actions: [{ kind: 'task', label: 'Action réservée au propriétaire' }],
        },
        added: [],
      },
      [],
      300,
    );

    const unsubscribedRead = readSessionTopic(store, free.id, 'agenda');
    assert.equal(unsubscribedRead.ok, true);
    assert.equal(unsubscribedRead.value.topic.subscribed, false);
    assert.equal(unsubscribedRead.value.topic.received, null);
    assert.equal(store.receivedVersion(agenda.id, free.id), null);

    const subscribedRead = readSessionTopic(store, sub.id, 'agenda');
    assert.deepEqual(subscribedRead, {
      ok: true,
      value: {
        topic: {
          slug: 'agenda',
          title: 'Agenda',
          version: 1,
          updatedAt: 300,
          subscribed: true,
          received: 1,
        },
        text: [
          'Point de situation.',
          'Décisions :',
          '- D1 (2026-12-20) : Valider le flux',
          'Questions ouvertes :',
          '- Quel fuseau horaire ?',
          'Faits :',
          '- ICS : Rafraîchi toutes les 5 min',
        ].join('\n'),
      },
    });
    assert.equal(store.receivedVersion(agenda.id, sub.id), 1);
  } finally {
    db.close();
  }
});

test('readSessionTopic returns null text when stored synthesis JSON is unreadable', () => {
  const marked = [];
  const brokenTopic = {
    id: 't1',
    slug: 'broken',
    title: 'Broken',
    status: 'active',
    synthesis: '{not-json',
    synthesisVersion: 3,
    updatedAt: 500,
  };
  const fakeStore = {
    getTopicBySlug: (slug) => (slug === 'broken' ? brokenTopic : null),
    markReceived: (sessionId, entries) => marked.push({ sessionId, entries }),
    receivedVersion: () => 3,
  };
  const result = readSessionTopic(fakeStore, 's1', 'broken');
  assert.deepEqual(marked, [{ sessionId: 's1', entries: [{ topicId: 't1', version: 3 }] }]);
  assert.deepEqual(result, {
    ok: true,
    value: {
      topic: {
        slug: 'broken',
        title: 'Broken',
        version: 3,
        updatedAt: 500,
        subscribed: true,
        received: 3,
      },
      text: null,
    },
  });
});
