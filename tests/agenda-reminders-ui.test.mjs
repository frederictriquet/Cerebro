import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createTree, fakeReact, findAll, settle } from './fixtures/component-harness.mjs';

// [SPEC-AG-4] The interface of the reminders: the card Machine › Agenda Outlook, the silence during the meetings in
// Notifications et son, and what the chip, the inspector and the sessions' alerts take from them. No DOM: the browser
// (storage, sound, notifications) is a handful of globals that the test writes down.
const stored = new Map();
const storage = { failure: null };
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => {
    if (storage.failure !== null) throw new Error(storage.failure);
    stored.set(key, String(value));
  },
  removeItem: (key) => void stored.delete(key),
};
const tones = [];
class FakeAudio {
  currentTime = 0;
  destination = {};
  resume() {}
  createOscillator() {
    tones.push('note');
    return { frequency: {}, connect() {}, start() {}, stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
  }
}
globalThis.window = Object.assign(new EventTarget(), {
  AudioContext: FakeAudio,
  location: { hash: '#/' },
  setInterval: () => 0,
  clearInterval() {},
});
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'hidden', hasFocus: () => false });
const shown = [];
globalThis.Notification = class {
  static permission = 'granted';
  constructor(title, options) {
    shown.push([title, options]);
  }
};
after(() => {
  for (const name of ['localStorage', 'window', 'document', 'Notification']) delete globalThis[name];
});

const calls = [];
const channels = {
  beep: true,
  notification: true,
  permission: 'granted',
  storeError: null,
  setBeep: (on) => calls.push(['beep', on]),
  setNotification: (on) => calls.push(['notification', on]),
};
const calendar = { status: { enabled: true } };
const polls = [];
const save = { failure: null };
const view = (over = {}) => ({
  reminderMinutes: 5,
  slack: null,
  slackConfigured: true,
  otherMachines: 0,
  slackOn: true,
  slackError: null,
  fileError: null,
  ...over,
});
const meetingState = {
  silence: false,
  failure: null,
  rememberMeetings: (events) => calls.push(['remember', events.map(({ start, end }) => [start, end])]),
  readMeetingSilence: () => meetingState.silence,
  writeMeetingSilence: (on) => {
    calls.push(['silence', on]);
    if (meetingState.failure === null) meetingState.silence = on;
    return meetingState.failure;
  },
};
const store = { connected: true, muted: false, setMuted() {}, desktopNotif: true, setDesktopNotif() {} };
const stubs = {
  'store.tsx': { useStore: () => store },
  'agenda/reminder-channels.ts': { useReminderChannels: () => channels },
  'agenda/useCalendar.ts': { useCalendarReading: () => ({ status: calendar.status, failure: null }) },
  'polling.tsx': {
    usePolling: (fetcher, intervalMs, options) => {
      polls.push({ fetcher, intervalMs, options });
      return async () => void calls.push(['refresh']);
    },
  },
  'settings/agenda-reminders-api.ts': {
    loadReminders: async () => view(),
    saveReminders: async (patch) => {
      calls.push(['saveReminders', patch]);
      if (save.failure !== null) throw new Error(save.failure);
      return view({ ...patch, slackOn: patch.slack ?? true });
    },
  },
  'meeting-state.ts': meetingState,
  'LlmSelector.tsx': { LlmSelector: () => null },
  'AdvisorSettings.tsx': { AdvisorPanel: () => null },
  'frame/MachineSettings.tsx': { useMachineSettings: () => ({}) },
  'frame/SlackPanel.tsx': { SlackPanel: () => null },
  'MachineSwitcher.tsx': { compatibilityText: () => '', useMachineInfo: () => null, versionLabel: () => '' },
  'TrustFoldersSettings.tsx': { TrustFoldersPanel: () => null },
  'UsageGauges.tsx': { UsageDetail: () => null },
};

