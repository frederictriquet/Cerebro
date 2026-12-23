import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree, expand, fakeReact, findAll, settle, textOf } from './fixtures/component-harness.mjs';
import { foldHelp, helpsOf } from './fixtures/help-markup.mjs';

// [SPEC-AG-6] The Agenda screen: the bar (period, display, reminders), the grid of the week or of the day, and the
// inspector. No DOM: the components run as functions or render to markup, and the hooks are the stubs below.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
// Monday 21 December 2026, 10:30.
const now = at(12, 21, 10, 30);
const h = react.createElement;

const meeting = (title, start, end, location) => ({
  title,
  start,
  end,
  ...(location === undefined ? {} : { location }),
});
const scheduled = (patch = {}) => ({
  id: 'i1',
  kind: 'template',
  projectId: 'p1',
  taskId: null,
  epicId: null,
  title: 'Sauvegarde',
  instructions: '',
  maxMinutes: 45,
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  problem: null,
  label: 'Sauvegarde',
  recurrence: { kind: 'daily', time: '09:00', end: null },
  execution: { type: 'new-session' },
  guards: {},
  ...patch,
});
const run = (patch = {}) => ({
  id: 'r1',
  itemId: 'i1',
  dueAt: at(12, 21, 14),
  originalDueAt: at(12, 21, 14),
  status: 'pending',
  reason: null,
  sessionId: null,
  taskRunId: null,
  startedAt: null,
  finishedAt: null,
  summary: null,
  stored: true,
  ...patch,
});
const calendarOf = (patch = {}) => ({
  enabled: true,
  error: null,
  fetchedAt: at(12, 21, 9, 58),
  windowFrom: at(12, 1),
  windowTo: at(1, 4, 0, 0, 2027),
  ...patch,
});
const viewOf = (patch = {}) => ({
  from: at(12, 21),
  to: at(12, 28),
  calendar: calendarOf(),
  meetings: [],
  items: [],
  occurrences: [],
  truncated: [],
  todos: [],
  ...patch,
});
const reminderView = (patch = {}) => ({
  reminderMinutes: 5,
  slack: null,
  slackConfigured: true,
  otherMachines: 0,
  slackOn: false,
  slackError: null,
  fileError: null,
  ...patch,
});
// What a week holds: a meeting, a run of the night, a run to validate during the meeting, a run of the evening.
const week = () =>
  viewOf({
    meetings: [
      meeting('Revue de sprint', at(12, 21, 10), at(12, 21, 11), 'salle Ada'),
      meeting('Point équipe', at(12, 22, 14), at(12, 22, 14, 30)),
    ],
    items: [scheduled(), scheduled({ id: 'i2', label: 'Nettoyage', projectId: null, maxMinutes: null })],
    occurrences: [
      run({
        id: 'r1',
        dueAt: at(12, 21, 2),
        originalDueAt: at(12, 21, 2),
        status: 'succeeded',
        startedAt: at(12, 21, 2),
        finishedAt: at(12, 21, 2, 12),
        sessionId: 's1',
      }),
      run({
        id: 'r2',
        itemId: 'i2',
        dueAt: at(12, 21, 10, 30),
        originalDueAt: at(12, 21, 10, 30),
        status: 'waiting-confirm',
      }),
      run({ id: 'r3', dueAt: at(12, 21, 21, 30), originalDueAt: at(12, 21, 21, 30) }),
    ],
  });

// ---- The stubs of what the components read

const calls = [];
const channels = {
  beep: true,
  notification: false,
  permission: 'granted',
  storeError: null,
  setBeep: (on) => calls.push(['beep', on]),
  setNotification: (on) => calls.push(['notification', on]),
};
const save = { failure: null, raw: undefined };
const reminders = {
  view: reminderView(),
  failure: null,
  reload() {},
  save: async (patch) => {
    calls.push(['save', patch]);
    if (save.raw !== undefined) throw save.raw;
    if (save.failure !== null) throw new Error(save.failure);
    return reminderView({ ...patch, slackOn: patch.slack ?? false });
  },
};
const store = {
  projects: [{ id: 'p1', name: 'Fournil' }],
  sessions: [],
  tasks: [],
  epics: [],
  agendaVersion: 0,
  connected: true,
};
const todosState = {
  items: null,
  loadError: null,
  refresh: async () => {
    calls.push(['refresh']);
  },
};
const focus = { request: null };
const consumed = [];
const polls = [];
const asked = [];
const reading = { current: { view: null, planningUnavailable: false, failure: null }, queue: [] };
// [SPEC-AG-6] What the screen writes: every call is noted, and the next one fails with `writing.failure` when it is set.
const writes = [];
const writing = { failure: null };
const written =
  (name) =>
  async (...args) => {
    writes.push([name, ...args]);
    if (writing.failure !== null) throw new Error(writing.failure);
    return { id: 'x' };
  };
const machine = { current: null, info: { local: { name: 'Poste de test' }, remotes: [{ id: 'm2', name: 'Serveur' }] } };
const stubs = {
  'store.tsx': { useStore: () => store },
  'todos-state.tsx': { useTodos: () => todosState },
  'todos.ts': { updateTodo: written('updateTodo') },
  'MachineSwitcher.tsx': { useMachineInfo: () => machine.info },
  'LlmSelector.tsx': { LlmSelector: () => null },
  'agenda/schedule-api.ts': {
    createItem: written('createItem'),
    updateItem: written('updateItem'),
    deleteItem: written('deleteItem'),
    runItemNow: written('runItemNow'),
    moveRun: written('moveRun'),
    skipRun: written('skipRun'),
    confirmRun: written('confirmRun'),
  },
  'polling.tsx': {
    useNow: () => now,
    usePolling: (fetcher, intervalMs, options) => {
      polls.push({ fetcher, intervalMs, options });
      return async () => {};
    },
  },
  'agenda/reminder-channels.ts': { useReminderChannels: () => channels },
  'agenda/use-reminders.ts': { useReminders: () => reminders },
  'agenda/useAgendaReading.ts': {
    useAgendaReading: (period, enabled = true) => {
      asked.push({ ...period, enabled });
      // A test that needs a reading for each of the three calls of the space queues them, in the order of the page.
      return reading.queue.length === 0 ? reading.current : reading.queue.shift();
    },
  },
  'route.ts': { href: (path) => path, useMachine: () => machine.current },
  'focus-request.ts': {
    usePendingFocus: () => focus.request,
    consumeFocus: (seq) => consumed.push(seq),
    PLAN_RECURRING: 'plan-recurring',
    planTaskId: (key) => (key.startsWith('plan-task:') ? key.slice('plan-task:'.length) : null),
    planEpicId: (key) => (key.startsWith('plan-epic:') ? key.slice('plan-epic:'.length) : null),
  },
};

async function load(file, stubbed = stubs, states = [], options) {
  const fake = fakeReact(states, options);
  const exports = await createTree(stubbed, fake.react).load(file);
  return { exports, updates: fake.updates };
}
async function render(file, name, props, states = [], keep = []) {
  const fake = fakeReact(states);
  const loaded = createTree(stubs, fake.react);
  const exports = await loaded.load(file);
  const kept = [];
  for (const [path, exported] of keep) kept.push((await loaded.load(path))[exported]);
  return { tree: expand(exports[name](props), kept), updates: fake.updates };
}
const markup = async (file, name, props) => {
  const { [name]: Component } = await createTree(stubs, react).load(file);
  return renderToStaticMarkup(h(Component, props));
};
const buttons = (tree, label) => findAll(tree, (node) => node.type === 'button' && textOf(node) === label);
const named = (tree, label) => findAll(tree, (node) => node.props?.['aria-label'] === label);
const problems = (tree) =>
  findAll(tree, (node) => String(node.props?.className).includes('agenda-reminders-problem')).map(textOf);

// ---- The bar

const periodOf = async (mode, anchor) => (await createTree({}).load('agenda/period.ts')).periodOf(mode, anchor);
const ALL = new Set(['meetings', 'recurring', 'once', 'unplanned', 'past']);

test('the bar says the period and the week, and moves by a week or by a day', async () => {
  const handlers = {
    filters: ALL,
    onToday: () => calls.push(['today']),
    onShift: (d) => calls.push(['shift', d]),
    onMode: (m) => calls.push(['mode', m]),
    onFilter: (f) => calls.push(['filter', f]),
  };
  calls.length = 0;
  const { tree } = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('week', at(12, 17)),
    reminders,
    ...handlers,
  });
  assert.equal(textOf(findAll(tree, (node) => node.type === 'h2')[0]), '14 – 20 décembre 2026, semaine 51');
  buttons(tree, 'Aujourd’hui')[0].props.onClick();
  const [before] = named(tree, 'Semaine précédente');
  const [after] = named(tree, 'Semaine suivante');
  assert.equal(before.props.title, 'Semaine précédente');
  assert.equal(after.props.title, 'Semaine suivante');
  before.props.onClick();
  after.props.onClick();
  assert.deepEqual(calls, [['today'], ['shift', -1], ['shift', 1]]);

  // The day has its own words.
  const day = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('day', at(12, 21, 9)),
    reminders,
    ...handlers,
  });
  assert.equal(textOf(findAll(day.tree, (node) => node.type === 'h2')[0]), 'lundi 21 décembre 2026, semaine 52');
  assert.equal(named(day.tree, 'Jour précédent').length, 1);
  assert.equal(named(day.tree, 'Jour suivant').length, 1);
  assert.equal(named(day.tree, 'Semaine précédente').length, 0);
  calls.length = 0;
  named(day.tree, 'Jour précédent')[0].props.onClick();
  named(day.tree, 'Jour suivant')[0].props.onClick();
  assert.deepEqual(calls, [
    ['shift', -1],
    ['shift', 1],
  ]);
});

test('the display is a group of four buttons that picks the day, the week, the month or the list', async () => {
  const handlers = { filters: ALL, onToday() {}, onShift() {}, onMode: (m) => calls.push(['mode', m]), onFilter() {} };
  const { tree } = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('week', at(12, 21)),
    reminders,
    ...handlers,
  });
  const [group] = findAll(tree, (node) => node.props?.['aria-label'] === 'Affichage');
  assert.equal(group.props.role, 'radiogroup');
  const choices = findAll(group, (node) => node.type === 'button');
  assert.deepEqual(choices.map(textOf), ['Jour', 'Semaine', 'Mois', 'Liste']);
  assert.deepEqual(
    choices.map((node) => node.props['aria-checked']),
    [false, true, false, false],
  );
  calls.length = 0;
  choices[0].props.onClick();
  choices[2].props.onClick();
  choices[3].props.onClick();
  assert.deepEqual(calls, [
    ['mode', 'day'],
    ['mode', 'month'],
    ['mode', 'list'],
  ]);
  const day = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('day', at(12, 21)),
    reminders,
    ...handlers,
  });
  const checked = findAll(day.tree, (node) => node.type === 'button' && node.props.role === 'radio');
  assert.deepEqual(
    checked.map((node) => node.props['aria-checked']),
    [true, false, false, false],
  );
  calls.length = 0;
  checked[1].props.onClick();
  assert.deepEqual(calls, [['mode', 'week']]);
  for (const [mode, index] of [
    ['month', 2],
    ['list', 3],
  ]) {
    const other = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
      period: await periodOf(mode, at(12, 21)),
      reminders,
      ...handlers,
    });
    const radios = findAll(other.tree, (node) => node.type === 'button' && node.props.role === 'radio');
    assert.deepEqual(
      radios.map((node) => node.props['aria-checked']),
      [0, 1, 2, 3].map((position) => position === index),
    );
  }
});

// ---- The reminders of the bar

const group = async (patch = {}, states = []) => {
  const { tree, updates } = await render(
    'agenda/AgendaBar.tsx',
    'RemindersGroup',
    { reminders: { ...reminders, ...patch } },
    states,
  );
  const toggles = findAll(tree, (node) => node.type === 'button' && node.props['aria-pressed'] !== undefined);
  return { tree, updates, toggles, by: (label) => toggles.find((node) => textOf(node) === label) };
};

test('the reminders are three buttons that say which channels are on', async () => {
  const { tree, toggles, by } = await group({ view: reminderView({ slackOn: true }) });
  assert.equal(textOf(findAll(tree, (node) => node.props?.className === 'agenda-reminders-label')[0]), 'Rappels');
  assert.equal(
    findAll(tree, (node) => node.props?.role === 'group' && node.props['aria-label'] === 'Rappels').length,
    1,
  );
  assert.deepEqual(toggles.map(textOf), ['Bip', 'Notif', 'Slack']);
  assert.deepEqual(
    toggles.map((node) => node.props['aria-pressed']),
    [true, false, true],
  );
  assert.match(by('Bip').props.title, /Bip à l’approche d’un rendez-vous \(ce navigateur\)/);
  assert.match(by('Notif').props.title, /Notification système .* \(ce navigateur\)/);
  assert.match(by('Slack').props.title, /^Message direct Slack\. Envoyé par le serveur/);
  assert.deepEqual(problems(tree), []);

  const off = await group({ view: reminderView({ slackOn: false }) });
  assert.equal(off.by('Slack').props['aria-pressed'], false);
  channels.beep = false;
  channels.notification = true;
  try {
    const other = await group();
    assert.deepEqual(
      other.toggles.map((node) => node.props['aria-pressed']),
      [false, true, false],
    );
  } finally {
    channels.beep = true;
    channels.notification = false;
  }
});

test('the beep and the notification are chosen in this browser, Slack on the machine', async () => {
  calls.length = 0;
  const { by } = await group({ view: reminderView({ slackOn: true }) });
  by('Bip').props.onClick();
  by('Notif').props.onClick();
  assert.deepEqual(calls, [
    ['beep', false],
    ['notification', true],
  ]);
  calls.length = 0;
  by('Slack').props.onClick();
  await settle();
  assert.deepEqual(calls, [['save', { slack: false }]]);
  calls.length = 0;
  const off = await group({ view: reminderView({ slackOn: false }) });
  off.by('Slack').props.onClick();
  await settle();
  assert.deepEqual(calls, [['save', { slack: true }]]);
});

test('Slack is out of reach without a machine that can send, while it is read or saved', async () => {
  assert.equal((await group({ view: reminderView() })).by('Slack').props.disabled, false);
  const unread = await group({ view: null });
  assert.equal(unread.by('Slack').props.disabled, true);
  assert.equal(unread.by('Slack').props.title, 'Lecture des rappels…');
  assert.deepEqual(
    unread.toggles.map((node) => node.props['aria-pressed']),
    [true, false, false],
  );
  calls.length = 0;
  unread.by('Slack').props.onClick();
  await settle();
  assert.deepEqual(calls, [], 'nothing to save while the reminders are not read');
  const bare = await group({ view: reminderView({ slackConfigured: false }) });
  assert.equal(bare.by('Slack').props.disabled, true);
  assert.match(bare.by('Slack').props.title, /Slack n’est pas configuré sur cette machine/);
  // The save in progress holds the button.
  assert.equal((await group({ view: reminderView() }, [true])).by('Slack').props.disabled, true);
  assert.equal((await group({ view: reminderView() }, [false])).by('Slack').props.disabled, false);
  // The others do not wait for the machine.
  assert.equal(unread.by('Bip').props.disabled, undefined);
  assert.equal(unread.by('Notif').props.disabled, undefined);
});

test('what a reminder cannot do is written beside the group, and Slack keeps the value of the machine', async () => {
  save.failure = 'Fichier en lecture seule';
  try {
    const { by, updates } = await group({ view: reminderView({ slackOn: false }) });
    by('Slack').props.onClick();
    await settle();
    // The machine refused: the error is kept, the view (what the machine holds) is the same one.
    const message = updates.find((update) => update.index === 1 && update.value !== null);
    assert.equal(message.value, 'Fichier en lecture seule');
    const shown = await group({ view: reminderView({ slackOn: false }) }, [false, message.value]);
    assert.deepEqual(problems(shown.tree), ['Slack : Fichier en lecture seule']);
    assert.equal(shown.by('Slack').props['aria-pressed'], false, 'not turned on: the machine did not keep it');
  } finally {
    save.failure = null;
  }

  channels.storeError = 'quota dépassé';
  channels.notification = true;
  channels.permission = 'denied';
  try {
    const blocked = await group({
      view: reminderView({ slackError: { message: 'channel_not_found', at: at(12, 21, 9, 5) } }),
      failure: 'Délai dépassé',
    });
    assert.deepEqual(problems(blocked.tree), [
      'Réglage des rappels non gardé par ce navigateur : quota dépassé',
      'Notifications bloquées par le navigateur',
      'Dernier message refusé à 09:05 : channel_not_found',
      'Lecture des rappels impossible : Délai dépassé',
    ]);
    // Each one is announced to whoever reads the screen by ear.
    const lines = findAll(blocked.tree, (node) => String(node.props?.className).includes('agenda-reminders-problem'));
    assert.equal(lines.length, 4);
    assert.ok(lines.every((node) => node.props.role === 'alert'));
    channels.storeError = null;
    channels.permission = 'unsupported';
    assert.deepEqual(problems((await group()).tree), ['Notifications système non prises en charge par ce navigateur']);
    // A notification that is off has no permission to complain about.
    channels.notification = false;
    assert.deepEqual(problems((await group()).tree), []);
  } finally {
    channels.storeError = null;
    channels.notification = false;
    channels.permission = 'granted';
  }
});

test('a refusal that says nothing is still written beside the group', async () => {
  save.raw = 'refusé';
  try {
    const { by, updates } = await group({ view: reminderView({ slackOn: false }) });
    by('Slack').props.onClick();
    await settle();
    const message = updates.find((update) => update.index === 1 && update.value !== null);
    assert.equal(message.value, 'Enregistrement impossible');
  } finally {
    save.raw = undefined;
  }
});

// ---- The grid

const gridProps = async (items, selected = null, mode = 'week', when = now) => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const period = await periodOf(mode, at(12, 21));
  return {
    columns: model.gridDays(period, items, when),
    selected,
    now: when,
    onSelect: (key) => calls.push(['select', key]),
  };
};
const itemsOf = async (view = week()) => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  return model.viewItems(view, (id) => (id === 'p1' ? 'Fournil' : null), now);
};

