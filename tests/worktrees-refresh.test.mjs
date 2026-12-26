import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as shared from '../shared/worktrees.ts';
import * as format from '../web/src/format.ts';
import * as model from '../web/src/worktrees/model.ts';
import { view } from './fixtures/worktree-view.mjs';
import { HelpStub } from './fixtures/component-harness.mjs';
const helpModule = { Help: HelpStub };

// [SPEC-UI-8] [SPEC-UI-4] The copies of the Git space and the copies counted by the rail, the home strip and its panel
// come from two readings: the panel of the Git space refreshes both, so the numbers follow what is done to a copy.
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

const stub = (name) => () => ({ type: 'i', props: { 'data-stub': name } });
const CopiesTable = stub('table');
const OtherWorktrees = stub('other');
const calls = [];
const inventoryArguments = [];
let inventoryWorktrees = [view()];
let sessions = [];
let mounted = null;
const { Worktrees, placeInspector } = await (
  await compile('worktrees/Worktrees')
)({
  // Hooks run with their initial state: the component is called as a plain function and its tree read.
  react: {
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    // `mounted`: refs kept from one render to the next, and the effects of the last one, for a test that renders twice.
    useRef: (current) => (mounted === null ? { current } : (mounted.refs[mounted.next++] ??= { current })),
    useEffect: (effect) => void mounted?.effects.push(effect),
  },
  'react/jsx-runtime': jsx,
  'react-dom': { createPortal: (child, host) => ({ type: 'portal', props: { host: host.name, children: child } }) },
  '../../../shared/worktrees.ts': shared,
  '../api.ts': {
    api: async () => ({}),
    apiBase: () => 'https://machine.test',
    apiParsed: async () => ({}),
    ApiError: class ApiError extends Error {},
  },
  '../async-action.ts': {
    useAsyncAction: (fn) => ({ run: (...args) => fn(...args), busy: false, error: null, setError() {} }),
  },
  '../AutomaticCommitDialog.tsx': { AutomaticCommitDialog: stub('commit-dialog') },
  '../ChoiceGroup.tsx': { ChoiceGroup: stub('choices') },
  '../format.ts': format,
  '../git/CopiesTable.tsx': { CopiesTable },
  '../git/CopyInspector.tsx': { CopyInspector: stub('inspector') },
  '../Help.tsx': helpModule,
  '../integrations/integration-api.ts': {
    resolveConflicts: async (id) => void calls.push(`resolve ${id}`),
    validateIntegration: async (id) => {
      calls.push(`validate ${id}`);
      return null;
    },
  },
  '../integrations/context.ts': {
    useIntegrations: () => ({ pending: [], refresh: async () => void calls.push('integrations reading') }),
  },
  '../store.tsx': { useStore: () => ({ projects: [], updateProject() {}, sessions }) },
  '../worktrees.css': {},
  './CleanedHistory.tsx': { CleanedHistory: stub('history') },
  './ConfirmationDialog.tsx': { ConfirmationDialog: stub('confirmation') },
  './CopiesToIntegrate.tsx': {
    useRefreshCopiesToIntegrate: () => async () => {
      calls.push('shared reading');
    },
  },
  './model.ts': model,
  './OtherWorktrees.tsx': { OtherWorktrees },
  './StartingContentDialog.tsx': { StartingContentDialog: stub('starting-content') },
  './useWorktreeInventory.ts': {
    useWorktreeInventory: (...args) => {
      inventoryArguments.push(args);
      return {
        inventory: { worktrees: inventoryWorktrees, cleaned: [], errors: [] },
        loadError: null,
        refresh: async () => {
          calls.push('scope reading');
        },
        forget: async () => {},
      };
    },
  },
});

function* walk(node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child);
    return;
  }
  if (node === null || typeof node !== 'object') return;
  yield node;
  yield* walk(node.props?.children);
}
const textOf = (node) =>
  Array.isArray(node)
    ? node.map(textOf).join('')
    : node !== null && typeof node === 'object'
      ? textOf(node.props?.children)
      : typeof node === 'string' || typeof node === 'number'
        ? String(node)
        : '';

