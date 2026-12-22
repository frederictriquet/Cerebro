import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as calendar from '../web/src/calendar.ts';
import * as format from '../web/src/format.ts';
import * as gitCopies from '../web/src/git/copies.ts';
import * as decisionSignal from '../web/src/backlog/decision-signal.ts';
import * as homeModel from '../web/src/home/model.ts';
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

const { TodayView } = await (
  await compile('home/TodayPanel')
)({
  react,
  'react/jsx-runtime': jsx,
  '../agenda/useCalendar.ts': { useCalendarReading: () => ({ status: null, failure: null }) },
  '../calendar.ts': calendar,
  '../polling.tsx': { useNow: () => now },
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
    useStore: () => ({ sessions: panelSessions, questions: boardQuestions, questionsError: boardQuestionsError }),
  },
  '../todos-state.tsx': { useTodos: () => ({ remaining: 3 }) },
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
  assert.deepEqual(columns, [
    ['À traiter', 'Sessions'],
    ['Pipeline', 'Aujourd’hui'],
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

test('the home reads the runs of today for its scope and gives the strip their number, nothing while it has none to give', () => {
  panelSessions = sessions;
  try {
    boardPlanner = { remaining: 3, planningUnavailable: false, failure: null };
    plannerScopes.length = 0;
    const all = renderToStaticMarkup(h(HomeBoard, { projectId: null }));
    assert.deepEqual(plannerScopes, [null]);
    assert.match(
      all,
      /<li class="home-kpi remaining"><a href="#\/agenda"[^>]*><b>3<\/b><span>exécutions restantes<\/span>/,
    );
    plannerScopes.length = 0;
    const project = renderToStaticMarkup(h(HomeBoard, { projectId: 'potager' }));
    assert.deepEqual(plannerScopes, ['potager']);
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