test('the grid has a column a day with its name and its counts, and the bands of the night and of the evening', async () => {
  const html = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', await gridProps(await itemsOf()));
  assert.match(html, /^<div class="agenda-grid" style="grid-template-columns:3\.4rem minmax\(0, 1fr\)/);
  assert.match(html, /--hours:11/);
  const heads = [
    ...html.matchAll(
      /<div class="ag-head([^"]*)"><span class="ag-day">([^<]*)<\/span><span class="ag-counts">((?:<span class="day-count">[^<]*<\/span>| · )*)<\/span>/g,
    ),
  ];
  assert.deepEqual(
    heads.map((match) => [match[1], match[2], match[3].replace(/<[^>]*>/g, '')]),
    [
      [' today', 'Lun. 21', '1 réu. · 3 exéc.'],
      ['', 'Mar. 22', '1 réu.'],
      ['', 'Mer. 23', ''],
      ['', 'Jeu. 24', ''],
      ['', 'Ven. 25', ''],
      [' weekend', 'Sam. 26', ''],
      [' weekend', 'Dim. 27', ''],
    ],
  );
  assert.deepEqual(
    [...html.matchAll(/<div class="ag-label">([^<]*)<\/div>/g)].map((match) => match[1]),
    ['Nuit', 'Soirée'],
  );
  assert.deepEqual(
    [...html.matchAll(/<span class="ag-hour" style="top:([\d.]+)%">(\d+) h<\/span>/g)].map((match) => match[2]),
    ['9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19'],
  );
  // The night of Monday lists its run, the evening the other one, in chips with their hour.
  assert.match(
    html,
    /<div class="ag-band" role="group" aria-label="Avant 9 h, Lun\. 21"><button type="button" class="ag-chip done past" aria-pressed="false" aria-label="Exécution 02:00 : Sauvegarde, réussie" title="Exécution 02:00 : Sauvegarde, réussie"><span class="ag-chip-hour">02:00<\/span> Sauvegarde<\/button><\/div>/,
  );
  assert.match(
    html,
    /<div class="ag-band" role="group" aria-label="Après 20 h, Lun\. 21"><button type="button" class="ag-chip planned"[^>]*><span class="ag-chip-hour">21:30<\/span> Sauvegarde<\/button><\/div>/,
  );
  assert.match(html, /aria-label="Avant 9 h, Mar\. 22"><\/div>/);
  // The week-end columns are the narrow ones.
  assert.match(html, /minmax\(0, 0\.55fr\) minmax\(0, 0\.55fr\)/);
  assert.equal([...html.matchAll(/class="ag-col/g)].length, 7);
  assert.equal([...html.matchAll(/class="ag-col today"/g)].length, 1);
  assert.equal([...html.matchAll(/class="ag-col weekend"/g)].length, 2);
});

test('a block says its hours, shares the column with what overlaps and shows the line of now', async () => {
  const html = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', await gridProps(await itemsOf()));
  const monday = html.slice(html.indexOf('aria-label="Lun. 21"'), html.indexOf('aria-label="Mar. 22"'));
  const blocks = [
    ...monday.matchAll(
      /<button type="button" class="ag-ev ([^"]*)" style="([^"]*)" aria-pressed="(\w+)" aria-label="([^"]*)"/g,
    ),
  ];
  assert.deepEqual(
    blocks.map((match) => [match[1], match[3], match[4]]),
    [
      ['meeting', 'false', 'Réunion 10:00–11:00 : Revue de sprint · salle Ada'],
      ['validate xs', 'false', 'Exécution 10:30 : Nettoyage, en attente de confirmation'],
    ],
  );
  // 10 h is the second hour of eleven; the run to validate is 30 minutes long (the default) and starts half an hour
  // later; they overlap, so each has half of the width.
  assert.match(blocks[0][2], /^top:9\.0909\d*%;height:9\.0909\d*%;left:0%;width:50%$/);
  assert.match(blocks[1][2], /^top:13\.6363\d*%;height:4\.5454\d*%;left:50%;width:50%$/);
  assert.match(
    monday,
    /<span class="ag-ev-title">Revue de sprint<\/span><span class="ag-ev-meta">10:00–11:00 · salle Ada<\/span>/,
  );
  // A short block keeps its title only.
  assert.match(monday, /class="ag-ev validate xs"/);
  assert.doesNotMatch(monday, /ag-ev-meta">Fournil/);
  const short = [...html.matchAll(/<button type="button" class="ag-ev [^"]* xs"[^>]*>(.*?)<\/button>/g)];
  assert.ok(short.length >= 2);
  for (const [, inside] of short) assert.doesNotMatch(inside, /ag-ev-meta/);
  // The line of now is in the column of today, 90 minutes after 9 h.
  assert.match(monday, /<div class="ag-now" style="top:13\.6363\d*%" role="presentation" aria-hidden="true"><\/div>/);
  assert.equal([...html.matchAll(/class="ag-now"/g)].length, 1);
  assert.match(
    html,
    /<div class="ag-col" role="group" aria-label="Mar\. 22"><div class="ag-blocks"><button type="button" class="ag-ev meeting xs"/,
  );
});

test('a block has a second line when it has something to say, and fades once it is over', async () => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const view = viewOf({
    meetings: [meeting('Matin', at(12, 21, 9), at(12, 21, 10)), meeting('Midi', at(12, 21, 12), at(12, 21, 13))],
    items: [scheduled({ id: 'i3', label: 'Ménage', projectId: null, maxMinutes: 60 })],
    occurrences: [run({ id: 'r9', itemId: 'i3', dueAt: at(12, 21, 14), originalDueAt: at(12, 21, 14) })],
  });
  const html = await markup(
    'agenda/AgendaGrid.tsx',
    'AgendaGrid',
    await gridProps(model.viewItems(view, () => null, now)),
  );
  const blocks = [...html.matchAll(/<button type="button" class="ag-ev ([^"]*)"[^>]*>(.*?)<\/button>/g)];
  assert.deepEqual(
    blocks.map(([, classes]) => classes),
    ['meeting past', 'meeting', 'planned'],
    'only what is over is faded',
  );
  // An hour-long run of no project and no state has nothing to say under its title.
  assert.equal(blocks[2][2], '<span class="ag-ev-title">Ménage</span>');
  assert.match(blocks[0][2], /<span class="ag-ev-meta">09:00–10:00<\/span>/);
});

test('a block that is picked says so, and a click gives its key', async () => {
  const items = await itemsOf();
  const target = items.find((item) => item.title === 'Point équipe');
  const props = await gridProps(items, target.key);
  const html = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', props);
  assert.equal([...html.matchAll(/ sel[ "]/g)].length, 1);
  assert.match(
    html,
    /class="ag-ev meeting sel xs"[^>]*aria-pressed="true" aria-label="Réunion 14:00–14:30 : Point équipe"/,
  );
  // A chip of a band is picked in the same way, and a past block is faded.
  const chip = items.find((item) => item.key === 'run:r1');
  const picked = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', await gridProps(items, chip.key));
  assert.match(picked, /class="ag-chip done past sel" aria-pressed="true"/);

  const { tree } = await render('agenda/AgendaGrid.tsx', 'AgendaGrid', props);
  calls.length = 0;
  for (const button of findAll(tree, (node) => node.type === 'button')) button.props.onClick();
  // In the order of the page: the night, the columns (each by start), the evening.
  assert.deepEqual(
    calls.map(([, key]) => key),
    [
      'run:r1',
      `meeting:${at(12, 21, 10)}|Revue de sprint`,
      'run:r2',
      `meeting:${at(12, 22, 14)}|Point équipe`,
      'run:r3',
    ],
  );
});

test('the day is the same grid on one column', async () => {
  const html = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', await gridProps(await itemsOf(), null, 'day'));
  assert.match(html, /grid-template-columns:3\.4rem minmax\(0, 1fr\);--hours:11"/);
  assert.equal([...html.matchAll(/class="ag-head/g)].length, 1);
  assert.equal([...html.matchAll(/class="ag-col/g)].length, 1);
  assert.match(html, /Lun\. 21/);
  assert.doesNotMatch(html, /Mar\. 22/);
});

// ---- The inspector

const inspect = async (item, lead = 300_000) => {
  const html = await markup('agenda/AgendaInspector.tsx', 'AgendaInspector', {
    item,
    now,
    leadMs: lead,
    actions: actionsOf(),
  });
  return html;
};
const withItem = async (key) => (await itemsOf()).find((item) => item.key === key);

test('the inspector of a meeting says its day, its hours, its place and its reminder, in read-only', async () => {
  const html = await inspect(await withItem(`meeting:${at(12, 21, 10)}|Revue de sprint`));
  assert.match(html, /<aside class="space-inspector" aria-label="Réunion">/);
  assert.match(html, /<strong>Revue de sprint<\/strong><span class="pill status running">en cours<\/span>/);
  assert.match(
    html,
    /<dt>Jour<\/dt><dd>Aujourd’hui<\/dd><dt>Horaire<\/dt><dd>10:00–11:00<\/dd><dt>Durée<\/dt><dd>1 h 00<\/dd><dt>Lieu<\/dt><dd>salle Ada<\/dd><\/dl>/,
  );
  assert.doesNotMatch(html, /Rappel/, 'started: no reminder to come');
  assert.match(html, /lecture seule/);

  const later = await inspect(await withItem(`meeting:${at(12, 22, 14)}|Point équipe`));
  assert.match(later, /<dt>Jour<\/dt><dd>Demain<\/dd>/);
  assert.match(later, /<dt>Rappel<\/dt><dd>13:55 \(5 min avant\)<\/dd>/);
  assert.doesNotMatch(later, /Lieu|pill status/);
  const wide = await inspect(await withItem(`meeting:${at(12, 22, 14)}|Point équipe`), 15 * 60_000);
  assert.match(wide, /<dt>Rappel<\/dt><dd>13:45 \(15 min avant\)<\/dd>/);
});

test('the inspector of a run says when it is due and how it went, and opens its session', async () => {
  const done = await inspect(await withItem('run:r1'));
  assert.match(done, /<aside class="space-inspector" aria-label="Exécution">/);
  assert.match(done, /<strong>Sauvegarde<\/strong><span class="pill task-status done">réussie<\/span>/);
  assert.match(
    done,
    /<dt>Élément<\/dt><dd>Modèle récurrent<\/dd><dt>Projet<\/dt><dd>Fournil<\/dd><dt>Prévue<\/dt><dd>Aujourd’hui 02:00<\/dd><dt>Début<\/dt><dd>Aujourd’hui 02:00<\/dd><dt>Fin<\/dt><dd>Aujourd’hui 02:12<\/dd><dt>Durée<\/dt><dd>12 min<\/dd><dt>Session<\/dt><dd><a href="#\/s\/s1" title="Ouvrir la session de cette exécution">Ouvrir la session<\/a><\/dd>/,
  );
  assert.doesNotMatch(done, /Motif|Résumé|Déplacée/);

  const waiting = await inspect(await withItem('run:r2'));
  assert.match(waiting, /<span class="pill status waiting">en attente de confirmation<\/span>/);
  assert.match(waiting, /<dt>Élément<\/dt><dd>Modèle récurrent<\/dd><dt>Prévue<\/dt><dd>Aujourd’hui 10:30<\/dd><\/dl>/);
  assert.doesNotMatch(waiting, /Projet|Session|Début/);

  const model = await createTree({}).load('agenda/grid-model.ts');
  const moved = model.runItem(
    run({
      id: 'r9',
      status: 'failed',
      reason: 'Délai dépassé',
      summary: 'Rien n’a été écrit',
      dueAt: at(12, 22, 9),
      originalDueAt: at(12, 21, 9),
    }),
    scheduled({ problem: null }),
    'Fournil',
    now,
  );
  const failed = await inspect(moved);
  assert.match(failed, /<span class="pill status failed">échouée<\/span>/);
  assert.match(failed, /<dt>Prévue<\/dt><dd>Demain 09:00<\/dd><dt>Déplacée de<\/dt><dd>Aujourd’hui 09:00<\/dd>/);
  assert.match(failed, /<dt>Motif<\/dt><dd>Délai dépassé<\/dd><dt>Résumé<\/dt><dd>Rien n’a été écrit<\/dd>/);

  const broken = model.runItem(run({ id: 'r8' }), scheduled({ problem: 'récurrence illisible' }), null, now);
  assert.match(
    await inspect(broken),
    /<p class="form-error" role="alert">Cet élément ne peut plus être planifié : récurrence illisible<\/p>/,
  );
});

test('the inspector has a word for each state of a run and for nothing picked', async () => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const pills = {};
  for (const status of [
    'pending',
    'waiting-confirm',
    'waiting-place',
    'launching',
    'running',
    'succeeded',
    'failed',
    'missed',
    'skipped',
    'cancelled',
  ]) {
    const html = await inspect(model.runItem(run({ status }), scheduled(), null, now));
    pills[status] = /<span class="pill ([^"]*)">([^<]*)<\/span>/.exec(html).slice(1, 3).join('|');
  }
  assert.deepEqual(pills, {
    pending: 'status idle|en attente',
    'waiting-confirm': 'status waiting|en attente de confirmation',
    'waiting-place': 'status idle|en attente d’une place',
    launching: 'status running|en cours de lancement',
    running: 'status running|en cours',
    succeeded: 'task-status done|réussie',
    failed: 'status failed|échouée',
    missed: 'status exited|non lancée',
    skipped: 'status exited|sautée',
    cancelled: 'status exited|annulée',
  });
  const none = await inspect(null);
  assert.match(
    none,
    /<aside class="space-inspector" aria-label="Détail"><p class="empty-hint">Choisir une entrée de l’agenda pour la détailler\.<\/p>/,
  );
});

// ---- The screen

/** What the screen and the inspector write, noted in `writes`; a refusal rejects like the server's would. */
const actionsOf = () => ({
  edit: (item) => calls.push(['edit', item.id]),
  runNow: written('runNow'),
  skip: written('skip'),
  confirm: written('confirm'),
  unplace: written('unplace'),
  resize: written('resize'),
  save: written('save'),
  remove: written('remove'),
});

/** What a drag carries and where it ends, noted in `calls`; `patch.active` is what is carried now. */
const dragOf = (patch = {}) => ({
  active: null,
  start: (payload) => calls.push(['drag-start', payload]),
  end: () => calls.push(['drag-end']),
  drop: (payload, when) => calls.push(['drop', payload, when]),
  refuse: (message) => calls.push(['refuse', message]),
  ...patch,
});

const screenProps = (patch = {}) => ({
  period: undefined,
  now,
  reading: { view: week(), planningUnavailable: false, failure: null },
  context: { view: week(), planningUnavailable: false, failure: null },
  reminders,
  projects: store.projects,
  sessions: [],
  epics: [],
  tasks: [],
  machineName: 'Poste de test',
  todos: [],
  todosFailure: null,
  filters: ALL,
  selected: null,
  editing: null,
  horizon: { view: null, planningUnavailable: false, failure: null },
  actions: actionsOf(),
  drag: dragOf(),
  report: null,
  onPlan: () => calls.push(['plan']),
  onEdit: (id) => calls.push(['edit-model', id]),
  onPlanTask: (id) => calls.push(['plan-task', id]),
  onDuplicate: (draft) => calls.push(['duplicate', draft.title]),
  onCloseEditor: () => calls.push(['close']),
  onSelect: (key) => calls.push(['select', key]),
  onToday: () => calls.push(['today']),
  onShift: (direction) => calls.push(['shift', direction]),
  onMode: (mode) => calls.push(['mode', mode]),
  onFilter: (filter) => calls.push(['filter', filter]),
  onAnchor: (day) => calls.push(['anchor', day]),
  onOpenDay: (day) => calls.push(['open', day]),
  onGoTo: (key, when) => calls.push(['goto', key, when]),
  ...patch,
});
const screen = async (patch = {}, mode = 'week') =>
  markup('agenda/AgendaSpace.tsx', 'AgendaScreen', screenProps({ period: await periodOf(mode, at(12, 21)), ...patch }));

test('the screen puts the bar, the grid and the inspector under the counts of the period', async () => {
  const html = await screen();
  assert.match(
    html,
    /<h1>Agenda<\/h1><span class="space-count">2 réunions<\/span><span class="space-count">3 exécutions<\/span><span class="space-count">calendrier lu à 09:58<\/span>/,
  );
  // [SPEC-AG-6] The mockup has no title line: the title and the counts stay for the screen readers.
  assert.match(html, /<header class="space-head sr-only"><h1>Agenda<\/h1>/);
  assert.match(html, /<section class="agenda-space" aria-label="Agenda">/);
  assert.ok(html.indexOf('class="agenda-bar"') < html.indexOf('class="agenda-side"'));
  assert.ok(html.indexOf('class="agenda-side"') < html.indexOf('class="agenda-grid"'));
  assert.ok(html.indexOf('class="agenda-grid"') < html.indexOf('class="space-inspector"'));
  assert.match(html, /<div class="space-split"><aside class="agenda-side"/);
  assert.match(
    html,
    /<h2 class="agenda-period">21 – 27 décembre 2026<span class="agenda-week">, semaine 52<\/span><\/h2>/,
  );
  // Nothing picked: the inspector says what to do.
  assert.match(html, /aria-label="Détail"><p class="empty-hint">Choisir une entrée/);
  // A reading with nothing to say adds no note, no error, no waiting message.
  assert.doesNotMatch(html, /form-error|agenda-hint|Chargement/);
  const single = await markup(
    'agenda/AgendaSpace.tsx',
    'AgendaScreen',
    screenProps({ period: await periodOf('day', at(12, 22)) }),
  );
  assert.match(
    single,
    /<h2 class="agenda-period">mardi 22 décembre 2026<span class="agenda-week">, semaine 52<\/span><\/h2>/,
  );
});

test('the screen shows the inspector of the entry that is picked, and none when the entry is gone', async () => {
  const meetingKey = `meeting:${at(12, 22, 14)}|Point équipe`;
  const picked = await screen({ selected: meetingKey });
  assert.match(picked, /aria-label="Réunion"><div class="space-inspector-head"><strong>Point équipe<\/strong>/);
  assert.match(picked, /<dd>Demain<\/dd>/);
  const run2 = await screen({ selected: 'run:r2' });
  assert.match(run2, /aria-label="Exécution"><div class="space-inspector-head"><strong>Nettoyage<\/strong>/);
  assert.match(run2, /<dt>Prévue<\/dt><dd>Aujourd’hui 10:30<\/dd>/);
  // The project of an item comes from the projects of the store: none for an item without one.
  assert.doesNotMatch(run2, /Projet/);
  const run1 = await screen({ selected: 'run:r3' });
  assert.match(run1, /<dt>Projet<\/dt><dd>Fournil<\/dd>/);
  // The week moved on and the entry is not in the reading any more.
  const gone = await screen({ selected: 'run:absent' });
  assert.match(gone, /aria-label="Détail"/);
  const other = await screen({
    selected: meetingKey,
    reading: { view: viewOf(), planningUnavailable: false, failure: null },
  });
  assert.match(other, /aria-label="Détail"/);
});

test('the screen waits for the first reading, then says why a reading failed and what it still shows', async () => {
  const loading = await screen({ reading: { view: null, planningUnavailable: false, failure: null } });
  assert.match(loading, /<p class="empty-hint" role="status">Chargement…<\/p>/);
  assert.doesNotMatch(loading, /space-count|form-error/);
  assert.match(loading, /class="agenda-grid"/, 'the days are drawn while the reading comes');

  const failed = await screen({ reading: { view: null, planningUnavailable: false, failure: 'Connexion refusée' } });
  assert.match(
    failed,
    /<p class="form-error space-error" role="alert">Lecture de l’agenda impossible : Connexion refusée<\/p>/,
  );
  assert.doesNotMatch(failed, /Chargement|space-error-note/);

  const kept = await screen({ reading: { view: week(), planningUnavailable: false, failure: 'Délai dépassé' } });
  assert.match(
    kept,
    /<p class="form-error space-error" role="alert">Lecture de l’agenda impossible : Délai dépassé<span class="space-error-note">Ce que la grille montre est la dernière lecture réussie\.<\/span><\/p>/,
  );
  assert.match(kept, /Revue de sprint/);

  const feed = await screen({
    reading: {
      view: viewOf({ ...week(), calendar: calendarOf({ error: 'Flux illisible' }) }),
      planningUnavailable: false,
      failure: null,
    },
  });
  assert.match(
    feed,
    /Lecture du calendrier Outlook impossible : Flux illisible<span class="space-error-note">Les réunions affichées sont celles de la dernière lecture réussie, à 09:58\.<\/span>/,
  );
});

test('the screen tells a machine without calendar or planner, and a period beyond what it reads', async () => {
  const none = await screen({
    reading: {
      view: viewOf({ calendar: calendarOf({ enabled: false, fetchedAt: null }) }),
      planningUnavailable: false,
      failure: null,
    },
  });
  assert.match(
    none,
    /<p class="hint agenda-hint">Aucun agenda Outlook n’est configuré sur cette machine \(CEREBRO_CALENDAR_ICS_URL\)\.<\/p>/,
  );
  assert.match(none, /0 réunion<\/span><span class="space-count">0 exécution<\/span>/);
  assert.doesNotMatch(none, /calendrier lu/);
  assert.match(none, /class="agenda-grid"/, 'the grid stays: scheduled items do not need a calendar');

  const old = await screen({
    reading: { view: viewOf({ meetings: week().meetings }), planningUnavailable: true, failure: null },
  });
  assert.match(
    old,
    /<p class="hint agenda-hint">Planification indisponible sur cette machine : seules les réunions s’affichent\.<\/p>/,
  );

  const far = await markup(
    'agenda/AgendaSpace.tsx',
    'AgendaScreen',
    screenProps({ period: await periodOf('week', at(2, 1, 0, 0, 2027)) }),
  );
  assert.match(far, /<p class="hint agenda-hint">Les réunions ne sont lues que du 1 décembre 2026 au 3 janvier 2027/);
});

test('the lead of the reminder in the inspector is the one of the machine, 5 minutes before it is read', async () => {
  const selected = `meeting:${at(12, 22, 14)}|Point équipe`;
  assert.match(await screen({ selected }), /13:55 \(5 min avant\)/);
  assert.match(
    await screen({ selected, reminders: { ...reminders, view: reminderView({ reminderMinutes: 20 }) } }),
    /13:40 \(20 min avant\)/,
  );
  assert.match(await screen({ selected, reminders: { ...reminders, view: null } }), /13:55 \(5 min avant\)/);
});

// ---- The container

test('the space starts on the week of today and moves with the bar', async () => {
  mock.timers.enable({ apis: ['Date'], now: at(12, 23, 15, 20) });
  try {
    asked.length = 0;
    reading.current = { view: null, planningUnavailable: false, failure: null };
    const { exports, updates } = await load('agenda/AgendaSpace.tsx');
    const element = exports.AgendaSpace();
    assert.equal(element.type, exports.AgendaScreen);
    const { props } = element;
    assert.deepEqual([asked[0].mode, asked[0].from, asked[0].to], ['week', at(12, 21), at(12, 28)]);
    assert.equal(props.now, now);
    assert.equal(props.selected, null);
    assert.equal(props.reading, reading.current);
    assert.equal(props.reminders, reminders);
    assert.equal(props.projects, store.projects);
    // The left column reads its own days, from the last week to the next three days, and the to-do list and the sessions
    // are those of the frame and of the store.
    assert.deepEqual([asked[1].from, asked[1].to], [at(12, 14), at(12, 24)]);
    assert.equal(props.context, reading.current);
    assert.equal(props.sessions, store.sessions);
    assert.equal(props.todos, todosState.items);
    assert.equal(props.todosFailure, null);
    assert.deepEqual([...props.filters], ['meetings', 'recurring', 'once', 'unplanned', 'past']);

    // « Aujourd'hui » comes back from any day.
    const away = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 7)]);
    away.exports.AgendaSpace().props.onToday();
    assert.deepEqual(away.updates, [{ index: 1, value: at(12, 23) }]);
    // The period is built again only when the display or the day changes.
    const memo = fakeReact(['week', at(12, 7)]);
    const memos = [];
    memo.react.useMemo = (factory, deps) => {
      memos.push(deps);
      return factory();
    };
    (await createTree(stubs, memo.react).load('agenda/AgendaSpace.tsx')).AgendaSpace();
    // The period; the days around today of the left column; the days to come of the editor.
    assert.deepEqual(memos, [['week', at(12, 7)], [at(12, 21)], [at(12, 21)]]);

    props.onShift(1);
    props.onShift(-1);
    props.onMode('day');
    props.onSelect('run:r1');
    props.onToday();
    // The anchor is the midnight of the day: the next one is a week later, from midnight.
    assert.deepEqual(updates, [
      { index: 1, value: at(12, 30) },
      { index: 1, value: at(12, 16) },
      { index: 0, value: 'day' },
      { index: 2, value: 'run:r1' },
      // Another entry takes the inspector: the editor, if it was open, closes.
      { index: 4, value: null },
      { index: 1, value: at(12, 23) },
    ]);
    // In day mode the arrows move by a day.
    const day = await load('agenda/AgendaSpace.tsx', stubs, ['day', at(12, 23)]);
    asked.length = 0;
    const dayProps = day.exports.AgendaSpace().props;
    assert.deepEqual([asked[0].mode, asked[0].from, asked[0].to], ['day', at(12, 23), at(12, 24)]);
    dayProps.onShift(1);
    dayProps.onShift(-1);
    assert.deepEqual(day.updates, [
      { index: 1, value: at(12, 24) },
      { index: 1, value: at(12, 22) },
    ]);
  } finally {
    mock.timers.reset();
  }
});

test('« open » on a meeting of the palette goes to its day and picks it, once', async () => {
  consumed.length = 0;
  focus.request = { space: 'agenda', key: `${at(1, 6, 14, 30, 2027)}|Point | équipe`, seq: 7 };
  try {
    const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 21)], { effects: true });
    exports.AgendaSpace();
    assert.deepEqual(consumed, [7]);
    assert.deepEqual(updates, [
      { index: 1, value: at(1, 6, 0, 0, 2027) },
      { index: 2, value: `meeting:${at(1, 6, 14, 30, 2027)}|Point | équipe` },
    ]);

    // A key that is not a meeting is taken, and picks nothing.
    consumed.length = 0;
    focus.request = { space: 'agenda', key: 'absent', seq: 8 };
    const bad = await load('agenda/AgendaSpace.tsx', stubs, [], { effects: true });
    bad.exports.AgendaSpace();
    assert.deepEqual(consumed, [8]);
    assert.deepEqual(bad.updates, []);

    // No request: nothing moves.
    consumed.length = 0;
    focus.request = null;
    const idle = await load('agenda/AgendaSpace.tsx', stubs, [], { effects: true });
    idle.exports.AgendaSpace();
    assert.deepEqual([consumed, idle.updates], [[], []]);
  } finally {
    focus.request = null;
  }
});

test('« Planifier une tâche récurrente… » of the palette opens the editor on a new daily model, once', async () => {
  consumed.length = 0;
  const text = 'Relancer les paniers en retard\nchaque lundi, avec la liste des clients';
  focus.request = { space: 'agenda', key: 'plan-recurring', text, seq: 9 };
  try {
    const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 21)], { effects: true });
    exports.AgendaSpace();
    assert.deepEqual(consumed, [9]);
    assert.equal(updates.length, 1, 'the day and the selection stay where they were');
    assert.equal(updates[0].index, 4);
    const { key, draft } = updates[0].value;
    assert.equal(key, 'new#1');
    assert.deepEqual(
      [draft.itemId, draft.kind, draft.recurrence, draft.projectId, draft.date, draft.time],
      [null, 'template', 'daily', 'p1', '2026-12-21', '10:45'],
    );
    assert.equal(draft.title, 'Relancer les paniers en retard');
    assert.equal(draft.instructions, text);
    assert.deepEqual(writes, [], 'nothing is saved until the editor says so');
  } finally {
    focus.request = null;
  }
});

