import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import * as agendaModel from '../web/src/agenda/model.ts';
import * as format from '../web/src/format.ts';
import * as slackModel from '../web/src/slack-watches-model.ts';

// [SPEC-UI-7] What the Agenda and the Topics spaces read, and the Topics space around the topics, rendered in memory
// with the Vite transformer: no DOM, no server. What they read is given to them. The Agenda screen is in
// `agenda-grid.test.mjs` and `agenda-screen.test.mjs`.
async function compile(name, extension = 'tsx') {
  const url = new URL(`../web/src/${name}.${extension}`, import.meta.url);
  const source = await readFile(url, 'utf8');
  const { code } = await transformWithOxc(source, url.pathname, { jsx: { runtime: 'automatic' } });
  const transformed = await moduleRunnerTransform(code, null, url.pathname, source);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('__vite_ssr_import__', '__vite_ssr_exportName__', transformed.code);
  return async (modules) => {
    const exports = {};
    await execute(
      (id) => {
        assert.ok(Object.hasOwn(modules, id), `Import inattendu : ${id}`);
        return modules[id];
      },
      (exported, get) => Object.defineProperty(exports, exported, { get }),
    );
    return exports;
  };
}

const h = react.createElement;

// Sunday 20 December 2026, 10:00, local time.
const now = new Date(2026, 11, 20, 10, 0, 0).getTime();
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();
const event = (title, start, end) => ({ title, start, end });
const readable = (events, patch = {}) => ({ enabled: true, events, fetchedAt: at(20, 9, 58), error: null, ...patch });

// ---- The meetings of the Agenda space

test('the days start with today, even without a meeting, then each following day that has one', () => {
  const days = agendaModel.meetingDays(
    [
      event('Passé', at(20, 8), at(20, 9)),
      event('Revue du soir', at(20, 18), at(20, 19)),
      event('En cours', at(20, 9, 30), at(20, 10, 30)),
      event('Après-demain', at(22, 9), at(22, 10)),
      event('Demain tôt', at(21, 8), at(21, 9)),
    ],
    now,
  );
  assert.deepEqual(
    days.map((day) => [day.label, day.events.map((item) => item.title)]),
    [
      ['Aujourd’hui', ['En cours', 'Revue du soir']],
      ['Demain', ['Demain tôt']],
      ['Mardi 22 décembre', ['Après-demain']],
    ],
  );

  // Each day keeps its own key, which does not change when the reading does.
  assert.deepEqual(
    days.map((day) => day.key),
    ['today', 'Demain', 'mardi 22 décembre'],
  );

  const free = agendaModel.meetingDays([event('Après-demain', at(22, 9), at(22, 10))], now);
  assert.deepEqual(
    free.map((day) => [day.label, day.events.length]),
    [
      ['Aujourd’hui', 0],
      ['Mardi 22 décembre', 1],
    ],
  );
  assert.deepEqual(agendaModel.meetingDays([], now), [{ key: 'today', label: 'Aujourd’hui', events: [] }]);
});

test('a day is named from today: Aujourd’hui, Demain, Hier, then the long date', () => {
  assert.equal(agendaModel.dayName(at(20, 23, 59), now), 'Aujourd’hui');
  assert.equal(agendaModel.dayName(at(21, 0, 1), now), 'Demain');
  assert.equal(agendaModel.dayName(at(19, 12), now), 'Hier');
  assert.equal(agendaModel.dayName(at(24, 9), now), 'Jeudi 24 décembre');
});

test('a day is named by calendar day, also when the clocks change', () => {
  // Sunday 29 March 2026 lasts 23 hours: 00:30 on Monday is the next day, not today.
  const sunday = new Date(2026, 2, 29, 12).getTime();
  assert.equal(agendaModel.dayName(new Date(2026, 2, 30, 0, 30).getTime(), sunday), 'Demain');
  assert.equal(agendaModel.dayName(new Date(2026, 2, 29, 23, 59).getTime(), sunday), 'Aujourd’hui');
  // Sunday 25 October 2026 lasts 25 hours: 23:30 is still today, and Monday 00:30 is tomorrow.
  const october = new Date(2026, 9, 25, 12).getTime();
  assert.equal(agendaModel.dayName(new Date(2026, 9, 25, 23, 30).getTime(), october), 'Aujourd’hui');
  assert.equal(agendaModel.dayName(new Date(2026, 9, 26, 0, 30).getTime(), october), 'Demain');
});

