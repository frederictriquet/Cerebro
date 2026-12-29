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
import * as scrollModule from '../web/src/home/scroll-to-row.ts';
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
    subtaskId: null,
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
  '../backlog/decision-signal.ts': decisionSignal,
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

const tile = (html, tone) => html.match(new RegExp(`<li class="home-kpi ${tone}[^"]*">.*?</li>`))?.[0];

test('the strip draws the nine tiles of the mockup, each number leading to its list', () => {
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
  // Nine tiles, always: the strip does not move when a count falls to zero.
  assert.equal([...html.matchAll(/<li class="home-kpi /g)].length, 9);
  assert.deepEqual(
    [...html.matchAll(/<li class="home-kpi (\w+)/g)].map((m) => m[1]),
    ['running', 'attention', 'inactive', 'queued', 'decide', 'remaining', 'enriched', 'integrate', 'failing'],
  );
  // The number and the drawing on one line, the label under them.
  assert.match(
    tile(html, 'running'),
    /<a class="v" href="#\/sessions"[^>]*aria-label="2 en cours"[^>]*><svg[^>]*>.*<\/svg><b>2<\/b><\/a><span class="l">en cours<\/span>/,
  );
  assert.match(
    tile(html, 'attention'),
    /<button type="button" class="v"[^>]*aria-label="5 à traiter"[^>]*><svg[^>]*>.*<\/svg><b>5<\/b><\/button><span class="l">à traiter<button type="button" class="home-kpi-sub"[^>]*>· 2 questions<\/button><\/span>/,
  );
  assert.match(
    tile(html, 'inactive'),
    /<a class="v" href="#\/sessions"[^>]*><svg[^>]*>.*<\/svg><b>3<\/b><\/a><span class="l">inactives<\/span>/,
  );
  assert.match(html, /<li class="home-kpi attention active">/);
  assert.match(tile(html, 'queued'), /href="#\/tasks".*<b>0<\/b>.*en file · départ auto/);
  assert.match(tile(html, 'decide'), /href="#\/tasks".*<b>0<\/b>.*attend ta réponse/);
  assert.match(tile(html, 'remaining'), /href="#\/agenda".*<b>0<\/b>.*exécution restante/);
  assert.match(tile(html, 'enriched'), /href="#\/topics".*<b>0<\/b>.*topic enrichi/);
  assert.match(tile(html, 'integrate'), /href="#\/git".*<b>0<\/b>.*copie à intégrer/);
  assert.match(tile(html, 'failing'), /href="#\/git".*<b>0<\/b>.*pipeline en échec/);

  const project = render({ projectId: 'fournil' });
  assert.match(project, /<a class="v" href="#\/p\/fournil\/sessions"[^>]*aria-label="2 en cours"/);
  assert.match(project, /<a class="v" href="#\/p\/fournil\/sessions"[^>]*aria-label="3 inactives"/);

  // A zero is dimmed; a count that asks for the owner is marked.
  const calm = render({ indicators: { running: 0, attention: 0, questions: 0, inactive: 0 } });
  assert.equal([...calm.matchAll(/<li class="home-kpi \w+ zero">/g)].length, 9);
  assert.doesNotMatch(calm, /home-kpi-sub|attention active/);
  assert.match(calm, /<b>0<\/b><\/button><span class="l">à traiter<\/span>/);
  assert.match(render({ indicators: { running: 0, attention: 1, questions: 1, inactive: 0 } }), /· 1 question</);

  // The label agrees with the number: one or none is singular, as in French.
  assert.match(
    render({ indicators: { running: 0, attention: 0, questions: 0, inactive: 1 } }),
    /<b>1<\/b><\/a><span class="l">inactive<\/span>/,
  );
  assert.match(calm, /<span class="l">inactive<\/span>/);
  assert.doesNotMatch(calm, /<span class="l">inactives<\/span>/);
});

test('the strip counts the decisions, the queue, the runs, the topics, the copies and the failing pipelines it is given', () => {
  const render = (props) =>
    renderToStaticMarkup(
      h(HomeIndicators, {
        projectId: null,
        indicators: { running: 1, attention: 0, questions: 0, inactive: 0 },
        onShowAttention() {},
        ...props,
      }),
    );
  const html = render({ copies: 3, failing: 1, answers: 7, queued: 11, remaining: 2, enriched: 3 });
  assert.match(tile(html, 'queued'), /<b>11<\/b>/);
  assert.match(tile(html, 'decide'), /<b>7<\/b>.*attendent ta réponse/);
  assert.match(html, /<li class="home-kpi decide active">/);
  assert.match(tile(html, 'remaining'), /<b>2<\/b>.*exécutions restantes/);
  assert.match(tile(html, 'enriched'), /<b>3<\/b>.*topics enrichis/);
  assert.match(
    tile(html, 'integrate'),
    /href="#\/git" title="[^"]+"[^>]*><svg[^>]*>.*<\/svg><b>3<\/b><\/a><span class="l">copies à intégrer<\/span>/,
  );
  assert.match(
    tile(html, 'failing'),
    /href="#\/git" title="[^"]*48 h[^"]*"[^>]*><svg[^>]*>.*<\/svg><b>1<\/b><\/a><span class="l">pipeline en échec<\/span>/,
  );
  // After the numbers about sessions, copies first.
  assert.ok(html.indexOf('home-kpi running') < html.indexOf('home-kpi integrate'));
  assert.ok(html.indexOf('home-kpi inactive') < html.indexOf('home-kpi integrate'));
  assert.ok(html.indexOf('home-kpi integrate') < html.indexOf('home-kpi failing'));

  // The label agrees with the number.
  const plural = render({ copies: 1, failing: 2 });
  assert.match(plural, /<b>1<\/b><\/a><span class="l">copie à intégrer<\/span>/);
  assert.match(plural, /<b>2<\/b><\/a><span class="l">pipelines en échec<\/span>/);

  // In a project both lead to the Git space of that project.
  const project = render({ projectId: 'fournil', copies: 2, failing: 2 });
  assert.equal([...project.matchAll(/href="#\/p\/fournil\/git"/g)].length, 2);

  // The numbers about the pipeline open its view before the link goes to the Tâches space.
  const anchors = [];
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object' && 'props' in node) {
      if (typeof node.type === 'function') visit(node.type(node.props));
      else {
        if (node.type === 'a' && node.props.href === '#/tasks') anchors.push(node);
        visit(node.props.children);
      }
    }
  };
  visit(
    HomeIndicators({
      projectId: null,
      indicators: { running: 0, attention: 0, questions: 0, inactive: 0 },
      onShowAttention() {},
    }),
  );
  assert.equal(anchors.length, 2, '« en file » and « attendent ta réponse »');
  tasksViews.length = 0;
  for (const anchor of anchors) anchor.props.onClick();
  assert.deepEqual(tasksViews, ['pipeline', 'pipeline']);
});

const { TodayPanel, TodayView } = await (
  await compile('home/TodayPanel')
)({
  react,
  'react/jsx-runtime': jsx,
  '../polling.tsx': { useNow: () => now },
  '../route.ts': route,
  '../store.tsx': { useStore: () => ({ projects }) },
  './HomePanel.tsx': { HomePanel },
  './scroll-to-row.ts': scrollModule,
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
  reason: null,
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
/** The rows of the panel: class, hour, title (a meeting adds its hours), the project on the right and the words of the pill. */
const todayRows = (html) =>
  [...html.matchAll(/<li class="(home-event[^"]*)">(.*?)<\/li>/g)].map(([, cls, inner]) => ({
    cls,
    hours: inner.match(/<time[^>]*>([^<]*)<\/time>/)?.[1],
    title: stripTags(inner.match(/<span class="home-event-title"[^>]*>(.*?)<\/span>/)?.[1] ?? ''),
    project: inner.match(/<span class="home-pcx">([^<]*)<\/span>/)?.[1] ?? null,
    pill:
      inner.match(
        /<span class="pill status (?:result )?(?:running|waiting|failed|exited)"[^>]*>([^<]*)<\/span>/,
      )?.[1] ?? null,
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
        // Over, or never started: listed in their place, dimmed, with how they ended.
        occurrence('r6', 'i1', at(20, 2), 'succeeded', { startedAt: at(20, 2), finishedAt: at(20, 2, 12) }),
        occurrence('r7', 'i2', at(20, 7, 30), 'failed'),
        occurrence('r8', 'i2', at(20, 8), 'missed', { reason: 'quota' }),
        occurrence('r9', 'i2', at(20, 18), 'skipped'),
        occurrence('r10', 'i2', at(20, 19), 'cancelled'),
      ],
    }),
  );
  assert.match(html, /<h2 id="[^"]+">Aujourd’hui<\/h2>/);
  const [today, tomorrow] = html.split('<section class="home-day"');
  const rows = (list) => list.map(({ cls, hours, title, project, pill }) => [cls, hours, title, project, pill]);
  assert.deepEqual(rows(todayRows(today)), [
    ['home-event run past', '02:00', 'Sauvegarde du carnet', 'Fournil', '✓ 12 min'],
    ['home-event run past', '07:30', 'Relecture des fiches', 'Potager', 'échouée'],
    ['home-event meeting past', '08:00', 'Réunion finie · 08:00–09:00', null, null],
    ['home-event run past', '08:00', 'Relecture des fiches', 'Potager', 'non lancée : quota'],
    ['home-event meeting current', '09:30', 'Point en cours · 09:30–10:30', null, 'en cours'],
    ['home-event run current', '10:00', 'Sauvegarde du carnet', 'Fournil', 'en cours'],
    ['home-event meeting soon', '10:12', 'Revue proche · 10:12–10:40', null, 'dans 12 min'],
    ['home-event run soon', '10:30', 'Relecture des fiches', 'Potager', 'à valider'],
    ['home-event run', '14:00', 'Sauvegarde du carnet', 'Fournil', null],
    ['home-event meeting', '15:00', 'Atelier de l’après-midi · 15:00–16:00', null, null],
    // A run that was skipped or cancelled is over whatever its hour was.
    ['home-event run past', '18:00', 'Relecture des fiches', 'Potager', 'sautée'],
    ['home-event run past', '19:00', 'Relecture des fiches', 'Potager', 'annulée'],
    // An item that belongs to no project says none.
    ['home-event run', '21:30', 'Nettoyage des brouillons', null, null],
  ]);
  // Tomorrow comes under its own heading, after today's list.
  assert.match(tomorrow, /^ aria-label="Demain"><h3>Demain<\/h3>/);
  assert.deepEqual(rows(todayRows(tomorrow)), [
    ['home-event meeting', '09:00', 'Rendez-vous de demain · 09:00–09:30', null, null],
    ['home-event run', '09:15', 'Sauvegarde du carnet', 'Fournil', null],
  ]);
  assert.match(html, /<time class="home-event-hours" dateTime="[^"]+">09:30<\/time>/);
  // What goes on is green, what waits or counts down is amber; a run is told from a meeting by its mark and its class.
  assert.match(html, /<span class="pill status running">en cours<\/span>/);
  assert.match(html, /<span class="pill status waiting">dans 12 min<\/span>/);
  assert.match(html, /<span class="pill status waiting">à valider<\/span>/);
  // How a run ended is green when it went well, red when it failed or did not start, grey when it was left aside; the
  // title says it whole, as the pill cuts a long reason.
  assert.match(html, /<span class="pill status result running" title="✓ 12 min">✓ 12 min<\/span>/);
  assert.match(html, /<span class="pill status result failed" title="échouée">échouée<\/span>/);
  assert.match(html, /<span class="pill status result failed" title="non lancée : quota">non lancée : quota<\/span>/);
  assert.match(html, /<span class="pill status result exited" title="sautée">sautée<\/span>/);
  assert.match(html, /<span class="home-event-icon" title="Exécution planifiée">/);
  assert.match(html, /<span class="home-event-icon" title="Rendez-vous">/);
  assert.match(html, /<span class="home-pcx">Fournil<\/span>/);
  assert.doesNotMatch(html, /form-error|Chargement|Rien de prévu|Aucun agenda/);
});

