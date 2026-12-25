import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path/posix';
import * as react from 'react';
import { moduleRunnerTransform, transformWithOxc } from 'vite';

export const h = react.createElement;

/**
 * Compiles one file of web/src in memory with the Vite transformer (no DOM, no bundler). The returned function runs the
 * module against the modules the test provides, each under the exact string the file imports.
 */
export async function compile(relativePath) {
  const url = new URL(`../../web/src/${relativePath}`, import.meta.url);
  const source = await readFile(url, 'utf8');
  const { code } = await transformWithOxc(source, url.pathname, { jsx: { runtime: 'automatic' } });
  const transformed = await moduleRunnerTransform(code, null, url.pathname, source);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction(
    '__vite_ssr_import__',
    '__vite_ssr_exportName__',
    '__vite_ssr_import_meta__',
    transformed.code,
  );
  const run = async (modules) => {
    const exports = {};
    await execute(
      (id) => {
        assert.ok(Object.hasOwn(modules, id), `Import inattendu : ${id}`);
        return modules[id];
      },
      (exported, get) => Object.defineProperty(exports, exported, { enumerable: true, get }),
      // `import.meta` of a file: its address, and no hot reload.
      { url: url.href, env: {} },
    );
    return exports;
  };
  // What the file imports at run time, as written in the file (type-only imports are gone).
  run.deps = transformed.deps;
  return run;
}

/**
 * A set of web/src files compiled from source, sharing their module instances: `load(path)` returns the exports of a
 * file with everything it imports from web/src compiled too, except the modules the test replaces. `stubs` maps a path
 * relative to web/src (`store.tsx`) to the exports that stand in for it. Stylesheets are empty; packages and the
 * files of shared/ are the real ones. `reactModule` replaces `react` everywhere.
 */
export function createTree(stubs = {}, reactModule = react) {
  const loaded = new Map();
  const resolve = async (specifier, from) => {
    if (specifier === 'react') return reactModule;
    if (!specifier.startsWith('.')) return import(specifier);
    if (specifier.endsWith('.css')) return {};
    const path = normalize(join(dirname(from), specifier));
    if (Object.hasOwn(stubs, path)) return stubs[path];
    if (path.startsWith('..')) return import(new URL(`../../web/src/${path}`, import.meta.url).href);
    return load(path);
  };
  const load = (path) => {
    if (!loaded.has(path))
      loaded.set(
        path,
        (async () => {
          const run = await compile(path);
          const modules = {};
          for (const specifier of run.deps) modules[specifier] = await resolve(specifier, path);
          return run(modules);
        })(),
      );
    return loaded.get(path);
  };
  return { load };
}

// Values `provide` gives to contexts for the components run as plain functions.
const provided = new WeakMap();

/** Sets what `useContext(context)` returns to a component run as a plain function under `fakeReact`. */
export function provide(context, value) {
  provided.set(context, value);
}

/**
 * `react` whose `useState` hands out `states` in call order (the initial value for a missing or undefined entry) and
 * records each update as `{ index, value }`: a component then runs as a plain function and its handlers can be
 * called. Memo, callback, ref and effect hooks work without a render, and `useContext` returns what `provide` set
 * (else the default value).
 * With `effects`, an effect runs as soon as it is declared (once, whatever its dependencies, cleanup ignored).
 */
export function fakeReact(states = [], { effects = false } = {}) {
  const runEffect = (callback) => {
    if (effects) callback();
  };
  const updates = [];
  let used = 0;
  let ids = 0;
  const fake = {
    ...react,
    useState(initial) {
      const index = used++;
      const given = index < states.length ? states[index] : undefined;
      const value = given !== undefined ? given : typeof initial === 'function' ? initial() : initial;
      return [
        value,
        (next) => {
          updates.push({ index, value: typeof next === 'function' ? next(value) : next });
        },
      ];
    },
    // The other hooks as a plain function call can run them: no memory between calls, no effect.
    useMemo: (compute) => compute(),
    useCallback: (callback) => callback,
    useRef: (initial) => ({ current: initial }),
    useEffect: runEffect,
    useLayoutEffect: runEffect,
    useInsertionEffect: runEffect,
    useContext: (context) => (provided.has(context) ? provided.get(context) : context._currentValue),
    useId: () => `id-${++ids}`,
  };
  return { react: fake, updates };
}

/** Elements of a tree returned by a component run as a function (host elements and unexpanded components). */
export function findAll(node, predicate, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found);
    return found;
  }
  if (node === null || typeof node !== 'object' || !('props' in node)) return found;
  if (predicate(node)) found.push(node);
  findAll(node.props.children, predicate, found);
  return found;
}

/** Text of a tree, the unexpanded components counting as nothing. */
export function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (node === null || typeof node !== 'object' || !('props' in node)) return '';
  return typeof node.type === 'function' ? '' : textOf(node.props.children);
}

/**
 * The tree that a component returns with every component in it run as a function too (its hooks under `fakeReact`), so
 * that only host nodes are left. `keep` lists components to leave as they are.
 */
export function expand(node, keep = []) {
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((child) => expand(child, keep));
  if (typeof node.type === 'function' && !keep.includes(node.type)) return expand(node.type(node.props), keep);
  return { ...node, props: { ...node.props, children: expand(node.props?.children, keep) } };
}

let helpIds = 0;

/**
 * `Help` for the components run as plain functions under `fakeReact` or another hook stub: the markup of the real one,
 * with an id from a counter in place of `useId` (tests/help.test.mjs checks that the two draw the same markup).
 */
export function HelpStub({ text, children, className }) {
  const id = `help-${++helpIds}`;
  return h(
    'span',
    {
      className: className === undefined ? 'help' : `help ${className}`,
      'data-help': true,
      tabIndex: 0,
      'aria-describedby': id,
    },
    children,
    h('span', { id, className: 'help-tip', role: 'tooltip', popover: 'manual' }, text),
  );
}

/**
 * Clicks a controlled checkbox of an expanded tree as React does in a browser: the box shows its new state only while
 * the handler runs, then goes back to the state it was rendered with. A handler that reads `event.target.checked`
 * later reads the old state.
 */
export function clickBox(box) {
  const target = { checked: !box.props.checked };
  box.props.onChange({ target });
  target.checked = box.props.checked;
}

/** Lets the promises a handler started settle before the test reads what it did. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));
