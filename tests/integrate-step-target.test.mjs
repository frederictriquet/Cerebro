import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, findAll, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-15] The target branch of an integration: a search field over the open folders, not a drop-down list. The step
// runs as a plain function; the search field stays unexpanded, so that its props can be read and its handler called.

const { IntegrateStep, targetLabel } = await createTree().load('worktrees/IntegrateStep.tsx');

const targets = [
  { branch: 'refs/heads/master', path: '/ateliers/fournil' },
  { branch: 'refs/heads/saison', path: '/ateliers/fournil-saison' },
];
const view = (over = {}) => ({
  session: { title: 'Pétrir la pâte' },
  sessionTitle: null,
  createdAt: 0,
  targetBranch: 'refs/heads/master',
  targetPath: '/ateliers/fournil',
  targets,
  integration: 'pending',
  ahead: 2,
  behind: 0,
  mergeBlockers: [],
  ...over,
});
const step = (over = {}, actions = {}, props = {}) =>
  IntegrateStep({
    view: view(over),
    plan: { integrate: 'todo' },
    target: 'master',
    disabled: false,
    integrateTitle: 'Intégrer',
    actions: { chooseTarget: async () => {}, prepare: async () => {}, ...actions },
    ...props,
  });
const picker = (tree) =>
  findAll(tree, (node) => typeof node.type === 'function' && node.type.name === 'PickerField')[0];

test('the field names the target branch and lists the branches of the open folders with their path', () => {
  const tree = step();
  const { props } = picker(tree);
  assert.equal(props.label, 'Branche cible');
  assert.equal(props.value, 'master');
  assert.equal(props.title, 'Branche cible de Pétrir la pâte', 'the copy is named: several copies share the page');
  assert.deepEqual(props.items, [
    { id: 'refs/heads/master', label: 'master', detail: '/ateliers/fournil' },
    { id: 'refs/heads/saison', label: 'saison', detail: '/ateliers/fournil-saison' },
  ]);
  assert.equal(props.disabled, false);
  assert.deepEqual(
    findAll(tree, (node) => node.type === 'select' || node.type === 'label'),
    [],
  );
});

test('a target whose folder is not open, or no target yet, is said by the field', () => {
  assert.equal(targetLabel(view({ targetBranch: 'refs/heads/archive' })), 'archive (dossier non ouvert)');
  assert.equal(targetLabel(view({ targetBranch: null })), 'Choisir une branche');
  assert.equal(targetLabel(view()), 'master');
  assert.equal(picker(step({ targetBranch: null })).props.value, 'Choisir une branche');
  // The branch that holds no open folder is not offered: only a folder can receive the merge.
  assert.deepEqual(
    picker(step({ targetBranch: 'refs/heads/archive' })).props.items.map((item) => item.id),
    ['refs/heads/master', 'refs/heads/saison'],
  );
});

test('picking another branch makes it the target of this copy', () => {
  const chosen = [];
  const current = view();
  const tree = IntegrateStep({
    view: current,
    plan: { integrate: 'todo' },
    target: 'master',
    disabled: false,
    integrateTitle: '',
    actions: { chooseTarget: async (...args) => chosen.push(args) },
  });
  picker(tree).props.onPick({ id: 'refs/heads/saison' });
  assert.deepEqual(chosen, [[current, 'refs/heads/saison']]);
});

test('picking the branch that is already the target asks for nothing', () => {
  const chosen = [];
  picker(step({}, { chooseTarget: async (...args) => chosen.push(args) })).props.onPick({ id: 'refs/heads/master' });
  assert.deepEqual(chosen, []);
});

test('the field is frozen while an action of the copy runs', () => {
  assert.equal(picker(step({}, {}, { disabled: true })).props.disabled, true);
});

test('the rest of the step is unchanged: the commits to integrate and the button', () => {
  const tree = step();
  const lines = findAll(tree, (node) => node.type === 'p').map(textOf);
  assert.deepEqual(lines, ['Les 2 commits seront intégrés par un merge dans /ateliers/fournil.']);
  assert.equal(findAll(tree, (node) => node.type === 'button' && node.props.className.includes('primary')).length, 1);
});