test('« Planifier… » of the inspector of a task opens its item, or a new one for the task, once the items are read', async () => {
  const states = ['week', at(12, 21)];
  const request = (taskId, seq) => {
    focus.request = { space: 'agenda', key: `plan-task:${taskId}`, text: '', seq };
  };
  const ask = async () => {
    const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, states, { effects: true });
    exports.AgendaSpace();
    return updates;
  };
  const planned = scheduled({
    id: 'i9',
    kind: 'task',
    taskId: 'k1',
    title: 'Huiler les gonds',
    label: 'Huiler les gonds',
    recurrence: { kind: 'once', at: at(12, 22, 9) },
    execution: { type: 'backlog' },
  });
  const before = { tasks: store.tasks, reading: reading.current };
  try {
    store.tasks = [taskOf()];
    // The items are not read yet: the request waits, nothing opens, nothing is taken.
    consumed.length = 0;
    reading.current = noReading;
    request('k1', 21);
    assert.deepEqual([await ask(), consumed], [[], []]);

    // A task that has no item: a new item for the task, from the next quarter of an hour.
    reading.current = readingOf({ items: [] });
    request('k1', 22);
    const fresh = await ask();
    assert.deepEqual(consumed, [22]);
    assert.equal(fresh.length, 1, 'the day and the selection stay where they were');
    assert.equal(fresh[0].index, 4);
    const draft = fresh[0].value.draft;
    assert.deepEqual(
      [draft.itemId, draft.kind, draft.taskId, draft.projectId, draft.date, draft.time],
      [null, 'task', 'k1', 'p1', '2026-12-21', '10:45'],
    );
    assert.equal(draft.label, 'Huiler les gonds');

    // A task that is planned already: the editor opens on its item.
    consumed.length = 0;
    reading.current = readingOf({ items: [planned] });
    request('k1', 23);
    const existing = await ask();
    assert.deepEqual(consumed, [23]);
    assert.deepEqual(
      [existing[0].value.draft.itemId, existing[0].value.draft.date, existing[0].value.draft.time],
      ['i9', '2026-12-22', '09:00'],
    );

    // A reading that failed does not hold the request: the editor opens on a new item and the screen says the failure.
    consumed.length = 0;
    reading.current = { view: null, planningUnavailable: false, failure: 'Lecture impossible' };
    request('k1', 24);
    const failed = await ask();
    assert.deepEqual(consumed, [24]);
    assert.equal(failed[0].value.draft.taskId, 'k1');

    // A task the store does not hold is taken and opens nothing.
    consumed.length = 0;
    reading.current = readingOf({ items: [] });
    request('inconnue', 25);
    assert.deepEqual([await ask(), consumed], [[], [25]]);
  } finally {
    focus.request = null;
    store.tasks = before.tasks;
    reading.current = before.reading;
  }
});

test('« À une heure… » of an epic opens its item, or a new one for the epic in a session to pick, once the items are read [SPEC-AG-11]', async () => {
  const states = ['week', at(12, 21)];
  const request = (epicId, seq) => {
    focus.request = { space: 'agenda', key: `plan-epic:${epicId}`, text: '', seq };
  };
  const ask = async () => {
    const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, states, { effects: true });
    exports.AgendaSpace();
    return updates;
  };
  const planned = scheduled({
    id: 'i8',
    kind: 'epic',
    epicId: 'e1',
    projectId: null,
    title: '',
    label: 'Poser les étagères',
    recurrence: { kind: 'once', at: at(12, 22, 18, 30) },
    execution: { type: 'imposed-session', sessionId: 's1' },
  });
  const before = { epics: store.epics, tasks: store.tasks, reading: reading.current };
  try {
    store.epics = [{ id: 'e1', projectId: 'p1', title: 'Poser les étagères' }];
    store.tasks = [taskOf({ id: 'e1' })];
    // The items are not read yet: the request waits.
    consumed.length = 0;
    reading.current = noReading;
    request('e1', 31);
    assert.deepEqual([await ask(), consumed], [[], []]);

    // An epic with no item: a new item for the epic, given to a session that the editor asks to pick.
    reading.current = readingOf({ items: [] });
    request('e1', 32);
    const fresh = await ask();
    assert.deepEqual(consumed, [32]);
    assert.equal(fresh.length, 1);
    const draft = fresh[0].value.draft;
    assert.deepEqual(
      [draft.itemId, draft.kind, draft.epicId, draft.taskId, draft.projectId, draft.date, draft.time],
      [null, 'epic', 'e1', null, 'p1', '2026-12-21', '10:45'],
    );
    assert.deepEqual([draft.label, draft.execution, draft.sessionId], ['Poser les étagères', 'imposed-session', null]);

    // An epic that is planned already: its item opens (a task of the same id is not taken for it).
    consumed.length = 0;
    reading.current = readingOf({ items: [scheduled(), planned] });
    request('e1', 33);
    const existing = await ask();
    assert.deepEqual(consumed, [33]);
    assert.deepEqual(
      [existing[0].value.draft.itemId, existing[0].value.draft.sessionId, existing[0].value.draft.time],
      ['i8', 's1', '18:30'],
    );

    // A reading that failed does not hold the request.
    consumed.length = 0;
    reading.current = { view: null, planningUnavailable: false, failure: 'Lecture impossible' };
    request('e1', 34);
    const failed = await ask();
    assert.deepEqual(consumed, [34]);
    assert.equal(failed[0].value.draft.epicId, 'e1');

    // An epic the store does not hold is taken and opens nothing.
    consumed.length = 0;
    reading.current = readingOf({ items: [] });
    request('inconnu', 35);
    assert.deepEqual([await ask(), consumed], [[], [35]]);
  } finally {
    focus.request = null;
    store.epics = before.epics;
    store.tasks = before.tasks;
    reading.current = before.reading;
  }
});

// ---- The reading of a period

const readingStubs = (overrides = {}) => {
  const log = { fetched: [], calendar: [], deps: [], polls: [] };
  const state = { agenda: null, calendar: { status: null, failure: null } };
  return {
    log,
    state,
    stubs: {
      'store.tsx': { useStore: () => store },
      'api.ts': {
        getAgenda: async (from, to) => {
          log.fetched.push([from, to]);
          return state.agenda;
        },
      },
      'polling.tsx': {
        usePolling: (fetcher, intervalMs, options) => {
          log.polls.push({ fetcher, intervalMs, options });
          return async () => {};
        },
      },
      'agenda/useCalendar.ts': {
        useCalendarReading: (enabled) => {
          log.calendar.push(enabled);
          return state.calendar;
        },
      },
      ...overrides,
    },
  };
};
async function readingHook(stubbed, states, period) {
  const fake = fakeReact(states);
  const seen = [];
  fake.react.useCallback = (callback, deps) => {
    seen.push(deps);
    return callback;
  };
  const { useAgendaReading } = await createTree(stubbed, fake.react).load('agenda/useAgendaReading.ts');
  return { result: useAgendaReading(period), updates: fake.updates, deps: seen };
}

test('the reading of a period asks the machine for its days, again at every change of the agenda', async () => {
  const { stubs: stubbed, log, state } = readingStubs();
  const period = await periodOf('week', at(12, 21));
  store.agendaVersion = 3;
  try {
    const first = await readingHook(stubbed, [], period);
    assert.deepEqual(first.result, { view: null, planningUnavailable: false, failure: null });
    const poll = log.polls[0];
    assert.equal(poll.intervalMs, 60_000);
    assert.equal(poll.options.enabled, true);
    assert.deepEqual(first.deps, [[at(12, 21), at(12, 28), 3]], 'a new period or a new version is a new reading');
    state.agenda = week();
    assert.deepEqual(await poll.fetcher(), { from: at(12, 21), to: at(12, 28), view: week() });
    assert.deepEqual(log.fetched, [[at(12, 21), at(12, 28)]]);
    store.connected = false;
    await readingHook(stubbed, [], period);
    assert.equal(log.polls[1].options.enabled, false, 'no reading while the machine is not reachable');
  } finally {
    store.agendaVersion = 0;
    store.connected = true;
  }
});

test('only the reading of the period on screen is drawn, and a failed one leaves the last good reading', async () => {
  const { stubs: stubbed, log } = readingStubs();
  const period = await periodOf('week', at(12, 21));
  const good = { from: at(12, 21), to: at(12, 28), view: week() };
  const first = await readingHook(stubbed, [], period);
  log.polls[0].options.onData(good);
  assert.deepEqual(first.updates, [
    { index: 0, value: good },
    { index: 1, value: null },
  ]);

  const drawn = await readingHook(stubbed, [good], period);
  assert.equal(drawn.result.view, good.view);
  assert.equal(drawn.result.failure, null);
  // The week after is not the one that was read: nothing is drawn for it yet.
  const next = await readingHook(stubbed, [good], await periodOf('week', at(12, 28)));
  assert.deepEqual(next.result, { view: null, planningUnavailable: false, failure: null });
  // The same days seen as a day are not the same reading either, nor the last day of the week seen alone.
  assert.equal((await readingHook(stubbed, [good], await periodOf('day', at(12, 21)))).result.view, null);
  assert.equal((await readingHook(stubbed, [good], await periodOf('day', at(12, 27)))).result.view, null);

  // A failure keeps the view and says why; the next reading that succeeds clears it.
  const failed = await readingHook(stubbed, [good, 'Délai dépassé'], period);
  assert.deepEqual([failed.result.view, failed.result.failure], [good.view, 'Délai dépassé']);
  log.polls[0].options.onError(new Error('Connexion refusée'));
  log.polls[0].options.onError('refusé');
  assert.deepEqual(
    first.updates.slice(2).map((update) => update.value),
    ['Connexion refusée', 'erreur inconnue'],
  );
});

test('a machine without the route shows its meetings from the calendar, and says so', async () => {
  const { stubs: stubbed, log, state } = readingStubs();
  const period = await periodOf('week', at(12, 21));
  const events = [
    meeting('Revue', at(12, 21, 10), at(12, 21, 11)),
    meeting('Hors semaine', at(12, 29, 10), at(12, 29, 11)),
  ];
  const nothing = { from: at(12, 21), to: at(12, 28), view: null };
  state.calendar = {
    status: { enabled: true, events, fetchedAt: at(12, 21, 9, 58), error: null, windowEnd: at(1, 4, 0, 0, 2027) },
    failure: null,
  };
  const fallback = await readingHook(stubbed, [nothing], period);
  assert.equal(fallback.result.planningUnavailable, true);
  assert.deepEqual(log.calendar, [true], 'the calendar is read only when the machine has no agenda');
  assert.deepEqual(fallback.result.view.meetings, [events[0]]);
  assert.deepEqual([fallback.result.view.items, fallback.result.view.occurrences], [[], []]);
  assert.equal(fallback.result.failure, null);

  // Not read yet: no view, and the failure of the calendar is the one said.
  log.calendar.length = 0;
  state.calendar = { status: null, failure: 'Délai dépassé' };
  const waiting = await readingHook(stubbed, [nothing], period);
  assert.deepEqual(
    [waiting.result.view, waiting.result.planningUnavailable, waiting.result.failure],
    [null, true, 'Délai dépassé'],
  );
  // Before the first reading, and with a machine that has the route, the calendar is not read.
  log.calendar.length = 0;
  await readingHook(stubbed, [], period);
  await readingHook(stubbed, [{ ...nothing, view: week() }], period);
  assert.deepEqual(log.calendar, [false, false]);
});

// ---- The filters, the month, the list and the left column [SPEC-AG-6]

const sessionOf = (patch = {}) => ({
  id: 's9',
  projectId: 'p1',
  agent: 'claude',
  model: null,
  title: 'Corriger le bug',
  status: 'idle',
  createdAt: at(12, 21, 9),
  updatedAt: at(12, 21, 11),
  epic: null,
  ...patch,
});
const todoOf = (patch = {}) => ({
  id: 't1',
  text: 'Appeler le fournisseur',
  done: false,
  createdAt: 0,
  updatedAt: 0,
  plannedAt: at(12, 21, 14),
  plannedMinutes: 30,
  ...patch,
});
const sideOf = (html) => /<aside class="agenda-side".*?<\/aside>/s.exec(html)[0];

test('the filters are five buttons that say what is shown, and switch it off or on', async () => {
  const { tree } = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('week', at(12, 21)),
    reminders,
    filters: new Set(['meetings', 'once']),
    onToday() {},
    onShift() {},
    onMode() {},
    onFilter: (filter) => calls.push(['filter', filter]),
  });
  const [filters] = findAll(tree, (node) => node.props?.className === 'agenda-filters');
  assert.equal(textOf(findAll(filters, (node) => node.props?.className === 'agenda-reminders-label')[0]), 'Afficher');
  const [group] = findAll(filters, (node) => node.props?.role === 'group');
  assert.equal(group.props['aria-label'], 'Afficher');
  const toggles = findAll(group, (node) => node.type === 'button');
  assert.deepEqual(toggles.map(textOf), [
    'Réunions Outlook',
    'Récurrentes',
    'Ponctuelles',
    'Non planifiées',
    'Passées',
  ]);
  assert.deepEqual(
    toggles.map((node) => node.props['aria-pressed']),
    [true, false, true, false, false],
  );
  assert.ok(toggles.every((node) => node.props.title.length > 10));
  calls.length = 0;
  toggles[1].props.onClick();
  toggles[4].props.onClick();
  assert.deepEqual(calls, [
    ['filter', 'recurring'],
    ['filter', 'past'],
  ]);
});

