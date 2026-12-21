import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] The entry of a task for a command of the project: the command, the description, the epic, the closing
// rule, and the configuration of the commands. The real component runs; the store and the network are replaced.

const world = { responses: new Map(), calls: [], fail: null };
const stubs = {
  'store.tsx': {
    useStore: () => ({
      createTask: async (...args) => {
        world.calls.push(['createTask', ...args]);
        if (world.fail) throw new Error(world.fail);
        return {};
      },
    }),
  },
  'api.ts': {
    // The answer goes through the parser the component gives, as on the real network.
    apiParsed: async (path, parser, init) => {
      world.calls.push(['api', init?.method ?? 'GET', path, init?.body]);
      const response = world.responses.get(`${init?.method ?? 'GET'} ${path}`);
      if (response instanceof Error) throw response;
      return parser(response);
    },
  },
  'PickerField.tsx': {
    PickerField: (props) => h('div', { 'data-fn': 'picker', 'data-label': props.label, 'data-value': props.value }),
  },
  'backlog/EpicChoice.tsx': {
    EpicChoice: (props) => h('span', { 'data-fn': 'epic-choice', 'data-value': props.value }),
  },
};
const command = (id, name) => ({
  id,
  projectId: 'p',
  name,
  executable: 'make',
  args: ['all'],
  cwd: '.',
  timeoutSeconds: 60,
});

// The useState calls of CommandTasks, in order.
const STATES = ['commands', 'raw', 'autoComplete', 'loaded', 'selected', 'text', 'error'];
const statesOf = (named) => STATES.map((name) => named[name]);
const changes = (updates) => updates.map(({ index, value }) => [STATES[index], value]);

async function load(named = {}, { effects = false } = {}) {
  world.calls.length = 0;
  world.fail = null;
  const fake = fakeReact(statesOf(named), { effects });
  const { CommandTasks } = await createTree(stubs, fake.react).load('backlog/CommandTasks.tsx');
  return { CommandTasks, updates: fake.updates };
}
const props = (over = {}) => ({
  projectId: 'p',
  hidden: false,
  panelId: 'panel',
  labelledBy: 'tab',
  epicId: '',
  epics: [{ id: 'e', title: 'Epic e' }],
  onEpicChange: (id) => world.calls.push(['epic', id]),
  creatingEpic: false,
  onCreateEpic: () => world.calls.push(['create-epic']),
  ...over,
});
const loaded = { commands: [command('c1', 'Build'), command('c2', 'Deploy')], loaded: true };
const byType =
  (type, extra = () => true) =>
  (node) =>
    node.type === type && extra(node);
const button = (label) => byType('button', (node) => textOf(node) === label);

test('the panel is the form of its tab, hidden when the other tab is chosen', async () => {
  const shown = await load({ ...loaded });
  const [form] = findAll(shown.CommandTasks(props()), byType('form'));
  assert.deepEqual(
    [form.props.id, form.props.role, form.props['aria-labelledby'], form.props.hidden, form.props.className],
    ['panel', 'tabpanel', 'tab', false, 'backlog-entry-form'],
  );
  const hidden = await load({ ...loaded });
  assert.equal(findAll(hidden.CommandTasks(props({ hidden: true })), byType('form'))[0].props.hidden, true);
});

test('the commands of the project are read when the panel opens, and a failure is shown', async () => {
  world.responses.set('GET /api/projects/p/commands', [command('c1', 'Build')]);
  const opened = await load({}, { effects: true });
  opened.CommandTasks(props());
  await settle();
  assert.deepEqual(world.calls, [['api', 'GET', '/api/projects/p/commands', undefined]]);
  assert.deepEqual(changes(opened.updates), [
    ['commands', [command('c1', 'Build')]],
    ['selected', ''],
    ['loaded', true],
  ]);
  // The command chosen stays chosen while it exists, and is dropped once it is gone.
  for (const [chosen, kept] of [
    ['c1', 'c1'],
    ['gone', ''],
  ]) {
    const again = await load({ selected: chosen }, { effects: true });
    again.CommandTasks(props());
    await settle();
    assert.deepEqual(changes(again.updates)[1], ['selected', kept], chosen);
  }
  world.responses.set('GET /api/projects/p/commands', new Error('Server down'));
  const failed = await load({}, { effects: true });
  failed.CommandTasks(props());
  await settle();
  assert.deepEqual(changes(failed.updates), [
    ['error', 'Server down'],
    ['loaded', true],
  ]);
  const waiting = await load({});
  assert.match(textOf(waiting.CommandTasks(props())), /Chargement des commandes…/);
});

