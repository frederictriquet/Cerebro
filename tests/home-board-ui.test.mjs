import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as format from '../web/src/format.ts';
import * as gitCopies from '../web/src/git/copies.ts';
import * as decisionSignal from '../web/src/backlog/decision-signal.ts';
import * as homeModel from '../web/src/home/model.ts';
import * as overviewModel from '../web/src/topics/topic-overview-model.ts';
import * as todayModel from '../web/src/home/today-model.ts';
import * as routeModule from '../web/src/route.ts';
import * as sessionsModel from '../web/src/sessions/model.ts';
import * as worktreesModel from '../web/src/worktrees/model.ts';
import { view as copyView } from './fixtures/worktree-view.mjs';

// [SPEC-UI-4] The indicator strip and the panels of the home, rendered in memory with the Vite transformer: no DOM, no
// server. The panels that fetch are given what they read.
async function compile(name) {
  const url = new URL(`../web/src/${name}.tsx`, import.meta.url);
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
const part = (name) => () => h('i', { 'data-part': name });
globalThis.window = { location: { hash: '' } };
const tasksViews = [];

// Sunday 20 December 2026, 10:00, local time.
const now = new Date(2026, 11, 20, 10, 0, 0).getTime();
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();
const minutes = (count) => count * 60_000;
const route = { href: (path) => path, scopeHash: routeModule.scopeHash };

const projects = [
  { id: 'fournil', name: 'Fournil', path: '/fournil', color: '#e5484d', paused: false },
  { id: 'potager', name: 'Potager', path: '/potager', color: null, paused: false },
  { id: 'cave', name: 'Cave', path: '/cave', color: null, paused: true },
];

function session(id, patch = {}) {
  return {
    id,
    projectId: 'fournil',
    agent: 'claude',
    title: `Session ${id}`,
    status: 'idle',
    attention: false,
    attentionReason: null,
    attentionDetail: null,
    pendingFindings: 0,
    epic: null,
    updatedAt: now,
    worktree: null,
    ...patch,
  };
}

const sessions = [
  session('pain', { status: 'running', updatedAt: now - minutes(2) }),
  session('semis', { projectId: 'potager', status: 'running', updatedAt: now - minutes(1) }),
  session('autorisation', {
    status: 'waiting',
    attentionDetail: { kind: 'permission', tool: 'Bash', summary: 'npm run build' },
    updatedAt: now - minutes(10),
  }),
  session('repos', { projectId: 'potager', status: 'idle', updatedAt: now - minutes(20) }),
  session('ancienne', { status: 'idle', updatedAt: now - 3 * 3_600_000 }),
];

const { HomePanel } = await (await compile('home/HomePanel'))({ react, 'react/jsx-runtime': jsx, './home.css': {} });
const { HomeIndicators } = await (
  await compile('home/HomeIndicators')
)({
  'react/jsx-runtime': jsx,
  '../backlog/tasks-view.ts': { setTasksView: (view) => tasksViews.push(view) },
  '../format.ts': format,
  '../route.ts': route,
  './home.css': {},
});
const { ChoiceGroup } = await (await compile('ChoiceGroup'))({ 'react/jsx-runtime': jsx });

test('a panel has its title, a count only when something is counted, and its tools', () => {
  const render = (props) =>
    renderToStaticMarkup(h(HomePanel, { title: 'Sessions', ...props }, h('p', null, 'Contenu')));
  const html = render({ count: 3, tools: h('button', null, 'Outil') });
  assert.match(html, /<section class="home-panel" aria-labelledby="([^"]+)">/);
  assert.match(html, /<h2 id="([^"]+)">Sessions<span class="count">3<\/span><\/h2>/);
  assert.equal(html.match(/aria-labelledby="([^"]+)"/)[1], html.match(/<h2 id="([^"]+)"/)[1]);
  assert.match(html, /<div class="home-panel-tools"><button>Outil<\/button><\/div>/);
  assert.match(html, /<div class="home-panel-body"><p>Contenu<\/p><\/div>/);
  assert.doesNotMatch(render({ count: 0 }), /class="count"|home-panel-tools/);
  assert.match(render({ className: 'home-git' }), /class="home-panel home-git"/);
});

test('the strip leads each number to its list and draws nothing for data that has no source yet', () => {
  const render = (props) =>
    renderToStaticMarkup(
      h(HomeIndicators, {
        projectId: null,
        indicators: { running: 2, attention: 5, questions: 2, inactive: 3 },
        onShowAttention() {},
        ...props,
      }),
    );
  const html = render({});
  assert.match(html, /<ul class="home-kpis" aria-label="Indicateurs">/);
  assert.match(html, /<a href="#\/sessions"[^>]*><b>2<\/b><span>en cours<\/span><\/a>/);
  assert.match(html, /<button type="button"[^>]*><b>5<\/b><span>à traiter<\/span><\/button>/);
  assert.match(html, /<button type="button" class="home-kpi-sub"[^>]*>dont 2 questions<\/button>/);
  assert.match(html, /<a href="#\/sessions"[^>]*><b>3<\/b><span>inactives<\/span><\/a>/);
  assert.match(html, /<li class="home-kpi attention active">/);
  // Each of these comes with the lot that creates its data ([SPEC-UI-4]); « en file » is counted by the Pipeline.
  assert.doesNotMatch(html, /en file|à trancher|restantes|topics|copies|pipelines en échec/);

  const project = render({ projectId: 'fournil' });
  assert.match(project, /<a href="#\/p\/fournil\/sessions"[^>]*><b>2<\/b><span>en cours<\/span><\/a>/);
  assert.match(project, /<a href="#\/p\/fournil\/sessions"[^>]*><b>3<\/b><span>inactives<\/span><\/a>/);

  const calm = render({ indicators: { running: 0, attention: 0, questions: 0, inactive: 0 } });
  assert.doesNotMatch(calm, /dont|attention active/);
  assert.match(calm, /<b>0<\/b><span>à traiter<\/span>/);
  assert.match(render({ indicators: { running: 0, attention: 1, questions: 1, inactive: 0 } }), /dont 1 question</);

  // The label agrees with the number: one or none is singular, as in French.
  assert.match(
    render({ indicators: { running: 0, attention: 0, questions: 0, inactive: 1 } }),
    /<b>1<\/b><span>inactive<\/span>/,
  );
  assert.match(calm, /<b>0<\/b><span>inactive<\/span>/);
  assert.doesNotMatch(calm, /<span>inactives<\/span>/);
});