function expand(node, keep = []) {
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((child) => expand(child, keep));
  if (typeof node.type === 'function' && !keep.includes(node.type)) return expand(node.type(node.props), keep);
  return { ...node, props: { ...node.props, children: expand(node.props?.children, keep) } };
}
const text = (node) =>
  typeof node === 'string'
    ? node
    : Array.isArray(node)
      ? node.map(text).join('')
      : node?.props
        ? text(node.props.children)
        : '';
async function render(file, name, states = [], keep = []) {
  const fake = fakeReact(states);
  const loaded = createTree(stubs, fake.react);
  const exports = await loaded.load(file);
  const kept = [];
  for (const [path, exported] of keep) kept.push((await loaded.load(path))[exported]);
  return { tree: expand(exports[name]({}), kept), updates: fake.updates, exports };
}
const buttons = (tree, label) => findAll(tree, (node) => node.type === 'button' && text(node) === label);
const radio = (tree, label) => buttons(tree, label)[0];
const checkbox = (tree, label) =>
  findAll(tree, (node) => node.type === 'label' && text(node) === label)[0].props.children.find(
    (child) => child?.type === 'input',
  );
const reset = () => {
  calls.length = 0;
  polls.length = 0;
  Object.assign(channels, { beep: true, notification: true, permission: 'granted', storeError: null });
  calendar.status = { enabled: true };
  save.failure = null;
  store.connected = true;
  meetingState.silence = false;
  meetingState.failure = null;
};

test('the card says it is reading, and what went wrong when it could not', async () => {
  reset();
  const reading = await render('settings/AgendaCard.tsx', 'AgendaCard');
  assert.match(text(reading.tree), /Lecture des rappels…/);
  assert.equal(polls.at(-1).intervalMs, 30_000);
  const failed = await render('settings/AgendaCard.tsx', 'AgendaCard', [null, 'Délai dépassé']);
  assert.match(text(failed.tree), /Délai dépassé/);
  assert.equal(buttons(failed.tree, 'Réessayer').length, 1);
  buttons(failed.tree, 'Réessayer')[0].props.onClick();
  assert.deepEqual(calls, [['refresh']], 'the button reads again');
  assert.equal(polls.at(-1).options.enabled, true);
  store.connected = false;
  await render('settings/AgendaCard.tsx', 'AgendaCard');
  assert.equal(polls.at(-1).options.enabled, false, 'no reading while the machine is out of reach');
});

test('the card shows the lead, the two channels of the browser and the direct message of the machine', async () => {
  reset();
  const { tree } = await render('settings/AgendaCard.tsx', 'AgendaCard', [view()]);
  const words = text(tree);
  for (const label of ['Rappel', 'Bip et notification', 'Message direct Slack', 'Bip', 'Notification système'])
    assert.ok(words.includes(label), label);
  assert.match(words, /ces deux réglages valent pour ce navigateur/);
  const [field] = findAll(tree, (node) => node.type === 'input' && node.props['data-field'] === 'reminderMinutes');
  assert.equal(field.props.value, '5');
  assert.equal(checkbox(tree, 'Bip').props.checked, true);
  assert.equal(checkbox(tree, 'Notification système').props.checked, true);
  assert.equal(radio(tree, 'activé').props['aria-checked'], true);
  assert.equal(radio(tree, 'désactivé').props['aria-checked'], false);
  assert.doesNotMatch(words, /illisible|refusé|ne lit aucun agenda/);
  assert.match(words, /Envoyé par le serveur, navigateur fermé compris, une fois par rendez-vous\./);

  Object.assign(channels, { beep: false, notification: true });
  const apart = await render('settings/AgendaCard.tsx', 'AgendaCard', [view()]);
  assert.equal(checkbox(apart.tree, 'Bip').props.checked, false);
  assert.equal(checkbox(apart.tree, 'Notification système').props.checked, true);
  Object.assign(channels, { beep: true, notification: true });

  const off = await render('settings/AgendaCard.tsx', 'AgendaCard', [view({ slack: false, slackOn: false })]);
  assert.equal(radio(off.tree, 'désactivé').props['aria-checked'], true);
  const other = await render('settings/AgendaCard.tsx', 'AgendaCard', [view({ reminderMinutes: 20 })]);
  assert.equal(
    findAll(other.tree, (node) => node.type === 'input' && node.props['data-field'] === 'reminderMinutes')[0].props
      .value,
    '20',
  );
});