test('[SPEC-AG-6] the bar has two lines: the period, then the filters with their counts and the reminders', async () => {
  const { tree } = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('week', at(12, 21)),
    reminders,
    filters: ALL,
    counts: { meetings: 14, recurring: 30, once: 6, unplanned: 0 },
    onToday() {},
    onShift() {},
    onMode() {},
    onFilter() {},
  });
  const [bar] = findAll(tree, (node) => node.props?.className === 'agenda-bar');
  const parts = [].concat(bar.props.children).flat();
  const kinds = parts.map((part) => part.props?.className ?? part.props?.['aria-label'] ?? part.type?.name);
  const brk = kinds.indexOf('agenda-bar-break');
  assert.ok(brk > 0, 'a break ends the first line');
  assert.ok(kinds.indexOf('Période') < brk && kinds.indexOf('agenda-period') < brk);
  assert.ok(kinds.indexOf('agenda-filters') > brk, 'the filters open the second line');
  assert.ok(
    kinds.indexOf('agenda-reminders') > kinds.indexOf('agenda-filters'),
    'the reminders come after the filters, at the right of the second line',
  );
  const [filters] = findAll(tree, (node) => node.props?.className === 'agenda-filters');
  const toggles = findAll(filters, (node) => node.type === 'button');
  assert.deepEqual(toggles.map(textOf), [
    'Réunions Outlook 14',
    'Récurrentes 30',
    'Ponctuelles 6',
    'Non planifiées 0',
    'Passées',
  ]);
  const bare = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('week', at(12, 21)),
    reminders,
    filters: ALL,
    onToday() {},
    onShift() {},
    onMode() {},
    onFilter() {},
  });
  const [bareFilters] = findAll(bare.tree, (node) => node.props?.className === 'agenda-filters');
  assert.deepEqual(
    findAll(bareFilters, (node) => node.type === 'button').map(textOf),
    ['Réunions Outlook', 'Récurrentes', 'Ponctuelles', 'Non planifiées', 'Passées'],
    'before the reading, the chips carry no count',
  );
});

test('the month and the list have their own arrows and title', async () => {
  const handlers = { filters: ALL, onToday() {}, onShift: (d) => calls.push(['shift', d]), onMode() {}, onFilter() {} };
  const month = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('month', at(12, 21)),
    reminders,
    ...handlers,
  });
  assert.equal(textOf(findAll(month.tree, (node) => node.type === 'h2')[0]), 'décembre 2026');
  assert.equal(named(month.tree, 'Semaine précédente').length, 0);
  calls.length = 0;
  named(month.tree, 'Mois précédent')[0].props.onClick();
  named(month.tree, 'Mois suivant')[0].props.onClick();
  assert.deepEqual(calls, [
    ['shift', -1],
    ['shift', 1],
  ]);
  const list = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('list', at(12, 21)),
    reminders,
    ...handlers,
  });
  assert.equal(textOf(findAll(list.tree, (node) => node.type === 'h2')[0]), '21 – 27 décembre 2026, semaine 52');
  assert.equal(named(list.tree, 'Semaine précédente').length, 1);
  assert.equal(named(list.tree, 'Semaine suivante').length, 1);
});

const monthProps = async (items = [], anchor = at(12, 21)) => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const period = await periodOf('month', anchor);
  return {
    columns: model.gridDays(period, items, now),
    anchor: period.anchor,
    onPickDay: (day) => calls.push(['pick', day]),
  };
};

test('the month is a box a day with the counts of the day, and a click opens the day', async () => {
  const props = await monthProps(await itemsOf());
  const html = await markup('agenda/AgendaMonth.tsx', 'AgendaMonth', props);
  assert.match(html, /^<div class="agenda-month" role="group" aria-label="Mois de l’agenda">/);
  assert.equal([...html.matchAll(/class="am-head/g)].length, 7);
  assert.deepEqual(
    [...html.matchAll(/<div class="am-head[^"]*">([^<]*)<\/div>/g)].map((match) => match[1]),
    ['Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.', 'Dim.'],
  );
  assert.equal([...html.matchAll(/<button/g)].length, 35);
  assert.match(html, /aria-label="Lundi 21 décembre : 1 réu\. · 3 exéc\."/);
  assert.match(html, /aria-label="Mardi 22 décembre : 1 réu\."/);
  assert.match(html, /aria-label="Mercredi 23 décembre : rien de prévu"/);
  assert.match(
    html,
    /<span class="am-counts"><span class="day-count">1 réu\.<\/span> · <span class="day-count">3 exéc\.<\/span><\/span>/,
    'each count stays whole when the line wraps',
  );
  // Today is marked for the screen readers too, and only today.
  assert.equal([...html.matchAll(/aria-current="date"/g)].length, 1);
  assert.match(html, /class="am-cell today" aria-label="Lundi 21 décembre[^"]*" aria-current="date"/);
  // The days around the month are dimmed: 30 November and 1 to 3 January. The week-ends are the others.
  assert.equal([...html.matchAll(/class="am-cell[^"]* outside"/g)].length, 4);
  assert.equal([...html.matchAll(/class="am-cell[^"]*weekend/g)].length, 10);
  // The first of a month says which.
  assert.match(html, /<span class="am-date">1 déc\.<\/span>/);
  assert.match(html, /<span class="am-date">1 janv\.<\/span>/);
  assert.match(html, /<span class="am-date">22<\/span>/);

  const { tree } = await render('agenda/AgendaMonth.tsx', 'AgendaMonth', props);
  calls.length = 0;
  const cells = findAll(tree, (node) => node.type === 'button');
  cells[0].props.onClick();
  cells[21].props.onClick();
  assert.deepEqual(calls, [
    ['pick', at(11, 30)],
    ['pick', at(12, 21)],
  ]);
  // A month that holds nothing says so in every box.
  const empty = await markup('agenda/AgendaMonth.tsx', 'AgendaMonth', await monthProps([], at(2, 10, 0, 0, 2027)));
  assert.equal([...empty.matchAll(/rien de prévu/g)].length, 28);
  assert.doesNotMatch(empty, /outside/);
});

test('the list has a heading a day and a row an entry, and a click picks the entry', async () => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const days = model.listDays(await periodOf('list', at(12, 21)), await itemsOf(), now);
  const props = { days, selected: 'run:r2', onSelect: (key) => calls.push(['select', key]) };
  const html = await markup('agenda/AgendaList.tsx', 'AgendaList', props);
  assert.match(html, /^<div class="agenda-list" role="group" aria-label="Liste de l’agenda">/);
  assert.match(
    html,
    /<section class="al-day today" aria-label="Lundi 21 décembre"><h3 class="al-title">Lundi 21 décembre<span class="al-today">Aujourd’hui<\/span><\/h3>/,
  );
  assert.match(
    html,
    /<section class="al-day" aria-label="Mardi 22 décembre"><h3 class="al-title">Mardi 22 décembre<\/h3>/,
  );
  assert.equal([...html.matchAll(/<section/g)].length, 2, 'the days that hold nothing are left out');
  const rows = [
    ...html.matchAll(
      /<span class="al-hour">([^<]*)<\/span><span class="al-name">([^<]*)<\/span><span class="al-meta">([^<]*)<\/span>/g,
    ),
  ].map((match) => match.slice(1, 4).join(' | '));
  assert.deepEqual(rows, [
    '02:00 | Sauvegarde | Fournil · 12 min ✓',
    '10:00 | Revue de sprint | 10:00–11:00 · salle Ada',
    '10:30 | Nettoyage | à valider',
    '21:30 | Sauvegarde | Fournil',
    '14:00 | Point équipe | 14:00–14:30',
  ]);
  assert.match(
    html,
    /class="al-row validate sel" aria-pressed="true" aria-label="Exécution 10:30 : Nettoyage, en attente de confirmation"/,
  );
  assert.equal([...html.matchAll(/ sel[ "]/g)].length, 1);
  assert.match(html, /class="al-row done past" aria-pressed="false"/);

  const { tree } = await render('agenda/AgendaList.tsx', 'AgendaList', props);
  calls.length = 0;
  for (const button of findAll(tree, (node) => node.type === 'button')) button.props.onClick();
  assert.deepEqual(
    calls.map(([, key]) => key),
    [
      'run:r1',
      `meeting:${at(12, 21, 10)}|Revue de sprint`,
      'run:r2',
      'run:r3',
      `meeting:${at(12, 22, 14)}|Point équipe`,
    ],
  );
  assert.equal(
    await markup('agenda/AgendaList.tsx', 'AgendaList', { days: [], selected: null, onSelect() {} }),
    '<p class="empty-hint" role="status">Rien de prévu sur cette période.</p>',
  );
});

test('the inspector of a to-do item and of a session says what they are, and opens the session', async () => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const chore = await inspect(model.todoItem(todoOf(), now));
  assert.match(
    foldHelp(chore),
    /<aside class="space-inspector" aria-label="Tâche à faire"><div class="space-inspector-head"><strong>Appeler le fournisseur<\/strong><span class="pill status idle">À faire<\/span><\/div>/,
  );
  assert.match(
    chore,
    /<dt>Jour<\/dt><dd>Aujourd’hui<\/dd><dt>Horaire<\/dt><dd>14:00–14:30<\/dd><dt>Durée<\/dt><dd>30 min<\/dd>/,
  );
  // What the item is opens from its title, not under the facts.
  assert.deepEqual(helpsOf(chore), [
    { label: 'Appeler le fournisseur', text: 'Élément de la todo-list de cette machine, placé dans la grille.' },
  ]);
  assert.doesNotMatch(chore, /class="hint"/);
  const done = await inspect(model.todoItem(todoOf({ done: true }), now));
  assert.match(done, /<span class="pill task-status done">Fait<\/span>/);

  const live = await inspect(model.sessionItem(sessionOf(), 'Fournil'));
  assert.match(
    foldHelp(live),
    /<aside class="space-inspector" aria-label="Session"><div class="space-inspector-head"><strong>Corriger le bug<\/strong><span class="pill status idle">Inactif<\/span><\/div>/,
  );
  assert.match(
    live,
    /<dt>Projet<\/dt><dd>Fournil<\/dd><dt>Agent<\/dt><dd>claude<\/dd><dt>Démarrée<\/dt><dd>Aujourd’hui 09:00<\/dd>/,
  );
  assert.match(live, /<dt>Dernière activité<\/dt><dd>Aujourd’hui 11:00<\/dd><dt>Durée<\/dt><dd>2 h 00<\/dd>/);
  assert.match(live, /<a href="#\/s\/s9" title="Ouvrir cette session">Ouvrir la session<\/a>/);
  assert.doesNotMatch(live, /Modèle|Epic/);
  assert.equal(helpsOf(live)[0].label, 'Corriger le bug');
  assert.match(helpsOf(live)[0].text, /^Session qu’aucun élément planifié n’a lancée/);
  const full = await inspect(
    model.sessionItem(sessionOf({ model: 'sonnet', epic: { id: 'e1', title: 'Refonte du four' } }), null),
  );
  assert.match(
    full,
    /<dt>Agent<\/dt><dd>claude<\/dd><dt>Modèle<\/dt><dd>sonnet<\/dd><dt>Epic<\/dt><dd>Refonte du four<\/dd>/,
  );
  assert.doesNotMatch(full, /Projet/);
});

test('the screen draws the grid, the month or the list by display, and the title says so', async () => {
  const grid = await screen({}, 'week');
  assert.match(grid, /class="agenda-grid"/);
  assert.doesNotMatch(grid, /agenda-month|agenda-list/);
  const month = await screen({}, 'month');
  assert.match(month, /<h2 class="agenda-period">décembre 2026<\/h2>/);
  assert.match(month, /class="agenda-month"/);
  assert.doesNotMatch(month, /agenda-grid|agenda-list/);
  const list = await screen({}, 'list');
  assert.match(list, /class="agenda-list"/);
  assert.doesNotMatch(list, /agenda-grid|agenda-month/);
  const day = await screen({}, 'day');
  assert.match(day, /class="agenda-grid single"/);
  // The inspector follows what is picked in the list, and the month has none to pick: the box opens a day.
  const picked = await screen({ selected: 'run:r2' }, 'list');
  assert.match(picked, /aria-label="Exécution"><div class="space-inspector-head"><strong>Nettoyage<\/strong>/);
});

test('the filters decide what the screen shows, and the sessions and the to-do items are in it', async () => {
  const count = (html, label) => [...html.matchAll(new RegExp(`aria-label="${label} `, 'g'))].length;
  const reading2 = {
    view: viewOf({ ...week(), todos: [todoOf()] }),
    planningUnavailable: false,
    failure: null,
  };
  // The second one was started by the run r1 of the week: it is that run, not a session of its own.
  const sessions = [sessionOf(), sessionOf({ id: 's1', createdAt: at(12, 21, 2), updatedAt: at(12, 21, 3) })];
  const all = await screen({ reading: reading2, sessions });
  assert.deepEqual(
    ['Réunion', 'Exécution', 'À faire', 'Session'].map((label) => count(all, label)),
    [2, 3, 1, 1],
  );
  const meetings = await screen({ reading: reading2, sessions, filters: new Set(['meetings']) });
  assert.deepEqual(
    ['Réunion', 'Exécution', 'À faire', 'Session'].map((label) => count(meetings, label)),
    [2, 0, 0, 0],
  );
  const unplanned = await screen({ reading: reading2, sessions, filters: new Set(['unplanned']) });
  assert.deepEqual(
    ['Réunion', 'Exécution', 'À faire', 'Session'].map((label) => count(unplanned, label)),
    [0, 0, 0, 1],
  );
  // « Passées » is off here: the run that succeeded at 02:00 is over, and is not shown.
  const recurring = await screen({ reading: reading2, sessions, filters: new Set(['recurring', 'once']) });
  assert.deepEqual(
    ['Réunion', 'Exécution', 'À faire', 'Session'].map((label) => count(recurring, label)),
    [0, 2, 1, 0],
  );
  const withPast = await screen({ reading: reading2, sessions, filters: new Set(['recurring', 'once', 'past']) });
  assert.deepEqual(
    ['Réunion', 'Exécution', 'À faire', 'Session'].map((label) => count(withPast, label)),
    [0, 3, 1, 0],
  );
  // The run that succeeded at 02:00 and the session that ended are gone.
  const ahead = await screen({
    reading: reading2,
    sessions: [sessionOf({ status: 'exited' })],
    filters: new Set(['meetings', 'recurring', 'once', 'unplanned']),
  });
  assert.deepEqual(
    ['Réunion', 'Exécution', 'À faire', 'Session'].map((label) => count(ahead, label)),
    [2, 2, 1, 0],
  );
  // What is picked and then filtered out is not inspected any more.
  const hidden = await screen({ selected: 'run:r2', filters: new Set(['meetings']) });
  assert.match(hidden, /aria-label="Détail"/);
  // The bar says which filters are on.
  assert.deepEqual(
    [
      ...unplanned.matchAll(
        /aria-pressed="(true|false)" class="choice[^"]*" title="[^"]*">(Réunions Outlook|Récurrentes|Ponctuelles|Non planifiées|Passées)(?: <span class="agenda-filter-count">\d+<\/span>)?</g,
      ),
    ].map((match) => match[1]),
    ['false', 'false', 'false', 'true', 'false'],
  );
  // Each chip but « Passées » says how many entries of the period it would show, whatever is switched on.
  assert.deepEqual(
    [
      ...unplanned.matchAll(
        /(Réunions Outlook|Récurrentes|Ponctuelles|Non planifiées|Passées)(?: <span class="agenda-filter-count">(\d+)<\/span>)?</g,
      ),
    ].map((match) => [match[1], match[2] ?? null]),
    [
      ['Réunions Outlook', '2'],
      ['Récurrentes', '3'],
      ['Ponctuelles', '1'],
      ['Non planifiées', '1'],
      ['Passées', null],
    ],
  );
  // The counts of the head are those of the reading, not of the filters.
  assert.match(meetings, /2 réunions<\/span><span class="space-count">3 exécutions/);
});

const sideProps = (patch = {}) => ({
  period: { anchor: at(12, 21), from: at(12, 21), to: at(12, 28) },
  now,
  calendar: calendarOf(),
  ready: true,
  failure: null,
  templates: [{ id: 'i1', title: 'Sauvegarde', when: 'Tous les jours à 09:00', enabled: true, problem: null }],
  upcoming: [
    {
      key: 'run:r3',
      at: at(12, 21, 21, 30),
      when: '21:30',
      title: 'Sauvegarde',
      meta: 'Fournil',
      tone: 'planned',
      itemId: 'i1',
    },
  ],
  missed: [
    {
      key: 'run:r9',
      at: at(12, 20, 9),
      when: 'Hier 09:00',
      title: 'Nettoyage',
      meta: 'non lancée · machine en veille',
      tone: 'missed',
      itemId: 'i2',
    },
  ],
  plannable: [{ id: 'k1', title: 'Huiler les gonds', meta: 'Fournil · Autonome · 0,95' }],
  todos: [
    { id: 't1', text: 'Appeler', done: false, placed: '14:00 · 30 min', at: at(12, 21, 14) },
    { id: 't2', text: 'Libre', done: false, placed: null, at: null },
    { id: 't3', text: 'Fini', done: true, placed: null, at: null },
  ],
  todosFailure: null,
  onPickDay: (day) => calls.push(['pick', day]),
  onGoTo: (key, when) => calls.push(['goto', key, when]),
  onEdit: (id) => calls.push(['edit-model', id]),
  onRunNow: written('runNow'),
  onPlanTask: (id) => calls.push(['plan-task', id]),
  ...patch,
});

test('the left column has the mini-calendar and the six sections, each with its count', async () => {
  const html = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps()));
  assert.match(html, /^<aside class="agenda-side" aria-label="Colonne de gauche de l’agenda">/);
  assert.deepEqual(
    [...html.matchAll(/<section class="as-section" aria-label="([^"]*)"/g)].map((match) => match[1]),
    ['Agendas', 'Planifiables', 'Ma todo-list', 'Modèles récurrents', 'À venir', 'Non lancées'],
  );
  assert.deepEqual(
    [...html.matchAll(/<h3 class="as-title">([^<]*)(?:<span class="as-count">(\d+)<\/span>)?<\/h3>/g)].map((match) => [
      match[1],
      match[2] ?? null,
    ]),
    [
      ['Agendas', null],
      ['Planifiables', '1'],
      ['Ma todo-list', '2'],
      ['Modèles récurrents', '1'],
      ['À venir', '1'],
      ['Non lancées', '1'],
    ],
  );
  // The mini-calendar: the month of the day, today marked, the week of the screen, the arrows.
  assert.match(html, /<div class="as-mini" role="group" aria-label="Mini-calendrier">/);
  assert.match(html, /<strong class="as-mini-title">Décembre 2026<\/strong>/);
  assert.equal([...html.matchAll(/class="as-mini-day[ "]/g)].length, 35);
  assert.equal([...html.matchAll(/class="as-mini-day[^"]* in-period"/g)].length, 7);
  assert.match(html, /class="as-mini-day today in-period" aria-label="Lundi 21 décembre" aria-current="date"/);
  assert.equal([...html.matchAll(/class="as-mini-day[^"]* outside/g)].length, 4);
  assert.match(html, /aria-label="Mois affiché précédent"/);
  assert.match(html, /aria-label="Mois affiché suivant"/);
  // The feed, the rows.
  assert.match(html, /<span class="as-name">Outlook<\/span><span class="as-note">lu à 09:58<\/span>/);
  assert.match(
    html,
    /<span class="as-when">21:30<\/span><span class="as-name">Sauvegarde<\/span><span class="as-meta">Fournil<\/span>/,
  );
  assert.match(html, /class="as-row missed"[^>]*><span class="as-when">Hier 09:00<\/span>/);
  assert.match(html, /<span class="as-meta">Tous les jours à 09:00<\/span>/);
  assert.doesNotMatch(html, /form-error|Chargement|empty-hint/);
});

test('the to-do list of the column shows what was placed as a button, and what was not as a line', async () => {
  const html = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps()));
  assert.match(
    html,
    /<button type="button" class="as-row todo" title="Appeler · 14:00 · 30 min"><span class="as-name">Appeler<\/span><span class="as-meta">14:00 · 30 min<\/span><\/button>/,
  );
  assert.match(html, /<div class="as-row todo"><span class="as-name">Libre<\/span><\/div>/);
  assert.match(html, /<div class="as-row todo past"><span class="as-name">Fini<\/span><\/div>/);
  const { tree } = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps());
  calls.length = 0;
  findAll(tree, (node) => node.type === 'button' && node.props.title === 'Appeler · 14:00 · 30 min')[0].props.onClick();
  assert.deepEqual(calls, [['goto', 'todo:t1', at(12, 21, 14)]]);
  const none = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ todos: [] })));
  assert.match(none, /Aucune tâche\./);
  const waiting = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ todos: null })));
  assert.match(
    waiting,
    /<section class="as-section" aria-label="Ma todo-list"><h3 class="as-title">Ma todo-list<\/h3><p class="empty-hint as-empty">Chargement…<\/p>/,
  );
  const failed = sideOf(
    await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ todos: null, todosFailure: 'HTTP 500' })),
  );
  assert.match(
    failed,
    /<p class="form-error as-failure" role="alert">Lecture de la todo-list impossible : HTTP 500<\/p>/,
  );
  assert.doesNotMatch(failed, /Ma todo-list<\/h3><p class="empty-hint as-empty">Chargement/);
});

