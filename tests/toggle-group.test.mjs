import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, findAll, h } from './fixtures/component-harness.mjs';

// A group of buttons that are each pressed or not, where `ChoiceGroup` keeps one: the « Statut » filter of the Liste
// ([SPEC-DP-3]).

const { ToggleGroup } = await createTree({}).load('ToggleGroup.tsx');
const options = [
  { value: 'a', label: 'A (2)' },
  { value: 'b', label: 'B', title: 'Bee' },
];

test('each button of a toggle group says whether it is pressed, the group names itself', () => {
  const html = renderToStaticMarkup(
    h(ToggleGroup, { label: 'Statut', compact: true, options, pressed: new Set(['a']), onToggle() {} }),
  );
  assert.equal(
    html,
    '<div class="choice-group compact" role="group" aria-label="Statut">' +
      '<button type="button" aria-pressed="true" class="choice checked">A (2)</button>' +
      '<button type="button" aria-pressed="false" class="choice" title="Bee">B</button></div>',
  );
  const plain = renderToStaticMarkup(
    h(ToggleGroup, { label: 'Statut', options, pressed: new Set(['a', 'b']), onToggle() {} }),
  );
  assert.match(plain, /^<div class="choice-group" role="group"/);
  assert.equal(plain.match(/aria-pressed="true"/g).length, 2, 'several can be pressed at once');
});

test('a click on a button of a toggle group hands over its value, and changes nothing else', () => {
  const seen = [];
  const tree = ToggleGroup({ label: 'Statut', options, pressed: new Set(), onToggle: (value) => seen.push(value) });
  const buttons = findAll(tree, (node) => node.type === 'button');
  assert.equal(buttons.length, 2);
  buttons[1].props.onClick();
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  assert.deepEqual(seen, ['b', 'a', 'b']);
});