test('what the direct message depends on is said under its setting', async () => {
  reset();
  const { slackHint, slackFailure, notificationProblem } = await createTree(stubs).load('agenda/reminder-texts.ts');
  assert.match(
    slackHint(view({ slackConfigured: false, slackOn: false })),
    /Slack n’est pas configuré sur cette machine/,
  );
  assert.equal(
    slackHint(view({ otherMachines: 1, slackOn: false })),
    'À activer sur une seule machine : une autre machine est déclarée et enverrait aussi le rappel.',
  );
  assert.equal(
    slackHint(view({ otherMachines: 3, slackOn: false })),
    'À activer sur une seule machine : 3 autres machines sont déclarées et enverraient chacune le rappel.',
  );
  assert.equal(
    slackHint(view({ otherMachines: 1, slack: true, slackOn: true })),
    'À activer sur une seule machine : une autre machine est déclarée, elle ne doit pas l’activer aussi.',
  );
  assert.equal(
    slackHint(view({ otherMachines: 2, slack: true, slackOn: true })),
    'À activer sur une seule machine : 2 autres machines sont déclarées, elles ne doivent pas l’activer aussi.',
  );
  assert.match(slackHint(view({ otherMachines: 2, slack: false, slackOn: false })), /^Envoyé par le serveur/);
  assert.equal(slackFailure(view()), null);
  assert.match(
    slackFailure(view({ slackError: { message: 'channel_not_found', at: new Date(2027, 2, 10, 14, 30).getTime() } })),
    /^Dernier message refusé à 14:30 : channel_not_found$/,
  );
  // The notification complains only when it is on.
  assert.equal(notificationProblem({ notification: false, permission: 'denied' }), null);
  assert.equal(notificationProblem({ notification: false, permission: 'unsupported' }), null);
  assert.equal(
    notificationProblem({ notification: true, permission: 'denied' }),
    'Notifications bloquées par le navigateur',
  );
  assert.equal(
    notificationProblem({ notification: true, permission: 'unsupported' }),
    'Notifications système non prises en charge par ce navigateur',
  );
  assert.equal(notificationProblem({ notification: true, permission: 'granted' }), null);
  assert.equal(notificationProblem({ notification: true, permission: 'default' }), null);

  const unset = await render('settings/AgendaCard.tsx', 'AgendaCard', [
    view({ slackConfigured: false, slackOn: false }),
  ]);
  assert.equal(radio(unset.tree, 'activé').props.disabled, true, 'nothing to choose without Slack');
  const refused = await render('settings/AgendaCard.tsx', 'AgendaCard', [
    view({ slackError: { message: 'ratelimited', at: new Date(2027, 2, 10, 9, 5).getTime() } }),
  ]);
  assert.match(text(refused.tree), /Dernier message refusé à 09:05 : ratelimited/);
});

test('an unreadable file, a calendar that is not read and a failed reading are told in the card', async () => {
  reset();
  const broken = await render('settings/AgendaCard.tsx', 'AgendaCard', [
    view({ fileError: 'agenda-reminders.json : Unexpected token' }),
  ]);
  assert.match(
    text(broken.tree),
    /agenda-reminders\.json est illisible, les valeurs par défaut s’appliquent et rien n’est enregistré : agenda-reminders\.json : Unexpected token/,
  );
  calendar.status = { enabled: false };
  const unread = await render('settings/AgendaCard.tsx', 'AgendaCard', [view()]);
  assert.match(text(unread.tree), /Cette machine ne lit aucun agenda Outlook/);
  calendar.status = null;
  assert.doesNotMatch(text((await render('settings/AgendaCard.tsx', 'AgendaCard', [view()])).tree), /ne lit aucun/);
  const stale = await render('settings/AgendaCard.tsx', 'AgendaCard', [view(), 'Délai dépassé']);
  assert.match(text(stale.tree), /Lecture des rappels impossible : Délai dépassé/);
  assert.match(text(stale.tree), /Message direct Slack/, 'the last reading stays under the message');
});

