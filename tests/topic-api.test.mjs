import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  NOTE_KEY_MAX,
  NOTE_TEXT_MAX,
  NOTE_TITLE_MAX,
  TOPIC_ITEMS_PAGE_DEFAULT,
  TOPIC_ITEMS_PAGE_MAX,
  TOPIC_SOURCES_MAX,
  parseItemsQuery,
  parseNewTopic,
  parseNoteInput,
  parseTopicPatch,
  parseTopicSource,
} from '../shared/topic-api.ts';
import { TOPIC_KEYWORDS_MAX } from '../shared/topics.ts';

// [SPEC-TP-9] A request is read strictly and says what is wrong.
const error = (parsed) => ('error' in parsed ? parsed.error : null);

test('a source has the shape its kind asks for', () => {
  assert.deepEqual(parseTopicSource({ kind: 'slack', ref: 'C0123ABC' }), { value: { kind: 'slack', ref: 'C0123ABC' } });
  assert.deepEqual(parseTopicSource({ kind: 'slack', ref: ' C0123ABC:1700000000.000100 ' }), {
    value: { kind: 'slack', ref: 'C0123ABC:1700000000.000100' },
  });
  assert.deepEqual(parseTopicSource({ kind: 'branch', ref: 'feat/agenda' }).value, {
    kind: 'branch',
    ref: 'feat/agenda',
  });
  assert.deepEqual(parseTopicSource({ kind: 'file', ref: 'docs/SPEC.md' }).value, {
    kind: 'file',
    ref: 'docs/SPEC.md',
  });
  assert.deepEqual(parseTopicSource({ kind: 'task', ref: 'abc-123' }).value, { kind: 'task', ref: 'abc-123' });
  assert.deepEqual(parseTopicSource({ kind: 'meeting', ref: 'cal 1' }).value, { kind: 'meeting', ref: 'cal 1' });
  for (const [source, pattern] of [
    [null, /\{ kind, ref \}/],
    [[], /\{ kind, ref \}/],
    [{ kind: 'slack' }, /référence/],
    [{ kind: 'slack', ref: 5 }, /référence/],
    [{ kind: 'slack', ref: 'c0123abc' }, /Slack/],
    [{ kind: 'slack', ref: 'C0123ABC:123' }, /Slack/],
    [{ kind: 'slack', ref: 'C0123ABC:1.2:3' }, /Slack/],
    [{ kind: 'slack', ref: 'C0123ABC:1700000000.000100:1700000000.000200' }, /Slack/],
    [{ kind: 'mail', ref: 'x' }, /type d’une source/],
    [{ kind: 'slack', ref: '', extra: 1 }, /\{ kind, ref \}/],
    [{ kind: 'branch', ref: 'a b' }, /espace/],
    [{ kind: 'file', ref: '/etc/passwd' }, /relatif/],
    [{ kind: 'file', ref: 'a/../b' }, /relatif/],
    [{ kind: 'file', ref: 'a\\b' }, /relatif/],
    [{ kind: 'file', ref: 'a\0b' }, /relatif/],
    [{ kind: 'task', ref: '   ' }, /1 à 300/],
    [{ kind: 'task', ref: 'x'.repeat(301) }, /1 à 300/],
  ])
    assert.match(error(parseTopicSource(source)) ?? 'accepté', pattern, JSON.stringify(source));
  assert.equal(parseTopicSource({ kind: 'task', ref: 'x'.repeat(300) }).value.ref.length, 300);
});

