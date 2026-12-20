import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as calendar from '../web/src/calendar.ts';
import * as format from '../web/src/format.ts';
import * as homeModel from '../web/src/home/model.ts';
import * as routeModule from '../web/src/route.ts';
import * as sessionsModel from '../web/src/sessions/model.ts';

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
)({ 'react/jsx-runtime': jsx, '../format.ts': format, '../route.ts': route, './home.css': {} });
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
  // Each of these comes with the lot that creates its data ([SPEC-UI-4]).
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

const { TodayView } = await (
  await compile('home/TodayPanel')
)({
  react,
  'react/jsx-runtime': jsx,
  '../api.ts': { getCalendar: async () => ({}) },
  '../calendar.ts': calendar,
  '../format.ts': format,
  '../polling.tsx': { useNow: () => now, usePolling: () => async () => {} },
  './HomePanel.tsx': { HomePanel },
  './model.ts': homeModel,
});

const event = (title, start, end) => ({ title, start, end });
const readable = (events, patch = {}) => ({ enabled: true, events, fetchedAt: now, error: null, ...patch });
const renderToday = (status, failure = null) => renderToStaticMarkup(h(TodayView, { status, failure, now }));

test('the « Aujourd’hui » panel lists the meetings of the day, then those of the following days', () => {
  const html = renderToday(
    readable([
      event('Point en cours', at(20, 9, 30), at(20, 10, 30)),
      event('Revue proche', at(20, 10, 12), at(20, 10, 40)),
      event('Atelier de l’après-midi', at(20, 15), at(20, 16)),
      event('Rendez-vous de demain', at(21, 9), at(21, 9, 30)),
    ]),
  );
  assert.match(html, /<h2 id="[^"]+">Aujourd’hui<\/h2>/);
  const titles = [...html.matchAll(/class="home-event-title"[^>]*>([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(titles, ['Point en cours', 'Revue proche', 'Atelier de l’après-midi', 'Rendez-vous de demain']);
  assert.match(html, /<time class="home-event-hours" dateTime="[^"]+">09:30–10:30<\/time>/);
  assert.match(html, /<li class="home-event current">.*?<span class="pill status running">en cours<\/span>/);
  assert.match(html, /<li class="home-event soon">.*?<span class="pill status waiting">dans 12 min<\/span>/);
  assert.match(html, /<li class="home-event">(?:(?!<\/li>).)*Atelier de l’après-midi(?:(?!<\/li>).)*<\/li>/);
  // The following day comes under its own heading, after today's list.
  assert.match(html, /<section class="home-day" aria-label="Demain"><h3>Demain<\/h3>/);
  assert.ok(html.indexOf('Atelier de l’après-midi') < html.indexOf('Demain'));
  assert.doesNotMatch(html, /form-error|Chargement|Aucun/);
});

test('the « Aujourd’hui » panel says so when nothing is left today, loads, or has no calendar', () => {
  const tomorrow = renderToday(readable([event('Rendez-vous de demain', at(21, 9), at(21, 9, 30))]));
  assert.match(tomorrow, /Aucun rendez-vous aujourd’hui\./);
  assert.match(tomorrow, /<h3>Demain<\/h3>/);

  const free = renderToday(readable([]));
  assert.match(free, /Aucun rendez-vous aujourd’hui\./);
  assert.doesNotMatch(free, /home-day/);

  assert.match(renderToday(null), /<p class="empty-hint" role="status">Chargement…<\/p>/);
  const off = renderToday({ enabled: false, events: [], fetchedAt: null, error: null });
  assert.match(off, /Aucun agenda n’est configuré sur cette machine/);
  assert.doesNotMatch(off, /Aucun rendez-vous|home-events/);
});

test('a failed reading of the calendar is written in the panel, with the last good reading when there is one', () => {
  const known = readable([event('Atelier', at(20, 15), at(20, 16))]);
  const kept = renderToday(known, 'Délai dépassé');
  assert.match(
    kept,
    /role="alert">Lecture de l’agenda impossible : Délai dépassé<span class="home-error-note">Les rendez-vous affichés sont ceux de la dernière lecture réussie\.<\/span><\/p>/,
  );
  assert.match(kept, /Atelier/);

  // Without a previous reading there is nothing to say about what is shown.
  const first = renderToday(null, 'Connexion refusée');
  assert.match(first, /role="alert">Lecture de l’agenda impossible : Connexion refusée<\/p>/);
  assert.doesNotMatch(first, /Chargement|home-events|Aucun rendez-vous|home-error-note/);

  // The machine reports its own failure to read the feed: the events it kept are shown with it.
  const server = renderToday(readable([event('Atelier', at(20, 15), at(20, 16))], { error: 'Flux illisible' }));
  assert.match(server, /Lecture de l’agenda impossible : Flux illisible/);
  assert.match(server, /Atelier/);
});

let watchState = { list: { watches: [] }, error: null };
let behindByProject = {};
const { GitPipelinesPanel } = await (
  await compile('home/GitPipelinesPanel')
)({
  'react/jsx-runtime': jsx,
  '../format.ts': format,
  '../PipelineWatches.tsx': {
    usePipelineWatchList: () => watchState,
    PROVIDER_LABEL: { gitlab: 'GitLab', github: 'GitHub' },
    targetRef: (watch) => `pipeline #${watch.number}`,
  },
  '../route.ts': route,
  '../store.tsx': { useStore: () => ({ projects, projectBehind: behindByProject }) },
  './HomePanel.tsx': { HomePanel },
  './model.ts': homeModel,
});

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
  const all = renderToStaticMarkup(h(GitPipelinesPanel, { projectId: null, sessions }));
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

  const own = renderToStaticMarkup(
    h(GitPipelinesPanel, { projectId: 'potager', sessions: sessions.filter((s) => s.projectId === 'potager') }),
  );
  assert.doesNotMatch(own, /à tirer|href="#\/s\/pain"/);
  assert.match(own, /href="#\/s\/semis"/);
  assert.match(own, /<span class="count">1<\/span>/);
});

test('the Git panel says what it has, names a pipeline that cannot be read, and shows a failed reading', () => {
  behindByProject = {};
  watchState = { list: { watches: [] }, error: null };
  const empty = renderToStaticMarkup(h(GitPipelinesPanel, { projectId: null, sessions }));
  assert.match(empty, /<p class="empty-hint">Rien à tirer, aucun pipeline surveillé\.<\/p>/);
  assert.doesNotMatch(empty, /class="count"/);

  watchState = {
    list: {
      watches: [watch('w1', 'pain', { failures: 3, lastError: 'Jeton refusé', state: null, label: 'Déploiement' })],
    },
    error: null,
  };
  const failing = renderToStaticMarkup(h(GitPipelinesPanel, { projectId: null, sessions }));
  // A labelled pipeline puts its label first and its origin and reference under it.
  assert.match(
    failing,
    /<span class="home-mini-text">Déploiement<\/span><span class="meta">GitLab atelier\/fournil · pipeline #12<\/span>/,
  );
  assert.match(failing, /<span class="pill status waiting" title="Jeton refusé">3 lectures en échec<\/span>/);

  watchState = { list: null, error: 'Lecture des pipelines impossible : 500' };
  const broken = renderToStaticMarkup(h(GitPipelinesPanel, { projectId: null, sessions }));
  assert.match(broken, /<p class="form-error" role="alert">Lecture des pipelines impossible : 500<\/p>/);
  assert.doesNotMatch(broken, /empty-hint/);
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
  '../frame/TodoPanel.tsx': { TodoPanel: part('todo-list') },
  '../polling.tsx': { useNow: () => now },
  '../store.tsx': { useStore: () => ({ sessions: panelSessions }) },
  '../todos-state.tsx': { useTodos: () => ({ remaining: 3 }) },
  './GitPipelinesPanel.tsx': {
    GitPipelinesPanel: ({ projectId, sessions: scoped }) =>
      h('i', {
        'data-part': 'git',
        'data-project': String(projectId),
        'data-sessions': scoped.map((item) => item.id).join(','),
      }),
  },
  './HomeIndicators.tsx': { HomeIndicators },
  './HomePanel.tsx': { HomePanel },
  './model.ts': homeModel,
  './SessionsPanel.tsx': {
    SessionsPanel: ({ projectId, sessions: scoped }) =>
      h('i', { 'data-part': 'sessions', 'data-project': String(projectId), 'data-count': scoped.length }),
  },
  './TodayPanel.tsx': { TodayPanel: part('today') },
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
  assert.deepEqual(columns, [['À traiter', 'Sessions'], ['Aujourd’hui'], ['Git et pipelines', 'Todo perso']]);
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
