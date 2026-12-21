import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

// [SPEC-UI-15] No drop-down list on the desktop: a button group when the choices are known and fit on a line, a search
// field otherwise. The phone view (web/src/mobile) keeps the native selector. The files below still hold one; each
// lot removes its own and the list shrinks to nothing, a file that no longer holds one must leave it.
const STILL_TO_REPLACE = new Map([
  ['CouncilLaunch.tsx', 1],
  ['CouncilRunView.tsx', 1],
  ['Dialog.tsx', 1],
  ['Findings.tsx', 1],
  ['SessionTasks.tsx', 1],
  ['SlackWatches.tsx', 1],
  ['worktrees/IntegrateStep.tsx', 1],
  ['AdvisorSettings.tsx', 1],
]);
const ROOT = new URL('../web/src/', import.meta.url).pathname;

function sources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'mobile' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// Comments may name the element (« remplace un <select> »): only the code counts.
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const dropdowns = (text) => (withoutComments(text).match(/<select\b|<datalist\b/g) ?? []).length;

test('the desktop code holds a drop-down list only in the files still to replace, and each still holds it', () => {
  const found = new Map(
    sources(ROOT)
      .map((path) => [relative(ROOT, path), dropdowns(readFileSync(path, 'utf8'))])
      .filter(([, count]) => count > 0),
  );
  assert.deepEqual(
    Object.fromEntries([...found].sort()),
    Object.fromEntries([...STILL_TO_REPLACE].sort()),
    'a new <select> or <datalist> appeared, or a file that had one is clean: update the list of files still to replace',
  );
});

test('the backlog and the claim buttons have no drop-down list left', () => {
  for (const file of readdirSync(join(ROOT, 'backlog'))
    .map((name) => `backlog/${name}`)
    .concat('ClaimControls.tsx')) {
    assert.equal(dropdowns(readFileSync(join(ROOT, file), 'utf8')), 0, `${file} holds a drop-down list`);
  }
});