/** The tree of the panel for a project, as its first render draws it. */
function panel(props = {}) {
  const element = Worktrees({ projectId: 'p1', workspaceMode: 'isolated', onEditor() {}, ...props });
  return element.type(element.props);
}

test('the panel of the Git space reads the copies of its scope, and « Actualiser » reads the shared count too', () => {
  calls.length = 0;
  inventoryArguments.length = 0;
  const tree = panel();
  assert.deepEqual(inventoryArguments, [['/api/projects/p1/worktrees', 'https://machine.test', 'p1']]);
  const refresh = [...walk(tree)].find((node) => node.type === 'button' && textOf(node) === 'Actualiser');
  assert.ok(refresh, 'the panel has its « Actualiser » button');
  refresh.props.onClick();
  // Both readings are started at once; neither waits for the other.
  assert.deepEqual(calls.toSorted(), ['integrations reading', 'scope reading', 'shared reading']);
});

test('[SPEC-UI-8] the inspector goes to the column of the Git space when there is one, else it stays beside the table', () => {
  const inspector = { type: 'i', props: { 'data-stub': 'inspector' } };
  assert.equal(placeInspector(inspector, null), inspector, 'no column: the element itself, drawn beside the table');
  const host = { name: 'git-side' };
  assert.deepEqual(placeInspector(inspector, host), {
    type: 'portal',
    props: { host: 'git-side', children: inspector },
  });
});

test('the panel of every project reads the inventory of the machine', () => {
  inventoryArguments.length = 0;
  panel({ projectId: undefined, workspaceMode: undefined });
  assert.deepEqual(inventoryArguments, [['/api/worktrees', 'https://machine.test', undefined]]);
});

test('the table lists the copies of conversations, the rows that the badge, the strip and the home panel count', () => {
  inventoryWorktrees = [
    view({ id: 'copy' }),
    view({ id: 'primary', primary: true }),
    view({ id: 'foreign', managed: false }),
    view({ id: 'second' }),
  ];
  try {
    const tree = [...walk(panel())];
    const table = tree.find((node) => node.type === CopiesTable);
    const other = tree.find((node) => node.type === OtherWorktrees);
    assert.deepEqual(
      table.props.copies.map((copy) => copy.id),
      ['copy', 'second'],
    );
    assert.deepEqual(
      other.props.other.map((copy) => copy.id),
      ['primary', 'foreign'],
    );
  } finally {
    inventoryWorktrees = [view()];
  }
});

test('[SPEC-WS-2] integrating the copy of a task to validate is « Valider », without the confirmation of a merge', async () => {
  const table = [...walk(panel())].find((node) => node.type === CopiesTable);
  calls.length = 0;
  const run = { id: 'r1', status: 'to-validate', review: false, reason: null };
  await table.props.actions.prepare(view({ taskRun: run }), 'merge');
  assert.equal(calls[0], 'validate r1');
  calls.length = 0;
  await table.props.actions.resolve(view({ id: 'copy-9' }));
  assert.equal(calls[0], 'resolve copy-9');
});

test('[SPEC-UI-8] the rows are read again when a session at work in a copy changes state, not at each render', () => {
  mounted = { refs: [], next: 0, effects: [] };
  const render = (status) => {
    sessions = [
      { id: 's5', status, subtaskId: 'st5' },
      { id: 'elsewhere', status, subtaskId: null },
    ];
    Object.assign(mounted, { next: 0, effects: [] });
    calls.length = 0;
    panel();
    for (const effect of mounted.effects) effect();
    return calls.length;
  };
  try {
    assert.equal(render('running'), 0);
    assert.equal(render('running'), 0);
    assert.equal(render('waiting'), 1);
    assert.equal(render('exited'), 1);
  } finally {
    mounted = null;
    sessions = [];
  }
});
