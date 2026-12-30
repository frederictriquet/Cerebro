import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as decisionSignal from '../web/src/backlog/decision-signal.ts';
import * as format from '../web/src/format.ts';
import * as gitCopies from '../web/src/git/copies.ts';
import * as scope from '../web/src/frame/scope.ts';
import * as quotaCeiling from '../web/src/frame/quota-ceiling.ts';
import * as rowOverflow from '../web/src/frame/row-overflow.ts';
import * as usageSummaryModule from '../web/src/frame/usage-summary.ts';
import * as picker from '../web/src/picker.ts';
import * as routeModule from '../web/src/route.ts';
import * as inventoryCache from '../web/src/worktrees/inventory-cache.ts';
import { view as copyView } from './fixtures/worktree-view.mjs';
import { HelpStub } from './fixtures/component-harness.mjs';
import { foldHelp, helpsOf } from './fixtures/help-markup.mjs';
const helpModule = { Help: HelpStub };

// [SPEC-UI-1] [SPEC-UI-15] Frame of the desktop interface. Components are rendered in memory with the Vite transformer:
// no DOM, no server.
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
      (exportName, get) => Object.defineProperty(exports, exportName, { get }),
    );
    return exports;
  };
}

const h = react.createElement;
const part = (name) => () => h('i', { 'data-part': name });
// Nodes of a tree returned by a component run as a function.
function findAllIn(node, predicate, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) findAllIn(child, predicate, found);
    return found;
  }
  if (node === null || typeof node !== 'object' || !('props' in node)) return found;
  if (predicate(node)) found.push(node);
  findAllIn(node.props.children, predicate, found);
  return found;
}
const sessions = [
  { id: 's1', projectId: 'A', status: 'waiting', attention: true, pendingFindings: 0 },
  { id: 's2', projectId: 'B', status: 'idle', attention: true, pendingFindings: 0 },
  { id: 's3', projectId: 'B', status: 'exited', attention: false, pendingFindings: 2 },
  { id: 's4', projectId: 'B', status: 'running', attention: false, pendingFindings: 0 },
];
const projects = [
  { id: 'A', name: 'Alpha', path: '/work/alpha', color: '#3b82f6', paused: false },
  { id: 'B', name: 'Beta', path: '/work/gamma', color: null, paused: true },
];

test('[SPEC-UI-11] les onglets de projet sont les projets actifs, plus le projet en pause dont la portée est ouverte', () => {
  const list = [
    { id: 'a', paused: false },
    { id: 'b', paused: true },
    { id: 'c', paused: false },
    { id: 'd', paused: true },
  ];
  const ids = (active) => scope.visibleProjects(list, active).map((project) => project.id);
  assert.deepEqual(ids(null), ['a', 'c']);
  assert.deepEqual(ids('a'), ['a', 'c']);
  assert.deepEqual(ids('d'), ['a', 'c', 'd'], 'le projet en pause qu’on regarde garde son onglet, à sa place');
  assert.deepEqual(ids('b'), ['a', 'b', 'c']);
  assert.deepEqual(ids('inconnu'), ['a', 'c']);
  assert.deepEqual(scope.visibleProjects([], null), []);
});

test('la portée et l’élément du rail se déduisent de la route', () => {
  assert.equal(scope.routeProjectId({ kind: 'home' }, sessions), null);
  assert.equal(scope.routeProjectId({ kind: 'home', space: 'git' }, sessions), null);
  assert.equal(scope.routeProjectId({ kind: 'project', projectId: 'A' }, sessions), 'A');
  assert.equal(scope.routeProjectId({ kind: 'session', sessionId: 's2' }, sessions), 'B');
  assert.equal(scope.routeProjectId({ kind: 'session', sessionId: 'unknown' }, sessions), null);
  assert.equal(scope.routeProjectId({ kind: 'council', councilId: 'c' }, sessions), null);

  assert.equal(scope.routeRailItem({ kind: 'home' }), 'home');
  assert.equal(scope.routeRailItem({ kind: 'project', projectId: 'A' }), 'home');
  assert.equal(scope.routeRailItem({ kind: 'home', space: 'stats' }), 'stats');
  assert.equal(scope.routeRailItem({ kind: 'project', projectId: 'A', space: 'git' }), 'git');
  assert.equal(scope.routeRailItem({ kind: 'session', sessionId: 's1' }), 'sessions');
  assert.equal(scope.routeRailItem({ kind: 'council', councilId: 'c' }), 'council');
});

test('chaque espace de la route est affiché, un council ouvre Council, l’accueil et une session n’en ont pas', () => {
  assert.equal(scope.routeSpace({ kind: 'home', space: 'tasks' }), 'tasks');
  assert.equal(scope.routeSpace({ kind: 'home', space: 'agenda' }), 'agenda');
  assert.equal(scope.routeSpace({ kind: 'project', projectId: 'A', space: 'topics' }), 'topics');
  assert.equal(scope.routeSpace({ kind: 'project', projectId: 'A', space: 'settings' }), 'settings');
  assert.equal(scope.routeSpace({ kind: 'home' }), undefined);
  assert.equal(scope.routeSpace({ kind: 'project', projectId: 'A' }), undefined);
  assert.equal(scope.routeSpace({ kind: 'session', sessionId: 's1' }), undefined);
  assert.equal(scope.routeSpace({ kind: 'council', councilId: 'c' }), 'council');
});

test('un onglet de portée garde l’espace ; depuis une session il ouvre l’accueil du projet', () => {
  assert.equal(scope.scopeTabHash({ kind: 'home', space: 'git' }, 'A'), '#/p/A/git');
  assert.equal(scope.scopeTabHash({ kind: 'project', projectId: 'A', space: 'git' }, null), '#/git');
  assert.equal(scope.scopeTabHash({ kind: 'project', projectId: 'A' }, 'B'), '#/p/B');
  assert.equal(scope.scopeTabHash({ kind: 'session', sessionId: 's1' }, 'B'), '#/p/B');
  assert.equal(scope.scopeTabHash({ kind: 'session', sessionId: 's1' }, null), '#/');
  // A council run opens inside the Council space: the tab of another scope keeps that space.
  assert.equal(scope.scopeTabHash({ kind: 'council', councilId: 'c' }, 'A'), '#/p/A/council');
  assert.equal(scope.scopeTabHash({ kind: 'council', councilId: 'c' }, null), '#/council');
  assert.equal(scope.railHash('A', 'home'), '#/p/A');
  assert.equal(scope.railHash('A', 'tasks'), '#/p/A/tasks');
  assert.equal(scope.railHash(null, 'home'), '#/');
  assert.equal(scope.railHash(null, 'settings'), '#/settings');
});

test('le badge des sessions compte celles qui attendent, dans la portée', () => {
  const every = scope.scopeAttention(sessions, null);
  assert.deepEqual([every.total, every.waiting], [3, 1]);
  const beta = scope.scopeAttention(sessions, 'B');
  assert.deepEqual([beta.total, beta.waiting], [2, 0]);
  assert.equal(scope.scopeAttention(sessions, 'unknown').total, 0);
});

let railCopies = [];
const railScopes = [];
let railNews = { count: 0, error: null };
const newsScopes = [];
const { Rail } = await (
  await compile('frame/Rail')
)({
  react,
  'react/jsx-runtime': jsx,
  '../format.ts': format,
  '../route.ts': { href: (path) => path },
  '../backlog/decision-signal.ts': decisionSignal,
  '../pipeline/usePipeline.ts': { usePipeline: () => ({ view: null }) },
  '../Help.tsx': helpModule,
  '../store.tsx': { useStore: () => ({ sessions, questions: [] }) },
  '../worktrees/CopiesToIntegrate.tsx': {
    useCopiesToIntegrate: (projectId) => {
      railScopes.push(projectId);
      return { copies: railCopies, error: null };
    },
  },
  '../topics/useTopicNews.ts': {
    useTopicNews: (projectId) => {
      newsScopes.push(projectId);
      return railNews;
    },
  },
  './scope.ts': scope,
});

