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
const store = { projects: [{ id: 'p1', name: 'Fournil' }], agendaVersion: 0, connected: true };
const focus = { request: null };
const consumed = [];
const polls = [];
const asked = [];
const reading = { current: { view: null, planningUnavailable: false, failure: null } };
const stubs = {
  'store.tsx': { useStore: () => store },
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
    useAgendaReading: (period) => {
      asked.push(period);
      return reading.current;
    },
  },
  'route.ts': { href: (path) => path },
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

test('the bar says the period and the week, and moves by a week or by a day', async () => {
  const handlers = {
    onToday: () => calls.push(['today']),
    onShift: (d) => calls.push(['shift', d]),
    onMode: (m) => calls.push(['mode', m]),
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

test('the display is a group of two buttons that picks the day or the week', async () => {
  const handlers = { onToday() {}, onShift() {}, onMode: (m) => calls.push(['mode', m]) };
  const { tree } = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('week', at(12, 21)),
    reminders,
    ...handlers,
  });
  const [group] = findAll(tree, (node) => node.props?.['aria-label'] === 'Affichage');
  assert.equal(group.props.role, 'radiogroup');
  const choices = findAll(group, (node) => node.type === 'button');
  assert.deepEqual(choices.map(textOf), ['Jour', 'Semaine']);
  assert.deepEqual(
    choices.map((node) => node.props['aria-checked']),
    [false, true],
  );
  calls.length = 0;
  choices[0].props.onClick();
  assert.deepEqual(calls, [['mode', 'day']]);
  const day = await render('agenda/AgendaBar.tsx', 'AgendaBar', {
    period: await periodOf('day', at(12, 21)),
    reminders,
    ...handlers,
  });
  const checked = findAll(day.tree, (node) => node.type === 'button' && node.props.role === 'radio');
  assert.deepEqual(
    checked.map((node) => node.props['aria-checked']),
    [true, false],
  );
  calls.length = 0;
  checked[1].props.onClick();
  assert.deepEqual(calls, [['mode', 'week']]);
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
      /<div class="ag-head([^"]*)"><span class="ag-day">([^<]*)<\/span><span class="ag-counts">([^<]*)<\/span>/g,
    ),
  ];
  assert.deepEqual(
    heads.map((match) => [match[1], match[2], match[3]]),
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
  const html = await markup('agenda/AgendaInspector.tsx', 'AgendaInspector', { item, now, leadMs: lead });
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
    /<aside class="space-inspector" aria-label="Détail"><p class="empty-hint">Choisir une réunion ou une exécution/,
  );
});

// ---- The screen

const screenProps = (patch = {}) => ({
  period: undefined,
  now,
  reading: { view: week(), planningUnavailable: false, failure: null },
  reminders,
  projects: store.projects,
  selected: null,
  onSelect: (key) => calls.push(['select', key]),
  onToday: () => calls.push(['today']),
  onShift: (direction) => calls.push(['shift', direction]),
  onMode: (mode) => calls.push(['mode', mode]),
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
  assert.ok(html.indexOf('class="agenda-bar"') < html.indexOf('class="agenda-grid"'));
  assert.ok(html.indexOf('class="agenda-grid"') < html.indexOf('class="space-inspector"'));
  assert.match(html, /<div class="space-split"><div class="agenda-grid"/);
  assert.match(
    html,
    /<h2 class="agenda-period">21 – 27 décembre 2026<span class="agenda-week">, semaine 52<\/span><\/h2>/,
  );
  // Nothing picked: the inspector says what to do.
  assert.match(html, /aria-label="Détail"><p class="empty-hint">Choisir une réunion/);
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
    assert.deepEqual(memos, [['week', at(12, 7)]]);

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