test('a click on a row or a day of the column moves the screen', async () => {
  const { tree } = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps());
  calls.length = 0;
  named(tree, 'Jeudi 24 décembre')[0].props.onClick();
  const rows = findAll(tree, (node) => node.type === 'button' && String(node.props.className).startsWith('as-row'));
  rows.forEach((row) => row.props.onClick());
  assert.deepEqual(calls, [
    ['pick', at(12, 24)],
    ['plan-task', 'k1'],
    ['goto', 'todo:t1', at(12, 21, 14)],
    ['edit-model', 'i1'],
    ['goto', 'run:r3', at(12, 21, 21, 30)],
    ['goto', 'run:r9', at(12, 20, 9)],
  ]);
});

test('the arrows of the mini-calendar browse the months, and the month of the day is its own key', async () => {
  const { tree, updates } = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps(), [0]);
  named(tree, 'Mois affiché suivant')[0].props.onClick();
  named(tree, 'Mois affiché précédent')[0].props.onClick();
  assert.deepEqual(updates, [
    { index: 0, value: 1 },
    { index: 0, value: -1 },
  ]);
  const next = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps()));
  assert.match(next, /Décembre 2026/);
  const browsed = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps(), [1]);
  assert.equal(textOf(findAll(browsed.tree, (node) => node.props?.className === 'as-mini-title')[0]), 'Janvier 2027');
  const back = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps(), [-2]);
  assert.equal(textOf(findAll(back.tree, (node) => node.props?.className === 'as-mini-title')[0]), 'Octobre 2026');
  // The mini-calendar starts again from the day of the screen when it moves to another month.
  const { exports } = await load('agenda/AgendaSide.tsx');
  const element = exports.AgendaSide(sideProps());
  const mini = findAll(element, (node) => node.props?.['aria-label'] === 'Mini-calendrier');
  assert.equal(mini.length, 0, 'the mini-calendar is a component of its own: its element carries the key');
  const children = [].concat(element.props.children).flat();
  assert.equal(String(children[0].key), String(at(12, 1)));
  const other = exports.AgendaSide(
    sideProps({ period: { anchor: at(1, 5, 0, 0, 2027), from: at(1, 4, 0, 0, 2027), to: at(1, 11, 0, 0, 2027) } }),
  );
  assert.equal(String([].concat(other.props.children).flat()[0].key), String(at(1, 1, 0, 0, 2027)));
});

test('the column says that it waits, and why it cannot read', async () => {
  const waiting = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ ready: false })));
  assert.equal(
    [...waiting.matchAll(/Chargement…/g)].length,
    4,
    'the days to come, the missed runs, the tasks to plan, the models',
  );
  assert.doesNotMatch(waiting, /as-count">1<\/span><\/h3><p class="empty-hint as-empty">Chargement/);
  assert.deepEqual(
    [...waiting.matchAll(/<h3 class="as-title">([^<]*)(?:<span class="as-count">(\d+)<\/span>)?<\/h3>/g)].map(
      (match) => match[2] ?? null,
    ),
    [null, null, '2', null, null, null],
  );
  const failed = sideOf(
    await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ ready: false, failure: 'HTTP 502' })),
  );
  assert.match(
    failed,
    /<p class="form-error as-failure" role="alert">Lecture de la colonne impossible : HTTP 502<\/p>/,
  );
  assert.doesNotMatch(failed, /Chargement/, 'a refused reading is not « Chargement… »');
  for (const title of ['À venir', 'Non lancées', 'Planifiables', 'Modèles récurrents']) {
    assert.doesNotMatch(failed, new RegExp(`aria-label="${title}"`), `${title} hangs on the reading that failed`);
  }
  for (const title of ['Agendas', 'Ma todo-list']) assert.match(failed, new RegExp(`aria-label="${title}"`));
  const stale = sideOf(
    await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ ready: true, failure: 'HTTP 502' })),
  );
  assert.match(stale, /Lecture de la colonne impossible : HTTP 502/);
  for (const title of ['À venir', 'Non lancées', 'Planifiables', 'Modèles récurrents']) {
    assert.match(stale, new RegExp(`aria-label="${title}"`), `${title} keeps the last reading that worked`);
  }
  const empty = sideOf(
    await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ templates: [], upcoming: [], missed: [] })),
  );
  assert.match(empty, /Rien dans les trois jours à venir\./);
  assert.match(empty, /Aucune exécution manquée cette semaine\./);
  assert.match(empty, /Aucun modèle récurrent\./);
  const broken = sideOf(
    await markup(
      'agenda/AgendaSide.tsx',
      'AgendaSide',
      sideProps({
        templates: [{ id: 'x', title: 'Cassé', when: 'Illisible', enabled: false, problem: 'recurrence : illisible' }],
      }),
    ),
  );
  assert.match(broken, /class="as-row template past"/);
  assert.match(broken, /<span class="as-meta">Illisible : recurrence : illisible · désactivé<\/span>/);
  // The feed.
  for (const [calendar, text, problem] of [
    [null, 'lecture…', false],
    [calendarOf({ enabled: false, fetchedAt: null }), 'non configuré', false],
    [calendarOf({ error: 'HTTP 503' }), 'lecture impossible', true],
  ]) {
    const html = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ calendar })));
    assert.match(html, new RegExp(`<span class="as-note${problem ? ' form-error' : ''}"[^>]*>${text}</span>`));
  }
});

test('the screen gives the column what it reads around today, and the screen wires the column and the month', async () => {
  const html = sideOf(await screen());
  assert.match(html, /aria-label="Modèles récurrents"/);
  assert.match(html, /<span class="as-name">Sauvegarde<\/span><span class="as-meta">Tous les jours à 09:00<\/span>/);
  assert.match(html, /<span class="as-name">Outlook<\/span><span class="as-note">lu à 09:58<\/span>/);
  // Before the first reading of the column: waiting, and the feed from the reading of the screen.
  const early = sideOf(await screen({ context: { view: null, planningUnavailable: false, failure: null } }));
  assert.equal([...early.matchAll(/Chargement…/g)].length, 4);
  assert.match(early, /lu à 09:58/);
  const noScreen = sideOf(
    await screen({
      reading: { view: null, planningUnavailable: false, failure: null },
      context: { view: null, planningUnavailable: false, failure: null },
    }),
  );
  assert.match(noScreen, /lecture…/);
  // The to-do list is not read: the column says so, not the screen.
  const todos = sideOf(await screen({ todos: null }));
  assert.match(todos, /Ma todo-list<\/h3><p class="empty-hint as-empty">Chargement/);

  const { tree } = await render(
    'agenda/AgendaSpace.tsx',
    'AgendaScreen',
    screenProps({ period: await periodOf('month', at(12, 21)) }),
  );
  calls.length = 0;
  named(tree, 'Jeudi 24 décembre')[0].props.onClick();
  findAll(tree, (node) => String(node.props?.['aria-label']).startsWith('Jeudi 24 décembre :'))[0].props.onClick();
  const [row] = findAll(tree, (node) => node.type === 'button' && node.props.title === 'Sauvegarde · Fournil');
  row.props.onClick();
  assert.deepEqual(calls, [
    ['anchor', at(12, 24)],
    ['open', at(12, 24)],
    ['goto', 'run:r3', at(12, 21, 21, 30)],
  ]);
});

test('the filters, the mini-calendar, the month and the column move the space', async () => {
  const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, [
    'week',
    at(12, 21),
    null,
    new Set(['meetings', 'once']),
  ]);
  const { props } = exports.AgendaSpace();
  props.onFilter('once');
  props.onFilter('past');
  props.onAnchor(at(1, 5, 15, 30, 2027));
  props.onOpenDay(at(12, 24, 12));
  props.onGoTo('todo:t1', at(12, 22, 9, 30));
  assert.deepEqual(
    updates.map((update) => (update.value instanceof Set ? { ...update, value: [...update.value] } : update)),
    [
      { index: 3, value: ['meetings'] },
      { index: 3, value: ['meetings', 'once', 'past'] },
      { index: 1, value: at(1, 5, 0, 0, 2027) },
      { index: 1, value: at(12, 24) },
      { index: 0, value: 'day' },
      { index: 1, value: at(12, 22) },
      { index: 2, value: 'todo:t1' },
      { index: 4, value: null },
      { index: 0, value: 'week' },
    ],
  );
  // From the month, a row of the column shows the week that holds the entry; from the others, the display stays.
  for (const [mode, expected] of [
    ['month', 'week'],
    ['list', 'list'],
    ['day', 'day'],
  ]) {
    const from = await load('agenda/AgendaSpace.tsx', stubs, [mode, at(12, 21)]);
    from.exports.AgendaSpace().props.onGoTo('run:r1', at(12, 21, 2));
    assert.deepEqual(from.updates.at(-1), { index: 0, value: expected }, mode);
  }
});

// ---- Where the wiring of the screen was not looked at

const readingOf = (patch = {}) => ({ view: viewOf(patch), planningUnavailable: false, failure: null });
const noReading = { view: null, planningUnavailable: false, failure: null };

test('the sessions of no item have the strip at the right of their column, the other blocks the rest', async () => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const view = { ...week(), meetings: [...week().meetings, meeting('Seul', at(12, 23, 15), at(12, 23, 16))] };
  const items = model.viewItems(view, (id) => (id === 'p1' ? 'Fournil' : null), now, [
    sessionOf({ createdAt: at(12, 22, 9), updatedAt: at(12, 22, 11) }),
  ]);
  const html = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', await gridProps(items));
  const blocks = [
    ...html.matchAll(/<button type="button" class="(ag-ev[^"]*)" style="([^"]*)"[^>]*aria-label="([^"]*)"/g),
  ].map((match) => ({ classes: match[1], style: match[2], label: match[3] }));
  const of = (prefix) => blocks.find((block) => block.label.startsWith(prefix));
  // Tuesday holds the session: its meeting keeps four fifths of the column, the session has the last fifth.
  assert.match(of('Session ').style, /left:80%;width:20%$/);
  assert.match(of('Session ').classes, /^ag-ev session side\b/);
  assert.match(of('Réunion 14:00–14:30').style, /left:0%;width:80%$/);
  assert.doesNotMatch(of('Réunion 14:00–14:30').classes, /\bside\b/);
  // Wednesday holds none: its meeting has the whole column.
  assert.match(of('Réunion 15:00–16:00').style, /left:0%;width:100%$/);
});

test('the feed of the column is the one the screen read, or else the one read around today', async () => {
  const both = sideOf(
    await screen({
      reading: readingOf({ ...week(), calendar: calendarOf({ fetchedAt: at(12, 21, 10, 28) }) }),
      context: readingOf({ ...week(), calendar: calendarOf({ fetchedAt: at(12, 21, 9, 5) }) }),
    }),
  );
  assert.match(both, /lu à 10:28/);
  assert.doesNotMatch(both, /lu à 09:05/);
  const around = sideOf(
    await screen({
      reading: noReading,
      context: readingOf({ ...week(), calendar: calendarOf({ fetchedAt: at(12, 21, 9, 5) }) }),
    }),
  );
  assert.match(around, /lu à 09:05/);
});

test('« À venir » and « Non lancées » each list their own rows of the days around today', async () => {
  const around = readingOf({
    from: at(12, 14),
    to: at(12, 24),
    items: [scheduled()],
    occurrences: [
      run({
        id: 'm1',
        dueAt: at(12, 20, 9),
        originalDueAt: at(12, 20, 9),
        status: 'missed',
        reason: 'machine en veille',
      }),
      run({ id: 'u1', dueAt: at(12, 21, 21, 30), originalDueAt: at(12, 21, 21, 30) }),
    ],
  });
  const html = sideOf(await screen({ context: around }));
  const section = (title) =>
    new RegExp(`<section class="as-section" aria-label="${title}">.*?</section>`, 's').exec(html)[0];
  assert.match(section('Non lancées'), /machine en veille/);
  assert.doesNotMatch(section('Non lancées'), /21:30/);
  assert.match(section('À venir'), /21:30/);
  assert.doesNotMatch(section('À venir'), /machine en veille/);
});

test('a row of the column with nothing to add has no second line', async () => {
  const row = { key: 'meeting:1', at: at(12, 21, 15), when: '15:00', title: 'Atelier', meta: '', tone: 'meeting' };
  const html = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ upcoming: [row] })));
  const [button] = /<button[^>]*class="as-row meeting"[^>]*>.*?<\/button>/s.exec(html);
  assert.match(button, /<span class="as-name">Atelier<\/span>/);
  assert.doesNotMatch(button, /as-meta/);
});

test('the space gives the screen the to-do list of the machine and why it could not be read', async () => {
  const items = [todoOf()];
  todosState.items = items;
  todosState.loadError = 'HTTP 500';
  try {
    const { exports } = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 21)]);
    const { props } = exports.AgendaSpace();
    assert.equal(props.todos, items);
    assert.equal(props.todosFailure, 'HTTP 500');
  } finally {
    todosState.items = null;
    todosState.loadError = null;
  }
});

// ---- Writing: the inspector, the left column, the bar and the space

const inspectorTree = async (item, patch = {}, states = []) =>
  render(
    'agenda/AgendaInspector.tsx',
    'AgendaInspector',
    { item, now, leadMs: 300_000, actions: actionsOf(), ...patch },
    states,
  );
const runWith = async (status, itemPatch, runPatch = {}) => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const stored = itemPatch === null ? null : scheduled(itemPatch);
  return model.runItem(run({ id: 'r7', status, ...runPatch }), stored, null, now);
};
const labelsOfButtons = (tree) => findAll(tree, (node) => node.type === 'button').map(textOf);

test('the inspector of a run offers what can still be done with it: change its item, start it, confirm it, skip it', async () => {
  const states = {
    pending: ['Modifier l’élément', 'Lancer maintenant', 'Sauter cette exécution'],
    'waiting-confirm': ['Modifier l’élément', 'Lancer maintenant', 'Confirmer le lancement', 'Sauter cette exécution'],
    'waiting-place': ['Modifier l’élément', 'Lancer maintenant', 'Sauter cette exécution'],
    launching: ['Modifier l’élément', 'Lancer maintenant'],
    running: ['Modifier l’élément', 'Lancer maintenant'],
    succeeded: ['Modifier l’élément', 'Lancer maintenant'],
    failed: ['Modifier l’élément', 'Lancer maintenant'],
    missed: ['Modifier l’élément', 'Lancer maintenant'],
    skipped: ['Modifier l’élément', 'Lancer maintenant'],
    cancelled: ['Modifier l’élément', 'Lancer maintenant'],
  };
  for (const [status, expected] of Object.entries(states))
    assert.deepEqual(
      labelsOfButtons((await inspectorTree(await runWith(status, {}))).tree).filter(
        (label) => label !== 'Ouvrir la session',
      ),
      expected,
      status,
    );
  // An item that cannot be read, or that is gone, has nothing to change or start; the run can still be skipped.
  const broken = (await inspectorTree(await runWith('pending', { problem: 'récurrence illisible' }))).tree;
  assert.deepEqual(labelsOfButtons(broken), ['Sauter cette exécution']);
  const gone = (await inspectorTree(await runWith('pending', null))).tree;
  assert.deepEqual(labelsOfButtons(gone), ['Sauter cette exécution']);
  // An item that is turned off is not started by hand either.
  const off = (await inspectorTree(await runWith('pending', { enabled: false }))).tree;
  assert.equal(
    findAll(off, (node) => node.type === 'button' && textOf(node) === 'Lancer maintenant')[0].props.disabled,
    true,
  );
  assert.match(
    await inspect(await runWith('pending', {})),
    /<div class="ae-actions">.*Sauter cette exécution<\/button><\/div>/s,
  );
});

test('the buttons of a run ask the screen for the item, the run and nothing else, and a refusal is written beside them', async () => {
  const actions = actionsOf();
  writes.length = 0;
  calls.length = 0;
  writing.failure = null;
  const item = await runWith('waiting-confirm', { id: 'i1' }, { id: 'r2' });
  const { tree } = await inspectorTree(item, { actions });
  const press = (label) => findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0].props.onClick();
  press('Modifier l’élément');
  press('Lancer maintenant');
  press('Confirmer le lancement');
  press('Sauter cette exécution');
  await settle();
  assert.deepEqual(calls, [['edit', 'i1']]);
  assert.deepEqual(writes, [
    ['runNow', 'i1'],
    ['confirm', 'r2'],
    ['skip', 'r2'],
  ]);
  // The occurrence of a recurrence that was never written has the id that stands for it: the machine reads that one.
  writes.length = 0;
  const virtual = await runWith('pending', {}, { id: 'i1@1766304000000', stored: false });
  findAll(
    (await inspectorTree(virtual, { actions })).tree,
    (node) => node.type === 'button' && textOf(node) === 'Sauter cette exécution',
  )[0].props.onClick();
  await settle();
  assert.deepEqual(writes, [['skip', 'i1@1766304000000']]);

  writing.failure = 'Cette exécution est en cours : elle ne peut plus être sautée';
  const failing = await inspectorTree(item, { actions });
  findAll(
    failing.tree,
    (node) => node.type === 'button' && textOf(node) === 'Sauter cette exécution',
  )[0].props.onClick();
  await settle();
  assert.deepEqual(failing.updates.at(-1), { index: 0, value: false }, 'the buttons are free again');
  assert.deepEqual(failing.updates.filter((update) => update.index === 1).at(-1), {
    index: 1,
    value: 'Cette exécution est en cours : elle ne peut plus être sautée',
  });
  writing.failure = null;
  const shown = await inspectorTree(item, { actions }, [
    false,
    'Cette exécution est en cours : elle ne peut plus être sautée',
  ]);
  assert.equal(
    textOf(findAll(shown.tree, (node) => node.props?.role === 'alert')[0]),
    'Cette exécution est en cours : elle ne peut plus être sautée',
  );
});

