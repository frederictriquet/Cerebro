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
import * as calendar from '../web/src/calendar.ts';
import * as focusRequest from '../web/src/focus-request.ts';
import * as format from '../web/src/format.ts';
import * as homeModel from '../web/src/home/model.ts';
import * as machine from '../shared/machine.ts';
import * as slackModel from '../web/src/slack-watches-model.ts';

// [SPEC-UI-7] The Agenda and Topics spaces before the planner and the topics, rendered in memory with the Vite
// transformer: no DOM, no server. What they read is given to them.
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

test('the meeting of the inspector is the one picked, else the first of the list', () => {
  const first = event('Premier', at(20, 11), at(20, 12));
  const second = event('Second', at(21, 9), at(21, 10));
  const days = agendaModel.meetingDays([second, first], now);
  assert.equal(agendaModel.pickMeeting(days, null), first);
  assert.equal(agendaModel.pickMeeting(days, calendar.alertKey(second)), second);
  // A meeting that left the window (the reading moved on) gives way to the first one.
  assert.equal(agendaModel.pickMeeting(days, 'gone|Parti'), first);
  // With nothing today the first meeting is the next day's.
  assert.equal(agendaModel.pickMeeting(agendaModel.meetingDays([second], now), null), second);
  assert.equal(agendaModel.pickMeeting(agendaModel.meetingDays([], now), null), null);
  assert.equal(agendaModel.pickMeeting(agendaModel.meetingDays([], now), calendar.alertKey(first)), null);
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
    phase: null,
    reminder: '14:55 (5 min avant)',
  });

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

// ---- The Agenda space

const { AgendaView } = await (
  await compile('agenda/AgendaSpace')
)({
  react,
  'react/jsx-runtime': jsx,
  '../../../shared/machine.ts': machine,
  '../calendar.ts': calendar,
  '../focus-request.ts': focusRequest,
  '../format.ts': format,
  '../home/model.ts': homeModel,
  '../polling.tsx': { useNow: () => now },
  '../frame/space.css': {},
  './agenda.css': {},
  './model.ts': agendaModel,
  './useCalendar.ts': { useCalendarReading: () => ({ status: null, failure: null }) },
});
const renderAgenda = (status, failure = null) => renderToStaticMarkup(h(AgendaView, { status, failure, now }));