test('the strip adds the copies to integrate and the failing pipelines when something is counted, each leading to the Git space', () => {
  const render = (props) =>
    renderToStaticMarkup(
      h(HomeIndicators, {
        projectId: null,
        indicators: { running: 1, attention: 0, questions: 0, inactive: 0 },
        onShowAttention() {},
        ...props,
      }),
    );
  // Hidden until there is something to count, like the other numbers whose data is not there yet.
  assert.doesNotMatch(render({}), /copie|pipeline|integrate|failing/);
  assert.doesNotMatch(render({ copies: 0, failing: 0 }), /copie|pipeline|integrate|failing/);
  assert.match(render({ copies: 2 }), /copies à intégrer/);
  assert.doesNotMatch(render({ copies: 2 }), /pipeline|failing/);
  assert.match(render({ failing: 1 }), /pipeline en échec/);
  assert.doesNotMatch(render({ failing: 1 }), /copie|integrate/);

  const html = render({ copies: 3, failing: 1 });
  assert.match(
    html,
    /<li class="home-kpi integrate"><a href="#\/git" title="[^"]+"><b>3<\/b><span>copies à intégrer<\/span><\/a><\/li>/,
  );
  assert.match(
    html,
    /<li class="home-kpi failing"><a href="#\/git" title="[^"]*48 h[^"]*"><b>1<\/b><span>pipeline en échec<\/span><\/a><\/li>/,
  );
  // After the numbers about sessions, copies first.
  assert.ok(html.indexOf('home-kpi running') < html.indexOf('home-kpi integrate'));
  assert.ok(html.indexOf('home-kpi inactive') < html.indexOf('home-kpi integrate'));
  assert.ok(html.indexOf('home-kpi integrate') < html.indexOf('home-kpi failing'));

  // The label agrees with the number.
  const plural = render({ copies: 1, failing: 2 });
  assert.match(plural, /<b>1<\/b><span>copie à intégrer<\/span>/);
  assert.match(plural, /<b>2<\/b><span>pipelines en échec<\/span>/);

  // In a project both lead to the Git space of that project.
  const project = render({ projectId: 'fournil', copies: 2, failing: 2 });
  assert.equal([...project.matchAll(/href="#\/p\/fournil\/git"/g)].length, 2);
});

const { TodayPanel, TodayView } = await (
  await compile('home/TodayPanel')
)({
  react,
  'react/jsx-runtime': jsx,
  '../polling.tsx': { useNow: () => now },
  '../store.tsx': { useStore: () => ({ projects }) },
  './HomePanel.tsx': { HomePanel },
  './today-model.ts': todayModel,
});

const event = (title, start, end) => ({ title, start, end });
const nameOf = (id) => projects.find((project) => project.id === id)?.name ?? null;
const labelled = (id, label, projectId = 'fournil') => ({ id, label, projectId });
const occurrence = (id, itemId, dueAt, status = 'pending', patch = {}) => ({
  id,
  itemId,
  dueAt,
  status,
  startedAt: null,
  finishedAt: null,
  ...patch,
});
const agenda = ({ meetings = [], items = [], occurrences = [], calendar: patch = {} } = {}) => ({
  from: at(20, 0),
  to: at(22, 0),
  calendar: { enabled: true, error: null, fetchedAt: now, windowFrom: at(1, 0), windowTo: at(31, 0), ...patch },
  meetings,
  items,
  occurrences,
  truncated: [],
  todos: [],
});
const renderToday = (view, failure = null, projectId = null) =>
  renderToStaticMarkup(h(TodayView, { view, failure, now, projectId, nameOf }));
const stripTags = (fragment) => fragment.replace(/<[^>]+>/g, '');
/** The rows of the panel: class, hours, the words of the title (kind, name, project) and the words of the pill. */
const todayRows = (html) =>
  [...html.matchAll(/<li class="(home-event[^"]*)">(.*?)<\/li>/g)].map(([, cls, inner]) => ({
    cls,
    hours: inner.match(/<time[^>]*>([^<]*)<\/time>/)?.[1],
    title: stripTags(
      inner.match(/<span class="home-event-title"[^>]*>(.*?)<\/span>(?:<span class="pill|$)/)?.[1] ?? '',
    ),
    pill: inner.match(/<span class="pill status (?:running|waiting)">([^<]*)<\/span>/)?.[1] ?? null,
  }));

const items = [
  labelled('i1', 'Sauvegarde du carnet', 'fournil'),
  labelled('i2', 'Relecture des fiches', 'potager'),
  labelled('i3', 'Nettoyage des brouillons', null),
];

test('the « Aujourd’hui » panel lists the meetings and the runs of the day by hour, then those of tomorrow', () => {
  const html = renderToday(
    agenda({
      meetings: [
        event('Point en cours', at(20, 9, 30), at(20, 10, 30)),
        event('Revue proche', at(20, 10, 12), at(20, 10, 40)),
        event('Atelier de l’après-midi', at(20, 15), at(20, 16)),
        event('Rendez-vous de demain', at(21, 9), at(21, 9, 30)),
        event('Réunion finie', at(20, 8), at(20, 9)),
      ],
      items,
      occurrences: [
        occurrence('r1', 'i1', at(20, 10), 'running', { startedAt: at(20, 10) }),
        occurrence('r2', 'i2', at(20, 10, 30), 'waiting-confirm'),
        occurrence('r3', 'i1', at(20, 14)),
        occurrence('r4', 'i3', at(20, 21, 30)),
        occurrence('r5', 'i1', at(21, 9, 15)),
        // Over, or never started: not listed, as a meeting that ended is not.
        occurrence('r6', 'i1', at(20, 2), 'succeeded', { startedAt: at(20, 2), finishedAt: at(20, 2, 12) }),
        occurrence('r7', 'i2', at(20, 7, 30), 'failed'),
        occurrence('r8', 'i2', at(20, 8), 'missed'),
        occurrence('r9', 'i2', at(20, 18), 'skipped'),
        occurrence('r10', 'i2', at(20, 19), 'cancelled'),
      ],
    }),
  );
  assert.match(html, /<h2 id="[^"]+">Aujourd’hui<\/h2>/);
  const [today, tomorrow] = html.split('<section class="home-day"');
  assert.deepEqual(todayRows(today), [
    { cls: 'home-event current', hours: '09:30–10:30', title: 'Point en cours', pill: 'en cours' },
    {
      cls: 'home-event run current',
      hours: '10:00',
      title: 'Exécution Sauvegarde du carnet Fournil',
      pill: 'en cours',
    },
    { cls: 'home-event soon', hours: '10:12–10:40', title: 'Revue proche', pill: 'dans 12 min' },
    { cls: 'home-event run soon', hours: '10:30', title: 'Exécution Relecture des fiches Potager', pill: 'à valider' },
    { cls: 'home-event run', hours: '14:00', title: 'Exécution Sauvegarde du carnet Fournil', pill: null },
    { cls: 'home-event', hours: '15:00–16:00', title: 'Atelier de l’après-midi', pill: null },
    // An item that belongs to no project says none.
    { cls: 'home-event run', hours: '21:30', title: 'Exécution Nettoyage des brouillons', pill: null },
  ]);
  // Tomorrow comes under its own heading, after today's list.
  assert.match(tomorrow, /^ aria-label="Demain"><h3>Demain<\/h3>/);
  assert.deepEqual(todayRows(tomorrow), [
    { cls: 'home-event', hours: '09:00–09:30', title: 'Rendez-vous de demain', pill: null },
    { cls: 'home-event run', hours: '09:15', title: 'Exécution Sauvegarde du carnet Fournil', pill: null },
  ]);
  assert.match(html, /<time class="home-event-hours" dateTime="[^"]+">09:30–10:30<\/time>/);
  // What goes on is green, what waits or counts down is amber; a run names its kind and its project in their own spans.
  assert.match(html, /<span class="pill status running">en cours<\/span>/);
  assert.match(html, /<span class="pill status waiting">dans 12 min<\/span>/);
  assert.match(html, /<span class="pill status waiting">à valider<\/span>/);
  assert.match(
    html,
    /<span class="home-event-kind">Exécution<\/span> Sauvegarde du carnet <span class="home-event-project">Fournil<\/span>/,
  );
  assert.doesNotMatch(html, /home-event-kind">[^<]*<\/span> Nettoyage des brouillons <span/);
  assert.doesNotMatch(html, /form-error|Chargement|Rien de prévu|Aucun agenda/);
});

test('the « Aujourd’hui » panel says what a run waits for, and when it is late', () => {
  const phases = (...runs) =>
    todayRows(renderToday(agenda({ items, occurrences: runs }))).map((row) => [row.hours, row.cls, row.pill]);
  assert.deepEqual(
    phases(
      occurrence('a', 'i1', at(20, 9, 15)),
      occurrence('b', 'i1', at(20, 10, 20)),
      occurrence('c', 'i1', at(20, 11, 30)),
      occurrence('d', 'i1', at(20, 12), 'waiting-place'),
      occurrence('e', 'i1', at(20, 12, 30), 'launching', { startedAt: at(20, 9, 59) }),
    ),
    [
      ['09:15', 'home-event run soon', 'en retard'],
      ['09:59', 'home-event run current', 'lancement'],
      ['10:20', 'home-event run soon', 'dans 20 min'],
      ['11:30', 'home-event run', null],
      ['12:00', 'home-event run soon', 'attend une place'],
    ],
  );
});

test('the « Aujourd’hui » panel lists a run that goes on at the hour it started, not the hour it was due', () => {
  const [row] = todayRows(
    renderToday(
      agenda({ items, occurrences: [occurrence('r', 'i1', at(20, 9), 'running', { startedAt: at(20, 9, 4) })] }),
    ),
  );
  assert.equal(row.hours, '09:04');
  assert.equal(row.pill, 'en cours');
});

test('the panel reads the clock and the names of the projects itself, and shows the reading it is given', () => {
  const view = agenda({
    meetings: [event('Atelier', at(20, 15), at(20, 16)), event('Fini', at(20, 8), at(20, 9))],
    items,
    occurrences: [occurrence('a', 'i1', at(20, 14)), occurrence('b', 'i2', at(20, 16))],
  });
  const panel = (projectId, reading) => renderToStaticMarkup(h(TodayPanel, { projectId, reading }));
  assert.deepEqual(
    todayRows(panel(null, { view, failure: null })).map((row) => row.title),
    ['Exécution Sauvegarde du carnet Fournil', 'Atelier', 'Exécution Relecture des fiches Potager'],
  );
  assert.deepEqual(
    todayRows(panel('potager', { view, failure: null })).map((row) => row.title),
    ['Atelier', 'Exécution Relecture des fiches'],
  );
  assert.match(panel(null, { view: null, failure: 'Délai dépassé' }), /Lecture de l’agenda impossible : Délai dépassé/);
  assert.match(panel(null, { view: null, failure: null }), /Chargement…/);
  // The machine that has no planner is told to the panel by the reading.
  const none = { enabled: false, error: null, fetchedAt: null, windowFrom: null, windowTo: null };
  assert.match(
    panel(null, { view: agenda({ calendar: none }), failure: null, planningUnavailable: true }),
    /CEREBRO_CALENDAR_ICS_URL\)\.</,
  );
  assert.match(
    panel(null, { view: agenda({ calendar: none }), failure: null, planningUnavailable: false }),
    /et aucune exécution n’est planifiée/,
  );
  assert.match(
    panel(null, { view, failure: 'Délai dépassé' }),
    /home-error-note">Ce qui est affiché est la dernière lecture réussie\./,
  );
});