test('the choice of the direct message is sent, once, and a refused save is told beside it', async () => {
  reset();
  const { tree, updates } = await render('settings/AgendaCard.tsx', 'AgendaCard', [view()]);
  radio(tree, 'désactivé').props.onClick();
  radio(tree, 'activé').props.onClick();
  await settle();
  assert.deepEqual(calls, [['saveReminders', { slack: false }]], 'the choice already in force is not sent again');
  assert.deepEqual(
    updates.filter((update) => update.index === 0).map((update) => update.value),
    [view({ slack: false, slackOn: false })],
    'the card shows what the server answered',
  );
  assert.equal(updates.filter((update) => update.index === 1).at(-1)?.value, null, 'and drops an earlier failure');
  const busy = await render('settings/AgendaCard.tsx', 'AgendaCard', [view(), null, true]);
  assert.equal(radio(busy.tree, 'activé').props.disabled, true, 'nothing to choose while a save runs');
  const idle = await render('settings/AgendaCard.tsx', 'AgendaCard', [view(), null, false]);
  assert.ok(!radio(idle.tree, 'activé').props.disabled);

  reset();
  save.failure = 'Le fichier agenda-reminders.json est illisible';
  const refused = await render('settings/AgendaCard.tsx', 'AgendaCard', [view()]);
  radio(refused.tree, 'désactivé').props.onClick();
  await settle();
  assert.ok(
    refused.updates.some((update) => update.value === 'Le fichier agenda-reminders.json est illisible'),
    'the message of the server is kept for the setting',
  );
  assert.ok(
    refused.updates.every((update) => typeof update.value !== 'object' || update.value === null),
    'the view stays the server’s own',
  );
  const told = await render('settings/AgendaCard.tsx', 'AgendaCard', [
    view(),
    null,
    false,
    'Le fichier agenda-reminders.json est illisible',
  ]);
  assert.match(text(told.tree), /Le fichier agenda-reminders\.json est illisible/, 'and it is read beside the setting');
});

test('the field of the lead reads minutes from 1 to 120, and its save sends only that', async () => {
  reset();
  const { tree } = await render(
    'settings/AgendaCard.tsx',
    'AgendaCard',
    [view()],
    [['settings/controls.tsx', 'NumberSetting']],
  );
  const [setting] = findAll(
    tree,
    (node) => node.props?.field === 'reminderMinutes' && typeof node.props.parse === 'function',
  );
  assert.equal(setting.props.stored, '5');
  assert.equal(setting.props.parse('15'), 15);
  assert.equal(setting.props.parse(' 120 '), 120);
  for (const refused of ['0', '121', '', 'cinq', '1,5', '-3'])
    assert.equal(setting.props.parse(refused), null, refused);
  assert.equal(setting.props.message, 'Un nombre entier de minutes, de 1 à 120');
  await setting.props.save(15);
  assert.deepEqual(calls, [['saveReminders', { reminderMinutes: 15 }]]);
});

test('the bip and the notification are the choices of this browser, and the card says what blocks the notification', async () => {
  reset();
  const { tree } = await render('settings/AgendaCard.tsx', 'AgendaCard', [view()]);
  checkbox(tree, 'Bip').props.onChange({ target: { checked: false } });
  checkbox(tree, 'Notification système').props.onChange({ target: { checked: false } });
  assert.deepEqual(calls, [
    ['beep', false],
    ['notification', false],
  ]);
  Object.assign(channels, { permission: 'denied' });
  assert.match(
    text((await render('settings/AgendaCard.tsx', 'AgendaCard', [view()])).tree),
    /Notifications bloquées par le navigateur/,
  );
  Object.assign(channels, { permission: 'unsupported' });
  assert.match(
    text((await render('settings/AgendaCard.tsx', 'AgendaCard', [view()])).tree),
    /Notifications système non prises en charge par ce navigateur/,
  );
  Object.assign(channels, { notification: false });
  assert.doesNotMatch(
    text((await render('settings/AgendaCard.tsx', 'AgendaCard', [view()])).tree),
    /bloquées|non prises/,
  );
  Object.assign(channels, {
    notification: true,
    permission: 'granted',
    storeError: 'stockage du navigateur indisponible',
  });
  assert.match(
    text((await render('settings/AgendaCard.tsx', 'AgendaCard', [view()])).tree),
    /stockage du navigateur indisponible/,
  );
});