test('the facts of a meeting: day, hours, duration, phase and the reminder of the top bar', () => {
  const later = agendaModel.meetingFacts(event('Atelier', at(20, 15), at(20, 16, 30)), now);
  assert.deepEqual(later, {
    title: 'Atelier',
    day: 'Aujourd’hui',
    hours: '15:00–16:30',
    duration: '1 h 30',
    place: null,
    phase: null,
    reminder: '14:55 (5 min avant)',
  });
  // [SPEC-AG-6] The place is the `LOCATION` of the event; an empty one is no place.
  assert.equal(
    agendaModel.meetingFacts({ ...event('Atelier', at(20, 15), at(20, 16)), location: 'salle Ada' }, now).place,
    'salle Ada',
  );
  assert.equal(
    agendaModel.meetingFacts({ ...event('Atelier', at(20, 15), at(20, 16)), location: '' }, now).place,
    null,
  );

  // Within the hour the phase counts down; the reminder is still the one planned.
  const soon = agendaModel.meetingFacts(event('Point', at(20, 10, 12), at(20, 10, 42)), now);
  assert.deepEqual(soon.phase, { label: 'dans 12 min', tone: 'soon' });
  assert.equal(soon.duration, '30 min');
  assert.equal(soon.reminder, '10:07 (5 min avant)');

  // Started: no reminder to come.
  const current = agendaModel.meetingFacts(event('Revue', at(20, 9, 30), at(20, 10, 30)), now);
  assert.deepEqual(current.phase, { label: 'en cours', tone: 'current' });
  assert.equal(current.reminder, null);

  assert.equal(agendaModel.meetingFacts(event('Demain', at(21, 9), at(21, 10)), now).day, 'Demain');

  // A meeting that starts now is in progress: its reminder is behind it.
  const starting = agendaModel.meetingFacts(event('Maintenant', now, at(20, 11)), now);
  assert.deepEqual(starting.phase, { label: 'en cours', tone: 'current' });
  assert.equal(starting.reminder, null);
});

// ---- The reading of the calendar, shared by the home and the Agenda space

test('the calendar is read every minute; a failed reading keeps the last good one beside its error', async () => {
  let polled = null;
  const cells = [];
  let cursor = 0;
  // `useState` of a component that renders again after each answer, one cell per call.
  const stateful = {
    ...react,
    useState: (initial) => {
      const index = cursor++;
      if (!(index in cells)) cells[index] = initial;
      return [
        cells[index],
        (next) => {
          cells[index] = next;
        },
      ];
    },
  };
  const getCalendar = async () => ({});
  const { useCalendarReading, CALENDAR_REFRESH_MS } = await (
    await compile('agenda/useCalendar', 'ts')
  )({
    react: stateful,
    '../api.ts': { getCalendar },
    '../format.ts': format,
    '../polling.tsx': {
      usePolling: (load, interval, options) => {
        polled = { load, interval, options };
        return async () => {};
      },
    },
  });
  const reading = () => {
    cursor = 0;
    return useCalendarReading();
  };

  assert.deepEqual(reading(), { status: null, failure: null });
  assert.equal(polled.load, getCalendar);
  assert.equal(polled.interval, 60_000);
  assert.equal(CALENDAR_REFRESH_MS, 60_000);

  const good = readable([event('Atelier', at(20, 15), at(20, 16))]);
  polled.options.onData(good);
  assert.deepEqual(reading(), { status: good, failure: null });
  polled.options.onError(new Error('Délai dépassé'));
  assert.deepEqual(reading(), { status: good, failure: 'Délai dépassé' });
  polled.options.onError('refusé');
  assert.equal(reading().failure, 'erreur inconnue');
  const next = readable([]);
  polled.options.onData(next);
  assert.deepEqual(reading(), { status: next, failure: null });
});

// ---- The Slack watches in the Topics space

const slackWatch = (sessionId, id) => ({ id, sessionId, channel: 'equipe', threadTs: null, lastTs: '1' });
const slackList = (patch = {}) => ({ enabled: true, defaultDeliver: [], botEnabled: false, watches: [], ...patch });
const sessionOf = (id, status = 'running') => ({ id, projectId: 'fournil', status });