test('the command is chosen in a search field that names it, or says it is still to choose', async () => {
  const none = await load({ ...loaded });
  const [picker] = findAll(
    none.CommandTasks(props()),
    (node) => node.props?.['data-fn'] === 'picker' || node.type?.name === 'PickerField',
  );
  assert.equal(picker.props.label, 'Commande');
  assert.equal(picker.props.value, 'à choisir');
  assert.deepEqual(picker.props.items, [
    { id: 'c1', label: 'Build' },
    { id: 'c2', label: 'Deploy' },
  ]);
  picker.props.onPick({ id: 'c2' });
  assert.deepEqual(changes(none.updates), [['selected', 'c2']]);
  const chosen = await load({ ...loaded, selected: 'c2' });
  assert.equal(
    findAll(chosen.CommandTasks(props()), (node) => node.type?.name === 'PickerField')[0].props.value,
    'Deploy',
  );
  const empty = await load({ commands: [], loaded: true });
  assert.equal(findAll(empty.CommandTasks(props()), (node) => node.type?.name === 'PickerField').length, 0);
});

test('a task for a command is added with its description, its epic and its closing rule, and the entry is emptied', async () => {
  for (const [autoComplete, completion] of [
    [true, 'exit-zero'],
    [false, 'manual'],
  ]) {
    const shown = await load({ ...loaded, selected: 'c1', text: 'Run it', autoComplete });
    const [form] = findAll(shown.CommandTasks(props({ epicId: 'e' })), byType('form'));
    form.props.onSubmit({ preventDefault() {} });
    await settle();
    assert.deepEqual(world.calls, [
      ['createTask', 'p', 'Run it', { epicId: 'e', execution: { type: 'command', commandId: 'c1', completion } }],
    ]);
    assert.deepEqual(changes(shown.updates), [
      ['text', ''],
      ['error', null],
    ]);
  }
  const loose = await load({ ...loaded, selected: 'c1', text: 'Run it' });
  findAll(loose.CommandTasks(props()), byType('form'))[0].props.onSubmit({ preventDefault() {} });
  assert.equal(world.calls[0][3].epicId, null, 'no epic: null');
});

test('a refusal of the server is shown in the panel and keeps the text', async () => {
  const shown = await load({ ...loaded, selected: 'c1', text: 'Run it' });
  const [form] = findAll(shown.CommandTasks(props()), byType('form'));
  world.fail = 'Refused by the server';
  form.props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(changes(shown.updates), [['error', 'Refused by the server']]);
  const withError = await load({ ...loaded, error: 'Refused by the server' });
  const [message] = findAll(
    withError.CommandTasks(props()),
    byType('p', (node) => String(node.props.className).includes('form-error')),
  );
  assert.equal(textOf(message), 'Refused by the server');
});

