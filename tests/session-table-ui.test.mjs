import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as backlog from '../shared/backlog.ts';
import * as attentionItems from '../web/src/attention-items.ts';
import * as format from '../web/src/format.ts';
import * as sessionGroups from '../web/src/session-groups.ts';
import * as model from '../web/src/sessions/model.ts';

// [SPEC-UI-5] The Sessions list rendered in memory with the Vite transformer: no DOM, no server.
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
const now = 1_800_000_000_000;
const minutes = (count) => count * 60_000;
globalThis.window = { location: { hash: '' } };

let folded = false;
const state = { epics: [], projects: [] };

const { StatusDot } = await (await compile('StatusDot'))({ 'react/jsx-runtime': jsx, './format.ts': format });
const { PinIcon } = await (await compile('PinIcon'))({ 'react/jsx-runtime': jsx });
const { FindingsLink } = await (
  await compile('FindingsLink')
)({
  'react/jsx-runtime': jsx,
  './format.ts': format,
  './route.ts': { href: (path) => path },
  './findings.css': {},
});
const { AgentLogo } = {
  AgentLogo: ({ agent }) => h('span', { className: `agent-logo agent-logo-${agent}` }),
};

const { ProjectChip, SessionTableRow, SuiviCell } = await (
  await compile('sessions/SessionTableRow')
)({
  'react/jsx-runtime': jsx,
  '../AgentLabel.tsx': { AgentLogo },
  '../attention-items.ts': attentionItems,
  '../FindingsLink.tsx': { FindingsLink },
  '../PinIcon.tsx': { PinIcon },
  '../SessionActions.tsx': { SessionActions: () => h('i', { 'data-part': 'actions' }) },
  '../SessionIcons.tsx': { ShieldIcon: () => h('svg', { 'data-icon': 'shield' }) },
  '../SessionProtection.tsx': { SessionProtection: () => h('i', { 'data-part': 'protection' }) },
  '../StatusDot.tsx': { StatusDot },
  '../ScreenPreview.tsx': {
    useHoverPreview: (_id, enabled) => ({ anchorRef: { current: null }, handlers: {}, popover: enabled ? null : null }),
  },
  '../WorktreeLabel.tsx': { WorktreeLabel: () => null },
  '../format.ts': format,
  '../route.ts': { go() {}, href: (path) => path },
  '../session-groups.ts': sessionGroups,
  '../store.tsx': {
    useStore: () => ({
      killSession: async () => {},
      resumeSession: async () => ({}),
      deleteSession: async () => {},
      sendSessionInput: async () => {},
      markSeen: async () => {},
    }),
  },
  './model.ts': model,
});

const { SessionTable } = await (
  await compile('sessions/SessionTable')
)({
  react,
  'react/jsx-runtime': jsx,
  '../../../shared/backlog.ts': backlog,
  '../DelayedActionButton.tsx': {
    DelayedActionButton: ({ children, title, disabled }) =>
      h('button', { type: 'button', title, disabled, 'data-delayed': '' }, children),
  },
  '../epic-runs.ts': { useEpicRun: () => ({ run: null }) },
  '../FindingsLink.tsx': { FindingsLink },
  '../format.ts': format,
  '../route.ts': { parseMachine: () => null },
  '../storage.ts': {
    useStoredFlag: (_key, fallback) => [
      folded ? false : typeof fallback === 'function' ? fallback() : fallback,
      () => {},
    ],
  },
  '../store.tsx': { useStore: () => state },
  './model.ts': model,
  './SessionTableRow.tsx': { ProjectChip, SessionTableRow },
  './sessions.css': {},
});

function session(id, overrides = {}) {
  return {
    id,
    projectId: 'p1',
    agent: 'claude',
    mode: 'auto',
    model: null,
    effort: null,
    prompt: id,
    title: id,
    status: 'idle',
    attention: false,
    protected: false,
    pinned: false,
    attentionReason: null,
    attentionDetail: null,
    agentSessionId: null,
    exitCode: null,
    createdAt: now - minutes(500),
    updatedAt: now - minutes(10),
    worktree: null,
    epic: null,
    pendingFindings: 0,
    openSubtasks: 0,
    subtaskId: null,
    extensionIds: [],
    ...overrides,
  };
}

const render = (sessions, props = {}) =>
  renderToStaticMarkup(h(SessionTable, { sessions, now, showProject: false, onError() {}, ...props }));
const headings = (html) =>
  [...html.matchAll(/<span class="st-section-title">([^<]+)<\/span>/g)].map((match) => match[1]);

const permission = { kind: 'permission', tool: 'Bash', summary: 'npm run build' };

state.projects = [
  { id: 'p1', name: 'Fournil', color: '#e2a24a', path: '/x' },
  { id: 'p2', name: 'Potager', color: null, path: '/y' },
];
state.epics = [{ id: 'e1', projectId: 'p1', title: 'Commandes' }];

const sample = () => [
  session('permission', { status: 'waiting', attention: true, attentionDetail: permission }),
  session('running', { status: 'running', subtasks: { done: 2, total: 4 }, openSubtasks: 2 }),
  session('idle', { status: 'idle', updatedAt: now - minutes(20) }),
  session('asleep', { status: 'exited', updatedAt: now - minutes(900), subtasks: { done: 0, total: 0 } }),
  session('step-a', { status: 'running', epic: { id: 'e1', title: 'Commandes' } }),
  session('step-b', { status: 'idle', attention: true, epic: { id: 'e1', title: 'Commandes' } }),
];