test('le rail liste les espaces, Réglages en bas, et chaque lien garde la portée', () => {
  const rail = renderToStaticMarkup(
    h(Rail, { route: { kind: 'project', projectId: 'B', space: 'git' }, projectId: 'B', onNavigate() {} }),
  );
  const labels = [...rail.matchAll(/<span>([^<]+)<\/span>/g)].map((match) => match[1]);
  assert.deepEqual(labels, [
    'Accueil',
    'Sessions',
    'Tâches',
    'Agenda',
    'Topics',
    'Git',
    'Council',
    'Stats',
    'Réglages',
  ]);
  assert.ok(rail.indexOf('rail-spacer') < rail.indexOf('Réglages'));
  assert.match(rail, /<a class="rail-item" href="#\/p\/B" title="Accueil"/);
  assert.match(rail, /<a class="rail-item on" href="#\/p\/B\/git" aria-current="page"/);
  assert.match(rail, /href="#\/p\/B\/settings"/);
  assert.equal([...rail.matchAll(/aria-current="page"/g)].length, 1);
  // The two sessions of this project that stop for the user, none of them a question.
  assert.match(rail, /<span class="rail-badge idle" role="status" aria-label="2 sessions à traiter">2<\/span>/);

  const everyProject = renderToStaticMarkup(h(Rail, { route: { kind: 'home' }, projectId: null, onNavigate() {} }));
  assert.match(everyProject, /<a class="rail-item on" href="#\/" aria-current="page"/);
  assert.match(everyProject, /href="#\/tasks"/);
  assert.match(
    everyProject,
    /<span class="rail-badge waiting" role="status" aria-label="3 sessions à traiter">3<\/span>/,
  );
});

test('[SPEC-TP-7] le badge de Topics compte les topics suivis enrichis de la portée et reste caché sans nouveauté', () => {
  const render = (props = {}) =>
    renderToStaticMarkup(h(Rail, { route: { kind: 'home' }, projectId: null, onNavigate() {}, ...props }));
  const item = (markup, label) =>
    markup.match(
      new RegExp(`<a class="rail-item[^"]*" href="[^"]*"[^>]*title="${label}( \\([^"]*\\))?".*?</a>`, 's'),
    )[0];
  railNews = { count: 0, error: null };
  assert.doesNotMatch(item(render(), 'Topics'), /rail-badge/);
  assert.doesNotMatch(render(), /enrichi/);

  railNews = { count: 2, error: null };
  const every = render();
  assert.match(
    item(every, 'Topics'),
    /<span class="rail-badge idle" role="status" aria-label="2 topics suivis enrichis">2<\/span>/,
  );
  assert.equal(newsScopes.at(-1), null);
  assert.equal([...every.matchAll(/topics suivis enrichis/g)].length, 1, 'on the Topics item only');
  assert.doesNotMatch(item(every, 'Git'), /enrichi/);
  assert.match(item(every, 'Sessions'), /aria-label="3 sessions à traiter">3</);

  railNews = { count: 1, error: null };
  assert.match(item(render({ projectId: 'B' }), 'Topics'), /aria-label="1 topic suivi enrichi">1</);
  assert.equal(newsScopes.at(-1), 'B', 'the scope of the rail is the scope of the count');

  // A list that cannot be read is told on the badge, not left as « nothing new ».
  railNews = { count: 0, error: 'Lecture des topics impossible' };
  assert.match(
    item(render(), 'Topics'),
    /<span class="rail-badge waiting" role="status" aria-label="Lecture des topics impossible" title="Lecture des topics impossible">!<\/span>/,
  );
  railNews = { count: 0, error: null };
});

test('[SPEC-UI-11] les infobulles du rail donnent le raccourci « G puis » d’Agenda, de Tâches et de Git', () => {
  const rail = renderToStaticMarkup(h(Rail, { route: { kind: 'home' }, projectId: null, onNavigate() {} }));
  assert.match(rail, /href="#\/tasks"[^>]*title="Tâches \(G puis T\)"/);
  assert.match(rail, /href="#\/agenda"[^>]*title="Agenda \(G puis A\)"/);
  assert.match(rail, /href="#\/git"[^>]*title="Git \(G puis G\)"/);
  assert.match(rail, /href="#\/sessions"[^>]*title="Sessions"/, 'un espace sans raccourci garde son nom seul');
});

test('le badge de Git compte les copies à intégrer de la portée et reste caché sans copie', () => {
  const render = (props = {}) =>
    renderToStaticMarkup(h(Rail, { route: { kind: 'home' }, projectId: null, onNavigate() {}, ...props }));
  const item = (markup, label) =>
    markup.match(
      new RegExp(`<a class="rail-item[^"]*" href="[^"]*"[^>]*title="${label}( \\([^"]*\\))?".*?</a>`, 's'),
    )[0];
  railCopies = [];
  assert.doesNotMatch(render(), /copie/);
  assert.doesNotMatch(item(render(), 'Git'), /rail-badge/);

  railCopies = [{ id: 'c1' }, { id: 'c2' }];
  const every = render();
  assert.match(
    item(every, 'Git'),
    /<span class="rail-badge idle" role="status" aria-label="2 copies à intégrer">2<\/span>/,
  );
  assert.equal(railScopes.at(-1), null);
  // It is on the Git item only, and the badge of Sessions is left as it was.
  assert.equal([...every.matchAll(/copies à intégrer/g)].length, 1);
  assert.doesNotMatch(item(every, 'Tâches'), /rail-badge/);
  assert.match(item(every, 'Sessions'), /aria-label="3 sessions à traiter">3</);

  // The scope of the rail is the scope of the count; one copy reads in the singular.
  railCopies = [{ id: 'c1' }];
  const project = render({ route: { kind: 'project', projectId: 'B', space: 'git' }, projectId: 'B' });
  assert.match(item(project, 'Git'), /href="#\/p\/B\/git"/);
  assert.match(
    item(project, 'Git'),
    /<span class="rail-badge idle" role="status" aria-label="1 copie à intégrer">1<\/span>/,
  );
  assert.equal(railScopes.at(-1), 'B');
  railCopies = [];
});

test('une session ou un council ouvert allume son espace dans le rail', () => {
  const inSession = renderToStaticMarkup(
    h(Rail, { route: { kind: 'session', sessionId: 's1' }, projectId: 'A', onNavigate() {} }),
  );
  assert.match(inSession, /<a class="rail-item on" href="#\/p\/A\/sessions" aria-current="page"/);
  const inCouncil = renderToStaticMarkup(
    h(Rail, { route: { kind: 'council', councilId: 'c' }, projectId: null, onNavigate() {} }),
  );
  assert.match(inCouncil, /<a class="rail-item on" href="#\/council" aria-current="page"/);
});

test('la recherche d’un projet exige chaque mot dans le nom ou le chemin et garde l’ordre', () => {
  const items = picker.projectPickerItems(projects);
  assert.deepEqual(
    items.map((item) => item.label),
    ['Alpha', 'Beta (en pause)'],
  );
  assert.equal(items[0].detail, '/work/alpha');
  assert.equal(items[1].color, null);
  const ids = (query) => picker.filterPickerItems(items, query).map((item) => item.id);
  assert.deepEqual(ids('work'), ['A', 'B']);
  assert.deepEqual(ids('alpha work'), ['A']);
  assert.deepEqual(ids('GAMMA'), ['B']);
  assert.deepEqual(ids('alpha gamma'), []);
  assert.deepEqual(ids('  '), ['A', 'B']);
  assert.notEqual(picker.filterPickerItems(items, ''), items);
});

const { SearchPicker } = await (
  await compile('SearchPicker')
)({ react, 'react/jsx-runtime': jsx, './picker.ts': picker });

test('le sélecteur à recherche affiche un champ et la liste, la première ligne choisie', () => {
  const html = renderToStaticMarkup(
    h(SearchPicker, { items: picker.projectPickerItems(projects), label: 'Projet', onPick() {} }),
  );
  assert.match(html, /<input type="search" class="search-picker-input" role="combobox" aria-label="Projet"/);
  assert.equal([...html.matchAll(/role="option"/g)].length, 2);
  assert.match(html, /aria-selected="true" class="search-picker-item current"[^>]*>.*Alpha/);
  assert.match(html, /aria-selected="false" class="search-picker-item"/);
  const empty = renderToStaticMarkup(h(SearchPicker, { items: [], label: 'Projet', emptyText: 'Rien.', onPick() {} }));
  assert.match(empty, /<p class="empty-hint">Rien\.<\/p>/);
  assert.doesNotMatch(empty, /role="option"/);
});

const { NewSessionWindow } = await (
  await compile('frame/NewSessionWindow')
)({
  react,
  'react/jsx-runtime': jsx,
  '../Dialog.tsx': {
    Modal: ({ title, head, help, children }) =>
      h(
        'section',
        { 'data-title': title, 'data-help': help },
        head === undefined ? null : h('header', null, head),
        children,
      ),
  },
  '../MachineSwitcher.tsx': { useMachineName: () => 'Atelier' },
  '../NewSessionForm.tsx': {
    NewSessionForm: ({ projectId, draftKey, initialPrompt, extraChoices }) =>
      h('form', { 'data-project': projectId, 'data-draft': draftKey, 'data-prompt': initialPrompt }, extraChoices),
  },
  '../picker.ts': picker,
  '../route.ts': { go() {} },
  '../SearchPicker.tsx': {
    SearchPicker: ({ items, label }) => h('div', { 'data-picker': label, 'data-count': items.length }),
  },
  '../Help.tsx': helpModule,
  '../store.tsx': { useStore: () => ({ projects, createSession: async () => ({ id: 'new' }) }) },
  '../WorkspaceModeControl.tsx': { WorkspaceModeControl: part('workspace') },
});