test('the « Aujourd’hui » panel has the date, a legend for its two kinds of line and a link to the Agenda', () => {
  const html = renderToday(agenda({ meetings: [event('Atelier', at(20, 15), at(20, 16))], items, occurrences: [] }));
  const panel = renderToStaticMarkup(
    h(TodayPanel, { projectId: 'potager', reading: { view: agenda(), failure: null, planningUnavailable: false } }),
  );
  assert.match(panel, /<span class="home-panel-sub">dim\. 20 déc\.<\/span>/);
  assert.match(
    panel,
    /<button type="button" class="home-legend meeting" aria-pressed="true"[^>]*><svg[^>]*>.*<\/svg>Rendez-vous<\/button>/,
  );
  assert.match(
    panel,
    /<button type="button" class="home-legend run" aria-pressed="true"[^>]*><svg[^>]*>.*<\/svg>Planifiées<\/button>/,
  );
  assert.match(panel, /<a class="home-more-link" href="#\/p\/potager\/agenda">Agenda ›<\/a>/);
  assert.match(html, /Atelier/);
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
    ['Fini · 08:00–09:00', 'Sauvegarde du carnet', 'Atelier · 15:00–16:00', 'Relecture des fiches'],
  );
  assert.deepEqual(
    todayRows(panel('potager', { view, failure: null })).map((row) => row.title),
    ['Fini · 08:00–09:00', 'Atelier · 15:00–16:00', 'Relecture des fiches'],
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
    ['Sauvegarde du carnet', 'Atelier · 15:00–16:00'],
  );
  assert.deepEqual(
    todayRows(renderToday(view, null, 'potager')).map((row) => row.title),
    ['Atelier · 15:00–16:00', 'Relecture des fiches'],
  );
  assert.deepEqual(
    todayRows(renderToday(view, null, 'cave')).map((row) => row.title),
    ['Atelier · 15:00–16:00'],
  );
  // « Tous » names the project of each run, a project's own home does not.
  assert.deepEqual(
    todayRows(renderToday(view)).map((row) => [row.title, row.project]),
    [
      ['Sauvegarde du carnet', 'Fournil'],
      ['Atelier · 15:00–16:00', null],
      ['Relecture des fiches', 'Potager'],
      ['Nettoyage des brouillons', null],
    ],
  );
  assert.deepEqual(
    todayRows(renderToday(view, null, 'fournil')).map((row) => row.project),
    [null, null],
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

  // Everything of today is over: the panel still lists it, dimmed, with how it ended.
  const over = renderToday(
    agenda({
      meetings: [event('Point', at(20, 8), at(20, 9))],
      items,
      occurrences: [occurrence('r', 'i1', at(20, 9), 'succeeded', { startedAt: at(20, 9), finishedAt: at(20, 9, 30) })],
    }),
  );
  assert.doesNotMatch(over, /Rien de prévu/);
  assert.deepEqual(
    todayRows(over).map((row) => [row.cls, row.title, row.pill]),
    [
      ['home-event meeting past', 'Point · 08:00–09:00', null],
      ['home-event run past', 'Sauvegarde du carnet', '✓ 30 min'],
    ],
  );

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
    ['Sauvegarde du carnet'],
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
    ['Sauvegarde du carnet'],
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
let panelEpics = [];
// The group of an epic: its header, then its sessions, as the table of the Sessions space draws it.
const EpicGroupStub = ({ group, columns, project, renderRow }) =>
  h(
    react.Fragment,
    null,
    h(
      'tr',
      { 'data-epic': group.epic.id, 'data-columns': columns, 'data-project': project?.name ?? '' },
      h('td', null, group.epic.title),
    ),
    group.sessions.map(renderRow),
  );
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
  '../sessions/SessionTable.tsx': { EpicGroup: EpicGroupStub },
  '../sessions/SessionTableRow.tsx': { SessionTableRow: SessionRow },
  '../sessions/sessions.css': {},
  '../store.tsx': { useStore: () => ({ projects: panelProjects, epics: panelEpics }) },
  './HomePanel.tsx': { HomePanel },
  './model.ts': homeModel,
});