test('a reading that began before a save is dropped, one that began after it is kept', async () => {
  reset();
  const { tree, updates } = await render('settings/AgendaCard.tsx', 'AgendaCard', [view()]);
  const { fetcher, options } = polls.at(-1);
  const before = await fetcher();
  assert.equal(before.at, 0);
  radio(tree, 'désactivé').props.onClick();
  await settle();
  const afterSave = updates.length;
  options.onData(before);
  assert.equal(updates.length, afterSave, 'older than the save: dropped');
  const after = await fetcher();
  assert.equal(after.at, 2, 'a save counts twice: when it starts and when it ends');
  options.onData(after);
  assert.equal(updates.length, afterSave + 2, 'newer than the save: the view and the end of the failure are set');
  options.onError(new Error('Délai dépassé'));
  assert.equal(updates.at(-1).value, 'Délai dépassé');
});

test('the silence during the meetings is a choice of this browser, put back where the browser keeps it', async () => {
  reset();
  const first = await render('settings/MachineCards.tsx', 'NotificationsCard');
  const box = checkbox(first.tree, 'Silence pendant les réunions Outlook');
  assert.equal(box.props.checked, false);
  assert.match(text(first.tree), /Ces trois réglages valent pour ce navigateur/);
  box.props.onChange({ target: { checked: true } });
  assert.deepEqual(calls, [['silence', true]]);
  assert.deepEqual(
    first.updates.map((update) => update.value),
    [null, true],
    'no error, and the box shows what the browser keeps',
  );

  reset();
  meetingState.failure = 'stockage du navigateur indisponible';
  const refused = await render('settings/MachineCards.tsx', 'NotificationsCard');
  checkbox(refused.tree, 'Silence pendant les réunions Outlook').props.onChange({ target: { checked: true } });
  assert.deepEqual(
    refused.updates.map((update) => update.value),
    ['stockage du navigateur indisponible', false],
    'the refusal is shown and the box goes back',
  );
  const shown = await render('settings/MachineCards.tsx', 'NotificationsCard', [
    false,
    'stockage du navigateur indisponible',
  ]);
  assert.match(text(shown.tree), /stockage du navigateur indisponible/, 'under the box');
});

test('the minimum of minutes, the lead of the machine and the reminder line of the inspector', async () => {
  const { parseReminderMinutes, REMINDER_MESSAGE } = await createTree({}).load('settings/planning.ts');
  assert.equal(parseReminderMinutes('1'), 1);
  assert.equal(parseReminderMinutes('0'), null);
  assert.equal(REMINDER_MESSAGE, 'Un nombre entier de minutes, de 1 à 120');
  const { reminderLeadMs, agendaView, dueAlerts, ALERT_BEFORE_MS } = await import('../web/src/calendar.ts');
  assert.equal(ALERT_BEFORE_MS, 5 * 60_000);
  assert.equal(reminderLeadMs(null), 300_000);
  assert.equal(reminderLeadMs({}), 300_000, 'an older machine does not say');
  assert.equal(reminderLeadMs({ reminderMinutes: 15 }), 900_000);
  const meeting = { title: 'Revue', start: 3_600_000, end: 5_400_000 };
  assert.equal(agendaView([meeting], 3_600_000 - 15 * 60_000).alert, false);
  assert.equal(agendaView([meeting], 3_600_000 - 15 * 60_000, new Set(), 900_000).alert, true);
  assert.equal(agendaView([meeting], 3_600_000 - 15 * 60_000 - 1, new Set(), 900_000).alert, false);
  assert.deepEqual(dueAlerts([meeting], 3_600_000 - 10 * 60_000, new Set()), []);
  assert.deepEqual(dueAlerts([meeting], 3_600_000 - 10 * 60_000, new Set(), 900_000), [meeting]);
  const { meetingFacts } = await import('../web/src/agenda/model.ts');
  const start = new Date(2027, 2, 10, 14, 30).getTime();
  const event = { title: 'Revue', start, end: start + 3_600_000 };
  assert.equal(meetingFacts(event, start - 3_600_000).reminder, '14:25 (5 min avant)');
  assert.equal(meetingFacts(event, start - 3_600_000, 15 * 60_000).reminder, '14:15 (15 min avant)');
  assert.equal(meetingFacts(event, start + 60_000, 15 * 60_000).reminder, null);
});

