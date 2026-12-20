import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as types from '../shared/types.ts';
import * as format from '../web/src/format.ts';
import * as repositories from '../web/src/git/repositories.ts';

// [SPEC-UI-8] What the Git space reads from the server and the folder the editor opens, compiled in memory with the
// Vite transformer: no DOM, no server.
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
      (exportName, get) => Object.defineProperty(exports, exportName, { get }),
    );
    return exports;
  };
}

// The answers of `api(path)` by project; a function throws, a value is the parsed JSON body.
const answers = new Map();
const paths = [];
// What `useProjectGits` asked the polling hook for, and what it reported to the store.
const polling = { load: null, interval: null, options: null };
const reported = [];
const { readAll, readGit, readGitPreviews, useProjectGits } = await (
  await compile('git/useProjectGits', 'ts')
)({
  react,
  '../../../shared/types.ts': types,
  '../api.ts': {
    api: async (path) => {
      paths.push(path);
      const id = path.split('/')[3];
      const answer = answers.get(id);
      if (typeof answer === 'function') throw answer();
      return answer;
    },
  },
  '../format.ts': format,
  '../polling.tsx': {
    usePolling: (load, interval, options) => {
      Object.assign(polling, { load, interval, options });
      return async () => {};
    },
  },
  '../store.tsx': {
    useStore: () => ({ gitSyncVersion: 0, reportProjectBehind: (id, behind) => reported.push([id, behind]) }),
  },
  './repositories.ts': repositories,
});
const { copyEditor, projectEditor } = await (
  await compile('CodeEditor')
)({
  react,
  'react/jsx-runtime': jsx,
  './api.ts': { api: async () => null, apiBase: () => '' },
  './format.ts': format,
});

const clean = { repository: true, branch: 'main', dirty: 0, ahead: 0, behind: 0, hasCommits: true, hasUpstream: true };

test('readGit rend l’état Git d’un projet, ou la raison pour laquelle il n’a pas pu être lu', async () => {
  answers.set('ok', clean);
  assert.deepEqual(await readGit('ok'), { git: clean, error: null });
  answers.set('bad', { branch: 12 });
  assert.deepEqual(await readGit('bad'), { git: null, error: 'Réponse Git invalide' });
  answers.set('down', () => new Error('Dépôt hors de portée'));
  assert.deepEqual(await readGit('down'), { git: null, error: 'Dépôt hors de portée' });
  answers.set('odd', () => 'texte');
  assert.deepEqual(await readGit('odd'), { git: null, error: 'Lecture Git impossible' });
});

test('readGitPreviews demande les listes de commits voulues, et refuse une réponse invalide', async () => {
  answers.set('prev', clean);
  paths.length = 0;
  assert.deepEqual(await readGitPreviews('prev', { push: true, pull: true }), clean);
  await readGitPreviews('prev', { push: true, pull: false });
  await readGitPreviews('prev', { push: false, pull: true });
  await readGitPreviews('prev', { push: false, pull: false });
  assert.deepEqual(paths, [
    '/api/projects/prev/git?commits=true&incoming=true',
    '/api/projects/prev/git?commits=true',
    '/api/projects/prev/git?incoming=true',
    '/api/projects/prev/git',
  ]);
  answers.set('prev-bad', { branch: 12 });
  await assert.rejects(readGitPreviews('prev-bad', { push: true, pull: false }), /Réponse Git invalide/);
  answers.set('prev-down', () => new Error('Dépôt hors de portée'));
  await assert.rejects(readGitPreviews('prev-down', { push: false, pull: true }), /Dépôt hors de portée/);
});

test('readAll lit chaque projet, quatre à la fois au plus, et un échec n’arrête pas les autres', async () => {
  const ids = Array.from({ length: 9 }, (_, index) => `p${index}`);
  let inFlight = 0;
  let peak = 0;
  const read = async (id) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setImmediate(resolve));
    inFlight -= 1;
    return id === 'p3' ? { git: null, error: 'illisible' } : { git: { ...clean, branch: id }, error: null };
  };
  const states = await readAll(ids, read);
  assert.deepEqual(Object.keys(states).sort(), [...ids].sort());
  assert.equal(states.p3.error, 'illisible');
  assert.equal(states.p8.git.branch, 'p8');
  assert.equal(peak, 4, 'four at a time unless told otherwise');
  peak = 0;
  await readAll(ids, read, 2);
  assert.equal(peak, 2);
  assert.deepEqual(await readAll([], read), {});
  assert.equal(typeof useProjectGits, 'function');
});

test('chaque lecture du tableau dit aux onglets combien de commits tirer, comme le fait leur propre relevé', () => {
  const Probe = () => {
    useProjectGits([{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }, { id: 'p4' }]);
    return null;
  };
  renderToStaticMarkup(react.createElement(Probe));
  assert.equal(polling.interval, 15_000);
  reported.length = 0;
  polling.options.onData({
    p1: { git: { ...clean, behind: 3 }, error: null },
    p2: { git: null, error: 'illisible' },
    p3: { git: { ...clean, branch: null, behind: 2 }, error: null },
    p4: { git: { ...clean, behind: undefined }, error: null },
  });
  assert.deepEqual(reported, [
    ['p1', 3],
    ['p3', 0],
    ['p4', 0],
  ]);
});

test('l’éditeur s’ouvre sur le dossier d’un projet ou sur celui d’une copie de l’inventaire', () => {
  assert.deepEqual(projectEditor({ id: 'p1', name: 'Fournil', path: '/projets/fournil' }), {
    key: 'p1',
    endpoint: '/api/projects/p1/vscode',
    name: 'Fournil',
    path: '/projets/fournil',
  });
  assert.deepEqual(copyEditor({ id: 'wt-7', path: '/copies/grille' }, 'Grille hebdomadaire'), {
    key: 'wt-7',
    endpoint: '/api/worktrees/wt-7/vscode',
    name: 'Grille hebdomadaire',
    path: '/copies/grille',
  });
});