test('« + Session » ouvre le formulaire du projet de la portée, ou d’abord la recherche d’un projet', () => {
  const scoped = renderToStaticMarkup(h(NewSessionWindow, { projectId: 'A', onClose() {} }));
  assert.match(scoped, /data-title="Nouvelle session"/);
  // What the choices do opens from the title; with a project to save them in only.
  assert.match(
    scoped,
    /data-help="Agent, modèle, effort, mode et dossier sont enregistrés pour ce projet à chaque clic/,
  );
  // The bar of the window says the project (with its color when it has one), the machine and the key that closes it.
  assert.match(
    scoped,
    /<header><span class="window-head-project"><span class="window-head-swatch" style="background:#3b82f6" aria-hidden="true"><\/span>Alpha<\/span><span class="window-head-machine">Atelier<\/span><kbd class="window-head-key">Échap<\/kbd><\/header>/,
  );
  const uncolored = renderToStaticMarkup(h(NewSessionWindow, { projectId: 'B', onClose() {} }));
  assert.match(uncolored, /<span class="window-head-project">Beta<\/span>/, 'sans couleur, le nom seul');
  assert.match(scoped, /<form data-project="A" data-draft="project\.A">/);
  // The folder of the sessions is a labelled row of the form.
  assert.match(
    scoped,
    /<div class="tuning"><span class="field-label">Dossier<\/span><i data-part="workspace"><\/i><\/div>/,
  );
  assert.doesNotMatch(scoped, /data-picker/);

  const everyProject = renderToStaticMarkup(h(NewSessionWindow, { projectId: null, onClose() {} }));
  assert.match(everyProject, /data-title="Nouvelle session"/);
  assert.doesNotMatch(everyProject, /<header>/, 'sans projet, pas de barre : le titre seul');
  assert.doesNotMatch(everyProject, /data-help/, 'et rien à expliquer avant le choix du projet');
  assert.match(everyProject, /<div data-picker="Projet de la session" data-count="2">/);
  assert.doesNotMatch(everyProject, /<form/);

  const unknown = renderToStaticMarkup(h(NewSessionWindow, { projectId: 'gone', onClose() {} }));
  assert.match(unknown, /data-picker/);
});

test('[SPEC-UI-11] le texte de la palette remplit le formulaire à la place du brouillon, sans rien lancer', () => {
  const prefilled = renderToStaticMarkup(
    h(NewSessionWindow, { projectId: 'A', initialPrompt: 'Revoir la cuisson', onClose() {} }),
  );
  assert.match(prefilled, /<form data-project="A" data-prompt="Revoir la cuisson">/);
  assert.doesNotMatch(prefilled, /data-draft/, 'le brouillon du projet n’est ni lu ni écrasé');
  // With the scope « Tous », the project is chosen first and the text waits for the form.
  const everyProject = renderToStaticMarkup(
    h(NewSessionWindow, { projectId: null, initialPrompt: 'Revoir la cuisson', onClose() {} }),
  );
  assert.match(everyProject, /data-picker="Projet de la session"/);
  assert.doesNotMatch(everyProject, /<form/);
  const plain = renderToStaticMarkup(h(NewSessionWindow, { projectId: 'A', onClose() {} }));
  assert.match(plain, /<form data-project="A" data-draft="project\.A">/);
  assert.doesNotMatch(plain, /data-prompt/);
});

const { Popover } = await (
  await compile('frame/Popover')
)({
  react,
  'react/jsx-runtime': jsx,
  '../focus-return.ts': { FOCUSABLE: 'button', returnFocus() {} },
});

test('un panneau flottant fermé n’affiche que son bouton', () => {
  const html = renderToStaticMarkup(
    h(Popover, {
      label: 'Exemple',
      trigger: ({ open, panelId }) =>
        h('button', { 'aria-expanded': open, 'aria-controls': open ? panelId : undefined }, 'Ouvrir'),
      children: () => h('p', null, 'Contenu'),
    }),
  );
  assert.match(html, /<button aria-expanded="false">Ouvrir<\/button>/);
  assert.doesNotMatch(html, /Contenu/);
});

const routeFocus = [];
const homeModules = (state) => ({
  react,
  'react/jsx-runtime': jsx,
  './agenda/AgendaSpace.tsx': { AgendaSpace: part('agenda') },
  './backlog/GlobalBacklog.tsx': { GlobalBacklog: part('backlog') },
  './git/GitSpace.tsx': { GitSpace: part('git') },
  './stats/StatsSpace.tsx': {
    StatsSpace: ({ sessions, withWeekly }) =>
      h('i', { 'data-part': 'stats', 'data-sessions': sessions.length, 'data-weekly': String(withWeekly) }),
  },
  './council/CouncilSpace.tsx': {
    CouncilSpace: ({ councilId }) => h('i', { 'data-part': 'council', 'data-council': String(councilId) }),
  },
  './NewProjectForm.tsx': { NewProjectForm: ({ heading }) => h('form', { 'data-part': 'first-project' }, heading) },
  './polling.tsx': { useNow: () => 0 },
  './Help.tsx': helpModule,
  './store.tsx': { useStore: () => state },
  './ErrorBoundary.tsx': { ErrorBoundary: ({ zone, children }) => h('div', { 'data-zone': zone }, children) },
  // The indicators and panels of the home are tested with their own components ([SPEC-UI-4]).
  './home/HomeBoard.tsx': {
    HomeBoard: ({ projectId }) => h('i', { 'data-part': 'home-board', 'data-project': String(projectId) }),
  },
  './sessions/SessionsSpace.tsx': { SessionsSpace: part('sessions') },
  './settings/SettingsSpace.tsx': {
    SettingsSpace: ({ project }) => h('i', { 'data-part': 'settings', 'data-project': String(project) }),
  },
  './topics/TopicsSpace.tsx': { TopicsSpace: part('topics') },
  './topics/useTopicRouteFocus.ts': { useTopicRouteFocus: (...args) => routeFocus.push(args) },
});

test('l’accueil de « Tous » monte le tableau de bord, et chaque espace monte son écran', async () => {
  const state = { projects, hasData: true, sessions };
  const { HomeView } = await (await compile('HomeView'))(homeModules(state));
  const parts = (space) =>
    [...renderToStaticMarkup(h(HomeView, { space })).matchAll(/data-part="([a-z-]+)"/g)].map((match) => match[1]);

  const home = renderToStaticMarkup(h(HomeView, {}));
  // The board is the whole home: the counters of the former header are gone, and a hidden title names the screen.
  assert.match(home, /<h1 class="sr-only">Accueil<\/h1>/);
  assert.match(home, /data-part="home-board" data-project="null"/);
  assert.doesNotMatch(home, /<span>En cours<\/span>|<span>En attente<\/span>|class="stats"/);
  assert.doesNotMatch(home, /first-project/);

  assert.deepEqual(parts(undefined), ['home-board']);
  assert.deepEqual(parts('sessions'), ['sessions']);
  assert.deepEqual(parts('tasks'), ['backlog']);
  assert.deepEqual(parts('agenda'), ['agenda']);
  assert.deepEqual(parts('topics'), ['topics']);
  // [SPEC-TP-7] The topic named by the route is handed to the Topics space.
  routeFocus.length = 0;
  renderToStaticMarkup(h(HomeView, { space: 'topics', topicId: 't1' }));
  assert.deepEqual(routeFocus, [['topics', 't1']]);
  assert.deepEqual(parts('git'), ['git']);
  assert.deepEqual(parts('council'), ['council']);
  assert.deepEqual(parts('stats'), ['stats']);
  // The scope « Tous » shows every session and the weekly analysis; the council the route names is passed on.
  assert.match(
    renderToStaticMarkup(h(HomeView, { space: 'stats' })),
    new RegExp(`data-sessions="${sessions.length}" data-weekly="true"`),
  );
  assert.match(renderToStaticMarkup(h(HomeView, { space: 'council', councilId: 'c9' })), /data-council="c9"/);
  assert.match(renderToStaticMarkup(h(HomeView, { space: 'council' })), /data-council="undefined"/);
  // The scope « Tous » has no project: the column of the project asks to pick one.
  assert.deepEqual(parts('settings'), ['settings']);
  assert.match(renderToStaticMarkup(h(HomeView, { space: 'settings' })), /data-project="null"/);
  // A space screen has neither the board nor the title of the home.
  assert.doesNotMatch(renderToStaticMarkup(h(HomeView, { space: 'git' })), /home-board|Accueil/);
  // The rules of the home (`.home h2`, its padding...) reach the board only: a space wears the plain wrapper, as in a project.
  assert.match(home, /^<div class="pane padded home">/);
  for (const space of ['sessions', 'tasks', 'agenda', 'topics', 'git', 'council', 'stats', 'settings']) {
    assert.match(renderToStaticMarkup(h(HomeView, { space })), /^<div class="pane padded">/, space);
  }
});

