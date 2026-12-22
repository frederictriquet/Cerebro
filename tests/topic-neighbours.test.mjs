import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEIGHBOUR_MIN_SCORE, NEIGHBOURS_MAX, topicNeighbours } from '../shared/topic-neighbours.ts';

// [SPEC-TP-6] The neighbours of a topic: the candidates of a merge, found without an agent.
let counter = 0;
const topic = (title, over = {}) => ({
  id: `t${counter++}`,
  title,
  keywords: [],
  projectId: null,
  status: 'active',
  sources: [],
  ...over,
});
const ids = (list) => list.map((entry) => entry.topic.id);

test('topics that share enough words of their titles and keywords are neighbours, the closest first', () => {
  const base = topic('Calendrier agenda flux', { keywords: ['ics'] });
  const close = topic('Agenda et calendrier', { keywords: ['ics'] });
  const near = topic('Agenda calendrier partagé');
  const sparse = topic('Calendrier partagé');
  const far = topic('Facturation client');
  const result = topicNeighbours(base, [base, far, sparse, near, close]);
  assert.deepEqual(ids(result), [close.id, near.id]);
  assert.deepEqual(result[0].sharedWords, ['agenda', 'calendrier', 'ics']);
  assert.equal(result[0].sharedSources, 0);
  assert.equal(result[0].score, 3 / 4);
  assert.equal(result[1].score, 2 / 5);
});

test('the words are compared without case or accents, and the short ones do not count', () => {
  const base = topic('Réunion équipe');
  const same = topic('REUNION EQUIPE de la');
  assert.deepEqual(ids(topicNeighbours(base, [same])), [same.id]);
  assert.deepEqual(topicNeighbours(topic('Un de la'), [topic('Un de la')]), [], 'nothing left to compare');
});

test('the share needed is the threshold: a quarter of the words is kept, a fifth is not', () => {
  assert.equal(NEIGHBOUR_MIN_SCORE, 0.25);
  const base = topic('alpha bravo charlie delta');
  const quarter = topic('Alpha'); // 1 word shared of 4
  const fifth = topic('Alpha echo'); // 1 shared of 5
  assert.deepEqual(ids(topicNeighbours(base, [quarter])), [quarter.id]);
  assert.equal(topicNeighbours(base, [quarter])[0].score, 0.25);
  assert.deepEqual(ids(topicNeighbours(base, [fifth])), []);
});

test('a shared source keeps a neighbour that has no word to compare, with a score of zero', () => {
  const thread = { kind: 'slack', ref: 'C1:1.1' };
  const base = topic('Un', { sources: [thread] });
  const other = topic('De', { sources: [thread] });
  const [only] = topicNeighbours(base, [other]);
  assert.deepEqual([only.topic.id, only.score, only.sharedWords, only.sharedSources], [other.id, 0, [], 1]);
});

test('a shared source makes a neighbour whatever the words, and comes first', () => {
  const thread = { kind: 'slack', ref: 'C1:1.1' };
  const base = topic('Alpha', { sources: [thread, { kind: 'branch', ref: 'b' }] });
  const byWords = topic('Alpha');
  const bySource = topic('Autre chose', { sources: [{ kind: 'branch', ref: 'x' }, thread] });
  const otherKind = topic('Rien', { sources: [{ kind: 'file', ref: 'C1:1.1' }] });
  const result = topicNeighbours(base, [byWords, otherKind, bySource]);
  assert.deepEqual(ids(result), [bySource.id, byWords.id]);
  assert.equal(result[0].sharedSources, 1);
});

test('a project only meets its own topics and the ones of no project; an archived topic has none and is none', () => {
  const base = topic('Agenda', { projectId: 'p1' });
  const same = topic('Agenda', { projectId: 'p1' });
  const free = topic('Agenda');
  const other = topic('Agenda', { projectId: 'p2' });
  const archived = topic('Agenda', { status: 'archived' });
  assert.deepEqual(ids(topicNeighbours(base, [same, free, other, archived])).sort(), [free.id, same.id].sort());
  assert.deepEqual(ids(topicNeighbours(topic('Agenda'), [same, other])).sort(), [same.id, other.id].sort());
  assert.deepEqual(topicNeighbours(archived, [same, free]), []);
});

test('at most five, ties broken by title, and the topic itself is never its neighbour', () => {
  const base = topic('Agenda');
  const others = ['G', 'F', 'E', 'D', 'C', 'B', 'A'].map((letter) => topic(`Agenda ${letter}`));
  assert.equal(NEIGHBOURS_MAX, 5);
  const result = topicNeighbours(base, [base, ...others]);
  assert.deepEqual(
    result.map((entry) => entry.topic.title),
    ['Agenda A', 'Agenda B', 'Agenda C', 'Agenda D', 'Agenda E'],
  );
});