test('a new topic needs a title, takes what it is given, and refuses the rest', () => {
  assert.deepEqual(parseNewTopic({ title: '  Agenda  ' }), { value: { title: 'Agenda' } });
  const full = parseNewTopic({
    title: 'Agenda',
    description: '  Le flux  ',
    keywords: [' ics ', 'ics', '', 'agenda'],
    projectId: 'p1',
    threshold: 0.8,
    accepts: ['prompt', 'slack'],
    followed: false,
    sources: [
      { kind: 'branch', ref: 'main' },
      { kind: 'branch', ref: 'main' },
    ],
  }).value;
  assert.deepEqual(full, {
    title: 'Agenda',
    description: 'Le flux',
    keywords: ['ics', 'agenda'],
    projectId: 'p1',
    threshold: 0.8,
    accepts: ['slack', 'prompt'],
    followed: false,
    sources: [{ kind: 'branch', ref: 'main' }],
  });
  assert.equal(parseNewTopic({ title: 'A', projectId: null }).value.projectId, null);
  assert.equal(parseNewTopic({ title: 'A', threshold: 1 }).value.threshold, 1);
  for (const [body, pattern] of [
    [null, /Corps invalide/],
    [[], /Corps invalide/],
    [{}, /titre est requis/],
    [{ title: 5 }, /titre compte/],
    [{ title: 'x'.repeat(121) }, /120/],
    [{ title: 'A', status: 'archived' }, /Champ inconnu : status/],
    [{ title: 'A', description: 5 }, /description/],
    [{ title: 'A', description: 'x'.repeat(2001) }, /2000/],
    [{ title: 'A', keywords: 'x' }, /mots-clés/],
    [{ title: 'A', keywords: [5] }, /mots-clés/],
    [{ title: 'A', keywords: ['x'.repeat(41)] }, /40/],
    [{ title: 'A', keywords: Array.from({ length: 21 }, (_, i) => `k${i}`) }, /20/],
    [{ title: 'A', projectId: 5 }, /projet/],
    [{ title: 'A', projectId: '' }, /projet/],
    [{ title: 'A', threshold: 0 }, /seuil/],
    [{ title: 'A', threshold: 1.1 }, /seuil/],
    [{ title: 'A', threshold: '0.5' }, /seuil/],
    [{ title: 'A', accepts: ['slack', 'file'] }, /acceptées/],
    [{ title: 'A', followed: 'oui' }, /followed/],
    [{ title: 'A', sources: 'x' }, /sources/],
    [
      {
        title: 'A',
        sources: Array.from({ length: TOPIC_SOURCES_MAX + 1 }, (_, i) => ({ kind: 'branch', ref: `b${i}` })),
      },
      /50/,
    ],
    [{ title: 'A', sources: [{ kind: 'x', ref: 'y' }] }, /type d’une source/],
  ])
    assert.match(error(parseNewTopic(body)) ?? 'accepté', pattern, JSON.stringify(body));
  const exactly = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  assert.equal(
    parseNewTopic({ title: 'A', keywords: exactly(TOPIC_KEYWORDS_MAX, (i) => `k${i}`) }).value.keywords.length,
    TOPIC_KEYWORDS_MAX,
  );
  assert.equal(
    parseNewTopic({ title: 'A', sources: exactly(TOPIC_SOURCES_MAX, (i) => ({ kind: 'branch', ref: `b${i}` })) }).value
      .sources.length,
    TOPIC_SOURCES_MAX,
  );
  assert.deepEqual(
    parseNewTopic({
      title: 'A',
      sources: [
        { kind: 'branch', ref: 'x' },
        { kind: 'meeting', ref: 'x' },
      ],
    }).value.sources,
    [
      { kind: 'branch', ref: 'x' },
      { kind: 'meeting', ref: 'x' },
    ],
    'the same reference under two kinds is two sources',
  );
  assert.equal(parseNewTopic({ title: 'x'.repeat(120) }).value.title.length, 120);
  assert.equal(parseNewTopic({ title: 'A', keywords: ['x'.repeat(40)] }).value.keywords[0].length, 40);
  assert.equal(parseNewTopic({ title: 'A', description: 'x'.repeat(2000) }).value.description.length, 2000);
});