test('[SPEC-UI-1] « Tous » et un projet portent la classe de l’accueil sur le plateau seulement', async () => {
  // Measured in Chrome: under `.home`, the sub-headings of the Agenda were 16 px in « Tous » and 11 px in a project.
  for (const file of ['HomeView.tsx', 'ProjectView.tsx']) {
    const source = await readFile(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
    assert.match(source, /className=\{`pane padded\$\{space === undefined \? ' home' : ''\}`\}/, file);
  }
});

test('sans projet, l’accueil propose le premier, mais pas avant le premier instantané', async () => {
  const render = async (state) => {
    const { HomeView } = await (await compile('HomeView'))(homeModules(state));
    return renderToStaticMarkup(h(HomeView, {}));
  };
  assert.match(
    await render({ projects: [], hasData: true, sessions: [] }),
    /data-part="first-project">Créer un projet/,
  );
  assert.doesNotMatch(await render({ projects: [], hasData: false, sessions: [] }), /first-project/);
});

const topBarModules = {
  react,
  'react/jsx-runtime': jsx,
  '../MachineSwitcher.tsx': { MachineSwitcher: part('machines') },
  '../keys.ts': { PALETTE_HINT: '⌘K' },
  '../route.ts': { href: (path) => path, useMachine: () => null },
  './BellButton.tsx': { BellButton: part('bell') },
  './NextMeetingChip.tsx': { NextMeetingChip: part('meeting') },
  './ScopeTabs.tsx': { ScopeTabs: part('scope') },
  './TodoButton.tsx': { TodoButton: part('todo') },
  './frame.css': {},
};
const { Brand, TopBar } = await (await compile('frame/TopBar'))(topBarModules);

const noop = () => {};

test('la barre du haut range la machine, la portée, la puce d’agenda, la palette, la cloche, la Todo et « + Session »', () => {
  const html = renderToStaticMarkup(
    h(TopBar, { route: { kind: 'home' }, projectId: null, onNewSession: noop, onPalette: noop }),
  );
  const order = [...html.matchAll(/data-part="([a-z-]+)"|class="(topbar-search)"/g)].map(
    (match) => match[1] ?? match[2],
  );
  assert.deepEqual(order, ['machines', 'scope', 'meeting', 'topbar-search', 'bell', 'todo']);
  assert.match(html, /<button type="button" class="btn primary topbar-new"[^>]*>\+ Session<\/button>/);
});

test('[SPEC-UI-11] le champ de la palette est un bouton qui montre ⌘K et l’ouvre ; « + Session » ouvre la fenêtre du cadre', () => {
  const html = renderToStaticMarkup(
    h(TopBar, { route: { kind: 'home' }, projectId: null, onNewSession: noop, onPalette: noop }),
  );
  assert.match(html, /<button type="button" class="topbar-search"[^>]*aria-keyshortcuts="Meta\+K Control\+K"/);
  assert.match(html, /Rechercher, lancer, aller à…<\/span><kbd>⌘K<\/kbd>/);
  assert.match(html, /title="Palette : rechercher, lancer, aller à \(⌘K\)"/);
  assert.doesNotMatch(html, /type="search"|<input/, 'la saisie se fait dans la palette, pas dans la barre');

  const calls = [];
  const tree = TopBar({
    route: { kind: 'home' },
    projectId: 'A',
    onNewSession: () => calls.push('session'),
    onPalette: () => calls.push('palette'),
  });
  // The field is a component of the file: expand it to reach its button.
  const [field] = findAllIn(tree, (node) => typeof node.type === 'function' && node.type.name === 'PaletteButton');
  field.type(field.props).props.onClick();
  findAllIn(
    tree,
    (node) => node.type === 'button' && String(node.props.className).includes('topbar-new'),
  )[0].props.onClick();
  assert.deepEqual(calls, ['palette', 'session']);
});

test('le coin du logo ouvre l’accueil et, sous 800 px, le menu du rail', () => {
  const html = renderToStaticMarkup(h(Brand, { navOpen: false, onToggleNav() {} }));
  assert.match(html, /<a class="brand-logo" href="#\/"/);
  assert.match(
    html,
    /<button type="button" class="btn nav-toggle" aria-expanded="false" aria-controls="rail">Menu<\/button>/,
  );
  assert.match(renderToStaticMarkup(h(Brand, { navOpen: true, onToggleNav() {} })), /aria-expanded="true"/);
});

const store = (overrides = {}) => ({
  extensions: [],
  connected: true,
  muted: false,
  setMuted() {},
  desktopNotif: true,
  setDesktopNotif() {},
  ...overrides,
});

async function statusBar(state, trust = { enabled: true, setEnabled() {} }, permission = 'granted') {
  const { StatusBar } = await (
    await compile('frame/StatusBar')
  )({
    react,
    'react/jsx-runtime': jsx,
    '../agenda/reminder-channels.ts': { notificationPermission: () => permission },
    '../ExtensionsDialog.tsx': { ExtensionsDialog: part('extensions-dialog') },
    '../format.ts': format,
    '../MachineSwitcher.tsx': { AppVersion: () => h('p', { className: 'app-version' }, 'Cerebro v1.0.0') },
    '../Help.tsx': helpModule,
    '../store.tsx': { useStore: () => state },
    '../TrustFoldersSettings.tsx': { TrustFoldersPanel: part('trust-panel') },
    '../UsageGauges.tsx': { UsageDetail: part('usage-detail'), UsageSummary: part('usage-summary') },
    // The frame reads the settings of the machine once; the Settings space reads the same state.
    './MachineSettings.tsx': {
      useMachineSettings: () => ({
        slack: null,
        setSlack() {},
        slackFailure: null,
        reloadSlack() {},
        trustFolders: trust,
        usage: { usage: [], failed: false, updates: [], replaceUpdate() {} },
      }),
    },
    './PlannerItem.tsx': { PlannerItem: part('planner-item') },
    './Popover.tsx': { Popover },
    './SlackPanel.tsx': { SlackPanel: part('slack-panel') },
  });
  return renderToStaticMarkup(h(StatusBar));
}

test('la barre d’état montre la connexion, Slack, le son, les notifications, Trust, les extensions et la version', async () => {
  const html = await statusBar(store({ extensions: [{ id: 'one' }, { id: 'two' }] }));
  assert.match(
    html,
    /<span class="status-item connection on" role="status"><span class="status-dot" aria-hidden="true"><\/span>Connecté<\/span>/,
  );
  assert.match(html, /class="status-item status-button off"[^>]*>.*Slack<\/button>/);
  assert.match(html, /aria-pressed="true"[^>]*>Son<\/button>/);
  assert.match(html, /aria-pressed="true"[^>]*>Notif<\/button>/);
  assert.match(html, /Trust auto<\/button>/);
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)]
    .map(([, inner]) => inner.replace(/<[^>]*>/g, ''))
    .filter((label) => label !== '');
  assert.deepEqual(buttons, ['Slack', 'Son', 'Notif', 'Trust auto', 'Extensions 2'], 'the items of the bar, in order');
  assert.match(html, /Extensions 2<\/button>/);
  assert.match(html, /<p class="app-version">Cerebro v1\.0\.0<\/p>/);
  assert.match(html, /data-part="usage-summary"/);
  // The runs of the planner that remain today stand between the extensions and the gauges ([SPEC-AG-6]).
  assert.ok(html.indexOf('Extensions 2') < html.indexOf('data-part="planner-item"'));
  assert.ok(html.indexOf('data-part="planner-item"') < html.indexOf('<div class="status-right">'));
  // A closed panel is not rendered.
  assert.doesNotMatch(html, /trust-panel|slack-panel|usage-detail/);
});