test('the browser keeps the bip and the notification as the page chose them, even when it keeps nothing', async () => {
  stored.clear();
  const { channelOn, setChannel, subscribeChannels, CHANNEL_KEYS } =
    await import('../web/src/agenda/reminder-channels.ts');
  assert.deepEqual(CHANNEL_KEYS, { beep: 'cerebro.agendaBeep', notification: 'cerebro.agendaNotif' });
  assert.equal(channelOn('beep'), true, 'on by default');
  assert.equal(setChannel('beep', false), null);
  assert.equal(stored.get('cerebro.agendaBeep'), '0');
  assert.equal(channelOn('beep'), false);
  assert.equal(channelOn('notification'), true);
  storage.failure = 'quota dépassé';
  assert.equal(setChannel('notification', false), 'quota dépassé', 'the refusal is returned for the card to show');
  assert.equal(channelOn('notification'), false, 'what the page chose stays, whatever the browser keeps');
  storage.failure = null;
  let heard = 0;
  const stop = subscribeChannels(() => heard++);
  setChannel('beep', true);
  setChannel('notification', true);
  assert.equal(stored.get('cerebro.agendaNotif'), '1');
  assert.equal(heard, 2, 'each choice is told to the buttons and the card that show it');
  stop();
  setChannel('beep', false);
  assert.equal(heard, 2, 'a card that is gone hears nothing');
  setChannel('beep', true);
});

test('the hook of the channels keeps the refusal of the browser and asks for the permission only to turn the notification on', async () => {
  const Real = globalThis.Notification;
  const requested = [];
  const withPermission = (permission) => {
    globalThis.Notification = Object.assign(class {}, {
      permission,
      requestPermission: async () => {
        requested.push(permission);
        return 'granted';
      },
    });
  };
  const hook = async () => {
    const fake = fakeReact();
    const react = { ...fake.react, useSyncExternalStore: (_subscribe, snapshot) => snapshot() };
    const { useReminderChannels } = await createTree({}, react).load('agenda/reminder-channels.ts');
    return { channels: useReminderChannels(), updates: fake.updates };
  };

  stored.clear();
  withPermission('default');
  const first = await hook();
  assert.deepEqual(
    [first.channels.beep, first.channels.notification, first.channels.permission, first.channels.storeError],
    [true, true, 'default', null],
  );
  storage.failure = 'quota dépassé';
  first.channels.setBeep(false);
  assert.deepEqual(first.updates, [{ index: 1, value: 'quota dépassé' }], 'the refusal is kept for the card');
  first.channels.setNotification(false);
  assert.equal(first.updates.at(-1).value, 'quota dépassé');
  assert.deepEqual(requested, [], 'turning the notification off asks nothing');
  storage.failure = null;
  first.channels.setNotification(true);
  await settle();
  assert.deepEqual(requested, ['default'], 'turning it on asks the browser once');
  assert.deepEqual(first.updates.slice(-2), [
    { index: 1, value: null },
    { index: 0, value: 'granted' },
  ]);

  for (const permission of ['granted', 'denied']) {
    requested.length = 0;
    withPermission(permission);
    (await hook()).channels.setNotification(true);
    assert.deepEqual(requested, [], `nothing to ask when the permission is ${permission}`);
  }
  delete globalThis.Notification;
  const none = await hook();
  assert.equal(none.channels.permission, 'unsupported');
  none.channels.setNotification(true);
  globalThis.Notification = Real;
});

