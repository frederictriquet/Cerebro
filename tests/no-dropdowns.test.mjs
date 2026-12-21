import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

// [SPEC-UI-15] No drop-down list on the desktop: a button group when the choices are known and fit on a line, a search
// field otherwise. The phone view (web/src/mobile) keeps the native selector of the phone.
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

test('the desktop code holds no drop-down list: no <select> and no <datalist>', () => {
  const found = sources(ROOT)
    .map((path) => [relative(ROOT, path), dropdowns(readFileSync(path, 'utf8'))])
    .filter(([, count]) => count > 0);
  assert.deepEqual(found, [], 'a button group or a search field (PickerField, SearchPicker) replaces a drop-down list');
});