test('the inspector of a to-do item gives it another length or takes it off the grid', async () => {
  const model = await createTree({}).load('agenda/grid-model.ts');
  const placed = model.todoItem(todoOf({ plannedMinutes: 45 }), now);
  const html = await inspect(placed);
  assert.match(
    html,
    /<span class="field-label">Changer la durée<\/span><div class="ae-control"><div class="choice-group compact" role="radiogroup" aria-label="Durée de la tâche">/,
  );
  assert.deepEqual(
    [...html.matchAll(/aria-checked="(true|false)" class="choice[^"]*">(\d+ min)</g)].map((m) => [m[2], m[1]]),
    [
      ['15 min', 'false'],
      ['30 min', 'false'],
      ['45 min', 'true'],
      ['60 min', 'false'],
      ['90 min', 'false'],
      ['120 min', 'false'],
    ],
  );
  assert.match(html, /Retirer de la grille<\/button>/);
  // An item without a length (placed by a client that gave none) is shown at the length the machine gives it.
  const plain = await inspect(model.todoItem(todoOf({ plannedMinutes: null }), now));
  assert.match(plain, /aria-checked="true" class="choice checked">30 min</);

  writes.length = 0;
  const { tree } = await inspectorTree(placed);
  const lengths = findAll(tree, (node) => node.type === 'button' && node.props.role === 'radio');
  lengths[4].props.onClick();
  findAll(tree, (node) => node.type === 'button' && textOf(node) === 'Retirer de la grille')[0].props.onClick();
  await settle();
  assert.deepEqual(writes, [
    ['resize', 't1', 90],
    ['unplace', 't1'],
  ]);
  writing.failure = 'Tâche introuvable';
  const failing = await inspectorTree(placed);
  findAll(failing.tree, (node) => node.type === 'button' && textOf(node) === 'Retirer de la grille')[0].props.onClick();
  await settle();
  assert.deepEqual(failing.updates.filter((update) => update.index === 1).at(-1), {
    index: 1,
    value: 'Tâche introuvable',
  });
  writing.failure = null;
  // The refusal stays under the buttons, and the buttons wait while the machine answers.
  const shown = await inspectorTree(placed, {}, [false, 'Tâche introuvable']);
  assert.equal(textOf(findAll(shown.tree, (node) => node.props?.role === 'alert')[0]), 'Tâche introuvable');
  const free = await inspectorTree(placed);
  assert.equal(
    findAll(free.tree, (node) => node.type === 'button' && textOf(node) === 'Retirer de la grille')[0].props.disabled,
    false,
  );
  const busy = await inspectorTree(placed, {}, [true]);
  assert.equal(
    findAll(busy.tree, (node) => node.type === 'button' && textOf(node) === 'Retirer de la grille')[0].props.disabled,
    true,
  );
});

test('a row of « Non lancées » can be started now, a model of the list opens in the editor, a row that cannot be read does not', async () => {
  const html = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps()));
  const section = (title) =>
    new RegExp(`<section class="as-section" aria-label="${title}">.*?</section>`, 's').exec(html)[0];
  assert.match(
    section('Non lancées'),
    /<button type="button" class="btn as-act" title="Démarre « Nettoyage » tout de suite">Lancer maintenant<\/button>/,
  );
  assert.doesNotMatch(section('À venir'), /as-act/, 'what has not come due is not started by hand');
  assert.match(
    section('Modèles récurrents'),
    /<button type="button" class="as-row template" title="Modifier « Sauvegarde »">/,
  );

  writes.length = 0;
  calls.length = 0;
  const { tree } = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps());
  findAll(tree, (node) => node.type === 'button' && textOf(node) === 'Lancer maintenant')[0].props.onClick();
  findAll(tree, (node) => node.type === 'button' && node.props.title === 'Modifier « Sauvegarde »')[0].props.onClick();
  await settle();
  assert.deepEqual(writes, [['runNow', 'i2']]);
  assert.deepEqual(calls, [['edit-model', 'i1']]);

  const broken = sideOf(
    await markup(
      'agenda/AgendaSide.tsx',
      'AgendaSide',
      sideProps({
        templates: [{ id: 'i3', title: 'Cassé', when: 'Illisible', enabled: false, problem: 'récurrence illisible' }],
      }),
    ),
  );
  assert.match(
    broken,
    /<div class="as-row template past" title="Cassé"><span class="as-name">Cassé<\/span><span class="as-meta">Illisible : récurrence illisible · désactivé<\/span><\/div>/,
  );
  assert.doesNotMatch(broken, /title="Modifier « Cassé »"/);

  // The machine refuses: the reason is under the rows, and the button is free again.
  writing.failure = 'Cet élément est illisible : récurrence illisible';
  const failing = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps(), [0]);
  findAll(failing.tree, (node) => node.type === 'button' && textOf(node) === 'Lancer maintenant')[0].props.onClick();
  await settle();
  // The states in the order of the page: the mini-calendar, then each list of rows (busy, error).
  assert.deepEqual(failing.updates.filter((update) => update.index === 4).at(-1), {
    index: 4,
    value: 'Cet élément est illisible : récurrence illisible',
  });
  writing.failure = null;
  // A refusal that says nothing is still written; a row of no item has no button; the button waits for the machine.
  const silent = await render(
    'agenda/AgendaSide.tsx',
    'AgendaSide',
    sideProps({ onRunNow: () => Promise.reject('refusé') }),
    [0],
  );
  findAll(silent.tree, (node) => node.type === 'button' && textOf(node) === 'Lancer maintenant')[0].props.onClick();
  await settle();
  assert.deepEqual(silent.updates.filter((update) => update.index === 4).at(-1), {
    index: 4,
    value: 'Lancement impossible',
  });
  const orphan = sideOf(
    await markup(
      'agenda/AgendaSide.tsx',
      'AgendaSide',
      sideProps({ missed: [{ ...sideProps().missed[0], itemId: null }] }),
    ),
  );
  assert.doesNotMatch(orphan, /as-act/);
  const launch = (states) =>
    render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps(), states).then(
      ({ tree }) =>
        findAll(tree, (node) => node.type === 'button' && textOf(node) === 'Lancer maintenant')[0].props.disabled,
    );
  assert.equal(await launch([0, false, null, false]), false);
  assert.equal(await launch([0, false, null, true]), true);
  // A model that is off is faded like a row of the past.
  const off = sideOf(
    await markup(
      'agenda/AgendaSide.tsx',
      'AgendaSide',
      sideProps({
        templates: [{ id: 'i4', title: 'En pause', when: 'Tous les jours à 09:00', enabled: false, problem: null }],
      }),
    ),
  );
  assert.match(off, /<button type="button" class="as-row template past" title="Modifier « En pause »">/);
  const shown = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps(), [
    0,
    false,
    null,
    false,
    'Cet élément est illisible : récurrence illisible',
  ]);
  assert.equal(
    textOf(
      findAll(
        shown.tree,
        (node) => node.props?.role === 'alert' && String(node.props.className).includes('as-failure'),
      )[0],
    ),
    'Cet élément est illisible : récurrence illisible',
  );
});

test('« Planifier » is a button of the bar', async () => {
  const handlers = {
    filters: ALL,
    onToday() {},
    onShift() {},
    onMode() {},
    onFilter() {},
    onPlan: () => calls.push(['plan']),
  };
  const { tree } = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('week', at(12, 21)),
    reminders,
    ...handlers,
  });
  const [plan] = buttons(tree, 'Planifier');
  assert.match(plan.props.className, /\bprimary\b/);
  calls.length = 0;
  plan.props.onClick();
  assert.deepEqual(calls, [['plan']]);
  // After the display, before the filters.
  const labels = findAll(tree, (node) => node.type === 'button' && textOf(node) !== '').map(textOf);
  assert.ok(
    labels.indexOf('Liste') < labels.indexOf('Planifier') && labels.indexOf('Planifier') < labels.indexOf('Bip'),
    labels.join('|'),
  );
});

test('the editor takes the place of the inspector, with the runs to come of its item read over the days ahead', async () => {
  const model = await createTree({}).load('agenda/editor-model.ts');
  const item = scheduled({ id: 'i1' });
  const draft = model.draftOfItem(item);
  const horizon = {
    view: viewOf({
      items: [item],
      occurrences: [run({ id: 'n1', dueAt: at(12, 22, 9), originalDueAt: at(12, 22, 9) })],
    }),
    planningUnavailable: false,
    failure: null,
  };
  const html = await screen({ editing: { key: 'i1#1', draft }, horizon, reading: readingOf({ items: [item] }) });
  assert.match(html, /<aside class="space-inspector agenda-editor" aria-label="Éditeur d’un élément planifié">/);
  assert.doesNotMatch(html, /aria-label="Détail"/);
  assert.match(html, /<ul class="ae-next" aria-label="Prochaines exécutions"><li>Dem\. 09:00<\/li><\/ul>/);
  assert.match(html, /<span class="ae-value">Poste de test<\/span>/);
  // Without it, the inspector.
  assert.doesNotMatch(await screen(), /agenda-editor/);
  // A new item has no runs to come, whatever the reading says; an item that is not in a reading has no history.
  const fresh = await screen({ editing: { key: 'new#1', draft: model.newDraft(at(12, 22, 9), 'p1') }, horizon });
  assert.doesNotMatch(fresh, /Prochaines exécutions|Historique/);
  const unread = await screen({ editing: { key: 'i1#1', draft }, horizon, reading: noReading, context: noReading });
  assert.doesNotMatch(unread, /Historique/);
  // The item is the one of the context when the period does not list it (a model of the left column).
  const viaContext = await screen({
    editing: { key: 'i1#1', draft },
    horizon,
    reading: noReading,
    context: readingOf({ items: [{ ...item, history: { succeeded: 3, total: 4 } }] }),
  });
  assert.match(viaContext, /3 sur 4 réussies/);
});

test('the space opens the editor from « Planifier », a model of the column or a run, and closes it on any other pick', async () => {
  const item = scheduled({ id: 'i1' });
  reading.current = { view: viewOf({ items: [item] }), planningUnavailable: false, failure: null };
  asked.length = 0;
  try {
    const states = ['week', at(12, 21)];
    const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, states);
    const { props } = exports.AgendaSpace();
    assert.equal(props.editing, null);
    assert.equal(props.machineName, 'Poste de test');
    // The runs to come are not read while no stored item is open.
    assert.deepEqual([asked[2].enabled, asked[2].from, asked[2].to], [false, at(12, 21), at(2, 19, 0, 0, 2027)]);

    props.onPlan();
    // The only project there is: the new model is in it, from the next quarter of an hour.
    const opened = updates[0].value;
    assert.equal(updates[0].index, 4);
    assert.equal(opened.key, 'new#1');
    assert.deepEqual(
      [opened.draft.itemId, opened.draft.projectId, opened.draft.date, opened.draft.time],
      [null, 'p1', '2026-12-21', '10:45'],
    );
    props.onEdit('i1');
    assert.equal(updates[1].value.draft.itemId, 'i1');
    assert.equal(updates[1].value.draft.title, 'Sauvegarde');
    props.onEdit('inconnu');
    props.actions.edit(item);
    props.onDuplicate({ ...updates[1].value.draft, itemId: null, title: 'Sauvegarde (copie)' });
    assert.deepEqual(
      updates.slice(2).map((update) => [update.index, update.value?.draft.title, update.value?.draft.itemId]),
      [
        [4, 'Sauvegarde', 'i1'],
        [4, 'Sauvegarde (copie)', null],
      ],
    );
    props.onCloseEditor();
    props.onSelect('run:r1');
    props.onGoTo('run:r1', at(12, 22, 9));
    assert.deepEqual(
      updates.slice(4).map((update) => [update.index, update.value]),
      [
        [4, null],
        [2, 'run:r1'],
        [4, null],
        [1, at(12, 22)],
        [2, 'run:r1'],
        [4, null],
        [0, 'week'],
      ],
    );
    // « Planifier » from a day to come starts at 9 h of that day; with several projects, none is chosen.
    const later = await load('agenda/AgendaSpace.tsx', stubs, ['day', at(12, 24)]);
    later.exports.AgendaSpace().props.onPlan();
    assert.deepEqual([later.updates[0].value.draft.date, later.updates[0].value.draft.time], ['2026-12-24', '09:00']);
    const many = store.projects;
    store.projects = [...many, { id: 'p2', name: 'Atelier' }];
    try {
      const two = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 21)]);
      two.exports.AgendaSpace().props.onPlan();
      assert.equal(two.updates[0].value.draft.projectId, null);
    } finally {
      store.projects = many;
    }
    // With a stored item open, the days ahead are read.
    const editing = await load('agenda/AgendaSpace.tsx', stubs, [
      'week',
      at(12, 21),
      null,
      ALL,
      { key: 'i1#1', draft: updates[1].value.draft },
    ]);
    asked.length = 0;
    editing.exports.AgendaSpace();
    assert.equal(asked[2].enabled, true);
    const unsaved = await load('agenda/AgendaSpace.tsx', stubs, [
      'week',
      at(12, 21),
      null,
      ALL,
      { key: 'new#1', draft: opened.draft },
    ]);
    asked.length = 0;
    unsaved.exports.AgendaSpace();
    assert.equal(asked[2].enabled, false);
  } finally {
    reading.current = { view: null, planningUnavailable: false, failure: null };
  }
});

test('the space writes what the screen asks for: the item, the occurrence, the to-do item, and refuses what the form cannot say', async () => {
  const model = await createTree({}).load('agenda/editor-model.ts');
  const item = scheduled({ id: 'i1', instructions: 'Copier la base' });
  const { exports } = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 21)]);
  const { actions } = exports.AgendaSpace().props;
  writes.length = 0;
  calls.length = 0;
  writing.failure = null;
  await actions.runNow('i1');
  await actions.skip('r1');
  await actions.confirm('r2');
  await actions.unplace('t1');
  await actions.resize('t1', 45);
  await actions.remove('i1');
  assert.deepEqual(writes, [
    ['runItemNow', 'i1'],
    ['skipRun', 'r1'],
    ['confirmRun', 'r2'],
    ['updateTodo', 't1', { plannedAt: null }],
    ['updateTodo', 't1', { plannedMinutes: 45 }],
    ['deleteItem', 'i1'],
  ]);
  assert.deepEqual(calls, [['refresh'], ['refresh']], 'the to-do list is read again after a change of a to-do item');

  writes.length = 0;
  const fresh = { ...model.newDraft(at(12, 22, 9), 'p1'), title: 'Revue', instructions: 'Lire' };
  await actions.save(fresh);
  await actions.save({ ...model.draftOfItem(item), title: 'Sauvegarde du soir' });
  assert.deepEqual(
    writes.map(([name, id, body]) => [
      name,
      name === 'createItem' ? id.title : id,
      name === 'updateItem' ? Object.keys(body).sort() : undefined,
    ]),
    [
      ['createItem', 'Revue', undefined],
      [
        'updateItem',
        'i1',
        ['enabled', 'execution', 'guards', 'instructions', 'maxMinutes', 'projectId', 'recurrence', 'title'],
      ],
    ],
  );
  assert.equal(writes[1][2].title, 'Sauvegarde du soir');
  // A form that says nothing the machine can read is refused where it is written, without a call.
  writes.length = 0;
  await assert.rejects(actions.save({ ...fresh, title: '' }), { message: 'Nom : un texte est attendu' });
  await assert.rejects(actions.save({ ...model.draftOfItem(item), recurrence: 'weekly', days: [] }), {
    message: 'Hebdomadaire : choisir au moins un jour',
  });
  assert.deepEqual(writes, []);
  // The machine's refusal comes back as it is said.
  writing.failure = 'Cette tâche est déjà planifiée';
  for (const act of [
    actions.runNow('i1'),
    actions.skip('r1'),
    actions.confirm('r1'),
    actions.unplace('t1'),
    actions.resize('t1', 15),
    actions.remove('i1'),
    actions.save(fresh),
  ])
    await assert.rejects(act, { message: 'Cette tâche est déjà planifiée' });
  writing.failure = null;
});

// ---- Drag and drop

/** A task of the backlog that an agent can run alone. */
const taskOf = (patch = {}) => ({
  id: 'k1',
  projectId: 'p1',
  text: 'Huiler les gonds',
  status: 'todo',
  sessionId: null,
  execution: { type: 'llm' },
  automation: 'auto',
  triage: { verdict: 'autonomous', confidence: 0.95, corrected: false, openQuestions: 0, analysis: null },
  ...patch,
});
const carried = { kind: 'run', id: 'r10' };
/** What can be picked up in the grid (a run that waits, a to-do item) and what cannot, on Tuesday 22 December. */
const dragWeek = () =>
  viewOf({
    meetings: [meeting('Point équipe', at(12, 22, 14), at(12, 22, 14, 30))],
    items: [scheduled()],
    occurrences: [
      run({ id: 'r10', dueAt: at(12, 22, 10), originalDueAt: at(12, 22, 10) }),
      run({ id: 'r11', dueAt: at(12, 22, 11), originalDueAt: at(12, 22, 11), status: 'waiting-confirm' }),
      run({
        id: 'r12',
        dueAt: at(12, 22, 12),
        originalDueAt: at(12, 22, 12),
        status: 'running',
        startedAt: at(12, 22, 12),
        sessionId: 's1',
      }),
      run({ id: 'r13', dueAt: at(12, 22, 13), originalDueAt: null }),
      run({ id: 'r14', dueAt: at(12, 22, 21, 30), originalDueAt: at(12, 22, 21, 30) }),
      run({
        id: 'r15',
        dueAt: at(12, 22, 1),
        originalDueAt: at(12, 22, 1),
        status: 'succeeded',
        startedAt: at(12, 22, 1),
        finishedAt: at(12, 22, 1, 5),
        sessionId: 's2',
      }),
    ],
    todos: [
      todoOf({ id: 'd1', plannedAt: at(12, 22, 15) }),
      todoOf({ id: 'd2', plannedAt: at(12, 22, 16), done: true }),
    ],
  });
const dragGrid = async (drag, states = []) => {
  const props = { ...(await gridProps(await itemsOf(dragWeek()))), ...(drag === undefined ? {} : { drag }) };
  return { props, ...(await render('agenda/AgendaGrid.tsx', 'AgendaGrid', props, states)) };
};
const blocksOf = (tree) =>
  findAll(tree, (node) => node.type === 'button' && /^ag-(ev|chip)/.test(node.props.className));
/** The pointer of a drag `down` pixels under the top of a box that is 660 high: a pixel is a minute of the hours. */
const pointer = (down, extra = {}) => {
  const seen = { prevented: 0 };
  const event = {
    clientY: 200 + down,
    currentTarget: { getBoundingClientRect: () => ({ top: 200, height: 660 }) },
    dataTransfer: { dropEffect: 'none' },
    preventDefault: () => (seen.prevented += 1),
    ...extra,
  };
  return { event, seen };
};

test('a block or a chip that can still move is draggable, the others are not, and without a drag nothing is', async () => {
  const { tree } = await dragGrid(dragOf());
  const flags = Object.fromEntries(
    blocksOf(tree).map((node) => [/\d\d:\d\d/.exec(node.props['aria-label'])[0], node.props.draggable === true]),
  );
  assert.deepEqual(flags, {
    '01:00': false, // a run that is over
    '10:00': true,
    '11:00': true, // a run that waits for its confirmation
    '12:00': false, // a run that is running
    '13:00': false, // « Lancer maintenant » has no hour to move away from
    '14:00': false, // a meeting
    '15:00': true, // a to-do item
    '16:00': false, // a to-do item that is done
    '21:30': true, // a chip of the evening band
  });
  const alone = await dragGrid(undefined);
  assert.ok(
    blocksOf(alone.tree).every((node) => node.props.draggable === undefined && node.props.onDragStart === undefined),
  );
  const html = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', {
    ...(await gridProps(await itemsOf(dragWeek()))),
    drag: dragOf(),
  });
  assert.equal([...html.matchAll(/ draggable="true"/g)].length, 4);
});

test('what is picked up tells the screen what it carries, puts it in the data of the drag, and says when the drag is over', async () => {
  const { tree } = await dragGrid(dragOf());
  const pick = (hour) => blocksOf(tree).find((node) => node.props['aria-label'].includes(hour));
  for (const [hour, payload] of [
    ['10:00', { kind: 'run', id: 'r10' }],
    ['15:00', { kind: 'todo', id: 'd1' }],
    ['21:30', { kind: 'run', id: 'r14' }],
  ]) {
    const data = [];
    const transfer = { effectAllowed: 'none', setData: (type, value) => data.push([type, value]) };
    calls.length = 0;
    pick(hour).props.onDragStart({ dataTransfer: transfer });
    assert.deepEqual(data, [['application/x-cerebro-agenda', JSON.stringify(payload)]], hour);
    assert.equal(transfer.effectAllowed, 'move');
    assert.deepEqual(calls, [['drag-start', payload]]);
    pick(hour).props.onDragEnd();
    assert.deepEqual(calls.at(-1), ['drag-end']);
  }
});