test('on the home of a project the panel lists its runs, and every meeting', () => {
  const view = agenda({
    meetings: [event('Atelier', at(20, 15), at(20, 16))],
    items,
    occurrences: [
      occurrence('a', 'i1', at(20, 14)),
      occurrence('b', 'i2', at(20, 16)),
      occurrence('c', 'i3', at(20, 17)),
    ],
  });
  assert.deepEqual(
    todayRows(renderToday(view, null, 'fournil')).map((row) => row.title),
    ['Exécution Sauvegarde du carnet', 'Atelier'],
  );
  assert.deepEqual(
    todayRows(renderToday(view, null, 'potager')).map((row) => row.title),
    ['Atelier', 'Exécution Relecture des fiches'],
  );
  assert.deepEqual(
    todayRows(renderToday(view, null, 'cave')).map((row) => row.title),
    ['Atelier'],
  );
  // « Tous » names the project of each run.
  assert.deepEqual(
    todayRows(renderToday(view)).map((row) => row.title),
    [
      'Exécution Sauvegarde du carnet Fournil',
      'Atelier',
      'Exécution Relecture des fiches Potager',
      'Exécution Nettoyage des brouillons',
    ],
  );
  assert.match(renderToday(view), /title="Sauvegarde du carnet · Fournil"/);
});

test('the « Aujourd’hui » panel says so when nothing is left today, loads, or has no calendar', () => {
  const tomorrow = renderToday(agenda({ meetings: [event('Rendez-vous de demain', at(21, 9), at(21, 9, 30))] }));
  assert.match(tomorrow, /Rien de prévu aujourd’hui\./);
  assert.match(tomorrow, /<h3>Demain<\/h3>/);

  const free = renderToday(agenda());
  assert.match(free, /Rien de prévu aujourd’hui\./);
  assert.doesNotMatch(free, /home-day|home-events|Aucun agenda/);

  // Everything of today is over: the same words.
  const over = renderToday(
    agenda({
      meetings: [event('Point', at(20, 8), at(20, 9))],
      items,
      occurrences: [occurrence('r', 'i1', at(20, 9), 'succeeded', { startedAt: at(20, 9), finishedAt: at(20, 9, 30) })],
    }),
  );
  assert.match(over, /Rien de prévu aujourd’hui\./);
  assert.doesNotMatch(over, /home-events/);

  assert.match(renderToday(null), /<p class="empty-hint" role="status">Chargement…<\/p>/);

  // No calendar and no run: both are said. A run alone is enough for the panel to have something to show.
  const none = { enabled: false, error: null, fetchedAt: null, windowFrom: null, windowTo: null };
  const off = renderToday(agenda({ calendar: none }));
  assert.match(off, /Aucun agenda n’est configuré sur cette machine \(CEREBRO_CALENDAR_ICS_URL\) et aucune exécution/);
  assert.doesNotMatch(off, /Rien de prévu|home-events/);
  // A machine without the agenda route has no run to speak of: only the calendar is missing.
  const old = renderToStaticMarkup(
    h(TodayView, {
      view: agenda({ calendar: none }),
      failure: null,
      planningUnavailable: true,
      now,
      projectId: null,
      nameOf,
    }),
  );
  assert.match(old, /Aucun agenda n’est configuré sur cette machine \(CEREBRO_CALENDAR_ICS_URL\)\.</);
  assert.doesNotMatch(old, /exécution/);
  const runsOnly = renderToday(agenda({ calendar: none, items, occurrences: [occurrence('r', 'i1', at(20, 14))] }));
  assert.deepEqual(
    todayRows(runsOnly).map((row) => row.title),
    ['Exécution Sauvegarde du carnet Fournil'],
  );
  assert.doesNotMatch(runsOnly, /Aucun agenda|Rien de prévu/);
  const tomorrowOnly = renderToday(agenda({ calendar: none, items, occurrences: [occurrence('r', 'i1', at(21, 14))] }));
  assert.match(tomorrowOnly, /Rien de prévu aujourd’hui\./);
  assert.doesNotMatch(tomorrowOnly, /Aucun agenda/);
});