test('la barre d’état dit une connexion perdue, le son coupé et les réglages encore inconnus', async () => {
  const html = await statusBar(store({ connected: false, muted: true, desktopNotif: false }), {
    enabled: undefined,
    setEnabled() {},
  });
  assert.match(html, /<span class="status-item connection off" role="status">.*Reconnexion…<\/span>/);
  assert.match(html, /aria-pressed="false"[^>]*>Son<\/button>/);
  assert.match(html, /status-button off"[^>]*aria-pressed="false"[^>]*>Notif<\/button>/);
  assert.match(html, /Trust …<\/button>/);
  assert.match(html, /Extensions 0<\/button>/);
});

test('la barre d’état dit que le navigateur n’affiche aucune notification, tant qu’elles sont activées', async () => {
  const button = (html) => html.match(/<button[^>]*>(?:Notif[^<]*|Autoriser[^<]*)<\/button>/)?.[0] ?? '';
  const trust = { enabled: true, setEnabled() {} };
  assert.match(button(await statusBar(store(), trust, 'denied')), /failing"[^>]*>Notif bloquées</);
  assert.match(button(await statusBar(store(), trust, 'default')), /failing"[^>]*>Autoriser les notifications</);
  assert.match(button(await statusBar(store(), trust, 'unsupported')), /failing"[^>]*>Notif indisponibles</);
  assert.doesNotMatch(button(await statusBar(store({ desktopNotif: false }), trust, 'denied')), /failing|bloquées/);
});

test('la barre d’état écrit pourquoi le serveur ne lit plus les processus, tant que la lecture échoue', async () => {
  const html = await statusBar(store({ procFailure: 'ps a échoué (code 2)' }));
  assert.match(
    html,
    /<span class="status-item failing" role="alert" title="[^"]*refonctionne\.">Lecture des processus impossible : ps a échoué \(code 2\)<\/span>/,
  );
  // It stands next to the connection, before Slack.
  assert.ok(html.indexOf('connecté') < html.indexOf('Lecture des processus impossible'));
  assert.ok(html.indexOf('Lecture des processus impossible') < html.indexOf('Slack</button>'));
  // Nothing while the reading works, and for a store that does not know it (an earlier machine).
  for (const failure of [null, undefined]) {
    assert.doesNotMatch(await statusBar(store({ procFailure: failure })), /Lecture des processus|status-item failing/);
  }
  // The cause is text: markup in it is not interpreted.
  assert.match(await statusBar(store({ procFailure: '<b>x</b>' })), /impossible : &lt;b&gt;x&lt;\/b&gt;<\/span>/);
});

const plannerScopes = [];
let plannerReading = { remaining: null, planningUnavailable: false, failure: null };
const { PlannerItem, PlannerView } = await (
  await compile('frame/PlannerItem')
)({
  react,
  'react/jsx-runtime': jsx,
  '../agenda/useTodayAgenda.ts': {
    useTodayAgenda: (projectId) => {
      plannerScopes.push(projectId);
      return plannerReading;
    },
  },
  '../format.ts': format,
  '../route.ts': { href: (path) => path, scopeHash: routeModule.scopeHash },
});
const reading = (patch) => ({ remaining: null, planningUnavailable: false, failure: null, ...patch });

test('le Planificateur de la barre d’état compte les exécutions qui restent aujourd’hui et mène à l’Agenda', () => {
  const html = (patch) => renderToStaticMarkup(h(PlannerView, { reading: reading(patch) }));
  assert.equal(
    html({ remaining: 3 }),
    '<a class="status-item status-button planner" href="#/agenda" title="Exécutions de l’Agenda qui n’ont pas encore démarré aujourd’hui, tous projets : ouvrir l’Agenda">Planificateur : <b>3 exécutions restantes</b> aujourd’hui</a>',
  );
  assert.match(html({ remaining: 1 }), /<b>1 exécution restante<\/b> aujourd’hui/);
  // Zero is written, not left out: the planner is there and has nothing left to start.
  assert.match(html({ remaining: 0 }), /Planificateur : <b>0 exécution restante<\/b> aujourd’hui/);
});

test('le Planificateur n’est pas dessiné avant la première lecture ni sur une machine sans planificateur', () => {
  const html = (patch) => renderToStaticMarkup(h(PlannerView, { reading: reading(patch) }));
  assert.equal(html({ remaining: null }), '');
  assert.equal(html({ remaining: null, planningUnavailable: true }), '');
  // A number kept from before cannot be shown for a machine that has no planner.
  assert.equal(html({ remaining: 4, planningUnavailable: true }), '');
});

test('le Planificateur écrit l’échec de la lecture à la place d’un nombre peut-être périmé, et mène à l’Agenda', () => {
  const html = renderToStaticMarkup(h(PlannerView, { reading: reading({ remaining: 3, failure: 'Délai dépassé' }) }));
  assert.match(html, /^<a class="status-item status-button planner failing" href="#\/agenda"/);
  assert.match(html, /title="Lecture de l’agenda impossible : Délai dépassé\. Ouvrir l’Agenda\."/);
  assert.match(html, />Planificateur : <b>lecture impossible<\/b><\/a>$/);
  assert.doesNotMatch(html, /restante/);
  // Without a number to replace, the failure is told all the same.
  assert.match(
    renderToStaticMarkup(h(PlannerView, { reading: reading({ failure: 'Délai dépassé' }) })),
    /lecture impossible/,
  );
});

test('l’élément de la barre d’état lit les exécutions de tous les projets', () => {
  plannerReading = reading({ remaining: 2 });
  plannerScopes.length = 0;
  try {
    const html = renderToStaticMarkup(h(PlannerItem));
    assert.deepEqual(plannerScopes, [null]);
    assert.match(html, /<b>2 exécutions restantes<\/b>/);
  } finally {
    plannerReading = reading({});
  }
});

const windowOf = (label, percent, extra = {}) => ({ label, percent, resetsAt: null, minutes: null, ...extra });
const noCeiling = { percent: null, error: null };
const { UsageSummary, UsageDetail, UsageTable } = await (
  await compile('UsageGauges')
)({
  react,
  'react/jsx-runtime': jsx,
  './AgentLabel.tsx': { AgentLabel: ({ agent }) => agent, AgentLogo: ({ agent }) => h('i', null, agent) },
  './api.ts': {
    ApiError: class ApiError extends Error {},
    getUpdates: async () => [],
    getUsage: async () => [],
    setAutoUpdate: async () => ({}),
    startUpdate: async () => ({}),
  },
  './format.ts': format,
  './frame/quota-ceiling.ts': quotaCeiling,
  './frame/row-overflow.ts': rowOverflow,
  './frame/usage-summary.ts': usageSummaryModule,
  './polling.tsx': { useNow: () => Date.parse('2026-12-20T12:00:00Z'), usePolling() {} },
  './settings/scheduler-api.ts': { loadScheduler: async () => ({ quotaPercent: 90 }) },
  './Help.tsx': helpModule,
  './store.tsx': { useStore: () => ({ pipelineVersion: 0, connected: true }) },
});

test('le résumé des quotas montre une barre par fenêtre et le nom du compte', () => {
  const usage = [
    {
      agent: 'claude',
      account: { id: 'a', label: 'one@example.test' },
      windows: [windowOf('5 h', 32), windowOf('Semaine', 91), windowOf('Semaine Fable', 18)],
      error: null,
      auth: null,
      updatedAt: null,
    },
    { agent: 'codex', windows: [], error: 'hors ligne', auth: null, updatedAt: null },
  ];
  const html = renderToStaticMarkup(
    h(UsageSummary, { state: { usage, failed: false, ceiling: noCeiling, updates: [], replaceUpdate() {} } }),
  );
  assert.doesNotMatch(html, /usage-account/);
  // The agent is named in its color, with the account in the tooltip; the mockup has no logo there.
  assert.match(html, /<span class="usage-agent usage-agent-claude" title="claude · one@example.test">claude<\/span>/);
  assert.match(html, /<span class="usage-agent usage-agent-codex" title="codex">codex<\/span>/);
  assert.doesNotMatch(html, /agent-logo/);
  assert.match(html, /<span class="gauge-bar ok"[^>]*role="meter"[^>]*aria-valuenow="32"/);
  assert.match(html, /<span class="gauge-bar high"[^>]*aria-valuenow="91"/);
  assert.match(html, /<span class="gauge-bar-value">91 %<\/span>/);
  // The bar says « sem. », the tooltip and the accessible name keep the full name.
  assert.match(html, /<span class="gauge-bar-label">sem\.<\/span>/);
  assert.match(html, /<span class="gauge-bar-label">Fable<\/span>/);
  assert.match(html, /aria-label="Semaine Fable"/);
  // Each account tells how many gauges it holds, for the counter of those left out.
  assert.match(html, /<span class="usage-summary-agent"[^>]*data-weight="3"/);
  assert.match(html, /<span class="usage-summary-agent"[^>]*data-weight="1"/);
  assert.doesNotMatch(html, /usage-more/);
  assert.match(
    html,
    /<span class="usage-summary-empty" title="hors ligne" aria-label="Consommation indisponible">—<\/span>/,
  );
  // A gauge at 90 % or more is flagged; without a ceiling from the scheduler no mark is drawn and no account is held.
  assert.doesNotMatch(html, /gauge-bar-ceiling|hors lancements/);

  const failed = renderToStaticMarkup(
    h(UsageSummary, { state: { usage: null, failed: true, ceiling: noCeiling, updates: [], replaceUpdate() {} } }),
  );
  assert.match(failed, /<span class="usage-summary-empty failed">Consommation indisponible<\/span>/);
});

test('une jauge à 0 % de la barre d’état n’a pas de piste, une autre en a une', () => {
  const usage = [
    {
      agent: 'codex',
      windows: [windowOf('Semaine', 0), windowOf('5 h', 12)],
      error: null,
      auth: null,
      updatedAt: null,
    },
  ];
  const state = { usage, failed: false, ceiling: { percent: 0, error: null }, updates: [], replaceUpdate() {} };
  const html = renderToStaticMarkup(h(UsageSummary, { state }));
  assert.match(html, /<span class="gauge-bar-label">sem\.<\/span><span class="gauge-bar-value">0 %<\/span>/);
  assert.equal([...html.matchAll(/gauge-bar-track/g)].length, 1, 'only the 12 % gauge has a track');
  // The figure keeps its level: a gauge at 0 % stays a meter for a screen reader.
  assert.match(html, /aria-label="Semaine"[^>]*aria-valuenow="0"/);
});

test('la barre d’état n’affiche que des jauges entières et compte celles qu’elle laisse de côté', () => {
  const item = (top, right, weight = 1, extra = {}) => ({ top, bottom: top + 22, right, weight, ...extra });
  // Everything fits on the first line.
  assert.equal(rowOverflow.hiddenWeight([item(0, 100), item(0, 220), item(0, 300, 4)], 300), 0);
  // The last account wrapped to a second line: its four gauges are the ones left out.
  assert.equal(rowOverflow.hiddenWeight([item(0, 120, 3), item(0, 200), item(22, 120, 4)], 300), 4);
  // One that is cut at the right edge counts too.
  assert.equal(rowOverflow.hiddenWeight([item(0, 120, 3), item(0, 340, 2)], 300), 2);
  // A sub-pixel difference in the layout is not an overflow.
  assert.equal(rowOverflow.hiddenWeight([item(0, 100), item(1, 301)], 300), 0);
  assert.equal(rowOverflow.hiddenWeight([], 300), 0);

  // The first account wider than the row shrinks to it and wraps its own gauges: it keeps those that fit whole on its
  // first line, each one it wrapped counts for one, and the accounts after it (on a later line) for their weight.
  const gauge = (top, right) => ({ top, bottom: top + 16, right, weight: 1 });
  const crowded = item(0, 300, 3, { parts: [gauge(3, 120), gauge(3, 250), gauge(31, 120)] });
  assert.equal(rowOverflow.hiddenWeight([crowded, item(28, 100), item(28, 400, 4)], 300), 1 + 1 + 4);
  // Not even one gauge fits beside its name: they all count.
  const nameOnly = item(0, 300, 3, { parts: [gauge(31, 120), gauge(31, 250), gauge(59, 120)] });
  assert.equal(rowOverflow.hiddenWeight([nameOnly, item(28, 100)], 300), 3 + 1);
  // It fits whole: nothing is counted for it, and the others keep the rule of the row.
  const whole = item(0, 250, 2, { parts: [gauge(3, 120), gauge(3, 240)] });
  assert.equal(rowOverflow.hiddenWeight([whole, item(0, 300, 5)], 300), 0);
  assert.equal(rowOverflow.hiddenWeight([whole, item(28, 100, 5)], 300), 5);
  // A gauge that would stick out of the first account's own edge counts too.
  assert.equal(rowOverflow.hiddenWeight([item(0, 200, 1, { parts: [gauge(3, 230)] })], 300), 1);
});

test('un panneau de la barre d’état n’est pas rogné par la barre, et la page ne défile jamais', async () => {
  const frame = await readFile(new URL('../web/src/frame/frame.css', import.meta.url), 'utf8');
  const rule = (selector) => {
    const match = new RegExp(`^${selector.replaceAll('.', '\\.')} \\{([^}]*)\\}`, 'm').exec(frame);
    assert.ok(match, `règle absente : ${selector}`);
    return match[1];
  };
  // The panels open upwards out of the bar: a bar that clips would hide all of them.
  assert.doesNotMatch(rule('.statusbar'), /overflow/);
  // Only the gauge summary clips, one line high.
  assert.match(rule('.statusbar .usage-summary'), /flex-wrap: wrap/);
  assert.match(rule('.statusbar .usage-summary'), /height: 22px/);
  assert.match(rule('.statusbar .usage-summary'), /overflow: hidden/);
  // Visually hidden inputs and labels sit below the fold: the frame is their containing block and clips them.
  assert.match(rule('.frame'), /position: relative/);
  assert.match(rule('.frame'), /overflow: hidden/);
});

test('sous 800 px le rail devient un tiroir et la barre latérale n’existe plus dans les styles', async () => {
  const frame = await readFile(new URL('../web/src/frame/frame.css', import.meta.url), 'utf8');
  assert.match(frame, /grid-template-rows:\s*40px minmax\(0, 1fr\) 24px/);
  assert.match(frame, /grid-template-columns:\s*56px minmax\(0, 1fr\)/);
  const narrow = frame.slice(frame.indexOf('@media (max-width: 800px)'));
  assert.match(narrow, /\.rail \{[^}]*position: fixed[^}]*transform: translateX\(-105%\)/);
  assert.match(narrow, /\.frame\.nav-open \.rail \{[^}]*transform: translateX\(0\)/);
  const styles = await readFile(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  for (const css of [frame, styles]) assert.doesNotMatch(css, /\.sidebar|\.project-tab\b/);
});

// [SPEC-UI-1] [SPEC-UI-4] The copies to integrate, read once for the frame and counted by the rail, the home strip and its
// panel.
const inventoryCalls = [];
let inventoryState = { inventory: null, loadError: null, refresh: async () => {} };
const { CopiesToIntegrateProvider, useCopiesToIntegrate, useRefreshCopiesToIntegrate } = await (
  await compile('worktrees/CopiesToIntegrate')
)({
  react,
  'react/jsx-runtime': jsx,
  '../api.ts': { apiBase: () => 'https://machine.test' },
  '../git/copies.ts': gitCopies,
  './inventory-cache.ts': inventoryCache,
  './useWorktreeInventory.ts': {
    useWorktreeInventory: (...args) => {
      inventoryCalls.push(args);
      return inventoryState;
    },
  },
});
const CopiesProbe = ({ scopeId }) => {
  const { copies, error } = useCopiesToIntegrate(scopeId);
  return h('i', {
    'data-scope': String(scopeId),
    'data-copies': copies.map((copy) => copy.id).join(','),
    'data-error': String(error),
  });
};
const inventory = (worktrees) => ({ worktrees, cleaned: [], errors: [] });

test('le fournisseur lit une fois l’inventaire de toutes les copies, et chaque portée y compte les siennes', () => {
  inventoryCalls.length = 0;
  inventoryState = {
    inventory: inventory([
      copyView({ id: 'a1' }),
      copyView({ id: 'b1', projectId: 'p2' }),
      // Work to save: the row offers « Créer le commit », so the copy is not counted.
      copyView({
        id: 'a2',
        dirty: 3,
        changesSinceCreation: { count: 3, files: [], inheritedCount: 0, needsReviewCount: 0 },
      }),
      copyView({ id: 'a3', primary: true }),
    ]),
    loadError: null,
    refresh: async () => {},
  };
  const markup = renderToStaticMarkup(
    h(
      CopiesToIntegrateProvider,
      null,
      h(CopiesProbe, { scopeId: null }),
      h(CopiesProbe, { scopeId: 'p1' }),
      h(CopiesProbe, { scopeId: 'p2' }),
    ),
  );
  assert.match(markup, /data-scope="null" data-copies="a1,b1" data-error="null"/);
  assert.match(markup, /data-scope="p1" data-copies="a1" data-error="null"/);
  assert.match(markup, /data-scope="p2" data-copies="b1" data-error="null"/);
  // One reading for the three of them, of the inventory of the whole machine.
  assert.deepEqual(inventoryCalls, [['/api/worktrees', 'https://machine.test']]);
});

test('avant la première lecture rien n’est compté, et un échec de lecture se transmet avec les dernières copies lues', () => {
  const render = () => renderToStaticMarkup(h(CopiesToIntegrateProvider, null, h(CopiesProbe, { scopeId: null })));
  inventoryState = { inventory: null, loadError: null, refresh: async () => {} };
  assert.match(render(), /data-copies="" data-error="null"/);
  inventoryState = { inventory: null, loadError: 'Délai dépassé', refresh: async () => {} };
  assert.match(render(), /data-copies="" data-error="Délai dépassé"/);
  inventoryState = {
    inventory: inventory([copyView({ id: 'a1' })]),
    loadError: 'Délai dépassé',
    refresh: async () => {},
  };
  assert.match(render(), /data-copies="a1" data-error="Délai dépassé"/);
});

test('hors du fournisseur la lecture des copies échoue au lieu de compter zéro', () => {
  assert.throws(() => renderToStaticMarkup(h(CopiesProbe, { scopeId: null })), /hors du CopiesToIntegrateProvider/);
  const Refresher = () => {
    useRefreshCopiesToIntegrate();
    return null;
  };
  assert.throws(() => renderToStaticMarkup(h(Refresher)), /hors du CopiesToIntegrateProvider/);
});

test('l’espace Git relit l’inventaire partagé par la même fonction que le fournisseur', () => {
  const refresh = async () => {};
  inventoryState = { inventory: null, loadError: null, refresh };
  let given = null;
  const Refresher = () => {
    given = useRefreshCopiesToIntegrate();
    return null;
  };
  renderToStaticMarkup(h(CopiesToIntegrateProvider, null, h(Refresher)));
  assert.equal(given, refresh);
});

test('le shell du bureau monte le fournisseur des copies au-dessus du rail et des vues, pas le shell du téléphone', async () => {
  const app = await readFile(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  const shell = app.slice(app.indexOf('function Shell()'), app.indexOf('export function App()'));
  const open = shell.indexOf('<CopiesToIntegrateProvider>');
  const close = shell.indexOf('</CopiesToIntegrateProvider>');
  assert.ok(open !== -1 && close > open, 'le fournisseur entoure le cadre');
  for (const inside of ['<Rail', '<HomeView', '<ProjectView', '<StatusBar']) {
    const at = shell.indexOf(inside);
    assert.ok(at > open && at < close, `${inside} est dans le fournisseur`);
  }
  const rest = app.slice(app.indexOf('export function App()'));
  assert.ok(!rest.includes('CopiesToIntegrateProvider'), 'le téléphone ne lit pas l’inventaire des copies');
});

test('the status bar marks the ceiling of the scheduler on each gauge and holds out the account that reached it', () => {
  const usage = [
    {
      agent: 'claude',
      account: { id: 'a', label: 'one@example.test' },
      windows: [windowOf('5 h', 32), windowOf('Semaine', 91)],
      error: null,
      auth: null,
      updatedAt: null,
    },
    {
      agent: 'claude',
      account: { id: 'b', label: 'two@example.test' },
      windows: [windowOf('5 h', 12), windowOf('Semaine', 89)],
      error: null,
      auth: null,
      updatedAt: null,
    },
    { agent: 'codex', windows: [], error: 'hors ligne', auth: null, updatedAt: null },
  ];
  const state = (ceiling) => ({ usage, failed: false, ceiling, updates: [], replaceUpdate() {} });
  const html = renderToStaticMarkup(h(UsageSummary, { state: state({ percent: 90, error: null }) }));
  // One mark per gauge, at the ceiling, and one account held out: the one whose highest window reached it.
  // The second account shows its week only: its 5 h gauge, under the ceiling, stays in the panel.
  assert.equal([...html.matchAll(/<span class="gauge-bar-ceiling" style="left:90%"><\/span>/g)].length, 3);
  assert.equal([...html.matchAll(/hors lancements/g)].length, 1);
  // The tag follows the gauges of the account, as in the mockup.
  assert.match(
    html,
    /<span class="gauge-bar-value">91 %<\/span><\/span><span class="usage-held"[^>]*>hors lancements<\/span>/,
  );
  assert.match(html, /title="[^"]*Plafond de lancement atteint \(90 %\)/);
  assert.match(html, /plafond de lancement 90 %/);
  // Exactly at the ceiling counts as reached; below it, no.
  const edge = renderToStaticMarkup(h(UsageSummary, { state: state({ percent: 89, error: null }) }));
  assert.equal([...edge.matchAll(/hors lancements/g)].length, 2);
  // A ceiling of 0 holds out every account that has a gauge, and the one without gauge stays out of it.
  const zero = renderToStaticMarkup(h(UsageSummary, { state: state({ percent: 0, error: null }) }));
  assert.equal([...zero.matchAll(/hors lancements/g)].length, 2);
  // A ceiling of 100 % has no mark at the end of the gauge, and holds out nobody below 100.
  const top = renderToStaticMarkup(h(UsageSummary, { state: state({ percent: 100, error: null }) }));
  assert.doesNotMatch(top, /gauge-bar-ceiling|hors lancements/);

  const detail = renderToStaticMarkup(h(UsageDetail, { state: state({ percent: 90, error: null }) }));
  assert.match(detail, /class="gauge-ceiling" style="left:90%"/);
  assert.equal([...detail.matchAll(/hors lancements/g)].length, 1);
  assert.doesNotMatch(detail, /illisible/);
  const broken = renderToStaticMarkup(h(UsageDetail, { state: state({ percent: null, error: 'JSON invalide' }) }));
  assert.match(broken, /Plafond de lancement illisible : JSON invalide/);
  assert.doesNotMatch(broken, /gauge-ceiling|hors lancements/);
});

// [SPEC-UI-9] « Comptes LLM » as a table: one row per account, then what it says about itself.
const tableUsage = () => [
  {
    agent: 'claude',
    windows: [
      windowOf('5 h', 4, { minutes: 300 }),
      windowOf('Semaine', 15, { minutes: 10080, resetsAt: '2026-12-24T12:00:00Z' }),
      windowOf('Semaine Fable', 61, { minutes: 10080 }),
    ],
    error: null,
    auth: null,
    updatedAt: '2026-12-20T11:59:00Z',
  },
  {
    agent: 'codex',
    windows: [],
    error: 'Aucune session Codex récente',
    auth: { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: 'Non connecté' },
    updatedAt: null,
  },
];
const idleUpdate = { updating: false, checkedAt: null, lastRun: null, error: null };
const tableUpdates = () => [
  { agent: 'claude', installed: '2.1.356', latest: '2.1.356', available: false, auto: true, ...idleUpdate },
  { agent: 'codex', installed: '0.179.0', latest: '0.180.0', available: true, auto: false, ...idleUpdate },
];
const tableState = (usage, updates = tableUpdates()) => ({
  usage,
  failed: false,
  ceiling: noCeiling,
  updates,
  replaceUpdate() {},
});
// One chunk per account: its row, the small grey lines under it and the sentences of what failed.
const accountsOf = (markup) =>
  markup
    .split('<tr><th scope="row"')
    .slice(1)
    .map((chunk) => `<tr><th scope="row"${chunk}`);
const labelOf = (agent, name = agent, title = agent) =>
  new RegExp(`<span class="agent-label" title="${title}"><i>${agent}</i>${name}</span>`);

test('« Comptes LLM » : une ligne par compte, avec son état, ses 5 h, sa semaine et sa mise à jour automatique', () => {
  const withCodexReading = tableUsage();
  withCodexReading[1].updatedAt = '2026-12-20T11:55:00Z';
  const markup = renderToStaticMarkup(h(UsageTable, { state: tableState(withCodexReading) }));
  assert.match(
    foldHelp(markup),
    /<th scope="col">Compte<\/th><th scope="col">État<\/th><th scope="col">5 h<\/th><th scope="col">Sem\.<\/th><th scope="col">Màj auto<\/th>/,
  );
  // What « Màj auto » does opens from its header, not under the table.
  assert.deepEqual(helpsOf(markup), [
    {
      label: 'Màj auto',
      text: '« Màj auto » installe les nouvelles versions du CLI (vérification toutes les heures) ; les sessions ouvertes gardent leur version jusqu’à relance.',
    },
  ]);
  assert.doesNotMatch(markup, /class="hint"/);
  const [claude, codex] = accountsOf(markup);
  assert.match(claude, /<th scope="row" class="usage-name"><span class="agent-label" title="claude">/);
  assert.match(claude, labelOf('claude'));
  // The state is one line, the version and « à jour »; the reset of the week and the week of a model that has no column
  // are small grey lines under the row, the second one on a line of its own.
  const state = /<td class="usage-state">(.*?)<\/td>/.exec(claude)[1];
  assert.match(state, /v2\.1\.356<\/span><span class="update-ok"[^>]*>à jour/);
  assert.doesNotMatch(state, /réinit|Semaine Fable/);
  assert.match(
    claude,
    /<tr class="usage-detail"><td colSpan="5"><p class="usage-said"><span class="gauge-reset">réinit\. dans/,
  );
  assert.match(
    claude,
    /<p class="usage-extras"><span class="usage-other"[^>]*>Semaine Fable <b class="gauge-value ok">61 %<\/b>/,
  );
  // The figures sit in their own columns.
  assert.match(claude, /<td class="usage-percent"><span class="gauge-value ok"[^>]*>4 %<\/span><\/td>/);
  assert.match(claude, /<td class="usage-percent"><span class="gauge-value ok"[^>]*>15 %<\/span><\/td>/);
  // The checkbox of the automatic update is the one of the CLI, named by its agent.
  assert.match(claude, /<input type="checkbox" aria-label="Mise à jour automatique : claude" checked=""\/>/);
  assert.match(codex, labelOf('codex'));
  // Codex only publishes its quotas while it runs: the row says how old the reading is, the others do not.
  assert.match(codex, /quotas relevés/);
  assert.doesNotMatch(claude, /quotas relevés/);
  assert.match(codex, /<button type="button" class="update-badge"[^>]*>↑ 0\.180\.0<\/button>/);
  assert.match(codex, /aria-label="Mise à jour automatique : codex"/);
  assert.doesNotMatch(codex, /checked=""/);
  // An account without a window shows dashes, not zeros.
  assert.equal([...codex.matchAll(/<td class="usage-percent">—<\/td>/g)].length, 2);
});

test('« Comptes LLM » : la colonne « Sem. » lit la semaine du compte, pas celle d’un modèle, et colore le niveau', () => {
  const usage = [
    {
      agent: 'claude',
      windows: [windowOf('Semaine Fable', 33), windowOf('Semaine', 95), windowOf('5 h', 72, { minutes: 300 })],
      error: null,
      auth: null,
      updatedAt: null,
    },
    // Gemini names its windows after itself, and publishes the quota of the other models in a group of their own.
    {
      agent: 'gemini',
      windows: [windowOf('Claude/GPT Semaine', 12), windowOf('Gemini Semaine', 41)],
      error: null,
      auth: null,
      updatedAt: null,
    },
  ];
  const markup = renderToStaticMarkup(h(UsageTable, { state: tableState(usage, []) }));
  const [claude, gemini] = accountsOf(markup);
  assert.match(claude, /<td class="usage-percent"><span class="gauge-value warn"[^>]*>72 %<\/span><\/td>/);
  assert.match(claude, /<td class="usage-percent"><span class="gauge-value high"[^>]*>95 %<\/span><\/td>/);
  // The week of the account is in its column, the week of a model is read in the state, and only that one.
  assert.equal([...claude.matchAll(/class="usage-other"/g)].length, 1);
  assert.match(claude, /Semaine Fable <b class="gauge-value ok">33 %<\/b>/);
  assert.match(gemini, /<td class="usage-percent"><span class="gauge-value ok"[^>]*>41 %<\/span><\/td>/);
  assert.match(gemini, /Claude\/GPT Semaine <b class="gauge-value ok">12 %<\/b>/);
  assert.doesNotMatch(gemini, /Gemini Semaine <b/);
});

test('« Comptes LLM » : la version et la case de mise à jour sont sur la ligne principale d’un agent, pas sur ses autres comptes', () => {
  const claude = (account) => ({
    agent: 'claude',
    account,
    windows: [windowOf('5 h', 5), windowOf('Semaine', 6)],
    error: null,
    auth: null,
    updatedAt: null,
  });
  const usage = [claude({ id: null, label: 'main@example.test' }), claude({ id: 'b', label: 'two@example.test' })];
  const markup = renderToStaticMarkup(h(UsageTable, { state: tableState(usage) }));
  const [main, extra] = accountsOf(markup);
  // The second Claude account carries its rank, as in the status bar, and its identifier is small grey text under it.
  assert.match(main, labelOf('claude', 'claude', 'claude · main@example\\.test'));
  assert.match(extra, labelOf('claude', 'claude 2', 'claude · two@example\\.test'));
  assert.match(main, /<span class="usage-account" title="main@example\.test">main<\/span>/);
  assert.match(main, /update-version/);
  assert.match(main, /Mise à jour automatique/);
  assert.match(extra, /<span class="usage-account" title="two@example\.test">two<\/span>/);
  assert.doesNotMatch(extra, /update-version|Mise à jour automatique/);
  assert.match(extra, /<td class="usage-auto">—<\/td>/);
});

test('« Comptes LLM » : l’échec de la dernière mise à jour est dit sous le compte, avec la dernière ligne de la sortie', () => {
  const updates = tableUpdates();
  updates[0].lastRun = { ok: false, at: '2026-12-20T10:00:00Z', output: 'npm warn\nnpm ERR! EACCES' };
  updates[1].lastRun = { ok: true, at: '2026-12-20T10:00:00Z', output: 'fait' };
  const markup = renderToStaticMarkup(h(UsageTable, { state: tableState(tableUsage(), updates) }));
  const notes = markup.split('<tr class="usage-note">').slice(1);
  assert.equal(notes.length, 2, 'the failed update and the failed reading each have their line, a good run none');
  assert.match(notes[0], /Échec de la mise à jour \([^)]+\) : npm ERR! EACCES<\/p>/);
  assert.doesNotMatch(markup, /Échec de la mise à jour[^<]*fait/);
});

test('« Comptes LLM » : ce qui a échoué est une phrase sous le compte, une seule fois, et le Grok garde son aide', () => {
  const usage = tableUsage();
  usage[1].error = 'Non connecté';
  const markup = renderToStaticMarkup(h(UsageTable, { state: tableState(usage) }));
  const notes = markup.split('<tr class="usage-note">').slice(1);
  assert.equal(notes.length, 1, 'only the account that failed has a line for it');
  assert.equal([...notes[0].matchAll(/Non connecté/g)].length, 1, 'the same sentence is not said twice');
  assert.match(notes[0], /<p class="usage-error high"[^>]*>Non connecté<\/p>/);
  // The login that failed is told there, not in the state cell.
  assert.doesNotMatch(
    accountsOf(markup).find((row) => /class="agent-label" title="codex"/.test(row)),
    /auth-line/,
  );

  const grok = [{ agent: 'grok', windows: [], error: 'aucun quota publié', auth: null, updatedAt: null }];
  const grokMarkup = renderToStaticMarkup(h(UsageTable, { state: tableState(grok, []) }));
  assert.match(grokMarkup, /<p class="usage-error" title="[^"]+">aucun quota publié<\/p>/);
  // Without an update the CLI cannot be changed from here.
  assert.match(grokMarkup, /<td class="usage-auto">—<\/td>/);
});

test('« Comptes LLM » : une phrase que l’autre contient n’est dite qu’une fois, la plus complète, en rouge si la connexion a échoué', () => {
  const usage = [
    {
      agent: 'claude',
      windows: [],
      error: 'Pas de connexion OAuth Claude. Reconnexion : claude auth login',
      auth: { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: 'Pas de connexion OAuth Claude' },
      updatedAt: null,
    },
  ];
  const markup = renderToStaticMarkup(h(UsageTable, { state: tableState(usage, []) }));
  const sentences = [...markup.matchAll(/<p class="usage-error[^"]*"[^>]*>([^<]*)<\/p>/g)].map(([, text]) => text);
  assert.deepEqual(sentences, ['Pas de connexion OAuth Claude. Reconnexion : claude auth login']);
  assert.match(markup, /<p class="usage-error high"[^>]*>Pas de connexion OAuth Claude\. Reconnexion/);
  // Two different sentences are both said, the login one in red.
  usage[0].error = 'Lecture des quotas impossible';
  const both = renderToStaticMarkup(h(UsageTable, { state: tableState(usage, []) }));
  assert.match(
    both,
    /<p class="usage-error high"[^>]*>Pas de connexion OAuth Claude<\/p><p class="usage-error"[^>]*>Lecture des quotas impossible<\/p>/,
  );
});

test('« Comptes LLM » : le plafond illisible et l’attente se disent, et le compte au plafond est marqué', () => {
  assert.match(renderToStaticMarkup(h(UsageTable, { state: { ...tableState(null), failed: true } })), /Indisponible/);
  assert.match(renderToStaticMarkup(h(UsageTable, { state: tableState(null) })), /Chargement…/);
  const state = tableState(tableUsage());
  const broken = renderToStaticMarkup(
    h(UsageTable, { state: { ...state, ceiling: { percent: null, error: 'JSON invalide' } } }),
  );
  assert.match(broken, /Plafond de lancement illisible : JSON invalide/);
  const held = renderToStaticMarkup(h(UsageTable, { state: { ...state, ceiling: { percent: 15, error: null } } }));
  assert.equal([...held.matchAll(/hors lancements/g)].length, 1);
  assert.match(held, /plafond de lancement 15 %/);
});
