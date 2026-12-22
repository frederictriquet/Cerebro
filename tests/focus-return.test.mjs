import assert from 'node:assert/strict';
import { test } from 'node:test';
import { focusTarget } from '../web/src/focus-return.ts';
import { neighbourAfterHiding } from '../web/src/session-task-focus.ts';

// [SPEC-UI-1] [SPEC-UI-5] Where the focus goes when a window closes or a subtask leaves the list.
const body = { name: 'body' };
const opener = { name: 'opener' };
const main = { name: 'main' };
const facts = (change) => ({
  active: body,
  body,
  opener,
  openerUsable: true,
  activeInClosing: false,
  activeConnected: true,
  main,
  ...change,
});

test('a window that closes gives the focus back to the control that opened it', () => {
  assert.equal(focusTarget(facts({})), opener);
  assert.equal(focusTarget(facts({ active: null })), opener, 'nothing has the focus');
  const inside = { name: 'field of the window' };
  assert.equal(focusTarget(facts({ active: inside, activeInClosing: true })), opener, 'the window held it');
  assert.equal(focusTarget(facts({ active: inside, activeConnected: false })), opener, 'the element is removed');
});

test('without a usable opener the main content takes the focus', () => {
  assert.equal(focusTarget(facts({ opener: null })), main, 'opened by a shortcut with nothing focused');
  assert.equal(focusTarget(facts({ openerUsable: false })), main, 'the opener is gone or cannot take it');
  assert.equal(focusTarget(facts({ opener: null, main: null })), null, 'nothing to give it to');
});

test('the focus the person put elsewhere is left alone', () => {
  const elsewhere = { name: 'a field clicked meanwhile' };
  assert.equal(focusTarget(facts({ active: elsewhere })), null);
  assert.equal(focusTarget(facts({ active: elsewhere, opener: null })), null);
});

test('a subtask that leaves the list hands the focus to the next row, else the previous one', () => {
  assert.equal(neighbourAfterHiding(['a', 'b', 'c'], 'a'), 'b');
  assert.equal(neighbourAfterHiding(['a', 'b', 'c'], 'b'), 'c');
  assert.equal(neighbourAfterHiding(['a', 'b', 'c'], 'c'), 'b');
  assert.equal(neighbourAfterHiding(['a'], 'a'), null, 'the filter controls take it then');
  assert.equal(neighbourAfterHiding(['a', 'b'], 'z'), null);
});
