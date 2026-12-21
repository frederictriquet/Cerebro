import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { SUBMIT_HINT } from '../web/src/keys.ts';
import { createTree, fakeReact, findAll, h, provide, settle, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] The entry of a task: its mode, text, due date, epic, « Nouvel epic » and « Ajouter » on one line, the
// pasted images, the draft kept in the browser and the epic form. The real component runs; the store, the network,
// the draft storage, the attachments hook and the children with their own tests are replaced.

const world = { epics: [], stored: null, writeResult: null, fail: null, images: null, attached: null, calls: [] };
const record =
  (name, result) =>
  async (...args) => {
    world.calls.push([name, ...args]);
    if (world.fail && name === 'createTask') throw new Error(world.fail);
    return result;
  };
const makeImages = (over = {}) => ({
  items: [],
  pending: false,
  expand: (text) => `expanded:${text}`,
  reset: () => world.calls.push(['images.reset']),
  ...over,
});
const stubs = {
  'store.tsx': {
    useStore: () => ({ createTask: record('createTask'), createEpic: record('createEpic', { id: 'epic-new' }) }),
  },
  'api.ts': { uploadProjectImage: record('uploadProjectImage', '/path.png') },
  'drafts.ts': {
    readDraft: (key) => {
      world.calls.push(['readDraft', key]);
      return world.stored;
    },
    writeDraft: (key, draft) => {
      world.calls.push(['writeDraft', key, draft]);
      return world.writeResult;
    },
  },
  'attachments.tsx': {
    useAttachedField: (options) => {
      world.attached = options;
      return {
        images: world.images,
        fieldProps: { onChange: (event) => options.setText(event.target.value), 'data-attached': '' },
        stripProps: { items: world.images.items, onRemove() {} },
      };
    },
    AttachmentStrip: (props) => h('div', { 'data-fn': 'strip', 'data-items': props.items.length }),
    restoredAttachment: (n, token, path) => ({ n, token, path, previewUrl: '' }),
  },
  'backlog/CommandTasks.tsx': {
    CommandTasks: (props) => h('form', { 'data-fn': 'command-tasks', hidden: props.hidden }),
  },
  'backlog/EpicForm.tsx': { EpicForm: () => h('form', { 'data-fn': 'epic-form' }) },
  'backlog/EpicChoice.tsx': {
    EpicChoice: (props) => h('span', { 'data-fn': 'epic-choice', 'data-value': props.value }),
  },
};

function reset(over = {}) {
  Object.assign(world, { epics: [], stored: null, writeResult: null, fail: null, attached: null, calls: [] }, over);
  world.images = over.images ?? makeImages();
}
const scope = () => ({
  projectId: 'p',
  epics: world.epics,
  reportError: (message) => world.calls.push(['reportError', message]),
});
// The useState calls of TaskComposer, in order: draft kept in the browser, text, draft error, epic, due date, epic form
// open, busy and error of the action that adds, mode of the entry.
const STATES = ['stored', 'draft', 'draftError', 'draftEpic', 'draftDue', 'creatingEpic', 'busy', 'error', 'composer'];
const statesOf = (named) => STATES.map((name) => named[name]);

async function load(named = {}, { effects = false } = {}) {
  const fake = fakeReact(statesOf(named), { effects });
  const fresh = createTree(stubs, fake.react);
  const { BacklogContext } = await fresh.load('backlog/context.ts');
  provide(BacklogContext, scope());
  const { TaskComposer } = await fresh.load('backlog/TaskComposer.tsx');
  return { TaskComposer, updates: fake.updates };
}
const changes = (updates) => updates.map(({ index, value }) => [STATES[index], value]);
const click = (rendered, predicate) => {
  const [node] = findAll(rendered, predicate);
  assert.ok(node, 'the control exists');
  return node.props.onClick();
};
const byLabel = (label) => (node) => node.type === 'button' && textOf(node) === label;
const form = (rendered) =>
  findAll(rendered, (node) => node.type === 'form' && node.props.className === 'backlog-entry-form')[0];
const textarea = (rendered) => findAll(rendered, (node) => node.type === 'textarea')[0];
const submitKey = { key: 'Enter', ctrlKey: true, metaKey: false, nativeEvent: { isComposing: false } };

