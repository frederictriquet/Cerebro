import assert from 'node:assert/strict';
import { test } from 'node:test';
// The clocks of this zone change on 28 March 2027 at 2 h: the day is 23 hours long that day.
process.env.TZ = 'Europe/Paris';

import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

// [SPEC-AG-6] [SPEC-UI-13] The « Aujourd'hui » section of the mobile home: the meetings and the runs of the day then of
// tomorrow, as the desktop panel lists them, with every project named and what to say when the agenda cannot be read.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
// Tuesday 22 December 2026, 10:30.
const NOW = at(12, 22, 10, 30);
const names = { fournil: 'Fournil', potager: 'Potager' };
const nameOf = (id) => names[id] ?? null;
const projects = [
  { id: 'fournil', name: 'Fournil' },
  { id: 'potager', name: 'Potager' },
];

const reading = { view: null, failure: null, planningUnavailable: false };
const scopes = [];
const stubs = {
  'agenda/useTodayAgenda.ts': {
    useTodayAgenda: (projectId) => {
      scopes.push(projectId);
      return { ...reading, remaining: null };
    },
  },
  'polling.tsx': { useNow: () => NOW },
  'store.tsx': { useStore: () => ({ projects }) },
};
const tree = createTree(stubs);
const { todayLines } = await tree.load('mobile/today.ts');
const { TodayLinesView, TodaySection } = await tree.load('mobile/TodaySection.tsx');

const calendar = (patch = {}) => ({
  enabled: true,
  error: null,
  fetchedAt: NOW,
  windowFrom: at(12, 1),
  windowTo: at(12, 31),
  ...patch,
});
const agenda = ({ meetings = [], items = [], occurrences = [], calendar: patch = {} } = {}) => ({
  from: at(12, 22),
  to: at(12, 24),
  calendar: calendar(patch),
  meetings,
  items,
  occurrences,
  truncated: [],
  todos: [],
});
const meeting = (title, start, end) => ({ title, start, end });
const item = (id, label, projectId = 'fournil') => ({ id, label, projectId });
const run = (id, itemId, dueAt, status = 'pending', patch = {}) => ({
  id,
  itemId,
  dueAt,
  status,
  startedAt: null,
  finishedAt: null,
  ...patch,
});
const lines = (view, failure = null, planningUnavailable = false) =>
  todayLines(view, failure, planningUnavailable, NOW, nameOf);
const titles = (entries) => entries.map((entry) => `${entry.hours} ${entry.title}`);

test('the lines are the meetings and the runs of the day then of tomorrow, every project named', () => {
  const found = lines(
    agenda({
      meetings: [
        meeting('Point', at(12, 22, 15), at(12, 22, 16)),
        meeting('Fini', at(12, 22, 8), at(12, 22, 9)),
        meeting('Demain matin', at(12, 23, 9), at(12, 23, 10)),
      ],
      items: [item('a', 'Sauvegarde'), item('b', 'Relecture', 'potager'), item('c', 'Sans projet', null)],
      occurrences: [
        run('r1', 'a', at(12, 22, 14)),
        run('r2', 'b', at(12, 23, 8)),
        run('r3', 'c', at(12, 22, 18), 'waiting-place'),
        run('r4', 'a', at(12, 22, 6), 'succeeded', { startedAt: at(12, 22, 6), finishedAt: at(12, 22, 7) }),
      ],
    }),
  );
  assert.deepEqual(titles(found.today), ['14:00 Sauvegarde', '15:00–16:00 Point', '18:00 Sans projet']);
  assert.deepEqual(titles(found.tomorrow), ['08:00 Relecture', '09:00–10:00 Demain matin']);
  // Whatever the project, a run says which one: the phone has no scope to take it from.
  assert.deepEqual(
    [...found.today, ...found.tomorrow].filter((entry) => entry.kind === 'run').map((entry) => entry.project),
    ['Fournil', null, 'Potager'],
  );
  assert.deepEqual([found.error, found.note, found.empty], [null, null, null]);
});

test('before the first reading there is nothing to say; a failed first reading says why and nothing else', () => {
  assert.equal(lines(null), null);
  const failed = lines(null, 'Délai dépassé');
  assert.deepEqual(
    [failed.today, failed.tomorrow, failed.error, failed.note, failed.empty],
    [[], [], 'Délai dépassé', null, null],
  );
});