test('during a meeting, with the silence on, the sessions neither beep nor notify; the alerts stay for the bell', async () => {
  stored.clear();
  const { rememberMeetings, meetingInProgress, alertsSilenced, readMeetingSilence, writeMeetingSilence } =
    await import('../web/src/meeting-state.ts');
  const { playAlert, showAlertNotification, showFindingsNotification } = await import('../web/src/notify.ts');
  const now = Date.now();
  const session = {
    id: 's1',
    agent: 'claude',
    status: 'idle',
    attentionReason: 'Tour terminé',
    title: 'Travail',
    pendingFindings: 2,
  };
  const alerts = () => {
    tones.length = 0;
    shown.length = 0;
    playAlert('idle');
    showAlertNotification(session, null);
    showFindingsNotification(session, null);
    return { tones: tones.length, shown: shown.length };
  };

  assert.equal(readMeetingSilence(), false, 'off by default');
  rememberMeetings([{ start: now - 60_000, end: now + 60_000 }]);
  assert.equal(meetingInProgress(now), true);
  assert.equal(alertsSilenced(now), false, 'a meeting is in progress but the box is not checked');
  assert.deepEqual(alerts(), { tones: 1, shown: 2 });

  assert.equal(writeMeetingSilence(true), null);
  assert.equal(readMeetingSilence(), true);
  assert.equal(stored.get('cerebro.meetingSilence'), '1');
  assert.equal(alertsSilenced(now), true);
  assert.deepEqual(alerts(), { tones: 0, shown: 0 });

  rememberMeetings([{ start: now + 60_000, end: now + 120_000 }]);
  assert.equal(meetingInProgress(now), false, 'not started');
  assert.equal(meetingInProgress(now + 120_000), false, 'the end is out');
  assert.equal(meetingInProgress(now + 60_000), true, 'the start is in');
  assert.deepEqual(alerts(), { tones: 1, shown: 2 }, 'between two meetings the alerts sound again');
  rememberMeetings([]);
  assert.equal(alertsSilenced(now), false);

  storage.failure = 'quota dépassé';
  assert.equal(writeMeetingSilence(false), 'quota dépassé');
  storage.failure = null;
  assert.equal(readMeetingSilence(), true, 'a refused write changes nothing');
  assert.equal(writeMeetingSilence(false), null);
});

// The chip of the top bar, rendered once as a plain function with its effects run at once.
const popovers = [];
const chipStubs = {
  ...stubs,
  'api.ts': { getCalendar: async () => null },
  'notify.ts': {
    beepAgenda: () => calls.push(['beepAgenda']),
    showAgendaNotification: (key, head, body) => calls.push(['agendaNotification', key, head, body]),
  },
  'frame/Popover.tsx': { Popover: () => null },
};
const CLOCK = new Date(2027, 2, 10, 14, 20).getTime();
const tenMinutes = { title: 'Revue hebdomadaire', start: CLOCK + 10 * 60_000, end: CLOCK + 40 * 60_000 };
const readStatus = (over = {}) => ({
  enabled: true,
  events: [tenMinutes],
  fetchedAt: CLOCK,
  windowEnd: CLOCK + 86_400_000,
  error: null,
  ...over,
});
/** The chip with this reading and these channels (the other settings of the browser are the defaults). */
async function chip(status, browser = {}) {
  reset();
  popovers.length = 0;
  Object.assign(channels, browser);
  // The states of the hooks in the order the chip declares them: fresh, store error, status, failure, clock.
  const fake = fakeReact([undefined, undefined, status, undefined, CLOCK], { effects: true });
  const { NextMeetingChip } = await createTree(chipStubs, fake.react).load('frame/NextMeetingChip.tsx');
  const element = NextMeetingChip({ machine: null });
  if (element !== null) popovers.push(element.props);
  return fake;
}
const signals = () => calls.map((call) => call[0]);