test('the entry is one line: mode, text, due date, epic, « Nouvel epic » and « Ajouter », with the hint of the shortcut', async () => {
  reset({ epics: [{ id: 'e', title: 'Epic e' }] });
  const { TaskComposer } = await load();
  const html = renderToStaticMarkup(h(TaskComposer));
  const order = [
    'role="tablist"',
    '>Avec agent<',
    '>Commande<',
    'class="backlog-entry-text"',
    'aria-label="Échéance de la tâche"',
    'data-fn="epic-choice"',
    '>Nouvel epic<',
    '>Ajouter<',
    'data-fn="command-tasks"',
  ];
  const positions = order.map((needle) => html.indexOf(needle));
  assert.ok(
    positions.every((at) => at >= 0),
    `each piece is there: ${positions}`,
  );
  assert.deepEqual(
    positions,
    [...positions].sort((a, b) => a - b),
    'in this order',
  );
  assert.match(html, /rows="1"/);
  assert.ok(
    html.includes(`placeholder="Nouvelle tâche (${SUBMIT_HINT} pour ajouter) · Ctrl+V pour joindre une image"`),
  );
  assert.match(html, /<button type="submit" class="btn primary" disabled="">Ajouter<\/button>/);
  assert.match(html, /aria-expanded="false">Nouvel epic/);
});

const tabsOf = (rendered) => findAll(rendered, (node) => node.props?.role === 'tab');

test('the two modes are tabs wired to their panels; the one that is not chosen is out of the tab order and hidden', async () => {
  reset();
  const llmChosen = await load();
  const rendered = llmChosen.TaskComposer({});
  const [llm, command] = tabsOf(rendered);
  assert.deepEqual(
    [llm.props.id, llm.props['aria-controls'], textOf(llm)],
    ['task-tab-llm-p', 'task-panel-llm-p', 'Avec agent'],
  );
  assert.deepEqual(
    [command.props.id, command.props['aria-controls'], textOf(command)],
    ['task-tab-command-p', 'task-panel-command-p', 'Commande'],
  );
  assert.deepEqual([llm.props['aria-selected'], command.props['aria-selected']], [true, false]);
  assert.deepEqual([llm.props.tabIndex, command.props.tabIndex], [0, -1]);
  const panel = form(rendered);
  assert.deepEqual(
    [panel.props.id, panel.props.role, panel.props['aria-labelledby'], panel.props.hidden],
    ['task-panel-llm-p', 'tabpanel', 'task-tab-llm-p', false],
  );
  const [commandPanel] = findAll(
    rendered,
    (node) => typeof node.type === 'function' && node.type.name === 'CommandTasks',
  );
  assert.deepEqual(
    [commandPanel.props.panelId, commandPanel.props.labelledBy, commandPanel.props.hidden],
    ['task-panel-command-p', 'task-tab-command-p', true],
  );
  const commandChosen = await load({ composer: 'command' });
  const shown = commandChosen.TaskComposer({});
  const [llm2, command2] = tabsOf(shown);
  assert.deepEqual([llm2.props['aria-selected'], command2.props['aria-selected']], [false, true]);
  assert.deepEqual([llm2.props.tabIndex, command2.props.tabIndex], [-1, 0]);
  assert.equal(form(shown).props.hidden, true);
  const [open] = findAll(shown, (node) => typeof node.type === 'function' && node.type.name === 'CommandTasks');
  assert.equal(open.props.hidden, false);
});

test('a click on a tab chooses its mode', async () => {
  reset();
  const toCommand = await load();
  click(toCommand.TaskComposer({}), byLabel('Commande'));
  assert.deepEqual(changes(toCommand.updates), [['composer', 'command']]);
  const toAgent = await load({ composer: 'command' });
  click(toAgent.TaskComposer({}), byLabel('Avec agent'));
  assert.deepEqual(changes(toAgent.updates), [['composer', 'llm']]);
});