test('a patch carries the fields to change and a status, and is never empty', () => {
  assert.deepEqual(parseTopicPatch({ title: 'Autre', status: 'archived' }), {
    value: { title: 'Autre', status: 'archived' },
  });
  assert.deepEqual(parseTopicPatch({ status: 'active' }).value, { status: 'active' });
  assert.deepEqual(parseTopicPatch({ sources: [] }).value, { sources: [] });
  assert.deepEqual(parseTopicPatch({ followed: false }).value, { followed: false });
  for (const [body, pattern] of [
    [null, /Corps invalide/],
    [{}, /Rien à modifier/],
    [{ status: 'gone' }, /statut/],
    [{ status: 5 }, /statut/],
    [{ id: 'x' }, /Champ inconnu : id/],
    [{ title: '' }, /titre compte/],
    [{ sources: [{ kind: 'file', ref: '/x' }] }, /relatif/],
  ])
    assert.match(error(parseTopicPatch(body)) ?? 'accepté', pattern, JSON.stringify(body));
});

test('a note is a key, a title, a start and a text', () => {
  const note = { eventKey: ' cal-1 ', title: ' Point ', start: 5, text: 'texte' };
  assert.deepEqual(parseNoteInput(note), { value: { eventKey: 'cal-1', title: 'Point', start: 5, text: 'texte' } });
  assert.equal(parseNoteInput({ ...note, start: 0, text: '' }).value.start, 0);
  for (const [body, pattern] of [
    [null, /Corps invalide/],
    [{ ...note, extra: 1 }, /Champ inconnu : extra/],
    [{ ...note, eventKey: '' }, /clé/],
    [{ ...note, eventKey: 'k'.repeat(NOTE_KEY_MAX + 1) }, /clé/],
    [{ ...note, eventKey: 5 }, /clé/],
    [{ ...note, title: ' ' }, /titre/],
    [{ ...note, title: 't'.repeat(NOTE_TITLE_MAX + 1) }, /titre/],
    [{ ...note, start: -1 }, /début/],
    [{ ...note, start: 1.5 }, /début/],
    [{ ...note, start: '5' }, /début/],
    [{ ...note, text: undefined }, /texte/],
    [{ ...note, text: 't'.repeat(NOTE_TEXT_MAX + 1) }, /texte/],
  ])
    assert.match(error(parseNoteInput(body)) ?? 'accepté', pattern, JSON.stringify(body));
  assert.equal(parseNoteInput({ ...note, eventKey: 'k'.repeat(NOTE_KEY_MAX) }).value.eventKey.length, NOTE_KEY_MAX);
  assert.equal(parseNoteInput({ ...note, title: 't'.repeat(NOTE_TITLE_MAX) }).value.title.length, NOTE_TITLE_MAX);
  assert.equal(parseNoteInput({ ...note, text: 't'.repeat(NOTE_TEXT_MAX) }).value.text.length, NOTE_TEXT_MAX);
});

test('the query of a page has a cursor, a limit and a source, each optional', () => {
  assert.deepEqual(parseItemsQuery({}), { value: { before: null, limit: TOPIC_ITEMS_PAGE_DEFAULT, source: null } });
  assert.deepEqual(parseItemsQuery(undefined).value.limit, TOPIC_ITEMS_PAGE_DEFAULT);
  assert.deepEqual(parseItemsQuery({ before: '1700000000000.42', limit: '10', source: 'ci' }), {
    value: { before: '1700000000000.42', limit: 10, source: 'ci' },
  });
  assert.equal(parseItemsQuery({ limit: String(TOPIC_ITEMS_PAGE_MAX) }).value.limit, TOPIC_ITEMS_PAGE_MAX);
  assert.equal(parseItemsQuery({ limit: '1' }).value.limit, 1);
  for (const [query, pattern] of [
    [{ before: 'abc' }, /before/],
    [{ before: '12' }, /before/],
    [{ before: '12.' }, /before/],
    [{ before: '1.2.3' }, /before/],
    [{ limit: '0' }, /limit/],
    [{ limit: String(TOPIC_ITEMS_PAGE_MAX + 1) }, /limit/],
    [{ limit: '1.5' }, /limit/],
    [{ limit: 'x' }, /limit/],
    [{ source: 'mail' }, /source/],
  ])
    assert.match(error(parseItemsQuery(query)) ?? 'accepté', pattern, JSON.stringify(query));
});