test('the chip reminds at the lead of the machine, by the channels of this browser, and not before', async () => {
  await chip(readStatus());
  assert.deepEqual(calls, [], 'ten minutes ahead, the lead of five minutes has not come');
  await chip(readStatus({ reminderMinutes: 9 }));
  assert.deepEqual(calls, [], 'nine is not enough either');
  await chip(readStatus({ reminderMinutes: 10 }));
  assert.deepEqual(signals(), ['beepAgenda', 'agendaNotification'], 'at the lead, by both channels');
  assert.equal(calls[1][1], `${tenMinutes.start}|Revue hebdomadaire`);
  assert.equal(calls[1][2], 'Rendez-vous dans 10 min');
  assert.match(calls[1][3], /Revue hebdomadaire/);

  await chip(readStatus({ reminderMinutes: 15 }), { beep: false });
  assert.deepEqual(signals(), ['agendaNotification']);
  await chip(readStatus({ reminderMinutes: 15 }), { notification: false });
  assert.deepEqual(signals(), ['beepAgenda']);
  await chip(readStatus({ reminderMinutes: 15 }), { beep: false, notification: false });
  assert.deepEqual(calls, [], 'both channels off');
  await chip(readStatus({ enabled: false, events: [], reminderMinutes: 15 }));
  assert.deepEqual(calls, [], 'a machine without a calendar has nothing to remind');
});

test('the title of the meeting can leave the chip, its hour and countdown cannot; a message keeps its words', async () => {
  const trigger = () => popovers.at(-1).trigger({ open: false, toggle() {}, panelId: 'panneau' });
  const spans = () => findAll(trigger(), (node) => node.type === 'span').map((node) => node.props.className);
  await chip(readStatus());
  assert.deepEqual(spans(), ['meeting-title meeting-name', 'meeting-when']);
  // « Aucun rendez-vous » and « Agenda indisponible » are the chip's whole text: they stay.
  await chip(readStatus({ events: [] }));
  assert.deepEqual(spans(), ['meeting-title']);
  await chip(readStatus({ error: 'Délai dépassé' }));
  assert.deepEqual(
    spans().filter((name) => name.includes('meeting-name')),
    [],
  );
});

test('each reading of the calendar tells the silence which meetings there are, and none when there is no calendar', async () => {
  await chip(readStatus());
  const { onData } = polls.at(-1).options;
  onData(readStatus({ reminderMinutes: 15 }));
  assert.deepEqual(calls.at(-1), ['remember', [[tenMinutes.start, tenMinutes.end]]]);
  onData({ enabled: false, events: [tenMinutes], fetchedAt: null, windowEnd: null, error: null });
  assert.deepEqual(calls.at(-1), ['remember', []], 'a machine that reads no calendar has no meeting');
  assert.equal(polls.at(-1).intervalMs, 60_000);
});

test('the chip turns to the colour of waiting at the lead of the machine, and its panel holds no switch of the channels', async () => {
  const className = (popover) => popover.trigger({ open: false, toggle() {}, panelId: 'panneau' }).props.className;
  await chip(readStatus());
  assert.doesNotMatch(className(popovers.at(-1)), /alert/, 'ten minutes ahead, five minutes of lead');
  await chip(readStatus({ reminderMinutes: 10 }));
  assert.match(className(popovers.at(-1)), /alert/);

  // [SPEC-AG-6] The beep and the notification are chosen in « Rappels » of the Agenda screen, with what stops them.
  await chip(readStatus({ reminderMinutes: 10 }), {
    beep: false,
    notification: true,
    storeError: 'quota dépassé',
    permission: 'denied',
  });
  const panel = expand(popovers.at(-1).children());
  assert.equal(findAll(panel, (node) => node.type === 'button' && node.props['aria-pressed'] !== undefined).length, 0);
  assert.doesNotMatch(text(panel), /non gardé|bloquées|Bip|Notification système/);
  assert.match(text(panel), /Revue hebdomadaire/);
  assert.deepEqual(
    calls.filter(([name]) => name === 'beep' || name === 'notification'),
    [],
    'the panel changes no channel',
  );
});
