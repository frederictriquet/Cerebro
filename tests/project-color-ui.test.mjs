import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as asyncAction from '../web/src/async-action.ts';
import * as format from '../web/src/format.ts';
import * as scope from '../web/src/frame/scope.ts';

// Composants rendus en mémoire avec le transformateur Vite : aucun DOM ni serveur.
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
      (name, get) => Object.defineProperty(exports, name, { get }),
    );
    return exports;
  };
}

const now = 1_800_000_000_000;
const projects = [
  { id: 'red', name: 'Rouge', path: '/rouge', color: '#e5484d' },
  { id: 'plain', name: 'Sans couleur', path: '/plain', color: null },
];
const sessions = [
  {
    id: 's-red',
    projectId: 'red',
    agent: 'claude',
    title: 'Session rouge',
    status: 'waiting',
    attention: true,
    pendingFindings: 0,
    updatedAt: now,
    worktree: null,
  },
  {
    id: 's-plain',
    projectId: 'plain',
    agent: 'codex',
    title: 'Session neutre',
    status: 'idle',
    attention: true,
    pendingFindings: 0,
    updatedAt: now,
    worktree: null,
  },
];

const stub = () => null;
const store = {
  projects,
  sessions,
  extensions: [],
  connected: true,
  muted: false,
  setMuted() {},
  desktopNotif: false,
  setDesktopNotif() {},
  reorderProjects: async () => {},
};

const { ScopeTabs } = await (
  await compile('frame/ScopeTabs')
)({
  react,
  'react/jsx-runtime': jsx,
  '../Dialog.tsx': { Modal: stub },
  '../format.ts': format,
  '../NewProjectForm.tsx': { NewProjectForm: stub },
  '../route.ts': { go() {}, href: (path) => path },
  '../store.tsx': { useStore: () => store },
  '../async-action.ts': asyncAction,
  './scope.ts': scope,
});

const { AttentionList } = await (
  await compile('frame/AttentionList')
)({
  react,
  'react/jsx-runtime': jsx,
  '../AgentLabel.tsx': { AgentLabel: ({ agent }) => agent },
  '../format.ts': format,
  '../route.ts': { href: (path) => path },
  '../SessionEpicBadge.tsx': { SessionEpicBadge: stub },
  '../SessionMeta.tsx': {
    attentionTone: (session) => (session.status === 'waiting' ? 'waiting' : 'idle'),
    SessionAttention: stub,
  },
  '../StatusDot.tsx': { StatusDot: stub },
  '../store.tsx': { useStore: () => store },
  '../WorktreeLabel.tsx': { WorktreeLabel: stub },
});

test('la liste À traiter et l’onglet du projet portent la couleur du projet', () => {
  const attention = renderToStaticMarkup(
    react.createElement(AttentionList, { sessions, activeSessionId: null, now, onNavigate() {} }),
  );
  assert.match(attention, /<li class="attention-item colored" style="--project-color:#e5484d">/);
  assert.match(attention, /Session rouge/);
  assert.match(attention, /<li class="attention-item">/);
  assert.match(attention, /Session neutre/);

  const tabs = renderToStaticMarkup(react.createElement(ScopeTabs, { route: { kind: 'project', projectId: 'red' } }));
  assert.match(
    tabs,
    /<a class="scope-tab colored active alert waiting" style="--project-color:#e5484d" href="#\/p\/red"/,
  );
  assert.match(tabs, /<a class="scope-tab alert idle" href="#\/p\/plain"/);
  assert.doesNotMatch(tabs, /--project-color:[^"]*" href="#\/p\/plain"/);
});

test('un onglet de portée garde l’espace affiché et « Tous » ouvre le même espace pour tous les projets', () => {
  const inGit = renderToStaticMarkup(
    react.createElement(ScopeTabs, { route: { kind: 'project', projectId: 'red', space: 'git' } }),
  );
  assert.match(inGit, /href="#\/p\/plain\/git"/);
  assert.match(inGit, /<a class="scope-tab scope-tab-all" href="#\/git"/);
  assert.match(inGit, /<a class="scope-tab colored active alert waiting"[^>]*href="#\/p\/red\/git"/);

  const everyProject = renderToStaticMarkup(
    react.createElement(ScopeTabs, { route: { kind: 'home', space: 'tasks' } }),
  );
  assert.match(everyProject, /<a class="scope-tab scope-tab-all active" href="#\/tasks"[^>]*aria-current="page"/);
  assert.match(everyProject, /href="#\/p\/red\/tasks"/);

  // From a session, a tab opens the home of its project, not a space.
  const fromSession = renderToStaticMarkup(
    react.createElement(ScopeTabs, { route: { kind: 'session', sessionId: 's-red' } }),
  );
  assert.match(fromSession, /<a class="scope-tab colored active alert waiting"[^>]*href="#\/p\/red"/);
  assert.match(fromSession, /href="#\/p\/plain"/);
});

test('le fond teinté de la liste et la couleur de l’onglet lisent la même variable de couleur', async () => {
  const css = await readFile(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.attention-item\.colored \{[^}]*var\(--project-color\)/);
  const frame = await readFile(new URL('../web/src/frame/frame.css', import.meta.url), 'utf8');
  assert.match(frame, /\.scope-tab-swatch \{[^}]*background:\s*var\(--project-color\)/);
  assert.match(frame, /\.scope-tab\.active \{[^}]*inset 0 -2px 0 var\(--project-color, var\(--accent\)\)/);
});