test('a reading that failed leaves the last good one on show and says so; a calendar the machine could not read leaves its meetings', () => {
  const view = agenda({ items: [item('a', 'Sauvegarde')], occurrences: [run('r1', 'a', at(12, 22, 14))] });
  const stale = lines(view, 'Machine injoignable');
  assert.deepEqual(
    [stale.error, stale.note, titles(stale.today)],
    ['Machine injoignable', 'Ce qui est affiché est la dernière lecture réussie.', ['14:00 Sauvegarde']],
  );
  const calendarFailed = lines(
    agenda({ meetings: [meeting('Point', at(12, 22, 15), at(12, 22, 16))], calendar: { error: 'Flux illisible' } }),
  );
  assert.deepEqual(
    [calendarFailed.error, calendarFailed.note, titles(calendarFailed.today)],
    ['Flux illisible', 'Les rendez-vous affichés sont ceux de la dernière lecture réussie.', ['15:00–16:00 Point']],
  );
  // Both at once: the failure of the reading comes first, it is the more recent.
  const both = lines(
    agenda({
      items: [item('a', 'Sauvegarde')],
      occurrences: [run('r1', 'a', at(12, 22, 14))],
      calendar: { error: 'Flux illisible' },
    }),
    'Machine injoignable',
  );
  assert.equal(both.error, 'Machine injoignable');
  // A calendar that could not be read qualifies the meetings only: runs alone need no note.
  const runsOnly = lines(
    agenda({
      items: [item('a', 'Sauvegarde')],
      occurrences: [run('r1', 'a', at(12, 22, 14))],
      calendar: { error: 'Flux illisible' },
    }),
  );
  assert.deepEqual(
    [runsOnly.error, runsOnly.note, titles(runsOnly.today)],
    ['Flux illisible', null, ['14:00 Sauvegarde']],
  );
  // Nothing on show: nothing to qualify.
  assert.equal(lines(agenda({ calendar: { error: 'Flux illisible' } })).note, null);
  assert.equal(lines(agenda(), 'Machine injoignable').note, null);
});

test('with nothing planned the section says so, and says when no agenda is configured on the machine', () => {
  assert.equal(lines(agenda()).empty, 'Rien de prévu aujourd’hui.');
  // Only tomorrow has a line: today is still empty.
  const tomorrowOnly = lines(agenda({ meetings: [meeting('Demain', at(12, 23, 9), at(12, 23, 10))] }));
  assert.equal(tomorrowOnly.empty, 'Rien de prévu aujourd’hui.');
  assert.deepEqual(titles(tomorrowOnly.tomorrow), ['09:00–10:00 Demain']);
  assert.equal(
    lines(agenda({ calendar: { enabled: false } })).empty,
    'Aucun agenda n’est configuré sur cette machine et aucune exécution n’est planifiée aujourd’hui ni demain.',
  );
  assert.equal(
    lines(agenda({ calendar: { enabled: false } }), null, true).empty,
    'Aucun agenda n’est configuré sur cette machine.',
  );
  // A run is planned: the agenda being absent is not what to say.
  const planned = agenda({
    calendar: { enabled: false },
    items: [item('a', 'Sauvegarde')],
    occurrences: [run('r1', 'a', at(12, 23, 8))],
  });
  assert.equal(lines(planned).empty, 'Rien de prévu aujourd’hui.');
  assert.equal(lines(agenda({ meetings: [meeting('Point', at(12, 22, 15), at(12, 22, 16))] })).empty, null);
});

const html = (node) => renderToStaticMarkup(node);
const rows = (markup) =>
  [...markup.matchAll(/<li class="(m-today-row[^"]*)">(.*?)<\/li>/g)].map(([, cls, inner]) => ({
    cls,
    hours: inner.match(/<time[^>]*>([^<]*)<\/time>/)?.[1],
    title: inner
      .match(/<span class="m-today-title">(.*?)<\/span>(?:<span class="m-today-phase|$)/)?.[1]
      .replace(/<[^>]+>/g, ''),
    phase: inner.match(/<span class="m-today-phase ([a-z]+)">([^<]*)<\/span>/)?.slice(1) ?? null,
  }));

test('the section draws a row per line with its hours, its kind, its project and its state, then « Demain »', () => {
  const view = agenda({
    meetings: [
      meeting('Point en cours', at(12, 22, 10), at(12, 22, 11)),
      meeting('Demain', at(12, 23, 9), at(12, 23, 10)),
    ],
    items: [item('a', 'Sauvegarde'), item('b', 'Relecture', 'potager')],
    occurrences: [
      run('r1', 'a', at(12, 22, 9), 'pending'),
      run('r2', 'b', at(12, 22, 14), 'waiting-place'),
      run('r3', 'b', at(12, 22, 10), 'running', { startedAt: at(12, 22, 10) }),
    ],
  });
  const markup = html(h(TodayLinesView, { lines: lines(view) }));
  assert.match(markup, /<h3 class="m-section-title" id="m-today-title">Aujourd’hui<\/h3>/);
  assert.deepEqual(rows(markup), [
    { cls: 'm-today-row run', hours: '09:00', title: 'Exécution Sauvegarde · Fournil', phase: ['soon', 'en retard'] },
    { cls: 'm-today-row', hours: '10:00–11:00', title: 'Point en cours', phase: ['current', 'en cours'] },
    { cls: 'm-today-row run', hours: '10:00', title: 'Exécution Relecture · Potager', phase: ['current', 'en cours'] },
    {
      cls: 'm-today-row run',
      hours: '14:00',
      title: 'Exécution Relecture · Potager',
      phase: ['soon', 'attend une place'],
    },
    { cls: 'm-today-row', hours: '09:00–10:00', title: 'Demain', phase: null },
  ]);
  const days = [...markup.matchAll(/<h4 class="m-today-day">([^<]*)<\/h4>/g)].map((found) => found[1]);
  assert.deepEqual(days, ['Demain']);
  assert.ok(markup.indexOf('Demain</h4>') < markup.lastIndexOf('09:00–10:00'), 'tomorrow’s lines come under its title');
  assert.ok(!markup.includes('m-hint'), 'no hint when there are lines');
});