test('the parts come in the order of the spec and an empty part is not drawn', () => {
  folded = false;
  assert.deepEqual(headings(render(sample())), ['À traiter', 'En cours', 'Inactives', 'En sommeil']);
  const html = render(sample());
  const order = ['À traiter', 'En cours', 'Epic', 'Inactives', 'En sommeil'].map((label) => html.indexOf(label));
  assert.ok(
    order.every((position, index) => position >= 0 && (index === 0 || position > order[index - 1])),
    `order ${order}`,
  );
  assert.deepEqual(headings(render([session('only', { status: 'running' })])), ['En cours']);
});

test('the Projet column exists only for a list that mixes several projects', () => {
  assert.doesNotMatch(render(sample()), />Projet</);
  const mixed = render([session('a', { status: 'running' }), session('b', { projectId: 'p2', status: 'running' })], {
    showProject: true,
  });
  assert.match(mixed, />Projet</);
  assert.match(mixed, /class="st-project-name">Fournil</);
  assert.match(mixed, /class="st-project-name">Potager</);
});

test('a session that waits shows what it waits for, its answer keys and the findings link', () => {
  folded = false;
  const html = render([
    session('ask', {
      status: 'waiting',
      attention: false,
      attentionDetail: permission,
      pendingFindings: 3,
    }),
  ]);
  assert.match(html, /Autorisation demandée : Bash/);
  assert.match(html, />Entrée</);
  assert.match(html, />Échap</);
  assert.doesNotMatch(html, /Marquer comme lu/);
  assert.match(html, /class="findings-link compact"[^>]*href="#\/s\/ask\/findings"/);
  assert.match(html, /<span>3<span class="findings-word"> findings<\/span><\/span>/);
  assert.doesNotMatch(html, /de review à traiter/);
  assert.match(
    html,
    /<tr class="st-row attention waiting"/,
    'a waiting session stays À traiter once its alert was read',
  );
  assert.deepEqual(headings(html), ['À traiter']);
});

test('a finished turn not read yet can be acknowledged; a read one is not listed as À traiter', () => {
  const unread = render([session('done', { status: 'idle', attention: true, attentionReason: 'Tour terminé' })]);
  assert.match(unread, /Marquer comme lu/);
  assert.doesNotMatch(unread, />Entrée</);
  assert.match(unread, /Tour terminé/);
  assert.deepEqual(headings(unread), ['À traiter']);
  const read = render([session('done', { status: 'idle', attention: false })]);
  assert.deepEqual(headings(read), ['Inactives']);
  assert.doesNotMatch(read, /Marquer comme lu/);
});

test('the Suivi column shows the bar and n/m, the open count for an older machine, a dash for none', () => {
  const cell = (props) => renderToStaticMarkup(h(SuiviCell, { session: props }));
  const ratio = cell({ subtasks: { done: 2, total: 4 }, openSubtasks: 2 });
  assert.match(ratio, />2\/4</);
  assert.match(ratio, /style="width:50%"/);
  assert.match(cell({ subtasks: { done: 3, total: 3 }, openSubtasks: 0 }), /class="done" style="width:100%"/);
  const older = cell({ openSubtasks: 3 });
  assert.match(older, />3 ouvertes</);
  assert.doesNotMatch(older, /st-bar/);
  const none = cell({ subtasks: { done: 0, total: 0 }, openSubtasks: 0 });
  assert.match(none, /st-suivi empty/);
  assert.match(none, />—</);
});

test('the Activité column writes a short duration and keeps the long form in its tooltip', () => {
  const html = render([session('a', { status: 'running', updatedAt: now - minutes(4) })]);
  assert.match(html, /title="il y a 4 min"[^>]*>4 min<\/time>/);
});

test('an epic group shows its counters, takes its sessions and starts open when something lives in it', () => {
  folded = false;
  const html = render(sample());
  assert.match(html, /aria-label="Replier les sessions de l’epic Commandes"/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, />2 sessions</);
  assert.match(html, />1 en cours</);
  assert.match(html, />1 à traiter</);
  assert.match(html, /step-a/);
  assert.match(html, /step-b/);
  assert.match(html, /Supprimer les sessions \(2\)/);
  // The sessions of the epic are in their group only: listed once, as grouped rows, never in À traiter or En cours.
  assert.equal(html.split('href="#/s/step-a"').length - 1, 1);
  assert.equal(html.split('href="#/s/step-b"').length - 1, 1);
  assert.equal((html.match(/<tr class="st-row[^"]*grouped"/g) ?? []).length, 2);
  assert.deepEqual(headings(html), ['À traiter', 'En cours', 'Inactives', 'En sommeil']);
});

test('a folded group keeps its counters and hides its sessions', () => {
  folded = true;
  const html = render(sample());
  assert.match(html, /aria-label="Déplier les sessions de l’epic Commandes"/);
  assert.match(html, />1 en cours</);
  assert.match(html, />1 à traiter</);
  assert.doesNotMatch(html, /step-a/);
  assert.doesNotMatch(html, /step-b/);
  folded = false;
});

test('Purger sits in En sommeil and counts what can be deleted', () => {
  folded = false;
  const asleep = (id, overrides = {}) => session(id, { status: 'exited', updatedAt: now - minutes(900), ...overrides });
  const html = render([
    asleep('a'),
    asleep('b'),
    asleep('protected', { protected: true }),
    asleep('open-subtask', { openSubtasks: 1 }),
  ]);
  assert.match(html, /Purger \(2\)/);
  assert.match(html, /class="st-count">4</);
  assert.doesNotMatch(render([session('a', { status: 'running' })]), /Purger/);
  assert.doesNotMatch(render([asleep('p', { protected: true })]), /Purger/, 'nothing to purge: no button');
});
