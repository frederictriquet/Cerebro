import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree, expand, fakeReact, findAll, settle, textOf } from './fixtures/component-harness.mjs';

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
const store = { projects: [{ id: 'p1', name: 'Fournil' }], sessions: [], agendaVersion: 0, connected: true };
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
const reading = { current: { view: null, planningUnavailable: false, failure: null } };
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
      return reading.current;
    },
  },
  'route.ts': { href: (path) => path, useMachine: () => machine.current },
  'focus-request.ts': {
    usePendingFocus: () => focus.request,
    consumeFocus: (seq) => consumed.push(seq),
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
    /<div class="ag-col" role="group" aria-label="Mar\. 22"><button type="button" class="ag-ev meeting xs"/,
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

const screenProps = (patch = {}) => ({
  period: undefined,
  now,
  reading: { view: week(), planningUnavailable: false, failure: null },
  context: { view: week(), planningUnavailable: false, failure: null },
  reminders,
  projects: store.projects,
  sessions: [],
  epics: [],
  machineName: 'Poste de test',
  todos: [],
  todosFailure: null,
  filters: ALL,
  selected: null,
  editing: null,
  horizon: { view: null, planningUnavailable: false, failure: null },
  actions: actionsOf(),
  onPlan: () => calls.push(['plan']),
  onEdit: (id) => calls.push(['edit-model', id]),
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
    chore,
    /<aside class="space-inspector" aria-label="Tâche à faire"><div class="space-inspector-head"><strong>Appeler le fournisseur<\/strong><span class="pill status idle">À faire<\/span><\/div>/,
  );
  assert.match(
    chore,
    /<dt>Jour<\/dt><dd>Aujourd’hui<\/dd><dt>Horaire<\/dt><dd>14:00–14:30<\/dd><dt>Durée<\/dt><dd>30 min<\/dd>/,
  );
  assert.match(chore, /Élément de la todo-list de cette machine/);
  const done = await inspect(model.todoItem(todoOf({ done: true }), now));
  assert.match(done, /<span class="pill task-status done">Fait<\/span>/);

  const live = await inspect(model.sessionItem(sessionOf(), 'Fournil'));
  assert.match(
    live,
    /<aside class="space-inspector" aria-label="Session"><div class="space-inspector-head"><strong>Corriger le bug<\/strong><span class="pill status idle">Inactif<\/span><\/div>/,
  );
  assert.match(
    live,
    /<dt>Projet<\/dt><dd>Fournil<\/dd><dt>Agent<\/dt><dd>claude<\/dd><dt>Démarrée<\/dt><dd>Aujourd’hui 09:00<\/dd>/,
  );
  assert.match(live, /<dt>Dernière activité<\/dt><dd>Aujourd’hui 11:00<\/dd><dt>Durée<\/dt><dd>2 h 00<\/dd>/);
  assert.match(live, /<a href="#\/s\/s9" title="Ouvrir cette session">Ouvrir la session<\/a>/);
  assert.doesNotMatch(live, /Modèle|Epic/);
  assert.match(live, /Session qu’aucun élément planifié n’a lancée/);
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
        /aria-pressed="(true|false)" class="choice[^"]*" title="[^"]*">(Réunions Outlook|Récurrentes|Ponctuelles|Non planifiées|Passées)</g,
      ),
    ].map((match) => match[1]),
    ['false', 'false', 'false', 'true', 'false'],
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
  ...patch,
});

test('the left column has the mini-calendar and the five sections, each with its count', async () => {
  const html = sideOf(await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps()));
  assert.match(html, /^<aside class="agenda-side" aria-label="Colonne de gauche de l’agenda">/);
  assert.deepEqual(
    [...html.matchAll(/<section class="as-section" aria-label="([^"]*)"/g)].map((match) => match[1]),
    ['Agendas', 'À venir', 'Non lancées', 'Ma todo-list', 'Modèles récurrents'],
  );
  assert.deepEqual(
    [...html.matchAll(/<h3 class="as-title">([^<]*)(?:<span class="as-count">(\d+)<\/span>)?<\/h3>/g)].map((match) => [
      match[1],
      match[2] ?? null,
    ]),
    [
      ['Agendas', null],
      ['À venir', '1'],
      ['Non lancées', '1'],
      ['Ma todo-list', '2'],
      ['Modèles récurrents', '1'],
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
    ['goto', 'run:r3', at(12, 21, 21, 30)],
    ['goto', 'run:r9', at(12, 20, 9)],
    ['goto', 'todo:t1', at(12, 21, 14)],
    ['edit-model', 'i1'],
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
  assert.equal([...waiting.matchAll(/Chargement…/g)].length, 3, 'the days to come, the missed runs, the models');
  assert.doesNotMatch(waiting, /as-count">1<\/span><\/h3><p class="empty-hint as-empty">Chargement/);
  assert.deepEqual(
    [...waiting.matchAll(/<h3 class="as-title">([^<]*)(?:<span class="as-count">(\d+)<\/span>)?<\/h3>/g)].map(
      (match) => match[2] ?? null,
    ),
    [null, null, null, '2', null],
  );
  const failed = sideOf(
    await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ ready: false, failure: 'HTTP 502' })),
  );
  assert.match(
    failed,
    /<p class="form-error as-failure" role="alert">Lecture de la colonne impossible : HTTP 502<\/p>/,
  );
  assert.doesNotMatch(failed, /Chargement/, 'a refused reading is not « Chargement… »');
  for (const title of ['À venir', 'Non lancées', 'Modèles récurrents']) {
    assert.doesNotMatch(failed, new RegExp(`aria-label="${title}"`), `${title} hangs on the reading that failed`);
  }
  for (const title of ['Agendas', 'Ma todo-list']) assert.match(failed, new RegExp(`aria-label="${title}"`));
  const stale = sideOf(
    await markup('agenda/AgendaSide.tsx', 'AgendaSide', sideProps({ ready: true, failure: 'HTTP 502' })),
  );
  assert.match(stale, /Lecture de la colonne impossible : HTTP 502/);
  for (const title of ['À venir', 'Non lancées', 'Modèles récurrents']) {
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
  assert.equal([...early.matchAll(/Chargement…/g)].length, 3);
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
    /<span class="field-label">Changer la durée<\/span><div class="choice-group compact" role="radiogroup" aria-label="Durée de la tâche">/,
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
