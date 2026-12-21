import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
  const execute = new AsyncFunction('__vite_ssr_import__', '__vite_ssr_exportName__', transformed.code);
  return async (modules) => {
    const exports = {};
    await execute(
      (id) => {
        assert.ok(Object.hasOwn(modules, id), `Import inattendu : ${id}`);
        return modules[id];
      },
      (exported, get) => Object.defineProperty(exports, exported, { enumerable: true, get }),
    );
    return exports;
  };
}

/**
 * `react` whose `useState` hands out `states` in call order (then the initial value) and records each update as
 * `{ index, value }`: a component then runs as a plain function and its handlers can be called.
 */
export function fakeReact(states = []) {
  const updates = [];
  let used = 0;
  const fake = {
    ...react,
    useState(initial) {
      const index = used++;
      const value = index < states.length ? states[index] : typeof initial === 'function' ? initial() : initial;
      return [
        value,
        (next) => {
          updates.push({ index, value: typeof next === 'function' ? next(value) : next });
        },
      ];
    },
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

/** Lets the promises a handler started settle before the test reads what it did. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));