test('the Slack panel counts the watches of the sessions given and the running ones that can receive one', () => {
  const sessions = [sessionOf('a'), sessionOf('b', 'exited')];
  const list = slackList({ watches: [slackWatch('a', 'w1'), slackWatch('b', 'w2'), slackWatch('other', 'w3')] });
  const summary = slackModel.slackWatchSummary({ list, error: null }, sessions);
  assert.deepEqual(
    summary.shown.map((watch) => watch.id),
    ['w1', 'w2'],
  );
  // Only the session that runs can get a new watch.
  assert.deepEqual(
    summary.running.map((session) => session.id),
    ['a'],
  );
  assert.equal(summary.visible, true);

  // Without the user token, no session can receive one; a watch that exists is still listed.
  assert.equal(
    slackModel.slackWatchSummary({ list: slackList(), error: null }, [sessionOf('a')]).visible,
    true,
    'a running session can get a watch',
  );
  const off = slackModel.slackWatchSummary(
    { list: slackList({ enabled: false, watches: [slackWatch('a', 'w1')] }), error: null },
    sessions,
  );
  assert.deepEqual(off.running, []);
  assert.equal(off.shown.length, 1);
  assert.equal(off.visible, true);

  assert.equal(
    slackModel.slackWatchSummary({ list: slackList(), error: null }, [sessionOf('b', 'exited')]).visible,
    false,
  );
  assert.equal(
    slackModel.slackWatchSummary({ list: slackList({ enabled: false }), error: null }, sessions).visible,
    false,
  );
  assert.equal(slackModel.slackWatchSummary({ list: null, error: null }, sessions).visible, false);
  // A failed reading is something to show, with or without a list.
  assert.equal(slackModel.slackWatchSummary({ list: null, error: 'Hors ligne' }, []).visible, true);
});

test('the Topics space explains why the Slack panel has nothing to show', () => {
  const note = (list, error = null, visible = false) => slackModel.slackSectionNote({ list, error }, visible);
  assert.equal(note(slackList(), null, true), null);
  assert.equal(note(null), 'Lecture des surveillances…');
  assert.match(
    note(slackList({ enabled: false })),
    /^Slack n’est pas connecté sur cette machine \(jeton utilisateur absent\)/,
  );
  assert.match(note(slackList()), /^Aucun fil Slack surveillé : une session en ajoute avec « cerebro-slack-watch »\.$/);
});

// ---- The Topics space

let slackState = { list: null, error: null };
let pipelineRead = { list: null, error: null };
const running = [
  { id: 'a', projectId: 'fournil', status: 'running' },
  { id: 'b', projectId: 'potager', status: 'running' },
  { id: 'c', projectId: 'fournil', status: 'exited' },
];
let storeSessions = running;
const gave = {};
const { TopicsSpace } = await (
  await compile('topics/TopicsSpace')
)({
  react,
  'react/jsx-runtime': jsx,
  '../../../shared/topics.ts': { CLASSIFIED_SOURCES: ['slack'] },
  '../ErrorBoundary.tsx': { ErrorBoundary: ({ zone, children }) => h('div', { 'data-zone': zone }, children) },
  '../git/git-space.css': {},
  './topics.css': {},
  // The topics, « À classer » and « Collecte et classement » are in `topic-list-ui.test.mjs`.
  './CollectSection.tsx': { CollectSection: () => null },
  './TopicDetail.tsx': { TopicDetail: () => null },
  '../focus-request.ts': { usePendingFocus: () => null, consumeFocus: () => {} },
  './topic-list-model.ts': { inScope: (entries) => entries },
  './topic-overview-model.ts': { itemsInScope: (items) => items },
  './TopicList.tsx': { TopicList: () => null },
  './UnclassifiedSection.tsx': { UnclassifiedSection: () => null },
  './useTopicList.ts': { useTopicList: () => ({ topics: [], items: [], missing: false, error: null, loaded: true }) },
  '../git/WatchedPipelines.tsx': {
    WatchedPipelines: (props) => {
      gave.pipelines = props;
      return h('i', { 'data-part': 'pipelines', 'data-project': String(props.projectId) });
    },
  },
  '../PipelineWatches.tsx': { usePipelineWatchList: () => pipelineRead },
  '../polling.tsx': { useNow: () => now },
  '../slack-watches-model.ts': slackModel,
  '../SlackWatches.tsx': {
    SlackWatchesPanel: (props) => {
      gave.slack = props;
      return h('i', { 'data-part': 'slack' });
    },
    useSlackWatchList: () => slackState,
  },
  '../store.tsx': { useStore: () => ({ sessions: storeSessions, projects: [] }) },
});

