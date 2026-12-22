import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as refusal from '../web/src/input-refusal.ts';
import * as useLatest from '../web/src/use-latest.ts';

// [SPEC-UI-5] The field « Envoyer un message » tells why the server did not write a message, and gives it back.
async function compile(name, modules) {
  const url = new URL(`../web/src/${name}.tsx`, import.meta.url);
  const source = await readFile(url, 'utf8');
  const { code } = await transformWithOxc(source, url.pathname, { jsx: { runtime: 'automatic' } });
  const transformed = await moduleRunnerTransform(code, null, url.pathname, source);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('__vite_ssr_import__', '__vite_ssr_exportName__', transformed.code);
  const exports = {};
  await execute(
    (id) => {
      assert.ok(Object.hasOwn(modules, id), `Import inattendu : ${id}`);
      return modules[id];
    },
    (exported, get) => Object.defineProperty(exports, exported, { get }),
  );
  return exports;
}

const { QuickReply } = await compile('QuickReply', {
  react,
  'react/jsx-runtime': jsx,
  './api.ts': { uploadImage: async () => '' },
  './attachments.tsx': {
    AttachmentStrip: () => null,
    useAttachedField: () => ({
      images: { pending: false, expand: (text) => text, reset() {} },
      attach() {},
      fieldProps: {},
      stripProps: {},
    }),
  },
  './input-refusal.ts': refusal,
  './session-files.ts': { appendToMessage: (current, added) => `${current}${added}` },
  './use-latest.ts': useLatest,
});

const render = (props) =>
  renderToStaticMarkup(
    react.createElement(QuickReply, {
      sessionId: 's1',
      disabled: false,
      refusal: null,
      send: () => true,
      insert: null,
      onInserted() {},
      ...props,
    }),
  );

const REASON = 'le terminal de la session n’est plus actif (processus arrêté, session terminée ou serveur redémarré)';

test('the field says why the server did not write, as an alert under it', () => {
  assert.doesNotMatch(render({}), /Non envoyé/);
  const html = render({ refusal: refusal.nextRefusal(null, REASON) });
  assert.match(
    html,
    /<p class="form-error" role="alert">Non envoyé : le terminal de la session n’est plus actif \(processus arrêté, session terminée ou serveur redémarré\)\.<\/p>/,
  );
});

test('the refusals are counted, so that the same cause told twice is told twice', () => {
  const first = refusal.nextRefusal(null, REASON);
  const second = refusal.nextRefusal(first, REASON);
  assert.deepEqual([first.count, second.count], [1, 2]);
  assert.equal(refusal.refusalNote(first, 0), `Non envoyé : ${REASON}.`);
  assert.equal(refusal.refusalNote(first, 1), null, 'the person went on typing');
  assert.equal(refusal.refusalNote(second, 1), `Non envoyé : ${REASON}.`, 'a new refusal comes after');
  assert.equal(refusal.refusalNote(null, 0), null);
});

test('a refused message comes back into an empty field, and never over something written since', () => {
  assert.equal(refusal.fieldAfterRefusal('', 'Peux-tu relancer ?'), 'Peux-tu relancer ?');
  assert.equal(refusal.fieldAfterRefusal('autre chose', 'Peux-tu relancer ?'), 'autre chose');
  assert.equal(refusal.fieldAfterRefusal('', null), '');
});