test('a column takes a drag that is carried, tells the hour under the pointer, and drops there; it takes nothing else', async () => {
  const day = at(12, 22, 14, 30);
  const { tree, updates } = await dragGrid(dragOf({ active: carried }));
  const [column] = named(tree, 'Mar. 22');
  // The middle of the hours is 14:30; the hour is the nearest quarter.
  const over = pointer(330);
  column.props.onDragOver(over.event);
  assert.equal(over.seen.prevented, 1, 'a target that does not say so takes no drop');
  assert.equal(over.event.dataTransfer.dropEffect, 'move');
  assert.deepEqual(updates, [{ index: 0, value: { key: '2026-12-22', at: day } }]);
  // 10:07 is 10:00.
  updates.length = 0;
  column.props.onDragOver(pointer(67).event);
  assert.equal(updates[0].value.at, at(12, 22, 10));

  // The line is the same: no new state for the same hour of the same column.
  const same = { key: '2026-12-22', at: day };
  const again = await dragGrid(dragOf({ active: carried }), [same]);
  again.updates.length = 0;
  named(again.tree, 'Mar. 22')[0].props.onDragOver(pointer(330).event);
  assert.equal(again.updates[0].value, same);

  calls.length = 0;
  updates.length = 0;
  const dropped = pointer(330);
  column.props.onDrop(dropped.event);
  assert.equal(dropped.seen.prevented, 1);
  assert.deepEqual(calls, [['drop', carried, day]]);
  assert.deepEqual(updates, [], 'the line goes with the drag, when the screen says nothing is carried any more');

  // A pointer that leaves for one of its own children stays; one that leaves the column takes the line away.
  const inside = {};
  updates.length = 0;
  column.props.onDragLeave({ currentTarget: { contains: (node) => node === inside }, relatedTarget: inside });
  assert.deepEqual(updates, []);
  column.props.onDragLeave({ currentTarget: { contains: (node) => node === inside }, relatedTarget: {} });
  column.props.onDragLeave({ currentTarget: { contains: () => false }, relatedTarget: null });
  assert.deepEqual(updates, [
    { index: 0, value: null },
    { index: 0, value: null },
  ]);

  // Nothing is carried (a file from the desktop, a drag that ended), or the grid takes no drag: the column lets it be.
  for (const drag of [dragOf(), undefined]) {
    const idle = await dragGrid(drag);
    const [other] = named(idle.tree, 'Mar. 22');
    calls.length = 0;
    const untouched = pointer(330);
    other.props.onDragOver(untouched.event);
    other.props.onDrop(untouched.event);
    assert.deepEqual(
      [untouched.seen.prevented, untouched.event.dataTransfer.dropEffect, calls, idle.updates],
      [0, 'none', [], []],
    );
  }
});

test('the line of a drop says the hour where it would land, dashed when that hour is over for an execution', async () => {
  const lines = (tree) => findAll(tree, (node) => /^ag-drop( refused)?$/.test(node.props?.className));
  const hovered = (payload, key, when) => dragGrid(dragOf({ active: payload }), [{ key, at: when }]);

  const future = lines((await hovered(carried, '2026-12-22', at(12, 22, 14, 30))).tree);
  assert.equal(future.length, 1);
  assert.equal(future[0].props.className, 'ag-drop');
  assert.deepEqual(future[0].props.style, { top: '50%' });
  assert.equal(textOf(future[0]), '14:30');
  assert.equal(future[0].props['aria-hidden'], 'true');

  // 9 h of today is before the clock of the test (10:30): an execution is refused there, a to-do item is not.
  const over = lines((await hovered(carried, '2026-12-21', at(12, 21, 9))).tree);
  assert.deepEqual([over.length, over[0].props.className, over[0].props.style], [1, 'ag-drop refused', { top: '0%' }]);
  const todo = lines((await hovered({ kind: 'todo', id: 'd1' }, '2026-12-21', at(12, 21, 9))).tree);
  assert.equal(todo[0].props.className, 'ag-drop');
  const task = lines((await hovered({ kind: 'task', id: 'k1' }, '2026-12-21', at(12, 21, 10))).tree);
  assert.equal(task[0].props.className, 'ag-drop refused');

  // The line belongs to the column the pointer is over, and goes when nothing is carried any more.
  const other = await hovered(carried, '2026-12-23', at(12, 23, 12));
  assert.equal(lines(other.tree).length, 1);
  assert.equal(lines(named(other.tree, 'Mer. 23')[0]).length, 1);
  assert.equal(lines(named(other.tree, 'Mar. 22')[0]).length, 0);
  const gone = await dragGrid(dragOf(), [{ key: '2026-12-22', at: at(12, 22, 14, 30) }]);
  assert.equal(lines(gone.tree).length, 0);
  assert.deepEqual(gone.updates, [{ index: 0, value: null }]);
  const free = await dragGrid(undefined, [{ key: '2026-12-22', at: at(12, 22, 14, 30) }]);
  assert.equal(lines(free.tree).length, 0);
});

test('a band of the night or of the evening takes a drop only to say why it cannot', async () => {
  const { tree } = await dragGrid(dragOf({ active: carried }));
  const bands = findAll(tree, (node) => node.props?.className === 'ag-band');
  assert.equal(bands.length, 14, 'a night and an evening for each of the seven days');
  const over = pointer(0);
  bands[3].props.onDragOver(over.event);
  assert.equal(over.seen.prevented, 1);
  calls.length = 0;
  const dropped = pointer(0);
  bands[3].props.onDrop(dropped.event);
  assert.equal(dropped.seen.prevented, 1);
  assert.deepEqual(calls, [
    ['refuse', 'Les bandes Nuit et Soirée listent ce qui tombe hors de 9 h – 20 h : déposer dans la grille.'],
  ]);

  for (const drag of [dragOf(), undefined]) {
    const idle = await dragGrid(drag);
    for (const band of findAll(idle.tree, (node) => node.props?.className === 'ag-band')) {
      assert.deepEqual([band.props.onDragOver, band.props.onDrop], [undefined, undefined]);
    }
  }
});

test('« Planifiables » lists the tasks to plan: a drag carries the task, a click chooses its hour in the editor', async () => {
  const drag = dragOf();
  const { tree } = await render('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ drag }));
  const [section] = named(tree, 'Planifiables');
  const [row] = findAll(section, (node) => node.type === 'li');
  assert.equal(row.props.draggable, true);
  const [button] = findAll(row, (node) => node.type === 'button');
  assert.equal(
    button.props.title,
    'Huiler les gonds · Fournil · Autonome · 0,95 : glisser dans la grille, ou cliquer pour choisir l’heure',
  );
  assert.deepEqual(findAll(button, (node) => node.type === 'span').map(textOf), [
    'Huiler les gonds',
    'Fournil · Autonome · 0,95',
  ]);
  calls.length = 0;
  row.props.onDragStart({ dataTransfer: { setData() {}, effectAllowed: '' } });
  button.props.onClick();
  assert.deepEqual(calls, [
    ['drag-start', { kind: 'task', id: 'k1' }],
    ['plan-task', 'k1'],
  ]);

  // The to-do items of the list: those that are not done can be dragged.
  const [todos] = named(tree, 'Ma todo-list');
  const payloads = findAll(todos, (node) => node.type === 'li').map((item) => {
    calls.length = 0;
    item.props.onDragStart?.({ dataTransfer: { setData() {}, effectAllowed: '' } });
    return calls[0]?.[1] ?? null;
  });
  assert.deepEqual(payloads, [{ kind: 'todo', id: 't1' }, { kind: 'todo', id: 't2' }, null]);

  const html = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps()));
  assert.doesNotMatch(html, /draggable/, 'a column that is given no drag draws none');
  assert.match(
    html,
    /<section class="as-section" aria-label="Planifiables"><h3 class="as-title">Planifiables<span class="as-count">1<\/span><\/h3><ul class="as-rows"><li><button type="button" class="as-row plannable"/,
  );
  const none = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ plannable: [] })));
  assert.match(
    none,
    /aria-label="Planifiables"><h3 class="as-title">Planifiables<span class="as-count">0<\/span><\/h3><p class="empty-hint as-empty">Aucune tâche autonome à planifier\.<\/p>/,
  );
  const bare = sideOf(
    await markup(
      'agenda/AgendaSide.tsx',
      'AgendaSide',
      sideProps({ plannable: [{ id: 'k2', title: 'Sans projet', meta: '' }] }),
    ),
  );
  assert.match(
    bare,
    /title="Sans projet : glisser dans la grille, ou cliquer pour choisir l’heure"><span class="as-name">Sans projet<\/span><\/button>/,
  );
});

/** The screen rendered with a stub in place of its grid and of its column, to read what it gives them. */
const wired = async (patch = {}) => {
  const seen = { grid: [], side: [] };
  const spied = {
    ...stubs,
    'agenda/AgendaGrid.tsx': {
      AgendaGrid: (props) => {
        seen.grid.push(props);
        return null;
      },
    },
    'agenda/AgendaSide.tsx': {
      AgendaSide: (props) => {
        seen.side.push(props);
        return null;
      },
    },
  };
  const { AgendaScreen } = await createTree(spied, react).load('agenda/AgendaSpace.tsx');
  const html = renderToStaticMarkup(
    h(AgendaScreen, screenProps({ period: await periodOf('week', at(12, 21)), ...patch })),
  );
  return { seen, html };
};

test('the screen gives the grid the clock and the drag, and the column the tasks that can be planned and the drag', async () => {
  const drag = dragOf({ active: carried });
  const tasks = [
    taskOf(),
    taskOf({ id: 'k2', text: 'Déjà posée' }),
    taskOf({ id: 'k3', text: 'Pour moi', automation: 'manual' }),
    taskOf({ id: 'k4', text: 'Sans projet connu', projectId: 'inconnu' }),
    taskOf({ id: 'k5', text: 'Sauvegarder', execution: { type: 'command' }, triage: null, automation: 'manual' }),
  ];
  const context = {
    view: viewOf({ items: [scheduled({ id: 'i9', kind: 'task', taskId: 'k2', projectId: null })] }),
    planningUnavailable: false,
    failure: null,
  };
  const { seen } = await wired({ drag, tasks, context });
  assert.equal(seen.grid.length, 1);
  assert.equal(seen.grid[0].drag, drag);
  assert.equal(seen.grid[0].now, now);
  assert.equal(seen.side.length, 1);
  assert.equal(seen.side[0].drag, drag);
  assert.deepEqual(seen.side[0].plannable, [
    { id: 'k1', title: 'Huiler les gonds', meta: 'Fournil · Autonome · 0,95' },
    { id: 'k4', title: 'Sans projet connu', meta: 'Autonome · 0,95' },
    { id: 'k5', title: 'Sauvegarder', meta: 'Fournil · Commande' },
  ]);
  calls.length = 0;
  seen.side[0].onPlanTask('k1');
  assert.deepEqual(calls, [['plan-task', 'k1']]);
  // The threshold of the project of a task is the one the Tasks screen reads: under it the row says so.
  const strict = [{ id: 'p1', name: 'Fournil', automationSettings: { threshold: 0.9 } }];
  const careful = await wired({
    projects: strict,
    tasks: [taskOf({ triage: { ...taskOf().triage, confidence: 0.84 } })],
  });
  assert.deepEqual(careful.seen.side[0].plannable, [
    { id: 'k1', title: 'Huiler les gonds', meta: 'Fournil · Autonome · 0,84 · sous le seuil' },
  ]);
  // The tasks are offered only once the models are read: until then nothing says which are planned.
  const early = await wired({ tasks, context: { view: null, planningUnavailable: false, failure: null } });
  assert.deepEqual(
    early.seen.side[0].plannable.map((row) => row.id),
    ['k1', 'k2', 'k4', 'k5'],
  );
});

test('the screen writes what the last drop did, as an alert when it was refused and as a note when it was written', async () => {
  const quiet = await screen();
  assert.doesNotMatch(quiet, /agenda-report/);
  const refused = await screen({
    report: { error: true, text: 'Cette heure est passée : une exécution se pose à une heure à venir.' },
  });
  assert.match(
    refused,
    /<p class="form-error agenda-report" role="alert">Cette heure est passée : une exécution se pose à une heure à venir\.<\/p>/,
  );
  const written = await screen({ report: { error: false, text: 'Tâche planifiée et validée : Dem. 10:45.' } });
  assert.match(written, /<p class="hint agenda-report" role="status">Tâche planifiée et validée : Dem\. 10:45\.<\/p>/);
  assert.doesNotMatch(written, /form-error/);
  // The last thing of the column of the grid, after the grid: the style keeps it in sight at the bottom of the pane.
  for (const html of [written, refused]) {
    assert.ok(html.indexOf('class="agenda-main"') >= 0);
    assert.ok(html.indexOf('agenda-report') > html.indexOf('class="ag-'), 'under the grid');
    assert.ok(html.indexOf('agenda-report') > html.indexOf('class="agenda-main"'));
  }
});

test('the space carries a drag, refuses an hour that is over, and writes the others where they belong', async () => {
  mock.timers.enable({ apis: ['Date'], now });
  try {
    store.tasks = [taskOf(), taskOf({ id: 'k2', text: 'Sauvegarder', execution: { type: 'command' } })];
    const states = ['week', at(12, 21), null, new Set(), null];
    const space = async (extra = []) => {
      const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, [...states, ...extra]);
      return { props: exports.AgendaSpace().props, updates };
    };
    const first = await space();
    assert.deepEqual([first.props.drag.active, first.props.report, first.props.tasks], [null, null, store.tasks]);
    const reported = { error: false, text: 'Tâche planifiée : 10:45.' };
    const carrying = await space([carried, reported]);
    assert.deepEqual([carrying.props.drag.active, carrying.props.report], [carried, reported]);

    // A drag starts: what is carried is noted and the last report goes.
    first.props.drag.start(carried);
    first.props.drag.end();
    first.props.drag.refuse(
      'Les bandes Nuit et Soirée listent ce qui tombe hors de 9 h – 20 h : déposer dans la grille.',
    );
    assert.deepEqual(first.updates, [
      { index: 5, value: carried },
      { index: 6, value: null },
      { index: 5, value: null },
      { index: 5, value: null },
      {
        index: 6,
        value: {
          error: true,
          text: 'Les bandes Nuit et Soirée listent ce qui tombe hors de 9 h – 20 h : déposer dans la grille.',
        },
      },
    ]);

    const dropped = async (payload, when) => {
      const { props, updates } = await space();
      writes.length = 0;
      calls.length = 0;
      props.drag.drop(payload, when);
      await settle();
      return { updates, writes: [...writes], calls: [...calls] };
    };
    const ended = { index: 5, value: null };
    // An execution is posed at an hour to come: an hour that is over is refused here, without a write.
    const late = await dropped({ kind: 'run', id: 'r1' }, at(12, 21, 9));
    assert.deepEqual(late.updates, [
      ended,
      { index: 6, value: { error: true, text: 'Cette heure est passée : une exécution se pose à une heure à venir.' } },
    ]);
    assert.deepEqual(late.writes, []);
    const lateTask = await dropped({ kind: 'task', id: 'k1' }, at(12, 21, 10, 30));
    assert.equal(lateTask.updates[1].value.error, true);
    assert.deepEqual(lateTask.writes, []);

    // An occurrence moves, and only that one.
    const moved = await dropped({ kind: 'run', id: 'i1@100' }, at(12, 22, 10, 45));
    assert.deepEqual(moved.writes, [['moveRun', 'i1@100', at(12, 22, 10, 45)]]);
    assert.deepEqual(moved.updates, [
      ended,
      { index: 6, value: { error: false, text: 'Exécution déplacée : Dem. 10:45.' } },
    ]);

    // A to-do item takes any hour, and the list is read again.
    const todo = await dropped({ kind: 'todo', id: 't1' }, at(12, 21, 9));
    assert.deepEqual(todo.writes, [['updateTodo', 't1', { plannedAt: at(12, 21, 9) }]]);
    assert.deepEqual(todo.calls, [['refresh']]);
    assert.deepEqual(todo.updates, [
      ended,
      { index: 6, value: { error: false, text: 'Tâche de la todo-list posée : 09:00.' } },
    ]);

    // A task of the backlog becomes an item at that hour; the hour validates a task that an agent runs, not a command.
    const model = await createTree({}).load('agenda/editor-model.ts');
    const planned = await dropped({ kind: 'task', id: 'k1' }, at(12, 22, 9));
    assert.deepEqual(planned.writes, [['createItem', model.inputOf(model.taskDraft(store.tasks[0], at(12, 22, 9)))]]);
    assert.deepEqual(
      [planned.writes[0][1].kind, planned.writes[0][1].taskId, planned.writes[0][1].recurrence],
      ['task', 'k1', { kind: 'once', at: at(12, 22, 9) }],
    );
    assert.deepEqual(planned.updates, [
      ended,
      { index: 6, value: { error: false, text: 'Tâche planifiée et validée : Dem. 09:00.' } },
    ]);
    const command = await dropped({ kind: 'task', id: 'k2' }, at(12, 22, 9));
    assert.equal(command.updates[1].value.text, 'Tâche planifiée : Dem. 09:00.');

    // A task that is gone, and the refusal of the machine, are written where the drop was made, and nothing else is.
    const gone = await dropped({ kind: 'task', id: 'nope' }, at(12, 22, 9));
    assert.deepEqual(gone.updates[1].value, { error: true, text: 'Cette tâche n’existe plus' });
    assert.deepEqual(gone.writes, []);
    writing.failure = 'Cette tâche est déjà planifiée';
    for (const payload of [
      { kind: 'run', id: 'i1@100' },
      { kind: 'todo', id: 't1' },
      { kind: 'task', id: 'k1' },
    ]) {
      const refused = await dropped(payload, at(12, 22, 9));
      assert.deepEqual(refused.updates[1].value, { error: true, text: 'Cette tâche est déjà planifiée' }, payload.kind);
      assert.deepEqual(refused.calls, [], 'a to-do item that was not written is not read again');
    }
    writing.failure = null;

    // « Planifiables » without a drag: the click opens the editor on the task, at the next quarter of an hour.
    const { props, updates } = await space();
    props.onPlanTask('k1');
    props.onPlanTask('nope');
    assert.equal(updates.length, 1);
    const draft = updates[0].value.draft;
    assert.deepEqual(
      [
        updates[0].index,
        updates[0].value.key,
        draft.kind,
        draft.taskId,
        draft.itemId,
        draft.date,
        draft.time,
        draft.label,
      ],
      [4, 'new#1', 'task', 'k1', null, '2026-12-21', '10:45', 'Huiler les gonds'],
    );
  } finally {
    store.tasks = [];
    writing.failure = null;
    mock.timers.reset();
  }
});

test('a model of the column opens whether its item is in the period shown or only in the days around today', async () => {
  const readingOf = (item) => ({ view: viewOf({ items: [item] }), planningUnavailable: false, failure: null });
  const empty = { view: null, planningUnavailable: false, failure: null };
  const shown = scheduled({ id: 'ia', title: 'Dans la période', label: 'Dans la période' });
  const around = scheduled({ id: 'ib', title: 'Autour d’aujourd’hui', label: 'Autour d’aujourd’hui' });
  // The period, the days around today, the days to come.
  reading.queue = [readingOf(shown), readingOf(around), empty];
  try {
    const { exports, updates } = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 21)]);
    const { props } = exports.AgendaSpace();
    props.onEdit('ia');
    props.onEdit('ib');
    props.onEdit('absent');
    assert.deepEqual(
      updates.map((update) => [update.index, update.value.draft.itemId, update.value.draft.title]),
      [
        [4, 'ia', 'Dans la période'],
        [4, 'ib', 'Autour d’aujourd’hui'],
      ],
    );
  } finally {
    reading.queue = [];
  }
});

test('the editor names the machine of the screen: this one, a machine that is listed, or the id of one that is not', async () => {
  const nameOn = async (current, info = machine.info) => {
    machine.current = current;
    const before = machine.info;
    machine.info = info;
    try {
      const { exports } = await load('agenda/AgendaSpace.tsx', stubs, ['week', at(12, 21)]);
      return exports.AgendaSpace().props.machineName;
    } finally {
      machine.current = null;
      machine.info = before;
    }
  };
  assert.equal(await nameOn(null), 'Poste de test');
  assert.equal(await nameOn('m2'), 'Serveur');
  assert.equal(await nameOn('m9'), 'm9', 'a machine the list does not know is named by its id');
  assert.equal(await nameOn(null, null), 'Cette machine', 'before the machines are read');
  assert.equal(await nameOn('m2', null), 'm2');
});