test('arrows, Home and End move between the tabs and keep the keys from scrolling; other keys do nothing', async () => {
  reset();
  const keys = async (composer, pressed, expected) => {
    const run = await load({ composer });
    const [llm] = tabsOf(run.TaskComposer({}));
    const prevented = [];
    llm.props.onKeyDown({ key: pressed, preventDefault: () => prevented.push(pressed) });
    assert.deepEqual(changes(run.updates), expected === null ? [] : [['composer', expected]], `${composer} ${pressed}`);
    assert.equal(prevented.length, expected === null ? 0 : 1, `${composer} ${pressed}: the key is taken`);
  };
  await keys('llm', 'ArrowRight', 'command');
  await keys('llm', 'ArrowLeft', 'command');
  await keys('llm', 'End', 'command');
  await keys('llm', 'Home', 'llm');
  await keys('command', 'Home', 'llm');
  await keys('command', 'End', 'command');
  await keys('command', 'ArrowRight', 'llm');
  await keys('command', 'ArrowLeft', 'llm');
  await keys('llm', 'Tab', null);
  await keys('llm', 'Enter', null);
});

test('a task is added with its images expanded, its epic and its due date, and the entry is emptied', async () => {
  reset({ epics: [{ id: 'e', title: 'Epic e' }] });
  const { TaskComposer, updates } = await load({ draft: 'Do it', draftEpic: 'e', draftDue: '2031-01-02' });
  const rendered = TaskComposer({});
  form(rendered).props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'createTask'),
    [['createTask', 'p', 'expanded:Do it', { epicId: 'e', dueDate: '2031-01-02' }]],
  );
  assert.deepEqual(world.calls.filter(([name]) => name === 'writeDraft').at(-1), [
    'writeDraft',
    'backlog.p',
    { prompt: '', images: [] },
  ]);
  assert.ok(world.calls.some(([name]) => name === 'images.reset'));
  assert.deepEqual(
    changes(updates).filter(([name]) => name === 'draft' || name === 'draftDue'),
    [
      ['draft', ''],
      ['draftDue', ''],
    ],
  );
  assert.deepEqual(
    changes(updates).filter(([name]) => name === 'busy'),
    [
      ['busy', true],
      ['busy', false],
    ],
  );
});

test('an unknown epic or no due date is sent as null; the shortcut adds, a plain Enter does not', async () => {
  reset({ epics: [{ id: 'e', title: 'Epic e' }] });
  const { TaskComposer } = await load({ draft: 'Do it', draftEpic: 'gone', draftDue: '' });
  const rendered = TaskComposer({});
  textarea(rendered).props.onKeyDown({ ...submitKey, key: 'Enter', ctrlKey: false, preventDefault() {} });
  await settle();
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'createTask'),
    [],
    'Enter alone is a new line',
  );
  textarea(rendered).props.onKeyDown({ ...submitKey, preventDefault: () => world.calls.push(['prevented']) });
  await settle();
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'createTask'),
    [['createTask', 'p', 'expanded:Do it', { epicId: null, dueDate: null }]],
  );
  assert.ok(world.calls.some(([name]) => name === 'prevented'));
});

test('nothing is added while the text is blank, an image is being sent or an addition is running', async () => {
  for (const named of [{ draft: '   ' }, { draft: 'Do it', busy: true }]) {
    reset();
    const { TaskComposer } = await load(named);
    const rendered = TaskComposer({});
    const [submit] = findAll(rendered, (node) => node.type === 'button' && node.props.type === 'submit');
    assert.equal(submit.props.disabled, true, JSON.stringify(named));
    form(rendered).props.onSubmit({ preventDefault() {} });
    await settle();
    assert.deepEqual(
      world.calls.filter(([name]) => name === 'createTask'),
      [],
      JSON.stringify(named),
    );
  }
  reset({ images: makeImages({ pending: true }) });
  const { TaskComposer } = await load({ draft: 'Do it' });
  const rendered = TaskComposer({});
  const [submit] = findAll(rendered, (node) => node.type === 'button' && node.props.type === 'submit');
  assert.equal(submit.props.disabled, true, 'an image is being sent');
  form(rendered).props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'createTask'),
    [],
  );
});

test('a refusal of the server is reported, with its own message, and the text is kept', async () => {
  reset({ fail: 'Refused by the server' });
  const { TaskComposer, updates } = await load({ draft: 'Do it' });
  form(TaskComposer({})).props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'reportError'),
    [
      ['reportError', null],
      ['reportError', 'Refused by the server'],
    ],
  );
  assert.deepEqual(
    changes(updates).filter(([name]) => name === 'draft'),
    [],
    'the text stays',
  );
  assert.ok(!world.calls.some(([name, , draft]) => name === 'writeDraft' && draft.prompt === ''));
});