test('« Ajouter » waits for a command and a description; the description, the closing rule and the epic are editable', async () => {
  const ready = async (named) => {
    const shown = await load({ ...loaded, ...named });
    const rendered = shown.CommandTasks(props());
    return {
      shown,
      rendered,
      submit: findAll(
        rendered,
        byType('button', (node) => node.props.type === 'submit'),
      )[0],
    };
  };
  assert.equal((await ready({ selected: '', text: 'Run it' })).submit.props.disabled, true, 'no command');
  assert.equal((await ready({ selected: 'c1', text: '   ' })).submit.props.disabled, true, 'blank description');
  const { shown, rendered, submit } = await ready({ selected: 'c1', text: 'Run it' });
  assert.equal(submit.props.disabled, false);
  const [description] = findAll(
    rendered,
    byType('input', (node) => node.props.type === undefined),
  );
  assert.equal(description.props['aria-label'], 'Description de la tâche');
  description.props.onChange({ target: { value: 'New text' } });
  const [box] = findAll(
    rendered,
    byType('input', (node) => node.props.type === 'checkbox'),
  );
  box.props.onChange({ target: { checked: true } });
  assert.deepEqual(changes(shown.updates), [
    ['text', 'New text'],
    ['autoComplete', true],
  ]);
  assert.match(textOf(rendered), /Dans un epic, clore automatiquement si le code de sortie vaut zéro/);
  const [choice] = findAll(rendered, (node) => node.type?.name === 'EpicChoice');
  assert.deepEqual([choice.props.value, choice.props.epics.length], ['', 1]);
  choice.props.onChange('e');
  findAll(rendered, button('Nouvel epic'))[0].props.onClick();
  assert.deepEqual(world.calls, [['epic', 'e'], ['create-epic']]);
  const open = await load({ ...loaded });
  assert.equal(
    findAll(open.CommandTasks(props({ creatingEpic: true })), button('Nouvel epic'))[0].props['aria-expanded'],
    true,
  );
});

test('the commands are configured in JSON: shown at once when there is none, folded away when there are some', async () => {
  const none = await load({ commands: [], loaded: true });
  const bare = none.CommandTasks(props());
  assert.equal(findAll(bare, byType('details')).length, 0);
  assert.equal(
    findAll(
      bare,
      byType('textarea', (node) => node.props['aria-label'] === 'Configuration de la commande'),
    ).length,
    1,
  );
  const some = await load({ ...loaded });
  const [details] = findAll(some.CommandTasks(props()), byType('details'));
  assert.match(textOf(details), /Configurer une commande \(JSON\)/);
  assert.equal(details.key, '2', 'the panel folds again each time a command is added');
});

test('a command is saved from its JSON, chosen once saved, and invalid JSON is told', async () => {
  world.responses.set('POST /api/projects/p/commands', command('c3', 'New'));
  world.responses.set('GET /api/projects/p/commands', [command('c1', 'Build'), command('c3', 'New')]);
  const raw = JSON.stringify({ name: 'New', executable: 'make', args: [], cwd: '.', timeoutSeconds: 60 }, null, 2);
  const valid = await load({ ...loaded, raw });
  const rendered = valid.CommandTasks(props());
  const [textarea] = findAll(rendered, byType('textarea'));
  assert.equal(textarea.props.value, raw);
  textarea.props.onChange({ target: { value: '{}' } });
  assert.deepEqual(changes(valid.updates), [['raw', '{}']]);
  findAll(rendered, button('Enregistrer cette commande'))[0].props.onClick();
  await settle();
  assert.deepEqual(world.calls.slice(0, 2), [
    ['api', 'POST', '/api/projects/p/commands', JSON.stringify(JSON.parse(raw))],
    ['api', 'GET', '/api/projects/p/commands', undefined],
  ]);
  assert.deepEqual(changes(valid.updates).slice(1), [
    ['error', null],
    ['commands', [command('c1', 'Build'), command('c3', 'New')]],
    ['selected', ''],
    ['loaded', true],
    ['selected', 'c3'],
  ]);
  const invalid = await load({ ...loaded, raw: '{ not json' });
  findAll(invalid.CommandTasks(props()), button('Enregistrer cette commande'))[0].props.onClick();
  assert.equal(world.calls.length, 0, 'nothing is sent');
  assert.equal(changes(invalid.updates).length, 1);
  assert.equal(changes(invalid.updates)[0][0], 'error');
  assert.match(changes(invalid.updates)[0][1], /JSON/);
});
