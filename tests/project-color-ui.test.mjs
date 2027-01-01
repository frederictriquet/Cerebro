import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as asyncAction from '../web/src/async-action.ts';
import * as attentionItems from '../web/src/attention-items.ts';
import * as format from '../web/src/format.ts';
import * as scope from '../web/src/frame/scope.ts';
import * as routeModule from '../web/src/route.ts';
import * as sessionsModel from '../web/src/sessions/model.ts';
import * as backlog from '../shared/backlog.ts';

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
    attentionDetail: null,
    attentionReason: null,
    pendingFindings: 0,
    epic: null,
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
    attentionDetail: null,
    attentionReason: null,
    pendingFindings: 0,
    epic: null,
    updatedAt: now,
    worktree: null,
  },
];

const stub = () => null;
const store = {
  projects,
  tasks: [],
  sessions,
  extensions: [],
  connected: true,
  muted: false,
  setMuted() {},
  desktopNotif: false,
  setDesktopNotif() {},
  reorderProjects: async () => {},
  markSeen: async () => {},
  sendSessionInput: async () => {},
  importFindings: async () => {},
};

const { ScopeTabs } = await (
  await compile('frame/ScopeTabs')
)({
  react,
  'react/jsx-runtime': jsx,
  '../Dialog.tsx': { Modal: stub },
  '../format.ts': format,
  '../keys.ts': { MODIFIER_HINT: '⌘' },
  '../NewProjectForm.tsx': { NewProjectForm: stub },
  '../route.ts': { go() {}, href: (path) => path },
  '../sessions/model.ts': sessionsModel,
  '../store.tsx': { useStore: () => store },
  '../async-action.ts': asyncAction,
  './scope.ts': scope,
});

const { AttentionRow } = await (
  await compile('attention/AttentionRow')
)({
  react,
  'react/jsx-runtime': jsx,
  '../AgentLabel.tsx': { AgentLabel: ({ agent }) => agent },
  '../AttentionDetail.tsx': { PermissionKeys: stub, QuestionsForm: stub, ValidateStepButton: stub },
  '../api.ts': { apiParsed: async () => [], apiPath: String.raw },
  '../attention-items.ts': attentionItems,
  '../format.ts': format,
  '../Markdown.tsx': { Markdown: stub },
  '../QuotaProposalNotice.tsx': { QuotaProposalNotice: stub },
  '../pipeline/QuestionRow.tsx': { QuestionRow: stub },
  '../pipeline/pipeline.css': {},
  './DeleteTask.tsx': { DeleteTask: () => null },
  '../route.ts': { href: (path) => path, scopeHash: routeModule.scopeHash },
  '../StatusDot.tsx': { StatusDot: stub },
  '../store.tsx': { useStore: () => store },
  '../../../shared/backlog.ts': backlog,
});

test('le panneau À traiter et l’onglet du projet portent la couleur du projet', () => {
  const row = (session) =>
    renderToStaticMarkup(
      react.createElement(AttentionRow, {
        item: { session, kind: 'turn', run: null, since: session.updatedAt },
        project: projects.find((project) => project.id === session.projectId),
        now,
        active: false,
        onNavigate() {},
        onStepValidated: async () => {},
      }),
    );
  const red = row(sessions[0]);
  assert.match(red, /<li class="at-row turn colored" style="--project-color:#e5484d" data-kind="turn">/);
  assert.match(red, /Session rouge/);
  const plain = row(sessions[1]);
  assert.match(plain, /<li class="at-row turn" data-kind="turn">/);
  assert.match(plain, /Session neutre/);

  const tabs = renderToStaticMarkup(react.createElement(ScopeTabs, { route: { kind: 'project', projectId: 'red' } }));
  assert.match(
    tabs,
    /<a class="scope-tab colored active alert waiting" style="--project-color:#e5484d" href="#\/p\/red"/,
  );
  assert.match(tabs, /<a class="scope-tab alert idle" href="#\/p\/plain"/);
  assert.doesNotMatch(tabs, /--project-color:[^"]*" href="#\/p\/plain"/);
});

test('[SPEC-PL-7] the tabs do not count the closed sessions of the sub-tasks', () => {
  const [red] = sessions;
  const closed = { ...red, id: 's-closed', status: 'exited', attention: false, subtaskId: 'st1' };
  store.sessions = [...sessions, closed];
  try {
    const tabs = renderToStaticMarkup(react.createElement(ScopeTabs, { route: { kind: 'home' } }));
    const counts = [...tabs.matchAll(/class="scope-tab-count"[^>]*>(\d+)</g)].map((match) => match[1]);
    assert.deepEqual(counts, ['2', '1', '1'], '« Tous », then each project');
  } finally {
    store.sessions = sessions;
  }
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
  const panel = await readFile(new URL('../web/src/attention/attention.css', import.meta.url), 'utf8');
  assert.match(panel, /\.at-row\.colored \{[^}]*var\(--project-color\)/);
  const frame = await readFile(new URL('../web/src/frame/frame.css', import.meta.url), 'utf8');
  assert.match(frame, /\.scope-tab-swatch \{[^}]*background:\s*var\(--project-color\)/);
  assert.match(frame, /\.scope-tab\.active \{[^}]*inset 0 -2px 0 var\(--project-color, var\(--accent\)\)/);
});