// ---- [SPEC-AG-1] Events of 24 hours or more: a band above the grid

const ABSENCE = meeting('Congés', at(12, 21, 6, 30), at(12, 31, 20, 30));
const model = async () => createTree({}).load('agenda/grid-model.ts');

test('a span is one band over the days it covers, open on the side where it goes on', async () => {
  const { gridDays, spanBars } = await model();
  const period = await periodOf('week', at(12, 21));
  const columns = gridDays(period, [], now);
  const [bar] = spanBars(columns, [ABSENCE]);
  assert.deepEqual(
    { first: bar.first, last: bar.last, row: bar.row, before: bar.before, after: bar.after, title: bar.title },
    { first: 0, last: 6, row: 0, before: false, after: true, title: 'Congés' },
  );
  assert.match(bar.label, /^Congés, du lun\. 21 déc\.,? 06:30 au jeu\. 31 déc\.,? 20:30$/);

  const before = spanBars(columns, [meeting('Voyage', at(12, 18, 8), at(12, 22, 12))])[0];
  assert.deepEqual([before.first, before.last, before.before, before.after], [0, 1, true, false]);
  const middle = spanBars(columns, [meeting('Séminaire', at(12, 23, 9), at(12, 25, 18))])[0];
  assert.deepEqual([middle.first, middle.last, middle.before, middle.after], [2, 4, false, false]);
  // A span that ends at midnight does not take the next day; one that starts at midnight takes it.
  const exact = spanBars(columns, [meeting('Deux jours', at(12, 22), at(12, 24))])[0];
  assert.deepEqual([exact.first, exact.last], [1, 2]);
  assert.deepEqual(spanBars(columns, [meeting('Avant', at(12, 10), at(12, 21))]), []);
  assert.deepEqual(spanBars(columns, [meeting('Après', at(12, 28), at(12, 30))]), []);
  assert.deepEqual(spanBars(columns, []), []);
});

test('spans that share a day are on separate lines, those that do not share one line', async () => {
  const { gridDays, spanBars } = await model();
  const columns = gridDays(await periodOf('week', at(12, 21)), [], now);
  const bars = spanBars(columns, [
    meeting('Trois jours', at(12, 22), at(12, 25)),
    meeting('Congés', at(12, 21, 6), at(12, 31, 20)),
    meeting('Ensuite', at(12, 26), at(12, 28)),
  ]);
  assert.deepEqual(
    bars.map((bar) => [bar.title, bar.row]),
    [
      ['Congés', 0],
      ['Trois jours', 1],
      ['Ensuite', 1],
    ],
  );
});

test('the grid draws the spans in a band between the heads and the night, and none without a span', async () => {
  const { gridDays, spanBars } = await model();
  const props = await gridProps(await itemsOf());
  const bars = spanBars(props.columns, [ABSENCE, meeting('Séminaire', at(12, 23, 9), at(12, 25, 18))]);
  const html = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', { ...props, spans: bars });
  const band =
    /<div class="ag-spans" role="group" aria-label="Événements de plusieurs jours" style="([^"]*)">(.*?)<\/div><div class="ag-label">Nuit<\/div>/.exec(
      html,
    );
  assert.ok(band, 'the band comes after the heads and before the night');
  assert.match(band[1], /grid-template-columns:minmax\(0, 1fr\) minmax\(0, 1fr\)/);
  assert.match(band[2], /class="ag-span after" style="grid-column:1 \/ 8;grid-row:1"[^>]*>Congés</);
  assert.match(band[2], /class="ag-span" style="grid-column:3 \/ 6;grid-row:2"[^>]*>Séminaire</);
  assert.ok(html.indexOf('ag-spans') > html.lastIndexOf('class="ag-head'), 'after the heads');
  assert.match(html, /<div class="ag-label">Multi-jours<\/div><div class="ag-spans"/, 'the band has its label');
  const none = await markup('agenda/AgendaGrid.tsx', 'AgendaGrid', props);
  assert.equal(none.includes('ag-spans'), false);
  assert.equal(none.includes('Multi-jours'), false);
  void gridDays;
});

test('a span is no block of a column, and no meeting of the day counts', async () => {
  const { viewItems } = await model();
  const items = viewItems(
    viewOf({ meetings: [ABSENCE, meeting('Point équipe', at(12, 22, 14), at(12, 22, 14, 30))] }),
    () => null,
    now,
  );
  assert.deepEqual(
    items.map((item) => item.title),
    ['Point équipe'],
  );
  const props = await gridProps(await itemsOf(viewOf({ meetings: [ABSENCE], spans: [ABSENCE] })));
  assert.deepEqual(
    props.columns.map((column) => column.meetings),
    [0, 0, 0, 0, 0, 0, 0],
  );
  assert.deepEqual(
    props.columns.map((column) => column.blocks.length),
    [0, 0, 0, 0, 0, 0, 0],
  );
});

test('the agenda of a machine without an agenda route has its spans too', async () => {
  const { calendarOnlyView } = await model();
  const period = await periodOf('week', at(12, 21));
  const status = {
    enabled: true,
    events: [],
    spans: [ABSENCE, meeting('Avant', at(12, 1), at(12, 10))],
    fetchedAt: now,
    error: null,
  };
  assert.deepEqual(calendarOnlyView(status, period).spans, [ABSENCE]);
  assert.deepEqual(calendarOnlyView({ ...status, enabled: false }, period).spans, []);
  assert.deepEqual(calendarOnlyView({ ...status, spans: undefined }, period).spans, []);
});

// ---- [SPEC-AG-6] Entries that overlap more than the column holds: « +N »

const entry = (key, start, end, kind = 'meeting') => ({
  key,
  title: key,
  label: key,
  at: '10:00',
  start,
  end,
  tone: kind === 'session' ? 'session' : 'meeting',
  meta: '',
  past: false,
  source:
    kind === 'session'
      ? { kind: 'session', session: { id: key }, project: null }
      : { kind: 'meeting', event: { title: key, start, end } },
});
const crowd = async (items, columnPx) => {
  const { foldBlocks, gridDays } = await model();
  const [column] = gridDays({ days: [at(12, 22)] }, items, now);
  return { column, ...foldBlocks(column.blocks, column.sided, columnPx) };
};
const TEN = at(12, 22, 10);
const HOUR = 3_600_000;

test('fourteen sessions that overlap fold into one « +14 » where the strip holds none side by side', async () => {
  const sessions = Array.from({ length: 14 }, (_, i) =>
    entry(`s${i}`, TEN + i * 60_000, TEN + HOUR + i * 60_000, 'session'),
  );
  const narrow = await crowd(sessions, 130);
  // 20 % of 130 px: room for one mark of 14 px, which is the « +14 ».
  assert.deepEqual(narrow.blocks, []);
  assert.equal(narrow.more.length, 1);
  const [more] = narrow.more;
  assert.deepEqual([more.items.length, more.lane, more.lanes, more.side], [14, 0, 1, true]);
  assert.deepEqual(
    more.items.map((item) => item.key),
    sessions.map((item) => item.key),
  );
  assert.ok(more.height > 0);

  const wide = await crowd(sessions, 700);
  // 20 % of 700 px = 140 px: ten marks of 14 px, nine of them sessions and the last one the « +5 ».
  assert.equal(wide.blocks.length, 9);
  assert.deepEqual([...new Set(wide.blocks.map((block) => block.lanes))], [10]);
  assert.deepEqual(
    wide.blocks.map((block) => block.lane),
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.deepEqual([wide.more[0].items.length, wide.more[0].lane, wide.more[0].lanes], [5, 9, 10]);

  const everything = await crowd(sessions, Infinity);
  assert.equal(everything.blocks.length, 14);
  assert.deepEqual(everything.more, []);
  const unlaidOut = await crowd(sessions, 1400);
  assert.equal(unlaidOut.more.length, 0, 'room for the fourteen marks of 14 px in 20 % of 1400 px');
});

test('meetings keep 60 px each: three that overlap in 130 px leave one and a « +2 »', async () => {
  const meetings = [entry('a', TEN, TEN + HOUR), entry('b', TEN, TEN + HOUR), entry('c', TEN, TEN + HOUR)];
  const folded = await crowd(meetings, 130);
  assert.deepEqual(
    folded.blocks.map((block) => [block.item.key, block.lane, block.lanes]),
    [['a', 0, 2]],
  );
  assert.deepEqual(
    folded.more.map((more) => [more.items.map((item) => item.key), more.lane, more.lanes, more.side]),
    [[['b', 'c'], 1, 2, false]],
  );
  const two = await crowd(meetings.slice(0, 2), 130);
  assert.equal(two.more.length, 0, 'two fit');
  assert.equal(two.blocks.length, 2);
  const room = await crowd(meetings, 180);
  assert.equal(room.more.length, 0, 'three fit in 180 px');
});

test('only the cluster that is too crowded folds, and the « +N » spans the time of what it folds', async () => {
  const items = [
    entry('a', TEN, TEN + HOUR),
    entry('b', TEN + 15 * 60_000, TEN + 2 * HOUR),
    entry('c', TEN + 30 * 60_000, TEN + 90 * 60_000),
    entry('d', TEN + 3 * HOUR, TEN + 4 * HOUR),
  ];
  // 130 px hold two lanes of 60 px: the first lane keeps its entry, the second is the « +2 ».
  const { column, blocks, more } = await crowd(items, 130);
  assert.deepEqual(
    blocks.map((block) => [block.item.key, block.lane, block.lanes]),
    [
      ['a', 0, 2],
      ['d', 0, 1],
    ],
    'the next cluster has the whole column',
  );
  const folded = column.blocks.filter((block) => ['b', 'c'].includes(block.item.key));
  assert.equal(more.length, 1);
  assert.deepEqual(
    more[0].items.map((item) => item.key),
    ['b', 'c'],
  );
  assert.equal(more[0].top, Math.min(...folded.map((block) => block.top)));
  assert.equal(more[0].height, Math.max(...folded.map((block) => block.top + block.height)) - more[0].top);
  // 100 px hold one lane: it is the « +3 », and nothing else is drawn for that cluster.
  const one = await crowd(items, 100);
  assert.deepEqual(
    one.blocks.map((block) => block.item.key),
    ['d'],
  );
  assert.deepEqual(
    one.more.map((fold) => fold.items.map((item) => item.key)),
    [['a', 'b', 'c']],
  );
});

test('meetings and sessions fold apart: the strip does not take the room of the blocks', async () => {
  const items = [
    entry('m1', TEN, TEN + HOUR),
    entry('m2', TEN, TEN + HOUR),
    ...Array.from({ length: 4 }, (_, i) => entry(`s${i}`, TEN, TEN + HOUR, 'session')),
  ];
  // 400 px: blocks have 80 % = 320 px (5 lanes of 60 px), the strip 80 px (5 marks of 14 px): nothing folds.
  assert.deepEqual((await crowd(items, 400)).more, []);
  // 200 px: blocks have 160 px (2 lanes), the strip 40 px (2 marks): two meetings fit, four sessions fold into one and a « +3 ».
  const narrow = await crowd(items, 200);
  assert.equal(narrow.blocks.filter((block) => !block.side).length, 2);
  assert.deepEqual(
    narrow.more.map((more) => [more.side, more.items.length]),
    [[true, 3]],
  );
  assert.equal(narrow.blocks.filter((block) => block.side).length, 1);
});

test('the inspector lists what a « +N » folds, each entry on its own line', async () => {
  const items = [entry('a', TEN, TEN + HOUR), entry('b', TEN, TEN + HOUR)];
  const html = await markup('agenda/AgendaInspector.tsx', 'FoldedList', {
    group: { title: 'Mardi 22 décembre : 2 entrées de plus', items },
    onPick: () => {},
  });
  assert.match(html, /<h3>Mardi 22 décembre : 2 entrées de plus<\/h3>/);
  assert.equal([...html.matchAll(/<li><button type="button"/g)].length, 2);
  assert.match(html, /aria-label="a"[^>]*><span class="ag-folded-hour">10:00<\/span><span>a<\/span>/);
});

test('a « +N » of the grid lists what it folds in the inspector, until another entry is picked', async () => {
  const period = await periodOf('week', at(12, 21));
  const keep = [
    ['agenda/AgendaGrid.tsx', 'AgendaGrid'],
    ['agenda/AgendaInspector.tsx', 'FoldedList'],
    ['agenda/AgendaInspector.tsx', 'AgendaInspector'],
  ];
  const group = { title: 'Mardi 22 décembre : 2 entrées de plus', items: [entry('a', TEN, TEN + HOUR)] };
  const closed = await render('agenda/AgendaSpace.tsx', 'AgendaScreen', screenProps({ period }), [], keep);
  assert.equal(findAll(closed.tree, (node) => node.props?.group !== undefined).length, 0, 'nothing folded yet');
  const [grid] = findAll(closed.tree, (node) => node.props?.onMore !== undefined);
  grid.props.onMore(group);
  assert.equal(closed.updates.length, 1);
  const { index } = closed.updates[0];
  assert.equal(closed.updates[0].value, group);

  const states = [];
  states[index] = group;
  const open = await render('agenda/AgendaSpace.tsx', 'AgendaScreen', screenProps({ period }), states, keep);
  const lists = findAll(open.tree, (node) => node.props?.group === group);
  assert.equal(lists.length, 1, 'the list takes the place of the detail');
  assert.equal(
    findAll(open.tree, (node) => node.props?.item !== undefined && node.props?.leadMs !== undefined).length,
    0,
    'the detail is not drawn with it',
  );
  // Picking an entry of the list picks it and closes the list; so does picking one in the grid.
  calls.length = 0;
  lists[0].props.onPick('meeting:a');
  assert.deepEqual(open.updates, [{ index, value: null }]);
  assert.deepEqual(calls, [['select', 'meeting:a']]);
  open.updates.length = 0;
  calls.length = 0;
  findAll(open.tree, (node) => node.props?.onMore !== undefined)[0].props.onSelect('run:r1');
  assert.deepEqual(open.updates, [{ index, value: null }]);
  assert.deepEqual(calls, [['select', 'run:r1']]);
});

test('a « +N » is a button over the time of what it folds, that gives the folded entries when it is pressed', async () => {
  const more = (patch = {}) => ({
    key: 'more:main:a',
    top: 10,
    height: 20,
    lane: 1,
    lanes: 2,
    side: false,
    items: [entry('a', TEN, TEN + HOUR), entry('b', TEN, TEN + HOUR), entry('c', TEN, TEN + HOUR)],
    ...patch,
  });
  const html = async (props) =>
    markup('agenda/AgendaGrid.tsx', 'MoreButton', { sided: false, onMore: () => {}, ...props });
  assert.equal(
    await html({ more: more() }),
    '<button type="button" class="ag-more" style="top:10%;height:20%;left:50%;width:50%" aria-label="3 entrées de plus : a, b, c" title="3 entrées de plus : a, b, c">+3</button>',
  );
  // Beside the strip of the sessions the blocks have 80 % of the column; in the strip it has the last 20 %.
  assert.match(await html({ more: more(), sided: true }), /left:40%;width:40%/);
  assert.match(
    await html({ more: more({ side: true, lane: 0, lanes: 1 }), sided: true }),
    /class="ag-more side" style="top:10%;height:20%;right:0;min-width:20%"/,
  );
  const picked = [];
  const { tree } = await render('agenda/AgendaGrid.tsx', 'MoreButton', {
    more: more(),
    sided: false,
    onMore: (items) => picked.push(items),
  });
  tree.props.onClick();
  assert.deepEqual(
    picked.map((items) => items.map((item) => item.key)),
    [['a', 'b', 'c']],
  );
});

test('a column folds what its measured width does not hold, and names the day in what a « +N » opens', async () => {
  const { gridDays, dayTitle } = await model();
  const meetings = [entry('a', TEN, TEN + HOUR), entry('b', TEN, TEN + HOUR), entry('c', TEN, TEN + HOUR)];
  const [column] = gridDays({ days: [at(12, 22)] }, meetings, now);
  const draw = async (width) => {
    const opened = [];
    const states = width === undefined ? [] : [width];
    const { tree } = await render(
      'agenda/AgendaGrid.tsx',
      'ColumnBlocks',
      { column, selected: null, onSelect: () => {}, onMore: (group) => opened.push(group) },
      states,
    );
    return {
      opened,
      blocks: findAll(
        tree,
        (node) => node.type === 'button' && String(node.props?.className).split(' ').includes('ag-ev'),
      ),
      pills: findAll(
        tree,
        (node) => node.type === 'button' && String(node.props?.className).split(' ').includes('ag-more'),
      ),
    };
  };
  const before = await draw();
  assert.deepEqual([before.blocks.length, before.pills.length], [3, 0], 'before the first measure nothing is folded');
  const wide = await draw(1000);
  assert.deepEqual([wide.blocks.length, wide.pills.length], [3, 0]);
  const narrow = await draw(130);
  assert.deepEqual([narrow.blocks.length, narrow.pills.length], [1, 1]);
  // With a strip of sessions the blocks have 80 % of the column: 104 px hold one lane of 60 px, not two.
  const withStrip = gridDays(
    { days: [at(12, 22)] },
    [...meetings.slice(0, 2), entry('s', TEN, TEN + HOUR, 'session')],
    now,
  )[0];
  const sided = await render(
    'agenda/AgendaGrid.tsx',
    'ColumnBlocks',
    { column: withStrip, selected: null, onSelect: () => {}, onMore: () => {} },
    [130],
  );
  const inside = (kind) =>
    findAll(sided.tree, (node) => node.type === 'button' && String(node.props?.className).split(' ').includes(kind));
  assert.equal(withStrip.sided, true);
  assert.deepEqual(
    [inside('ag-ev').length, inside('ag-more').length],
    [1, 1],
    'the session mark, the « +2 » of the meetings',
  );
  narrow.pills[0].props.onClick();
  assert.deepEqual(
    narrow.opened.map((group) => [group.title, group.items.map((item) => item.key)]),
    [[`${dayTitle(at(12, 22))} : 2 entrées de plus`, ['b', 'c']]],
  );
  assert.match(narrow.opened[0].title, /^mardi 22 décembre : 2 entrées de plus$/i);
});

test('spans that end the day another begins are on separate lines', async () => {
  const { gridDays, spanBars } = await model();
  const columns = gridDays(await periodOf('week', at(12, 21)), [], now);
  const bars = spanBars(columns, [
    meeting('Premier', at(12, 22), at(12, 23, 12)),
    meeting('Second', at(12, 23, 8), at(12, 25, 12)),
    meeting('Troisième', at(12, 26), at(12, 27, 12)),
  ]);
  assert.deepEqual(
    bars.map((bar) => [bar.title, bar.first, bar.last, bar.row]),
    [
      ['Premier', 1, 2, 0],
      ['Second', 2, 4, 1],
      ['Troisième', 5, 6, 0],
    ],
  );
});

test('an entry alone is never folded, however narrow the column', async () => {
  const lone = await crowd([entry('a', TEN, TEN + HOUR)], 40);
  assert.deepEqual([lone.blocks.length, lone.more.length], [1, 0]);
  const session = await crowd([entry('s', TEN, TEN + HOUR, 'session')], 40);
  assert.deepEqual([session.blocks.length, session.more.length], [1, 0]);
});

test('clusters that touch fold apart, each into its own « +N » over its own time', async () => {
  const items = ['a', 'b', 'c']
    .map((key) => entry(key, TEN, TEN + HOUR))
    .concat(['d', 'e', 'f'].map((key) => entry(key, TEN + HOUR, TEN + 2 * HOUR)));
  const { more, blocks } = await crowd(items, 130);
  assert.deepEqual(
    blocks.map((block) => block.item.key),
    ['a', 'd'],
  );
  assert.deepEqual(
    more.map((fold) => fold.items.map((item) => item.key)),
    [
      ['b', 'c'],
      ['e', 'f'],
    ],
  );
  assert.ok(more[0].top + more[0].height <= more[1].top, 'the first ends where the second begins');
});