test('Topics, in « Tous », gives the Slack panel every session and the pipelines every project', () => {
  storeSessions = running;
  slackState = { list: slackList({ watches: [slackWatch('a', 'w1')] }), error: null };
  const html = renderToStaticMarkup(h(TopicsSpace, {}));
  assert.match(html, /<section class="git-space topics-space" aria-label="Topics"><h1 class="sr-only">Topics<\/h1>/);
  assert.ok(
    html.indexOf('data-part="slack"') < html.indexOf('data-part="pipelines"'),
    'Slack first, then the pipelines',
  );
  assert.deepEqual(
    gave.slack.sessions.map((session) => session.id),
    ['a', 'b', 'c'],
  );
  assert.equal(gave.slack.showSession, true);
  assert.equal(gave.pipelines.projectId, null);
  assert.equal(gave.pipelines.now, now);
});

test('Topics, in a project, keeps the Slack threads of that project and asks for its pipelines', () => {
  storeSessions = running;
  slackState = { list: slackList({ watches: [slackWatch('a', 'w1')] }), error: null };
  const html = renderToStaticMarkup(
    h(TopicsSpace, {
      project: { id: 'fournil', name: 'Fournil', topicSettings: { keepUnclassifiedDays: 30, sources: ['slack'] } },
    }),
  );
  assert.deepEqual(
    gave.slack.sessions.map((session) => session.id),
    ['a', 'c'],
  );
  assert.match(html, /data-part="pipelines" data-project="fournil"/);
  // The pipelines table filters by project itself, from every session of the machine.
  assert.equal(gave.pipelines.sessions.length, 3);
});

test('Topics writes the reason in place of an empty Slack panel, and never an empty band', () => {
  storeSessions = running;
  const render = (state) => {
    slackState = state;
    return renderToStaticMarkup(h(TopicsSpace, {}));
  };
  const loading = render({ list: null, error: null });
  assert.match(
    loading,
    /<h2>Fils Slack surveillés<\/h2><\/div><p class="empty-hint" role="status">Lecture des surveillances…<\/p>/,
  );
  assert.doesNotMatch(loading, /data-part="slack"/);

  assert.match(
    render({ list: slackList({ enabled: false }), error: null }),
    /Slack n’est pas connecté sur cette machine/,
  );
  // Slack connected and a session at work: it can get a watch, so the panel shows, with its button to add one.
  assert.match(render({ list: slackList(), error: null }), /data-part="slack"/);
  // Nothing at work and nothing watched: the note says how a thread gets watched.
  storeSessions = [running[2]];
  const none = render({ list: slackList(), error: null });
  assert.match(
    none,
    /<p class="empty-hint">Aucun fil Slack surveillé : une session en ajoute avec « cerebro-slack-watch »\.<\/p>/,
  );
  // The pipelines section is there either way.
  assert.match(none, /data-part="pipelines"/);
  storeSessions = running;

  // A failed reading is the panel's own to show.
  assert.match(render({ list: null, error: 'Hors ligne' }), /data-part="slack"/);
});

test('the Sessions space no longer carries the Slack threads: Topics does', async () => {
  const sessions = await readFile(new URL('../web/src/sessions/SessionsSpace.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(sessions, /SlackWatch/);
  const home = await readFile(new URL('../web/src/HomeView.tsx', import.meta.url), 'utf8');
  const project = await readFile(new URL('../web/src/ProjectView.tsx', import.meta.url), 'utf8');
  const mounts = (source, space, element) =>
    new RegExp(`space === '${space}' \\? \\(\\s*<ErrorBoundary [^>]*>\\s*${element}\\s*</ErrorBoundary>`).test(source);
  assert.ok(mounts(home, 'topics', '<TopicsSpace />'));
  assert.ok(mounts(project, 'topics', '<TopicsSpace project=\\{project\\} />'));
  // [SPEC-TP-7] The route names the topic to pick, in « Tous » and in a project.
  const app = await readFile(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.match(home, /useTopicRouteFocus\(space, topicId\)/);
  assert.match(project, /useTopicRouteFocus\(space, topicId\)/);
  assert.match(app, /<ProjectView\s[^>]*topicId=\{route\.topicId\}/);
  assert.match(app, /<HomeView space=\{space\} topicId=\{route\.topicId\} \/>/);
  assert.ok(mounts(home, 'agenda', '<AgendaSpace />'));
  assert.ok(mounts(project, 'agenda', '<AgendaSpace />'));
});