test('the draft is kept in the browser with the images already sent, and says whether it was saved', async () => {
  reset({
    images: makeImages({
      items: [
        { n: 1, token: '[Image #1]', path: '/a.png' },
        { n: 2, token: '[Image #2]', path: null },
      ],
    }),
    writeResult: 'Storage is full',
  });
  const { TaskComposer, updates } = await load({ draft: 'Do it [Image #1]' }, { effects: true });
  const rendered = TaskComposer({});
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'writeDraft'),
    [
      [
        'writeDraft',
        'backlog.p',
        { prompt: 'Do it [Image #1]', images: [{ n: 1, token: '[Image #1]', path: '/a.png' }] },
      ],
    ],
  );
  assert.deepEqual(changes(updates), [['draftError', 'Storage is full']]);
  const failed = await load({ draft: 'Do it', draftError: 'Storage is full' });
  const text = textOf(failed.TaskComposer({}));
  assert.match(text, /Brouillon non sauvegardé : Storage is full/);
  assert.doesNotMatch(text, /Brouillon enregistré/);
  const saved = await load({ draft: 'Do it' });
  assert.match(textOf(saved.TaskComposer({})), /Brouillon enregistré/);
  const empty = await load({ draft: '' });
  assert.doesNotMatch(textOf(empty.TaskComposer({})), /Brouillon/);
  assert.ok(rendered);
});

test('a draft left in the browser comes back with its images', async () => {
  reset({ stored: { prompt: 'Left over', images: [{ n: 3, token: '[Image #3]', path: '/c.png' }] } });
  const { TaskComposer } = await load();
  const rendered = TaskComposer({});
  assert.ok(world.calls.some(([name, key]) => name === 'readDraft' && key === 'backlog.p'));
  assert.equal(textarea(rendered).props.value, 'Left over');
  assert.deepEqual(world.attached.initial, [{ n: 3, token: '[Image #3]', path: '/c.png', previewUrl: '' }]);
  assert.equal(world.attached.text, 'Left over');
});

test('images are pasted into the text and sent to the project; a failure is told in the error zone', async () => {
  reset();
  const { TaskComposer, updates } = await load({ draft: 'Text', busy: false });
  TaskComposer({});
  const image = { name: 'shot.png' };
  assert.equal(await world.attached.upload(image), '/path.png');
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'uploadProjectImage'),
    [['uploadProjectImage', 'p', image]],
  );
  world.attached.setText('Changed');
  assert.deepEqual(changes(updates), [['draft', 'Changed']]);
  world.attached.onError('too big');
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'reportError'),
    [['reportError', 'Image non envoyée : too big']],
  );
  assert.equal(world.attached.disabled, false);
  const busy = await load({ draft: 'Text', busy: true });
  busy.TaskComposer({});
  assert.equal(world.attached.disabled, true, 'no paste while an addition is running');
  const rendered = (await load({ draft: 'Text' })).TaskComposer({});
  const field = textarea(rendered);
  assert.equal(field.props['data-attached'], '', 'the field is given the paste and drop handlers');
  assert.equal(field.props.disabled, false);
  assert.equal(textarea((await load({ draft: 'Text', busy: true })).TaskComposer({})).props.disabled, true);
});

test('the images attached to the entry are listed in its form, from the attachments of the field', async () => {
  const items = [{ n: 1, token: '[Image #1]', path: '/a.png' }];
  reset({ images: makeImages({ items }) });
  const { TaskComposer } = await load({ draft: 'Text [Image #1]' });
  const [strip] = findAll(
    form(TaskComposer({})),
    (node) => typeof node.type === 'function' && node.type.name === 'AttachmentStrip',
  );
  assert.equal(strip.props.items, items);
});

