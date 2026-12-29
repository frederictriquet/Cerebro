import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

// What the window that removes the changes copied from the project asks of its reader, before the list of the files.
const { StartingPlan } = await createTree({
  'store.tsx': { useStore: () => ({ projects: [] }) },
  'ActivityStatus.tsx': { ActivityStatus: () => null },
  'Dialog.tsx': { Modal: () => null },
}).load('worktrees/StartingContentDialog.tsx');
const commit = { kind: 'target-commit', commit: '5a02181', subject: 'project edit' };
const step = (path, action, more = {}) => ({
  path,
  state: action === 'restore' ? 'inherited' : 'mixed',
  origin: commit,
  action,
  reason: null,
  diff: '',
  version: 'v1',
  ...more,
});
const render = (steps, targetUpdate = null) =>
  renderToStaticMarkup(
    h(StartingPlan, {
      plan: { steps, targetUpdate },
      target: 'master',
      confirmed: new Map(),
      disabled: false,
      onConfirm() {},
    }),
  );
/** The part shown without unfolding anything. */
const shown = (html) => html.replace(/<details>.*<\/details>/s, '');

test('nothing to review: it says to click, and the files are folded', () => {
  const html = render([step('a.ts', 'restore'), step('b.ts', 'separate')], { branch: 'refs/heads/master', commits: 3 });
  assert.match(shown(html), /Rien à examiner : cliquez sur « Retirer les changements recopiés »/);
  assert.match(html, /<summary>2 fichiers traités automatiquement<\/summary>/);
  assert.doesNotMatch(shown(html), /a\.ts|b\.ts/);
  assert.match(shown(html), /les 3 nouveaux commits de master/);
});

test('a file to review stays in view, with what to do about it', () => {
  const html = shown(render([step('a.ts', 'restore'), step('b.ts', 'keep', { reason: 'mêmes lignes' })]));
  assert.match(html, /1 fichier à examiner/);
  assert.match(html, /<code>b\.ts<\/code>/);
  assert.match(html, /type="checkbox"/);
  assert.doesNotMatch(html, /Rien à examiner|a\.ts/);
});

test('copied changes that exist nowhere else are announced as lost', () => {
  const html = shown(render([step('a.ts', 'restore', { origin: null, reason: 'que dans cette copie' })]));
  assert.match(html, /supprime définitivement/);
  assert.match(html, /<code>a\.ts<\/code>/);
  assert.doesNotMatch(html, /Rien à examiner/);
});