test('the Agenda lists the meetings day by day and shows the first one in the inspector', () => {
  const html = renderAgenda(
    readable([
      event('Point en cours', at(20, 9, 30), at(20, 10, 30)),
      event('Revue proche', at(20, 10, 12), at(20, 10, 40)),
      event('Atelier de l’après-midi', at(20, 15), at(20, 16)),
      event('Rendez-vous de demain', at(21, 9), at(21, 9, 30)),
    ]),
  );
  assert.match(
    html,
    /<h1>Agenda<\/h1><span class="space-count">4 rendez-vous<\/span><span class="space-count">lu à 09:58<\/span>/,
  );
  const days = [...html.matchAll(/<section class="agenda-day" aria-label="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(days, ['Aujourd’hui', 'Demain']);
  const titles = [...html.matchAll(/<span class="agenda-title">([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(titles, ['Point en cours', 'Revue proche', 'Atelier de l’après-midi', 'Rendez-vous de demain']);
  assert.match(html, /<time class="agenda-hours" dateTime="[^"]+">09:30–10:30<\/time>/);
  assert.match(html, /<span class="pill status running">en cours<\/span>/);
  assert.match(
    html,
    /<li><button type="button" class="agenda-row soon"[^>]*>.*?<span class="pill status waiting">dans 12 min<\/span>/,
  );
  // A long title is cut by the row: the full text stays in its tooltip.
  assert.match(
    html,
    /<button type="button" class="agenda-row current selected" aria-current="true" title="Point en cours"/,
  );

  // The first meeting is picked until another one is: one row is current, and the inspector says what it is.
  assert.equal([...html.matchAll(/aria-current="true"/g)].length, 1);
  assert.match(
    html,
    /<button type="button" class="agenda-row current selected" aria-current="true"[^>]*>.*?Point en cours/,
  );
  assert.match(
    html,
    /<aside class="space-inspector" aria-label="Rendez-vous"><div class="space-inspector-head"><strong>Point en cours<\/strong>/,
  );
  // The inspector carries the phase of the meeting, like its row.
  assert.match(html, /<strong>Point en cours<\/strong><span class="pill status running">en cours<\/span>/);
  assert.match(
    html,
    /<dt>Jour<\/dt><dd>Aujourd’hui<\/dd><dt>Horaire<\/dt><dd>09:30–10:30<\/dd><dt>Durée<\/dt><dd>1 h 00<\/dd>/,
  );
  // Started: no reminder. The place and the notes arrive with their lots.
  assert.doesNotMatch(html, /Rappel|Lieu|Notes/);
  assert.doesNotMatch(html, /form-error|Chargement|Aucun/);
});

test('the inspector gives the reminder of a meeting that has not started, at the lead of the machine', () => {
  const html = renderAgenda(readable([event('Atelier', at(20, 15), at(20, 16))]));
  assert.match(html, /<dt>Rappel<\/dt><dd>14:55 \(5 min avant\)<\/dd>/);
  assert.doesNotMatch(html, /pill status/);
  const longer = renderAgenda(readable([event('Atelier', at(20, 15), at(20, 16))], { reminderMinutes: 15 }));
  assert.match(longer, /<dt>Rappel<\/dt><dd>14:45 \(15 min avant\)<\/dd>/);
});

test('the Agenda says when nothing is left today, when nothing is planned, loads, or has no calendar', () => {
  const tomorrow = renderAgenda(readable([event('Rendez-vous de demain', at(21, 9), at(21, 9, 30))]));
  assert.match(tomorrow, /<h2>Aujourd’hui<\/h2><p class="empty-hint">Aucun rendez-vous aujourd’hui\.<\/p>/);
  assert.match(tomorrow, /<h2>Demain<\/h2>/);
  // The first meeting of the list is on the next day: the inspector shows it.
  assert.match(tomorrow, /<strong>Rendez-vous de demain<\/strong>/);

  const free = renderAgenda(readable([]));
  assert.match(free, /Aucun rendez-vous dans les 48 prochaines heures\./);
  assert.doesNotMatch(free, /agenda-day|space-inspector|<h2>/);

  assert.match(renderAgenda(null), /<p class="empty-hint" role="status">Chargement…<\/p>/);
  const off = renderAgenda({ enabled: false, events: [], fetchedAt: null, error: null });
  assert.match(off, /Aucun agenda n’est configuré sur cette machine/);
  assert.doesNotMatch(off, /Aucun rendez-vous|space-count|space-split/);
});

test('a failed reading is written in the space, with the last good reading when there is one', () => {
  const known = readable([event('Atelier', at(20, 15), at(20, 16))]);
  const kept = renderAgenda(known, 'Délai dépassé');
  assert.match(
    kept,
    /class="form-error space-error" role="alert">Lecture de l’agenda impossible : Délai dépassé<span class="space-error-note">Les rendez-vous affichés sont ceux de la dernière lecture réussie\.<\/span><\/p>/,
  );
  assert.match(kept, /Atelier/);

  // Without a previous reading there is nothing to say about what is shown.
  const first = renderAgenda(null, 'Connexion refusée');
  assert.match(first, /role="alert">Lecture de l’agenda impossible : Connexion refusée<\/p>/);
  assert.doesNotMatch(first, /Chargement|agenda-day|Aucun rendez-vous|space-error-note|space-count/);

  // The machine reports its own failure to read the feed: the events it kept are shown with it.
  const server = renderAgenda(readable([event('Atelier', at(20, 15), at(20, 16))], { error: 'Flux illisible' }));
  assert.match(server, /Lecture de l’agenda impossible : Flux illisible/);
  assert.match(server, /Atelier/);

  // The reading that failed after the machine reported its own error is the one to say.
  const both = renderAgenda(
    readable([event('Atelier', at(20, 15), at(20, 16))], { error: 'Flux illisible' }),
    'Délai dépassé',
  );
  assert.match(both, /Lecture de l’agenda impossible : Délai dépassé/);
  assert.doesNotMatch(both, /Flux illisible/);

  // An error with no meeting to keep does not claim that some are shown.
  const empty = renderAgenda(readable([], { error: 'Flux illisible' }));
  assert.match(empty, /role="alert">Lecture de l’agenda impossible : Flux illisible<\/p>/);
  assert.doesNotMatch(empty, /space-error-note/);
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
  '../ErrorBoundary.tsx': { ErrorBoundary: ({ zone, children }) => h('div', { 'data-zone': zone }, children) },
  '../git/git-space.css': {},
  './topics.css': {},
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
  '../store.tsx': { useStore: () => ({ sessions: storeSessions }) },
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
  const html = renderToStaticMarkup(h(TopicsSpace, { project: { id: 'fournil', name: 'Fournil' } }));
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
  assert.ok(mounts(home, 'agenda', '<AgendaSpace />'));
  assert.ok(mounts(project, 'agenda', '<AgendaSpace />'));
});