test('« Nouvel epic » opens the epic form, which creates the epic and chooses it; the command panel shares the choice', async () => {
  reset({ epics: [{ id: 'e', title: 'Epic e' }] });
  const closed = await load({ draftEpic: 'e' });
  const rendered = closed.TaskComposer({});
  click(rendered, byLabel('Nouvel epic'));
  assert.deepEqual(changes(closed.updates), [['creatingEpic', true]]);
  assert.equal(findAll(rendered, (node) => node.type === 'form' && node.props['data-fn'] === 'epic-form').length, 0);
  const [panel] = findAll(rendered, (node) => typeof node.type === 'function' && node.type.name === 'CommandTasks');
  assert.equal(panel.props.epicId, 'e');
  assert.deepEqual(panel.props.epics, world.epics);
  panel.props.onCreateEpic();
  panel.props.onEpicChange('other');
  assert.deepEqual(changes(closed.updates).slice(1), [
    ['creatingEpic', true],
    ['draftEpic', 'other'],
  ]);
  assert.equal(panel.props.creatingEpic, false);
  const opened = await load({ creatingEpic: true });
  const [sharing] = findAll(
    opened.TaskComposer({}),
    (node) => typeof node.type === 'function' && node.type.name === 'CommandTasks',
  );
  assert.equal(sharing.props.creatingEpic, true, 'the command panel knows the epic form is open');
  const cancelled = await load({ creatingEpic: true });
  const [cancelForm] = findAll(
    cancelled.TaskComposer({}),
    (node) => typeof node.type === 'function' && node.type.name === 'EpicForm',
  );
  cancelForm.props.onCancel();
  assert.deepEqual(changes(cancelled.updates), [['creatingEpic', false]]);
  const open = await load({ creatingEpic: true });
  const shown = open.TaskComposer({});
  const [epicForm] = findAll(shown, (node) => typeof node.type === 'function' && node.type.name === 'EpicForm');
  assert.deepEqual([epicForm.props.submitLabel, epicForm.props.withDueDate], ["Créer l'epic", true]);
  await epicForm.props.onSubmit('New epic', 'Context', '2031-05-06');
  assert.deepEqual(
    world.calls.filter(([name]) => name === 'createEpic'),
    [['createEpic', 'p', 'New epic', 'Context', '2031-05-06']],
  );
  assert.deepEqual(changes(open.updates), [
    ['draftEpic', 'epic-new'],
    ['creatingEpic', false],
  ]);
  const [pressed] = findAll(shown, (node) => node.type === 'button' && textOf(node) === 'Nouvel epic');
  assert.equal(pressed.props['aria-expanded'], true);
});

test('the due date and the epic are chosen in the entry, and an epic that is gone is not offered as chosen', async () => {
  reset({ epics: [{ id: 'e', title: 'Epic e' }] });
  const shown = await load({ draftEpic: 'e', draftDue: '2031-01-02' });
  const rendered = shown.TaskComposer({});
  const [date] = findAll(rendered, (node) => node.type === 'input' && node.props.type === 'date');
  assert.equal(date.props.value, '2031-01-02');
  assert.equal(date.props['aria-label'], 'Échéance de la tâche');
  date.props.onChange({ target: { value: '2032-02-03' } });
  const [choice] = findAll(rendered, (node) => typeof node.type === 'function' && node.type.name === 'EpicChoice');
  assert.deepEqual([choice.props.value, choice.props.epics], ['e', world.epics]);
  choice.props.onChange('');
  assert.deepEqual(changes(shown.updates), [
    ['draftDue', '2032-02-03'],
    ['draftEpic', ''],
  ]);
  const gone = await load({ draftEpic: 'gone' });
  const [stale] = findAll(
    gone.TaskComposer({}),
    (node) => typeof node.type === 'function' && node.type.name === 'EpicChoice',
  );
  assert.equal(stale.props.value, '', 'shown as « Sans epic »');
  const [panel] = findAll(
    (await load({ draftEpic: 'gone' })).TaskComposer({}),
    (node) => typeof node.type === 'function' && node.type.name === 'CommandTasks',
  );
  assert.equal(panel.props.epicId, '', 'the command panel does not get it either');
});

test('« Nouvel epic » closes the form it opened', async () => {
  reset({ epics: [{ id: 'e', title: 'Epic e' }] });
  const open = await load({ creatingEpic: true });
  click(open.TaskComposer({}), byLabel('Nouvel epic'));
  assert.deepEqual(changes(open.updates), [['creatingEpic', false]]);
});
