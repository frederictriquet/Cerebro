import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// A Chrome started on a throwaway HOME has no keychain: on macOS it makes the system open a « Trousseau introuvable »
// window. Every launch of Chrome in the repository passes --use-mock-keychain.
test('the headless Chrome of the tests uses a mock keychain and a throwaway profile', () => {
  const source = readFileSync(new URL('./fixtures/headless-chrome.mjs', import.meta.url), 'utf8');
  assert.match(source, /'--use-mock-keychain'/);
  assert.match(source, /'--headless=new'/);
  assert.match(source, /--user-data-dir=\$\{profile\}/);
});
