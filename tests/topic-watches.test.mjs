import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSlackRef, restoreTopicWatches, syncSlackWatches } from '../server/topic-watches.ts';

// [SPEC-TP-2] [SPEC-TP-6] The Slack watches of a topic are what its sources say.
const topic = (over = {}) => ({ id: 't1', status: 'active', sources: [], ...over });
const slack = (ref) => ({ kind: 'slack', ref });

/** A notifier that keeps the watches it is given and says what it was asked. */
function fakeNotifier(initial = []) {
  const watches = [...initial];
  const calls = [];
  return {
    calls,
    watches,
    topicWatches: (topicId) => watches.filter((watch) => watch.topicId === topicId),
    addTopicWatch(topicId, request) {
      calls.push(['add', topicId, request.channel, request.threadTs, request.since]);
      watches.push({ id: `w${calls.length}`, topicId, channel: request.channel, threadTs: request.threadTs });
    },
    removeTopicWatches(topicId, ref) {
      calls.push(['remove', topicId, ref]);
      const index = watches.findIndex((watch) => watch.topicId === topicId && watch.id === ref);
      if (index >= 0) watches.splice(index, 1);
    },
  };
}

test('a Slack source is a channel, or a thread of a channel', () => {
  assert.deepEqual(parseSlackRef('C0123ABC'), { channel: 'C0123ABC', threadTs: null });
  assert.deepEqual(parseSlackRef('C0123ABC:1700000000.000100'), { channel: 'C0123ABC', threadTs: '1700000000.000100' });
});

test('an active topic gets one watch per Slack source, from now, and the other sources make none', () => {
  const notifier = fakeNotifier();
  const before = Date.now() / 1000;
  syncSlackWatches(
    notifier,
    topic({ sources: [slack('C1'), slack('C2:1700000000.000100'), { kind: 'branch', ref: 'main' }] }),
  );
  assert.deepEqual(
    notifier.calls.map((call) => call.slice(0, 4)),
    [
      ['add', 't1', 'C1', null],
      ['add', 't1', 'C2', '1700000000.000100'],
    ],
  );
  for (const call of notifier.calls) {
    assert.match(call[4], /^\d+\.\d{6}$/);
    assert.ok(Number(call[4]) >= before - 1 && Number(call[4]) <= Date.now() / 1000 + 1, 'the watch starts now');
  }
  assert.equal(notifier.calls[0][4], notifier.calls[1][4], 'one moment for the whole sync');
});

test('the watch starts at the moment it is given', () => {
  const notifier = fakeNotifier();
  syncSlackWatches(notifier, topic({ sources: [slack('C1')] }), '1700000000.000000');
  assert.equal(notifier.calls[0][4], '1700000000.000000');
});

test('a source already watched is left alone, and a channel is not mistaken for one of its threads', () => {
  const notifier = fakeNotifier([
    { id: 'a', topicId: 't1', channel: 'C1', threadTs: null },
    { id: 'b', topicId: 't1', channel: 'C2', threadTs: '1.000001' },
  ]);
  syncSlackWatches(notifier, topic({ sources: [slack('C1'), slack('C2:1.000001'), slack('C2')] }));
  assert.deepEqual(
    notifier.calls.map((call) => call.slice(0, 4)),
    [['add', 't1', 'C2', null]],
  );
  syncSlackWatches(notifier, topic({ sources: [slack('C1'), slack('C2:1.000001'), slack('C2')] }));
  assert.equal(notifier.calls.length, 1, 'a second sync changes nothing');
});

test('a watch whose source is gone is stopped, and the watches of the other topics are not touched', () => {
  const notifier = fakeNotifier([
    { id: 'a', topicId: 't1', channel: 'C1', threadTs: null },
    { id: 'b', topicId: 't1', channel: 'C2', threadTs: '1.000001' },
    { id: 'c', topicId: 't2', channel: 'C1', threadTs: null },
  ]);
  syncSlackWatches(notifier, topic({ sources: [slack('C1')] }));
  assert.deepEqual(notifier.calls, [['remove', 't1', 'b']]);
  assert.deepEqual(
    notifier.watches.map((watch) => watch.id),
    ['a', 'c'],
  );
});

test('an archived topic has no watch', () => {
  const notifier = fakeNotifier([{ id: 'a', topicId: 't1', channel: 'C1', threadTs: null }]);
  syncSlackWatches(notifier, topic({ status: 'archived', sources: [slack('C1')] }));
  assert.deepEqual(notifier.calls, [['remove', 't1', 'a']]);
  syncSlackWatches(notifier, topic({ status: 'archived', sources: [slack('C1')] }));
  assert.equal(notifier.calls.length, 1);
});

test('at start-up every topic is made right, and one that cannot be does not stop the others', () => {
  const notifier = fakeNotifier([{ id: 'old', topicId: 't3', channel: 'C9', threadTs: null }]);
  const failing = new Error('Slack ne répond pas');
  const original = notifier.addTopicWatch;
  notifier.addTopicWatch = (topicId, request) => {
    if (topicId === 't1') throw failing;
    original(topicId, request);
  };
  const all = [
    topic({ id: 't1', sources: [slack('C1')] }),
    topic({ id: 't2', sources: [slack('C2')] }),
    topic({ id: 't3', status: 'archived', sources: [slack('C9')] }),
  ];
  const store = {
    listTopics: (filter = {}) => all.filter((entry) => filter.status === undefined || entry.status === filter.status),
  };
  const errors = [];
  restoreTopicWatches(notifier, store, (cause) => errors.push(cause));
  assert.deepEqual(errors, [failing]);
  assert.deepEqual(
    notifier.calls.map((call) => call.slice(0, 3)),
    [
      ['add', 't2', 'C2'],
      ['remove', 't3', 'old'],
    ],
  );
});