test('the Sessions panel lists the active sessions by activity, under the choice Actives, En sommeil, Toutes', () => {
  panelProjects = projects;
  const html = renderToStaticMarkup(h(SessionsPanel, { projectId: null, sessions }));
  assert.match(
    html,
    /<h2 id="[^"]+">Sessions<span class="count">4<\/span><\/h2><span class="home-panel-sub">par activité<\/span>/,
  );
  assert.match(html, /role="radio" aria-checked="true" class="choice checked">Actives 4<\/button>/);
  assert.match(html, /aria-checked="false" class="choice">En sommeil 1<\/button>/);
  assert.match(html, /aria-checked="false" class="choice">Toutes 5<\/button>/);
  const ids = [...html.matchAll(/data-session="([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, ['semis', 'pain', 'autorisation', 'repos'], 'most recent first, the dormant one left out');
  // « Tous » shows the project of each row; its name comes from the store.
  assert.match(html, /<th scope="col">Projet<\/th>/);
  assert.match(html, /data-session="semis" data-project-column="true" data-project="Potager"/);
  assert.doesNotMatch(html, /form-error|empty-hint|home-more/);
});

test('the Sessions panel draws the sessions of an epic as one group, where its most recent session stands', () => {
  panelProjects = projects;
  const step = (id, patch) => session(id, { epic: { id: 'e1', title: 'Tournées' }, ...patch });
  const list = [
    session('seule', { updatedAt: now - minutes(1) }),
    step('etape-1', { updatedAt: now - minutes(3), status: 'running' }),
    session('autre', { updatedAt: now - minutes(5) }),
    step('etape-2', { updatedAt: now - minutes(9) }),
  ];
  panelEpics = [{ id: 'e1', projectId: 'fournil', title: 'Tournées de livraison' }];
  try {
    const html = renderToStaticMarkup(h(SessionsPanel, { projectId: null, sessions: list }));
    // One header, at the place of the first step in the order of activity; the steps follow it, together.
    const lines = [...html.matchAll(/data-(?:session|epic)="([a-z0-9-]+)"/g)].map((match) => match[1]);
    assert.deepEqual(lines, ['seule', 'e1', 'etape-1', 'etape-2', 'autre']);
    assert.match(
      html,
      /<tr data-epic="e1" data-columns="4" data-project="Fournil"><td>Tournées de livraison<\/td><\/tr>/,
    );
    // The sessions of the group do not repeat their project; the others of the list do.
    assert.match(html, /data-session="etape-1" data-project-column="true" data-project=""/);
    assert.match(html, /data-session="autre" data-project-column="true" data-project="Fournil"/);
    // Under a project the header has one column fewer and no project.
    const own = renderToStaticMarkup(h(SessionsPanel, { projectId: 'fournil', sessions: list }));
    assert.match(own, /<tr data-epic="e1" data-columns="3" data-project="">/);
    // The count of the choice is the count of the sessions, not of the lines.
    assert.match(html, /Actives 4<\/button>/);
  } finally {
    panelEpics = [];
  }
});

test('[SPEC-PL-7] « Toutes » counts the sessions it lists, without the closed sessions of the sub-tasks', () => {
  panelProjects = projects;
  const closed = session('fermee', { status: 'exited', subtaskId: 'st1', updatedAt: now - 3 * 3_600_000 });
  const html = renderToStaticMarkup(h(SessionsPanel, { projectId: null, sessions: [...sessions, closed] }));
  assert.match(html, /Actives 4<\/button>/);
  assert.match(html, /En sommeil 1<\/button>/);
  assert.match(html, /Toutes 5<\/button>/);
});

test('in a project the Sessions panel drops the project column, and an empty list says so', () => {
  const own = renderToStaticMarkup(
    h(SessionsPanel, { projectId: 'fournil', sessions: sessions.filter((s) => s.projectId === 'fournil') }),
  );
  assert.doesNotMatch(own, /<th scope="col">Projet<\/th>|st-col-project/);
  assert.match(own, /data-session="pain" data-project-column="false"/);
  assert.match(own, /Actives 2<\/button>/);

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
  '../integrations/integration-model.ts': { integrationsToSettle: () => [] },
  '../integrations/context.ts': { useIntegrations: () => ({ pending: [] }) },
  '../pipeline/usePipeline.ts': {
    usePipeline: (projectId) => {
      pipelineScopes.push(projectId);
      return boardPipeline;
    },
  },
  '../backlog/decision-signal.ts': decisionSignal,
  '../store.tsx': {
    useStore: () => ({
      sessions: panelSessions,
      epics: [],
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
    PipelinePanel: ({ projectId, state, answers, decisionsError, projectOf }) =>
      h('i', {
        'data-part': 'pipeline',
        'data-project': String(projectId),
        'data-same': String(state === boardPipeline),
        'data-decisions': answers.now.map((item) => item.question.id).join(','),
        'data-decisions-error': String(decisionsError),
        'data-project-name': String(projectOf('fournil')?.name) + '/' + String(projectOf('absent')?.name),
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
    TopicsPanel: ({ projectId, state, toClassify, now: at, projectOf }) =>
      h('i', {
        'data-part': 'topics',
        'data-project': String(projectId),
        'data-same': String(state === boardTopics),
        'data-classify': String(toClassify),
        'data-now': String(at),
        'data-name': String(projectOf('fournil')?.name) + '/' + String(projectOf('absent')?.name),
      }),
  },
  './home.css': {},
});

test('the home puts the strip over the six panels of the mockup, each in its own error boundary', () => {
  panelSessions = sessions;
  const html = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
  assert.ok(html.indexOf('home-kpis') < html.indexOf('home-grid'), 'the strip comes first');
  const zones = (chunk) => [...chunk.matchAll(/data-zone="([^"]+)"/g)].map((match) => match[1]);
  const [grid, split] = html.split('<div class="home-split">');
  // The grid fills its columns top to bottom: the three of the first row, then the three of the second.
  assert.deepEqual(zones(grid), ['À traiter', 'Sessions', 'Aujourd’hui', 'Pipeline', 'Topics actifs']);
  assert.deepEqual(zones(split), ['Git et pipelines', 'Todo perso']);
  assert.doesNotMatch(html, /home-col|data-zone="À trancher"/);
  // « Todo perso » is the list of the top bar, with what remains to do in its header.
  assert.match(html, /<h2 id="[^"]+">Todo perso<span class="count">3<\/span><\/h2>/);
  assert.match(html, /data-part="todo-list"/);
  assert.match(tile(html, 'running'), /<b>2<\/b><\/a><span class="l">en cours<\/span>/);
  assert.match(
    tile(html, 'attention'),
    /<b>1<\/b><\/button><span class="l">à traiter<button[^>]*>· 1 question<\/button>/,
  );
  assert.match(tile(html, 'inactive'), /<b>1<\/b><\/a><span class="l">inactive<\/span>/);
  assert.deepEqual(attentionCalls.at(-1), { projectId: null, filter: 'all', variant: 'home' });
});

test('the home of a project gives its panels and its numbers that project only', () => {
  panelSessions = sessions;
  const html = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
  assert.match(html, /data-part="attention" data-project="potager"/);
  assert.match(html, /data-part="sessions" data-project="potager" data-count="2"/);
  assert.match(html, /data-part="git" data-project="potager" data-sessions="semis,repos"/);
  assert.match(tile(html, 'running'), /<b>1<\/b><\/a><span class="l">en cours<\/span>/);
  assert.match(tile(html, 'attention'), /<b>0<\/b><\/button><span class="l">à traiter<\/span>/);
  assert.match(tile(html, 'inactive'), /<b>1<\/b><\/a><span class="l">inactive<\/span>/);
  assert.doesNotMatch(html, /home-kpi-sub/);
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
    assert.match(
      tile(all, 'integrate'),
      /href="#\/git"[^>]*>.*<b>2<\/b><\/a><span class="l">copies à intégrer<\/span>/,
    );
    assert.match(tile(all, 'failing'), /href="#\/git"[^>]*>.*<b>3<\/b><\/a><span class="l">pipelines en échec<\/span>/);
    // The panel is given the same copies and pipelines, and the very list of watches the home read once.
    assert.match(all, /data-copies="c1,c2" data-copies-error="null" data-failing="12,40,42" data-same-watches="true"/);
    assert.equal(copiesScopes.at(-1), null);

    const potager = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.match(
      tile(potager, 'integrate'),
      /href="#\/p\/potager\/git"[^>]*>.*<b>1<\/b><\/a><span class="l">copie à intégrer<\/span>/,
    );
    assert.match(
      tile(potager, 'failing'),
      /href="#\/p\/potager\/git"[^>]*>.*<b>2<\/b><\/a><span class="l">pipelines en échec<\/span>/,
    );
    assert.match(potager, /data-copies="c2" data-copies-error="null" data-failing="40,42"/);
    assert.equal(copiesScopes.at(-1), 'potager');

    // Nothing to count: the tiles stay, dimmed at zero, and the panel is left to say so.
    boardCopies = [];
    boardWatchList = { list: { watches: [] }, error: null };
    const none = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(none, /<li class="home-kpi integrate zero">/);
    assert.match(none, /<li class="home-kpi failing zero">/);

    // The inventory could not be read: the panel is told, the strip does not invent a number.
    boardCopiesError = 'Délai dépassé';
    const broken = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(broken, /data-copies-error="Délai dépassé"/);
    assert.match(broken, /<li class="home-kpi integrate zero">/);
  } finally {
    boardCopies = [];
    boardCopiesError = null;
    boardWatchList = { list: null, error: null };
  }
});

test('the home gives the decisions to take to the Pipeline panel, for the scope of the screen, and counts them in the strip', () => {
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
      /data-part="pipeline"[^>]*data-decisions="q1,q2"/,
      'a session question and an answered one are not to decide',
    );
    assert.match(all, /data-project-name="Fournil\/undefined"/);
    assert.match(tile(all, 'decide'), /<b>2<\/b><\/a><span class="l">attendent ta réponse<\/span>/);
    assert.match(all, /<li class="home-kpi decide active">/);
    const project = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.match(project, /data-decisions="q2"/);
    assert.match(tile(project, 'decide'), /href="#\/p\/potager\/tasks"[^>]*>.*<b>1<\/b>/);
    boardQuestions = [];
    const none = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(none, /data-decisions=""/);
    assert.match(none, /<li class="home-kpi decide zero">/);
    boardQuestionsError = 'Lecture des questions impossible';
    assert.match(
      renderToStaticMarkup(h(HomeBoard, { projectId: null })),
      /data-decisions-error="Lecture des questions impossible"/,
    );
  } finally {
    boardQuestions = [];
    boardQuestionsError = null;
  }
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
    assert.match(tile(every, 'enriched'), /<b>3<\/b><\/a><span class="l">topics enrichis<\/span>/);
    assert.match(every, /data-part="topics" data-project="null" data-same="true" data-classify="5"/);
    assert.match(every, new RegExp(`data-now="${now}" data-name="Fournil/undefined"`));
    const own = renderToStaticMarkup(h(HomeBoard, { projectId: 'fournil' }));
    assert.match(tile(own, 'enriched'), /<b>2<\/b><\/a><span class="l">topics enrichis<\/span>/);
    assert.match(own, /data-part="topics" data-project="fournil" data-same="true" data-classify="4"/);
    boardTopics = { topics: [], items: [], missing: false, error: null, loaded: true };
    boardProposals = { proposals: [], topics: [], error: null };
    const quiet = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.match(quiet, /<li class="home-kpi enriched zero">/);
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
      tile(all, 'remaining'),
      /href="#\/agenda"[^>]*>.*<b>3<\/b><\/a><span class="l">exécutions restantes<\/span>/,
    );
    plannerScopes.length = 0;
    const project = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.deepEqual(plannerScopes, ['potager']);
    assert.match(project, /data-part="today" data-project="potager" data-same="true"/);
    assert.match(
      tile(project, 'remaining'),
      /href="#\/p\/potager\/agenda"[^>]*>.*<b>3<\/b><\/a><span class="l">exécutions restantes<\/span>/,
    );
    // Before the first reading, on a machine without a planner and after a failure, the tile says zero.
    for (const reading of [
      { remaining: null, planningUnavailable: false, failure: null },
      { remaining: null, planningUnavailable: true, failure: null },
      { remaining: null, planningUnavailable: false, failure: 'Délai dépassé' },
      { remaining: 0, planningUnavailable: false, failure: null },
    ]) {
      boardPlanner = reading;
      assert.match(
        renderToStaticMarkup(h(HomeBoard, { projectId: null })),
        /<li class="home-kpi remaining zero">/,
        JSON.stringify(reading),
      );
    }
  } finally {
    boardPlanner = { remaining: null, planningUnavailable: false, failure: null };
  }
});

test('the home reads the Pipeline once for the scope, gives it to the strip and to its panel', () => {
  panelSessions = sessions;
  const queue = (count) => Array.from({ length: count }, (_, index) => ({ key: `k${index}` }));
  boardPipeline = {
    view: { columns: { queue: queue(2), answer: [] }, decisions: [] },
    error: null,
    missing: false,
    retry() {},
  };
  try {
    pipelineScopes.length = 0;
    const html = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.deepEqual(pipelineScopes, ['potager']);
    assert.match(
      tile(html, 'queued'),
      /href="#\/p\/potager\/tasks"[^>]*>.*<b>2<\/b><\/a><span class="l">en file · départ auto<\/span>/,
    );
    assert.match(html, /data-part="pipeline" data-project="potager" data-same="true"/);
  } finally {
    boardPipeline = { view: null, error: null, missing: false, retry() {} };
  }
  assert.match(renderToStaticMarkup(h(HomeBoard, { projectId: null })), /<li class="home-kpi queued zero">/);
});
