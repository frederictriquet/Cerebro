import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createTree, fakeReact, findAll, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-15] Where the tasks of a findings report go: two buttons instead of a drop-down list. The component runs as
// a plain function; the group of buttons stays unexpanded, so that its props can be read and its handler called.

const stubs = {
  'api.ts': { publishFindingsReport: async () => {} },
  'route.ts': { href: (path) => path },
  'store.tsx': { useStore: () => ({ epics: [], importFindings: async () => {} }) },
};
const { DestinationChoice } = await createTree(stubs, fakeReact().react).load('Findings.tsx');

const epic = { id: 'e1', title: 'Refonte du four' };
const group = (tree) => findAll(tree, (node) => typeof node.type === 'function' && node.type.name === 'ChoiceGroup')[0];

test('with a source epic, two buttons: after its steps, or a new epic', () => {
  const picked = [];
  const tree = DestinationChoice({
    sourceEpic: epic,
    destination: 'e1',
    disabled: false,
    onChange: (next) => picked.push(next),
  });
  const { props } = group(tree);
  assert.equal(props.label, 'Destination des tâches');
  assert.equal(props.value, 'e1');
  assert.deepEqual(props.options, [
    { value: 'e1', label: 'À la suite de l’epic «\u00a0Refonte du four\u00a0»' },
    { value: '', label: 'Nouvel epic' },
  ]);
  assert.equal(props.disabled, false);
  assert.equal(tree.type, 'div', 'a div, not a label: a click on the caption must not reach the first button');
  assert.deepEqual(
    findAll(tree, (node) => node.type === 'select' || node.type === 'label'),
    [],
  );
  assert.equal(textOf(findAll(tree, (node) => node.props.className === 'field-label')[0]), 'Destination des tâches');

  props.onChange('');
  assert.deepEqual(picked, [null], 'a new epic is no epic: null');
});

test('the new epic is the checked button when no destination is set, and choosing the epic gives its id', () => {
  const picked = [];
  const { props } = group(
    DestinationChoice({ sourceEpic: epic, destination: null, disabled: true, onChange: (next) => picked.push(next) }),
  );
  assert.equal(props.value, '');
  assert.equal(props.disabled, true);
  props.onChange('e1');
  assert.deepEqual(picked, ['e1']);
});

test('choosing what is already chosen changes nothing', () => {
  const picked = [];
  const onChange = (next) => picked.push(next);
  group(DestinationChoice({ sourceEpic: epic, destination: 'e1', disabled: false, onChange })).props.onChange('e1');
  group(DestinationChoice({ sourceEpic: epic, destination: null, disabled: false, onChange })).props.onChange('');
  assert.deepEqual(picked, []);
});

test('without a source epic there is nothing to choose: the line says the tasks go to a new epic', () => {
  const tree = DestinationChoice({ sourceEpic: undefined, destination: null, disabled: false, onChange() {} });
  assert.equal(tree.type, 'p');
  assert.equal(textOf(tree), 'Destination des tâches : nouvel epic');
  assert.equal(group(tree), undefined);
});

test('the panel uses it for a report that has no epic yet, and the choice is kept per report', async () => {
  const source = await readFile(new URL('../web/src/Findings.tsx', import.meta.url), 'utf8');
  assert.match(source, /<DestinationChoice\s+sourceEpic=\{sourceEpic\}\s+destination=\{destination\}/);
  assert.match(source, /setDestinations\(\(previous\) => \(\{ \.\.\.previous, \[report\.id\]: next \}\)\)/);
  assert.doesNotMatch(source, /<select|<datalist/);
});