test('a failed reading of the agenda is written in the panel, with the last good reading when there is one', () => {
  const known = agenda({ meetings: [event('Atelier', at(20, 15), at(20, 16))] });
  const kept = renderToday(known, 'Délai dépassé');
  assert.match(
    kept,
    /role="alert">Lecture de l’agenda impossible : Délai dépassé<span class="home-error-note">Ce qui est affiché est la dernière lecture réussie\.<\/span><\/p>/,
  );
  assert.match(kept, /Atelier/);

  // The runs of the last reading are as old as its meetings: the note is the same for what the panel lists.
  const runsKept = renderToday(agenda({ items, occurrences: [occurrence('r', 'i1', at(20, 14))] }), 'Délai dépassé');
  assert.match(runsKept, /home-error-note">Ce qui est affiché est la dernière lecture réussie\./);

  // Nothing listed, nothing to say about what is shown.
  const empty = renderToday(agenda(), 'Délai dépassé');
  assert.match(empty, /role="alert">Lecture de l’agenda impossible : Délai dépassé<\/p>/);
  assert.doesNotMatch(empty, /home-error-note/);

  // Without a previous reading there is nothing to say about what is shown.
  const first = renderToday(null, 'Connexion refusée');
  assert.match(first, /role="alert">Lecture de l’agenda impossible : Connexion refusée<\/p>/);
  assert.doesNotMatch(first, /Chargement|home-events|Rien de prévu|home-error-note/);

  // The machine reports its own failure to read the feed: the meetings it kept are shown with it, the runs are current.
  const server = renderToday(
    agenda({
      meetings: [event('Atelier', at(20, 15), at(20, 16))],
      calendar: { error: 'Flux illisible' },
    }),
  );
  assert.match(
    server,
    /Lecture de l’agenda impossible : Flux illisible<span class="home-error-note">Les rendez-vous affichés sont ceux de la dernière lecture réussie\.<\/span>/,
  );
  assert.match(server, /Atelier/);
  // With no meeting to point at, the note is left out.
  const noMeeting = renderToday(
    agenda({ items, occurrences: [occurrence('r', 'i1', at(20, 14))], calendar: { error: 'Flux illisible' } }),
  );
  assert.match(noMeeting, /Lecture de l’agenda impossible : Flux illisible<\/p>/);
  assert.doesNotMatch(noMeeting, /home-error-note/);
  assert.deepEqual(
    todayRows(noMeeting).map((row) => row.title),
    ['Exécution Sauvegarde du carnet Fournil'],
  );
  // The failure of the reading is the most recent news: it is the one that is written.
  assert.match(
    renderToday(agenda({ calendar: { error: 'Flux illisible' } }), 'Délai dépassé'),
    /Lecture de l’agenda impossible : Délai dépassé/,
  );
});

let watchState = { list: { watches: [] }, error: null };
let behindByProject = {};
const { GitPipelinesPanel } = await (
  await compile('home/GitPipelinesPanel')
)({
  'react/jsx-runtime': jsx,
  '../format.ts': format,
  '../git/copies.ts': gitCopies,
  '../PipelineWatches.tsx': {
    PROVIDER_LABEL: { gitlab: 'GitLab', github: 'GitHub' },
    targetRef: (watch) => `pipeline #${watch.number}`,
  },
  '../route.ts': route,
  '../store.tsx': { useStore: () => ({ projects, projectBehind: behindByProject }) },
  '../worktrees/model.ts': worktreesModel,
  './HomePanel.tsx': { HomePanel },
  './model.ts': homeModel,
});
const renderGit = ({ copies = [], copiesError = null, failing = [], ...props }) =>
  renderToStaticMarkup(
    h(GitPipelinesPanel, {
      projectId: null,
      sessions,
      watchList: watchState,
      copies: { copies, error: copiesError },
      failing,
      ...props,
    }),
  );

const watch = (id, sessionId, patch = {}) => ({
  id,
  sessionId,
  url: 'https://example.test/pipelines/12',
  link: 'https://example.test/pipelines/12',
  label: null,
  provider: 'gitlab',
  project: 'atelier/fournil',
  kind: 'pipeline',
  number: 12,
  state: 'running',
  failures: 0,
  lastError: null,
  createdAt: now - minutes(5),
  expiresAt: now + minutes(60),
  ...patch,
});

test('the Git panel lists the commits to pull and the pipelines followed, in the scope of the screen', () => {
  behindByProject = { fournil: 2, potager: 0, cave: 4 };
  watchState = {
    list: { watches: [watch('w1', 'pain', { state: 'running' }), watch('w2', 'semis', { number: 40 })] },
    error: null,
  };
  const all = renderGit({});
  assert.match(all, /<h2 id="[^"]+">Git et pipelines<span class="count">3<\/span><\/h2>/);
  assert.match(all, /<a class="home-mini-main" href="#\/p\/fournil\/git" title="Ouvrir l’espace Git de Fournil"/);
  assert.match(all, /--project-color:#e5484d/);
  assert.match(all, /<span class="pill status running"[^>]*>2 à tirer<\/span>/);
  // A paused project is not followed ([SPEC-UI-4]): no row for it.
  assert.doesNotMatch(all, /Cave|4 à tirer/);
  assert.match(all, /<a class="home-watch-main" href="#\/s\/pain"/);
  // A pipeline without a label is named by its provider and project, its reference under the name.
  assert.match(
    all,
    /<span class="home-mini-text">GitLab atelier\/fournil<\/span><span class="meta">pipeline #12<\/span>/,
  );
  assert.match(all, /<span class="pill status idle" title="running : dernier état lu par Cerebro">running<\/span>/);
  assert.match(all, /href="#\/s\/semis"/);

  const own = renderGit({ projectId: 'potager', sessions: sessions.filter((s) => s.projectId === 'potager') });
  assert.doesNotMatch(own, /à tirer|href="#\/s\/pain"/);
  assert.match(own, /href="#\/s\/semis"/);
  assert.match(own, /<span class="count">1<\/span>/);
});

test('the Git panel says what it has, names a pipeline that cannot be read, and shows a failed reading', () => {
  behindByProject = {};
  watchState = { list: { watches: [] }, error: null };
  const empty = renderGit({});
  assert.match(empty, /<p class="empty-hint">Rien à tirer ni à intégrer, aucun pipeline surveillé\.<\/p>/);
  assert.doesNotMatch(empty, /class="count"/);

  watchState = {
    list: {
      watches: [watch('w1', 'pain', { failures: 3, lastError: 'Jeton refusé', state: null, label: 'Déploiement' })],
    },
    error: null,
  };
  const failing = renderGit({});
  // A labelled pipeline puts its label first and its origin and reference under it.
  assert.match(
    failing,
    /<span class="home-mini-text">Déploiement<\/span><span class="meta">GitLab atelier\/fournil · pipeline #12<\/span>/,
  );
  assert.match(failing, /<span class="pill status waiting" title="Jeton refusé">3 lectures en échec<\/span>/);

  watchState = { list: null, error: 'Lecture des pipelines impossible : 500' };
  const broken = renderGit({});
  assert.match(broken, /<p class="form-error" role="alert">Lecture des pipelines impossible : 500<\/p>/);
  assert.doesNotMatch(broken, /empty-hint/);
});

const hours = (count) => count * 3_600_000;
const readyCopy = (id, patch = {}) =>
  copyView({
    id,
    projectId: 'fournil',
    projectName: 'Fournil',
    sessionTitle: 'Grille hebdomadaire',
    session: { id: `session-${id}`, title: 'Grille hebdomadaire', status: 'idle' },
    ...patch,
  });
const failedTarget = (number, patch = {}) => ({
  key: `gitlab\u0000atelier/fournil\u0000pipeline\u0000${number}`,
  state: 'failure',
  createdAt: now - hours(3),
  sessionId: 'pain',
  provider: 'gitlab',
  project: 'atelier/fournil',
  kind: 'pipeline',
  number,
  page: `https://example.test/pipelines/${number}`,
  label: null,
  ...patch,
});

test('the Git panel lists the copies to integrate and the failed pipelines: the rows that the strip counts', () => {
  behindByProject = {};
  watchState = { list: { watches: [] }, error: null };
  const copies = [
    readyCopy('c1'),
    readyCopy('c2', {
      projectId: 'potager',
      projectName: 'Potager',
      sessionTitle: 'Semis du printemps',
      session: { id: 'session-c2', title: 'Semis du printemps', status: 'idle' },
      branch: 'refs/heads/cerebro/semis',
      ahead: 1,
    }),
  ];
  const failing = [failedTarget(12), failedTarget(40, { sessionId: 'semis', createdAt: now - hours(6) })];
  const html = renderGit({ copies, failing });
  // Two copies, two failed pipelines: four rows, the number of the header and the two numbers of the strip.
  assert.match(html, /<h2 id="[^"]+">Git et pipelines<span class="count">4<\/span><\/h2>/);
  assert.equal([...html.matchAll(/<li class="home-mini">/g)].length, 4);
  // A copy: its conversation, then its project and branch (the project is the scope when there is one).
  assert.match(
    html,
    /<a class="home-watch-main" href="#\/p\/fournil\/git" title="Grille hebdomadaire : Intégrez les 2 commits dans main\."><span class="home-mini-text">Grille hebdomadaire<\/span><span class="meta">Fournil · cerebro\/grille<\/span><\/a>/,
  );
  assert.match(html, /<span class="pill status idle" title="2 commits à intégrer dans main">à intégrer<\/span>/);
  assert.match(html, /href="#\/p\/potager\/git" title="Semis du printemps : /);
  assert.match(html, /<span class="meta">Potager · cerebro\/semis<\/span>/);
  assert.match(html, /<span class="pill status idle" title="1 commit à intégrer dans main">à intégrer<\/span>/);
  // A failed pipeline: its origin and reference, the session that followed it, a red pill.
  assert.match(
    html,
    /<a class="home-watch-main" href="#\/s\/pain" title="GitLab atelier\/fournil, pipeline #12 : ouvrir la session qui le surveillait"><span class="home-mini-text">GitLab atelier\/fournil<\/span><span class="meta">pipeline #12<\/span><\/a><span class="pill status failed" title="Terminé en échec depuis moins de 48 h">en échec<\/span>/,
  );
  assert.match(
    html,
    /href="#\/s\/semis"[^>]*><span class="home-mini-text">GitLab atelier\/fournil<\/span><span class="meta">pipeline #40/,
  );
  // A pipeline that its session labelled puts its label first and its origin and reference under it.
  const labelled = renderGit({ failing: [failedTarget(12, { label: 'Remise sur le panier' })] });
  assert.match(
    labelled,
    /<a class="home-watch-main" href="#\/s\/pain" title="Remise sur le panier, pipeline #12 : ouvrir la session qui le surveillait"><span class="home-mini-text">Remise sur le panier<\/span><span class="meta">GitLab atelier\/fournil · pipeline #12<\/span><\/a>/,
  );
  // The copies come first, then the failures, then the pipelines still followed.
  assert.ok(html.indexOf('Grille hebdomadaire') < html.indexOf('pipeline #12'));
  assert.ok(html.indexOf('pipeline #12') < html.indexOf('pipeline #40'));
  assert.doesNotMatch(html, /empty-hint/);

  // In a project the rows do not repeat its name.
  const own = renderGit({ projectId: 'fournil', copies: [copies[0]], failing: [failing[0]] });
  assert.match(own, /<span class="meta">cerebro\/grille<\/span>/);
  assert.doesNotMatch(own, /Fournil · /);
  assert.match(own, /<span class="count">2<\/span>/);

  // The failure sits next to the pipelines that are still followed and the commits to pull.
  behindByProject = { fournil: 2 };
  watchState = { list: { watches: [watch('w1', 'pain')] }, error: null };
  const mixed = renderGit({ copies: [copies[0]], failing: [failing[0]] });
  assert.match(mixed, /<span class="count">4<\/span>/);
  assert.equal([...mixed.matchAll(/<li class="home-mini">/g)].length, 4);
});

test('the pill of a copy says « intégration échouée » or « intégration interrompue » instead of « à intégrer »', () => {
  behindByProject = {};
  watchState = { list: { watches: [] }, error: null };
  const merge = (status, extra = {}) => ({ kind: 'merge', status, error: null, sourceHead: 'x', ...extra });
  const copies = [
    readyCopy('ready'),
    readyCopy('failed', { operation: merge('failed', { error: 'Conflit dans grille.txt' }) }),
    readyCopy('interrupted', { operation: merge('interrupted') }),
  ];
  const html = renderGit({ copies });
  const pills = [...html.matchAll(/<span class="pill status ([a-z]+)" title="([^"]*)">([^<]+)<\/span>/g)].map(
    ([, tone, title, label]) => [label, tone, title],
  );
  assert.deepEqual(pills, [
    ['à intégrer', 'idle', '2 commits à intégrer dans main'],
    ['intégration échouée', 'failed', 'Intégration échouée · Conflit dans grille.txt'],
    ['intégration interrompue', 'failed', 'Intégration interrompue'],
  ]);
  // Every row is still a copy to integrate: three rows, three on the header.
  assert.match(html, /<span class="count">3<\/span>/);
});

test('the Git panel says why the copies could not be read, and keeps what else it has', () => {
  behindByProject = { fournil: 3 };
  watchState = { list: { watches: [] }, error: null };
  const broken = renderGit({ copiesError: 'Délai dépassé' });
  assert.match(broken, /<p class="form-error" role="alert">Copies de conversations illisibles : Délai dépassé<\/p>/);
  assert.match(broken, /3 à tirer/);
  // Without anything else to list, the error is not followed by « nothing to do ».
  behindByProject = {};
  const alone = renderGit({ copiesError: 'Délai dépassé' });
  assert.match(alone, /Copies de conversations illisibles/);
  assert.doesNotMatch(alone, /empty-hint|class="count"/);
});

let panelSessions = sessions;
let panelProjects = projects;
const SessionRow = ({ session: row, showProjectColumn, project }) =>
  h(
    'tr',
    { 'data-session': row.id, 'data-project-column': String(showProjectColumn), 'data-project': project?.name ?? '' },
    h('td', null, row.title),
  );
const { SessionsPanel } = await (
  await compile('home/SessionsPanel')
)({
  react,
  'react/jsx-runtime': jsx,
  '../ChoiceGroup.tsx': { ChoiceGroup },
  '../polling.tsx': { useNow: () => now },
  '../route.ts': route,
  '../sessions/model.ts': sessionsModel,
  '../sessions/SessionTableRow.tsx': { SessionTableRow: SessionRow },
  '../sessions/sessions.css': {},
  '../store.tsx': { useStore: () => ({ projects: panelProjects }) },
  './HomePanel.tsx': { HomePanel },
  './model.ts': homeModel,
});

test('the Sessions panel lists the active sessions by activity, under the choice Actives, En sommeil, Toutes', () => {
  panelProjects = projects;
  const html = renderToStaticMarkup(h(SessionsPanel, { projectId: null, sessions }));
  assert.match(html, /<h2 id="[^"]+">Sessions<\/h2>/);
  assert.match(html, /role="radio" aria-checked="true" class="choice checked">Actives 4<\/button>/);
  assert.match(html, /aria-checked="false" class="choice">En sommeil 1<\/button>/);
  assert.match(html, /aria-checked="false" class="choice">Toutes 5<\/button>/);
  const ids = [...html.matchAll(/data-session="([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, ['semis', 'pain', 'autorisation', 'repos'], 'most recent first, the dormant one left out');
  // « Tous » shows the project of each row; its name comes from the store.
  assert.match(html, /<th scope="col">Projet<\/th>/);
  assert.match(html, /data-session="semis" data-project-column="true" data-project="Potager"/);
  assert.match(html, /<a class="home-more" href="#\/sessions">Ouvrir l’espace Sessions<\/a>/);
  assert.doesNotMatch(html, /form-error|empty-hint/);
});

test('in a project the Sessions panel drops the project column, and an empty list says so', () => {
  const own = renderToStaticMarkup(
    h(SessionsPanel, { projectId: 'fournil', sessions: sessions.filter((s) => s.projectId === 'fournil') }),
  );
  assert.doesNotMatch(own, /<th scope="col">Projet<\/th>|st-col-project/);
  assert.match(own, /data-session="pain" data-project-column="false"/);
  assert.match(own, /Actives 2<\/button>/);
  assert.match(own, /href="#\/p\/fournil\/sessions"/);

  const none = renderToStaticMarkup(h(SessionsPanel, { projectId: null, sessions: [] }));
  assert.match(none, /<p class="empty-hint">Aucune session active\.<\/p>/);
  assert.doesNotMatch(none, /<table/);
});

const attentionCalls = [];
let boardWatchList = { list: null, error: null };
let boardCopies = [];
let boardCopiesError = null;
const copiesScopes = [];
const pipelineScopes = [];
let boardPipeline = { view: null, error: null, missing: false, retry() {} };
let boardQuestions = [];
let boardQuestionsError = null;
const plannerScopes = [];
let boardPlanner = { remaining: null, planningUnavailable: false, failure: null };
let boardTopics = { topics: [], items: [], missing: false, error: null, loaded: true };
let boardProposals = { proposals: [], topics: [], error: null };
const { HomeBoard } = await (
  await compile('home/HomeBoard')
)({
  react,
  'react/jsx-runtime': jsx,
  '../attention/AttentionPanel.tsx': {
    AttentionPanel: ({ projectId, filter, variant }) => {
      attentionCalls.push({ projectId, filter, variant });
      return h('i', { 'data-part': 'attention', 'data-project': String(projectId), 'data-filter': filter });
    },
  },
  '../ErrorBoundary.tsx': { ErrorBoundary: ({ zone, children }) => h('div', { 'data-zone': zone }, children) },
  '../agenda/useTodayAgenda.ts': {
    useTodayAgenda: (projectId) => {
      plannerScopes.push(projectId);
      return boardPlanner;
    },
  },
  '../frame/TodoPanel.tsx': { TodoPanel: part('todo-list') },
  '../PipelineWatches.tsx': { usePipelineWatchList: () => boardWatchList },
  '../polling.tsx': { useNow: () => now },
  '../pipeline/usePipeline.ts': {
    usePipeline: (projectId) => {
      pipelineScopes.push(projectId);
      return boardPipeline;
    },
  },
  '../backlog/decision-signal.ts': decisionSignal,
  '../backlog/PendingQuestions.tsx': {
    PendingQuestions: ({ pending }) =>
      h('i', { 'data-part': 'pending', 'data-ids': pending.map((item) => item.question.id).join(',') }),
  },
  '../store.tsx': {
    useStore: () => ({
      sessions: panelSessions,
      questions: boardQuestions,
      questionsError: boardQuestionsError,
      projects,
    }),
  },
  '../todos-state.tsx': { useTodos: () => ({ remaining: 3 }) },
  '../topics/topic-overview-model.ts': overviewModel,
  '../topics/useTopicList.ts': { useTopicList: () => boardTopics },
  '../topics/useTopicProposals.ts': { useTopicProposals: () => boardProposals },
  '../worktrees/CopiesToIntegrate.tsx': {
    useCopiesToIntegrate: (projectId) => {
      copiesScopes.push(projectId);
      return { copies: gitCopies.copiesToIntegrate(boardCopies, projectId), error: boardCopiesError };
    },
  },
  './GitPipelinesPanel.tsx': {
    GitPipelinesPanel: ({ projectId, sessions: scoped, watchList, copies, failing }) =>
      h('i', {
        'data-part': 'git',
        'data-project': String(projectId),
        'data-sessions': scoped.map((item) => item.id).join(','),
        'data-copies': copies.copies.map((copy) => copy.id).join(','),
        'data-copies-error': String(copies.error),
        'data-failing': failing.map((target) => target.number).join(','),
        'data-same-watches': String(watchList === boardWatchList),
      }),
  },
  './HomeIndicators.tsx': { HomeIndicators },
  './HomePanel.tsx': { HomePanel },
  './model.ts': homeModel,
  './PipelinePanel.tsx': {
    PipelinePanel: ({ projectId, state }) =>
      h('i', {
        'data-part': 'pipeline',
        'data-project': String(projectId),
        'data-same': String(state === boardPipeline),
      }),
  },
  './SessionsPanel.tsx': {
    SessionsPanel: ({ projectId, sessions: scoped }) =>
      h('i', { 'data-part': 'sessions', 'data-project': String(projectId), 'data-count': scoped.length }),
  },
  './TodayPanel.tsx': {
    TodayPanel: ({ projectId, reading }) =>
      h('i', {
        'data-part': 'today',
        'data-project': String(projectId),
        'data-same': String(reading === boardPlanner),
      }),
  },
  './TopicsPanel.tsx': {
    TopicsPanel: ({ projectId, state, toClassify, now: at, nameOf }) =>
      h('i', {
        'data-part': 'topics',
        'data-project': String(projectId),
        'data-same': String(state === boardTopics),
        'data-classify': String(toClassify),
        'data-now': String(at),
        'data-name': String(nameOf('fournil')) + '/' + String(nameOf('absent')),
      }),
  },
  './home.css': {},
});

test('the home puts the strip over three columns of panels, each in its own error boundary', () => {
  panelSessions = sessions;
  const html = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
  assert.ok(html.indexOf('home-kpis') < html.indexOf('home-grid'), 'the strip comes first');
  const columns = html
    .split('<div class="home-col">')
    .slice(1)
    .map((chunk) => [...chunk.matchAll(/data-zone="([^"]+)"/g)].map((match) => match[1]));
  assert.deepEqual(columns, [
    ['À traiter', 'Sessions'],
    ['Pipeline', 'Aujourd’hui', 'Topics actifs'],
    ['Git et pipelines', 'Todo perso'],
  ]);
  // « Todo perso » is the list of the top bar, with what remains to do in its header.
  assert.match(html, /<h2 id="[^"]+">Todo perso<span class="count">3<\/span><\/h2>/);
  assert.match(html, /data-part="todo-list"/);
  assert.match(html, /<b>2<\/b><span>en cours<\/span>/);
  assert.match(html, /<b>1<\/b><span>à traiter<\/span>/);
  assert.match(html, /dont 1 question</);
  assert.match(html, /<b>1<\/b><span>inactive<\/span>/);
  assert.deepEqual(attentionCalls.at(-1), { projectId: null, filter: 'all', variant: 'home' });
});

test('the home of a project gives its panels and its numbers that project only', () => {
  panelSessions = sessions;
  const html = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
  assert.match(html, /data-part="attention" data-project="potager"/);
  assert.match(html, /data-part="sessions" data-project="potager" data-count="2"/);
  assert.match(html, /data-part="git" data-project="potager" data-sessions="semis,repos"/);
  assert.match(html, /<b>1<\/b><span>en cours<\/span>/);
  assert.match(html, /<b>0<\/b><span>à traiter<\/span>/);
  assert.match(html, /<b>1<\/b><span>inactive<\/span>/);
  assert.doesNotMatch(html, /dont/);
  assert.match(html, /href="#\/p\/potager\/sessions"/);
});

test('the strip counts the copies and the pipelines that the panel lists, in the scope of the screen', () => {
  panelSessions = sessions;
  boardCopies = [
    readyCopy('c1'),
    readyCopy('c2', { projectId: 'potager', projectName: 'Potager' }),
    // Work to save: the row of the Git space offers « Créer le commit », not « Intégrer ».
    readyCopy('c3', {
      dirty: 1,
      changesSinceCreation: { count: 1, files: [], inheritedCount: 0, needsReviewCount: 0 },
    }),
    readyCopy('c4', { projectId: 'fournil', ahead: 0, integration: 'integrated' }),
  ];
  const ended = (number, sessionId, patch = {}) => ({
    id: `f${number}`,
    sessionId,
    url: `https://example.test/pipelines/${number}`,
    link: null,
    provider: 'gitlab',
    project: 'atelier/fournil',
    kind: 'pipeline',
    number,
    state: 'échec',
    outcome: 'failure',
    createdAt: now - hours(5),
    endedAt: now - hours(4),
    durationMs: minutes(9),
    failedJobs: [],
    delivery: { status: 'done', at: now - hours(4) },
    ...patch,
  });
  boardWatchList = {
    list: {
      watches: [],
      finished: [ended(12, 'pain'), ended(40, 'semis'), ended(41, 'semis', { outcome: 'success' }), ended(42, 'repos')],
    },
    error: null,
  };
  try {
    const all = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(all, /<li class="home-kpi integrate"><a href="#\/git"[^>]*><b>2<\/b><span>copies à intégrer<\/span>/);
    assert.match(all, /<li class="home-kpi failing"><a href="#\/git"[^>]*><b>3<\/b><span>pipelines en échec<\/span>/);
    // The panel is given the same copies and pipelines, and the very list of watches the home read once.
    assert.match(all, /data-copies="c1,c2" data-copies-error="null" data-failing="12,40,42" data-same-watches="true"/);
    assert.equal(copiesScopes.at(-1), null);

    const potager = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.match(potager, /<a href="#\/p\/potager\/git"[^>]*><b>1<\/b><span>copie à intégrer<\/span>/);
    assert.match(potager, /<a href="#\/p\/potager\/git"[^>]*><b>2<\/b><span>pipelines en échec<\/span>/);
    assert.match(potager, /data-copies="c2" data-copies-error="null" data-failing="40,42"/);
    assert.equal(copiesScopes.at(-1), 'potager');

    // Nothing to count: no indicator, and the panel is left to say so.
    boardCopies = [];
    boardWatchList = { list: { watches: [] }, error: null };
    const none = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.doesNotMatch(none, /home-kpi integrate|home-kpi failing|copies? à intégrer|pipelines? en échec/);

    // The inventory could not be read: the panel is told, the strip does not invent a number.
    boardCopiesError = 'Délai dépassé';
    const broken = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(broken, /data-copies-error="Délai dépassé"/);
    assert.doesNotMatch(broken, /home-kpi integrate/);
  } finally {
    boardCopies = [];
    boardCopiesError = null;
    boardWatchList = { list: null, error: null };
  }
});

test('the strip counts the decisions to take, and leads them to the Tâches space of the scope', () => {
  const render = (props) =>
    renderToStaticMarkup(
      h(HomeIndicators, {
        projectId: null,
        indicators: { running: 0, attention: 0, questions: 0, inactive: 0 },
        onShowAttention() {},
        ...props,
      }),
    );
  assert.doesNotMatch(render({ toDecide: 0 }), /à trancher/);
  assert.match(
    render({ toDecide: 3 }),
    /<li class="home-kpi decide active"><a href="#\/tasks"[^>]*><b>3<\/b><span>à trancher<\/span><\/a><\/li>/,
  );
  assert.match(
    render({ toDecide: 1, projectId: 'fournil' }),
    /<a href="#\/p\/fournil\/tasks"[^>]*><b>1<\/b><span>à trancher<\/span>/,
  );
});

test('the home lists the decisions to take in a panel of its own, for the scope of the screen, and says why it could not read them', () => {
  const pending = (id, projectId, kind = 'question', status = 'open') => ({
    question: { id, taskId: `t-${id}`, kind, status, text: id, options: [] },
    projectId,
    taskTitle: id,
    blockedSubtasks: 0,
    subtaskLabels: [],
  });
  panelSessions = sessions;
  boardQuestions = [
    pending('q1', 'fournil'),
    pending('q2', 'potager', 'confirm'),
    pending('q3', 'fournil', 'session'),
    pending('q4', 'fournil', 'action', 'answered'),
  ];
  try {
    const all = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(
      all,
      /<div data-zone="À trancher"><section[^>]*><header[^>]*><h2 id="[^"]+">À trancher<span class="count">2<\/span>/,
    );
    assert.match(
      all,
      /data-part="pending" data-ids="q1,q2"/,
      'a session question and an answered one are not to decide',
    );
    assert.match(all, /<b>2<\/b><span>à trancher<\/span>/);
    const project = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.match(project, /data-ids="q2"/);
    assert.match(project, /<b>1<\/b><span>à trancher<\/span>/);
    boardQuestions = [];
    assert.doesNotMatch(renderToStaticMarkup(h(HomeBoard, { projectId: null })), /À trancher|à trancher/);
    boardQuestionsError = 'Lecture des questions impossible';
    assert.match(
      renderToStaticMarkup(h(HomeBoard, { projectId: null })),
      /<p class="form-error" role="alert">Lecture des questions impossible<\/p>/,
    );
  } finally {
    boardQuestions = [];
    boardQuestionsError = null;
  }
});

test('the strip counts the queue of the Pipeline, draws it only when it is not empty, and opens the Pipeline view', () => {
  const render = (props) =>
    renderToStaticMarkup(
      h(HomeIndicators, {
        projectId: null,
        indicators: { running: 0, attention: 0, questions: 0, inactive: 0 },
        onShowAttention() {},
        ...props,
      }),
    );
  assert.doesNotMatch(render({ queued: 0 }), /en file/);
  assert.match(
    render({ queued: 3 }),
    /<li class="home-kpi queued"><a href="#\/tasks"[^>]*><b>3<\/b><span>en file<\/span><\/a><\/li>/,
  );
  assert.match(
    render({ queued: 1, projectId: 'fournil' }),
    /<a href="#\/p\/fournil\/tasks"[^>]*><b>1<\/b><span>en file<\/span>/,
  );
  tasksViews.length = 0;
  const strip = HomeIndicators({
    projectId: null,
    indicators: { running: 0, attention: 0, questions: 0, inactive: 0 },
    queued: 2,
    onShowAttention() {},
  });
  const anchors = [];
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object' && 'props' in node) {
      if (node.type === 'a' && node.props.title?.includes('Pipeline')) anchors.push(node);
      visit(node.props.children);
    }
  };
  visit(strip);
  assert.equal(anchors.length, 1);
  anchors[0].props.onClick();
  assert.deepEqual(tasksViews, ['pipeline']);
});

test('the strip counts the runs of the Agenda that still have to start today, draws them only when there are some, and opens the Agenda', () => {
  const render = (props) =>
    renderToStaticMarkup(
      h(HomeIndicators, {
        projectId: null,
        indicators: { running: 0, attention: 0, questions: 0, inactive: 0 },
        onShowAttention() {},
        ...props,
      }),
    );
  assert.doesNotMatch(render({}), /restante/);
  assert.doesNotMatch(render({ remaining: 0 }), /restante/);
  assert.match(
    render({ remaining: 3 }),
    /<li class="home-kpi remaining"><a href="#\/agenda"[^>]*><b>3<\/b><span>exécutions restantes<\/span><\/a><\/li>/,
  );
  assert.match(
    render({ remaining: 1, projectId: 'fournil' }),
    /<a href="#\/p\/fournil\/agenda"[^>]*><b>1<\/b><span>exécution restante<\/span>/,
  );
  // Between « à trancher » and « copies à intégrer », as the spec lists them.
  const all = render({ queued: 1, toDecide: 1, remaining: 2, copies: 1, failing: 1 });
  const order = ['en file', 'à trancher', 'exécutions restantes', 'copie à intégrer', 'pipeline en échec'].map((text) =>
    all.indexOf(`<span>${text}</span>`),
  );
  assert.ok(
    order.every((at) => at > 0) && order.every((at, index) => index === 0 || order[index - 1] < at),
    String(order),
  );
});

test('the strip counts the followed topics with news, draws them only when there are some, and opens the Topics space', () => {
  const render = (props) =>
    renderToStaticMarkup(
      h(HomeIndicators, {
        projectId: null,
        indicators: { running: 0, attention: 0, questions: 0, inactive: 0 },
        onShowAttention() {},
        ...props,
      }),
    );
  assert.doesNotMatch(render({}), /enrichi/);
  assert.doesNotMatch(render({ enriched: 0 }), /enrichi/);
  assert.match(
    render({ enriched: 3 }),
    /<li class="home-kpi enriched"><a href="#\/topics"[^>]*><b>3<\/b><span>topics enrichis<\/span><\/a><\/li>/,
  );
  assert.match(
    render({ enriched: 1, projectId: 'fournil' }),
    /<a href="#\/p\/fournil\/topics"[^>]*><b>1<\/b><span>topic enrichi<\/span>/,
  );
  // Between « exécutions restantes » and « copies à intégrer », as the spec lists them.
  const all = render({ remaining: 2, enriched: 1, copies: 1, failing: 1 });
  const order = ['exécutions restantes', 'topic enrichi', 'copie à intégrer', 'pipeline en échec'].map((text) =>
    all.indexOf(`<span>${text}</span>`),
  );
  assert.ok(
    order.every((at) => at > 0) && order.every((at, index) => index === 0 || order[index - 1] < at),
    String(order),
  );
});

test('the home reads the topics once for the strip and the panel, for its scope', () => {
  panelSessions = sessions;
  const topic = (id, over = {}) => ({
    id,
    status: 'active',
    followed: true,
    unseen: 0,
    projectId: 'fournil',
    ...over,
  });
  try {
    boardTopics = {
      topics: [
        topic('a', { unseen: 2 }),
        topic('b', { unseen: 1, projectId: null }),
        topic('c', { unseen: 4, projectId: 'potager' }),
        topic('d', { unseen: 1, followed: false }),
      ],
      items: [
        { id: 'i1', projectId: 'fournil' },
        { id: 'i2', projectId: null },
        { id: 'i3', projectId: 'potager' },
      ],
      missing: false,
      error: null,
      loaded: true,
    };
    boardProposals = { proposals: [{ id: 'p1' }, { id: 'p2' }], topics: [], error: null };
    const every = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(every, /<b>3<\/b><span>topics enrichis<\/span>/);
    assert.match(every, /data-part="topics" data-project="null" data-same="true" data-classify="5"/);
    assert.match(every, new RegExp(`data-now="${now}" data-name="Fournil/null"`));
    const own = renderToStaticMarkup(h(HomeBoard, { projectId: 'fournil' }));
    assert.match(own, /<b>2<\/b><span>topics enrichis<\/span>/);
    assert.match(own, /data-part="topics" data-project="fournil" data-same="true" data-classify="4"/);
    boardTopics = { topics: [], items: [], missing: false, error: null, loaded: true };
    boardProposals = { proposals: [], topics: [], error: null };
    const quiet = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.doesNotMatch(quiet, /enrichi/);
    assert.match(quiet, /data-classify="0"/);
  } finally {
    boardTopics = { topics: [], items: [], missing: false, error: null, loaded: true };
    boardProposals = { proposals: [], topics: [], error: null };
  }
});

test('the home reads the runs of today for its scope and gives the strip their number, nothing while it has none to give', () => {
  panelSessions = sessions;
  try {
    boardPlanner = { remaining: 3, planningUnavailable: false, failure: null };
    plannerScopes.length = 0;
    const all = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.deepEqual(plannerScopes, [null]);
    // The panel « Aujourd'hui » is given that very reading, for the same scope: the number is the count of its rows.
    assert.match(all, /data-part="today" data-project="null" data-same="true"/);
    assert.match(
      all,
      /<li class="home-kpi remaining"><a href="#\/agenda"[^>]*><b>3<\/b><span>exécutions restantes<\/span>/,
    );
    plannerScopes.length = 0;
    const project = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.deepEqual(plannerScopes, ['potager']);
    assert.match(project, /data-part="today" data-project="potager" data-same="true"/);
    assert.match(project, /<a href="#\/p\/potager\/agenda"[^>]*><b>3<\/b><span>exécutions restantes<\/span>/);
    // Before the first reading, on a machine without a planner and after a failure, the strip has nothing to draw.
    for (const reading of [
      { remaining: null, planningUnavailable: false, failure: null },
      { remaining: null, planningUnavailable: true, failure: null },
      { remaining: null, planningUnavailable: false, failure: 'Délai dépassé' },
      { remaining: 0, planningUnavailable: false, failure: null },
    ]) {
      boardPlanner = reading;
      assert.doesNotMatch(renderToStaticMarkup(h(HomeBoard, { projectId: null })), /restante/, JSON.stringify(reading));
    }
  } finally {
    boardPlanner = { remaining: null, planningUnavailable: false, failure: null };
  }
});

test('the home reads the Pipeline once for the scope, gives it to the strip and to its panel', () => {
  panelSessions = sessions;
  const queue = (count) => Array.from({ length: count }, (_, index) => ({ key: `k${index}` }));
  boardPipeline = { view: { columns: { queue: queue(2) } }, error: null, missing: false, retry() {} };
  try {
    pipelineScopes.length = 0;
    const html = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.deepEqual(pipelineScopes, ['potager']);
    assert.match(html, /<b>2<\/b><span>en file<\/span>/);
    assert.match(html, /data-part="pipeline" data-project="potager" data-same="true"/);
  } finally {
    boardPipeline = { view: null, error: null, missing: false, retry() {} };
  }
  assert.doesNotMatch(renderToStaticMarkup(h(HomeBoard, { projectId: null })), /en file/);
});