test('the lines keep their own key from one reading to the next', () => {
  const view = agenda({
    meetings: [meeting('Point', at(12, 22, 15), at(12, 22, 16))],
    items: [item('a', 'Sauvegarde')],
    occurrences: [run('r1', 'a', at(12, 22, 14)), run('r2', 'a', at(12, 23, 8))],
  });
  const found = lines(view);
  const keysOf = (node) => {
    if (node === null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(keysOf);
    const own = node.key === null || node.key === undefined ? [] : [node.key];
    return [...own, ...keysOf(node.props?.children)];
  };
  assert.deepEqual(
    keysOf(TodayLinesView({ lines: found })),
    [...found.today, ...found.tomorrow].map((entry) => entry.key),
  );
});

test('the section says what it waits for, what failed and what is empty', () => {
  const loading = html(h(TodayLinesView, { lines: null }));
  assert.match(loading, /<p class="m-hint" role="status">Chargement…<\/p>/);
  assert.deepEqual(rows(loading), []);

  const failed = html(h(TodayLinesView, { lines: lines(null, 'Délai dépassé') }));
  assert.match(failed, /<p class="form-error" role="alert">Lecture de l’agenda impossible : Délai dépassé<\/p>/);
  assert.ok(!failed.includes('Rien de prévu'), 'a failed reading does not claim that nothing is planned');

  const stale = html(
    h(TodayLinesView, {
      lines: lines(
        agenda({ items: [item('a', 'Sauvegarde')], occurrences: [run('r1', 'a', at(12, 22, 14))] }),
        'Hors ligne',
      ),
    }),
  );
  assert.match(
    stale,
    /Lecture de l’agenda impossible : Hors ligne<span class="m-today-note"> Ce qui est affiché est la dernière lecture réussie\.<\/span>/,
  );
  assert.equal(rows(stale).length, 1, 'the last good reading stays on show');

  const empty = html(h(TodayLinesView, { lines: lines(agenda()) }));
  assert.match(empty, /<p class="m-hint">Rien de prévu aujourd’hui\.<\/p>/);
  assert.ok(!empty.includes('m-today-list') && !empty.includes('Demain'));
});

test('the section reads the agenda of the machine for every project and names them from the store', () => {
  reading.view = agenda({ items: [item('b', 'Relecture', 'potager')], occurrences: [run('r1', 'b', at(12, 22, 14))] });
  reading.failure = null;
  reading.planningUnavailable = false;
  scopes.length = 0;
  const markup = html(h(TodaySection));
  assert.deepEqual(scopes, [null], 'every project, not the one of a scope');
  assert.deepEqual(
    rows(markup).map((row) => row.title),
    ['Exécution Relecture · Potager'],
  );
  reading.view = null;
  assert.match(html(h(TodaySection)), /Chargement…/);
  reading.failure = 'Hors ligne';
  assert.match(html(h(TodaySection)), /Lecture de l’agenda impossible : Hors ligne/);
});

test('the home tab « À traiter » opens on « Aujourd’hui », whatever else waits for the owner', async () => {
  const marker = (name) => ({ [name]: () => h('i', { 'data-part': name }) });
  const todoStubs = {
    'backlog/PendingQuestions.tsx': marker('PendingQuestions'),
    'store.tsx': {
      useStore: () => ({ sessions: [], hasData: true, questions: [], questionsError: null, projects }),
    },
    'topics/TopicProposals.tsx': marker('TopicProposals'),
    'topics/useTopicProposals.ts': { useTopicProposals: () => ({ proposals: [], topics: [], error: null }) },
    'mobile/SessionCard.tsx': marker('SessionCard'),
    'mobile/TodaySection.tsx': marker('TodaySection'),
  };
  const { TodoTab } = await createTree(todoStubs).load('mobile/TodoTab.tsx');
  const markup = html(h(TodoTab));
  assert.ok(markup.startsWith('<i data-part="TodaySection"></i>'), markup);
  assert.match(markup, /Rien à traiter\./, 'the rest of the tab is what it was');
});
