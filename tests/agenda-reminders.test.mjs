import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-AG-4] The reminders of the meetings in Slack: what the machine keeps, what a message says, when it goes, how
// often, and what the owner sees when Slack refuses. The clock, Slack and the calendar are the test's own.
process.env.TZ = 'Europe/Paris';
const root = mkdtempSync(join(tmpdir(), 'cerebro-agenda-reminders-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { CalendarFeed } = await import('../server/calendar.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { AgendaReminders, REMINDERS_FILE, RETRY_MS, ReminderSettingsStore, reminderKey, reminderMessage } =
  await import('../server/agenda-reminders.ts');
const {
  DEFAULT_REMINDER_SETTINGS,
  MAX_REMINDER_MINUTES,
  parseReminderView,
  patchReminderSettings,
  slackByDefault,
  slackReminders,
} = await import('../shared/agenda-reminders.ts');
const { parseCalendarStatus } = await import('../shared/machine.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const MINUTE = 60_000;
const at = (hour, minute = 0, second = 0) => new Date(2027, 2, 10, hour, minute, second).getTime();
const meeting = (start, title = 'Revue hebdomadaire', extra = {}) => ({
  title,
  start,
  end: start + 30 * MINUTE,
  ...extra,
});

let counter = 0;
/** A service over its own database and settings folder, with Slack and the calendar written down by the test. */
function fixture({
  configured = true,
  others = 0,
  events = [],
  now = at(10, 0),
  settings,
  machineName = 'Atelier-2',
} = {}) {
  const directory = join(root, `case-${counter++}`);
  mkdirSync(directory, { recursive: true });
  const db = new CerebroDatabase(join(directory, 'db.sqlite'));
  const store = new ReminderSettingsStore(join(directory, 'settings'));
  if (settings !== undefined) store.update(settings);
  const state = { now, configured, others, events: [...events], failure: null, delay: null };
  const sent = [];
  const logged = [];
  const build = () =>
    new AgendaReminders(
      db,
      store,
      { status: () => ({ enabled: true, events: state.events, fetchedAt: state.now, error: null }) },
      {
        send: async (text) => {
          sent.push(text);
          if (state.delay !== null) await state.delay;
          if (state.failure !== null) throw new Error(state.failure);
        },
        slackConfigured: () => state.configured,
        otherMachines: () => state.others,
        machineName,
        now: () => state.now,
        log: (cause, message) => logged.push([message, cause instanceof Error ? cause.message : String(cause)]),
        intervalMs: 5,
      },
    );
  return { db, store, state, sent, logged, directory, reminders: build(), build };
}

test('a patch of the settings is strict and says what is wrong', () => {
  const previous = { reminderMinutes: 5, slack: null };
  assert.deepEqual(patchReminderSettings(previous, { reminderMinutes: 10 }), { reminderMinutes: 10, slack: null });
  assert.deepEqual(patchReminderSettings(previous, { slack: true }), { reminderMinutes: 5, slack: true });
  assert.deepEqual(patchReminderSettings({ reminderMinutes: 5, slack: false }, { slack: null }), previous);
  assert.deepEqual(patchReminderSettings(previous, { reminderMinutes: 1 }), { reminderMinutes: 1, slack: null });
  assert.deepEqual(patchReminderSettings(previous, { reminderMinutes: MAX_REMINDER_MINUTES }), {
    reminderMinutes: 120,
    slack: null,
  });
  const minutes = 'Le rappel est un nombre entier de minutes, de 1 à 120';
  for (const value of [0, 121, 1.5, -5, '5', null, Number.NaN, Number.POSITIVE_INFINITY, true])
    assert.deepEqual(patchReminderSettings(previous, { reminderMinutes: value }), { error: minutes }, String(value));
  for (const value of ['oui', 1, 0, undefined])
    assert.deepEqual(patchReminderSettings(previous, { slack: value }), { error: 'slack attend vrai, faux ou null' });
  const invalid = 'Réglages des rappels invalides : reminderMinutes ou slack attendus';
  for (const body of [{}, { channel: true }, { reminderMinutes: 5, other: 1 }, null, 'x', [], 7, undefined])
    assert.deepEqual(patchReminderSettings(previous, body), { error: invalid }, JSON.stringify(body));
});

test('Slack carries the reminders when it is set up, and by default only on the one machine that has it', () => {
  const choices = [null, true, false];
  const table = [];
  for (const configured of [false, true])
    for (const others of [0, 1, 3])
      for (const slack of choices)
        table.push([configured, others, slack, slackReminders({ reminderMinutes: 5, slack }, configured, others)]);
  assert.deepEqual(
    table.filter(([, , , on]) => on).map(([configured, others, slack]) => [configured, others, slack]),
    [
      [true, 0, null],
      [true, 0, true],
      [true, 1, true],
      [true, 3, true],
    ],
  );
  assert.equal(slackByDefault(true, 0), true);
  assert.equal(slackByDefault(true, 1), false);
  assert.equal(slackByDefault(false, 0), false);
});

test('the settings file keeps the choices, and a file that cannot be read gives the defaults and says why', () => {
  const directory = mkdtempSync(join(root, 'store-'));
  const store = new ReminderSettingsStore(directory);
  assert.deepEqual(store.read(), { settings: DEFAULT_REMINDER_SETTINGS, error: null });
  const updated = store.update({ reminderMinutes: 15, slack: true });
  assert.deepEqual(updated, { settings: { reminderMinutes: 15, slack: true }, error: null });
  assert.equal(statSync(join(directory, REMINDERS_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, REMINDERS_FILE), 'utf8')), {
    reminderMinutes: 15,
    slack: true,
  });
  assert.deepEqual(new ReminderSettingsStore(directory).read().settings, { reminderMinutes: 15, slack: true });
  assert.deepEqual(
    store.update({ slack: null }).settings,
    { reminderMinutes: 15, slack: null },
    'a patch keeps the rest',
  );
  assert.deepEqual(store.update({ reminderMinutes: 0 }), {
    error: 'Le rappel est un nombre entier de minutes, de 1 à 120',
  });
  assert.equal(store.read().settings.reminderMinutes, 15, 'a refused patch writes nothing');

  writeFileSync(join(directory, REMINDERS_FILE), '{"reminderMinutes": 7, "unknown": 1}\n');
  assert.deepEqual(
    store.read(),
    { settings: { reminderMinutes: 7, slack: null }, error: null },
    'a key we do not know is left',
  );
  writeFileSync(join(directory, REMINDERS_FILE), '{}\n');
  assert.deepEqual(store.read(), { settings: DEFAULT_REMINDER_SETTINGS, error: null });
  for (const broken of ['{"reminderMinutes": ', '[]', '{"reminderMinutes": "5"}', '{"slack": "oui"}']) {
    writeFileSync(join(directory, REMINDERS_FILE), broken);
    const read = store.read();
    assert.deepEqual(read.settings, DEFAULT_REMINDER_SETTINGS, broken);
    assert.match(read.error, /^agenda-reminders\.json : /, broken);
    const refused = store.update({ reminderMinutes: 10 });
    assert.match(
      refused.error,
      /^Le fichier agenda-reminders\.json est illisible \(agenda-reminders\.json : .+\) : corrige-le ou supprime-le$/,
    );
    assert.equal(readFileSync(join(directory, REMINDERS_FILE), 'utf8'), broken, 'nothing is written over it');
  }
});

test('a settings folder that cannot be read gives an error instead of the defaults', () => {
  const directory = mkdtempSync(join(root, 'store-'));
  const store = new ReminderSettingsStore(directory);
  mkdirSync(join(directory, REMINDERS_FILE));
  assert.notEqual(store.read().error, null, 'a folder is not a file of settings');
  rmSync(join(directory, REMINDERS_FILE), { recursive: true });
  writeFileSync(join(directory, REMINDERS_FILE), '{}');
  if (process.getuid?.() === 0) return;
  chmodSync(directory, 0o000);
  try {
    assert.match(store.read().error ?? '', /^agenda-reminders\.json : /, 'a folder nobody may enter');
  } finally {
    chmodSync(directory, 0o700);
  }
  assert.equal(store.read().error, null, 'and once it can be entered again, the file reads');
});

test('the message says when, the hours, the title and the place, and cannot mention anyone', () => {
  const start = at(14, 30);
  assert.equal(
    reminderMessage(meeting(start, 'Revue hebdomadaire', { location: 'salle Ada' }), start - 5 * MINUTE),
    'Rendez-vous dans 5 min · 14:30–15:00 · Revue hebdomadaire · salle Ada',
  );
  assert.equal(
    reminderMessage(meeting(start, 'Point rapide'), start - 5 * MINUTE),
    'Rendez-vous dans 5 min · 14:30–15:00 · Point rapide',
    'no place, no trailing separator',
  );
  assert.equal(
    reminderMessage(meeting(start), start - 4 * MINUTE - 30_000).split(' · ')[0],
    'Rendez-vous dans 5 min',
    'rounded up',
  );
  assert.equal(reminderMessage(meeting(start), start - 30_000).split(' · ')[0], 'Rendez-vous dans 1 min');
  assert.equal(reminderMessage(meeting(start), start - 12 * MINUTE).split(' · ')[0], 'Rendez-vous dans 12 min');
  assert.equal(
    reminderMessage(meeting(start, 'Call <@U123> & <!channel>', { location: 'Salle <b>' }), start - MINUTE),
    'Rendez-vous dans 1 min · 14:30–15:00 · Call &lt;@U123&gt; &amp; &lt;!channel&gt; · Salle &lt;b&gt;',
  );
  assert.equal(reminderKey(meeting(start, 'A')), `${start}|A`);
});

// [SPEC-AG-1] A leave or a trip of ten days is not a meeting: no reminder, even if the status holds it among the events.
test('an event of 24 hours or more is not announced, one a millisecond shorter is', async () => {
  const start = at(14, 30);
  const DAY = 24 * 60 * MINUTE;
  const span = { title: 'Congés', start, end: start + DAY };
  const day = { title: 'Journée longue', start, end: start + DAY - 1 };
  const f = fixture({ events: [span, day], now: start - 5 * MINUTE });
  await f.reminders.tick();
  assert.equal(f.sent.length, 1, 'only the one that is not a span');
  assert.match(f.sent[0], /Journée longue/);
  assert.doesNotMatch(f.sent[0], /Congés/);
});

test('a meeting is told once, when its lead has come, and not after it started', async () => {
  const start = at(14, 30);
  const f = fixture({ events: [meeting(start)], now: start - 5 * MINUTE - 1000 });
  await f.reminders.tick();
  assert.deepEqual(f.sent, [], 'one second too early');
  f.state.now = start - 5 * MINUTE;
  await f.reminders.tick();
  assert.deepEqual(f.sent, ['Rendez-vous dans 5 min · 14:30–15:00 · Revue hebdomadaire']);
  const row = f.db.connection.prepare('SELECT event_key, sent_at FROM calendar_reminders').all();
  assert.deepEqual(
    row.map((entry) => [entry.event_key, entry.sent_at]),
    [[`${start}|Revue hebdomadaire`, start - 5 * MINUTE]],
  );
  f.state.now = start - 4 * MINUTE;
  await f.reminders.tick();
  f.state.now = start - 1;
  await f.reminders.tick();
  assert.equal(f.sent.length, 1, 'once');
  assert.deepEqual(f.logged, []);

  const late = fixture({ events: [meeting(start)], now: start });
  await late.reminders.tick();
  late.state.now = start + MINUTE;
  await late.reminders.tick();
  assert.deepEqual(late.sent, [], 'a meeting that began is not announced');
  const far = fixture({ events: [meeting(at(18))], now: start });
  await far.reminders.tick();
  assert.deepEqual(far.sent, [], 'one that is hours away waits');
});

test('a restart does not tell a meeting again, a meeting that moved or was renamed is told again', async () => {
  const start = at(14, 30);
  const f = fixture({ events: [meeting(start)], now: start - 3 * MINUTE });
  await f.reminders.tick();
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0], /^Rendez-vous dans 3 min/, 'a server back inside the window tells what is left');
  const restarted = f.build();
  await restarted.tick();
  assert.equal(f.sent.length, 1, 'the table remembers it');

  f.state.events = [meeting(start + 10 * MINUTE)];
  f.state.now = start + 10 * MINUTE - 4 * MINUTE;
  await restarted.tick();
  assert.equal(f.sent.length, 2, 'moved: another start');
  f.state.events = [meeting(start + 10 * MINUTE, 'Revue hebdomadaire (annulée)')];
  await restarted.tick();
  assert.equal(f.sent.length, 3, 'renamed: another title');
});

test('several meetings of the same moment are all told, one message each', async () => {
  const start = at(14, 30);
  const f = fixture({
    events: [meeting(start, 'Premier'), meeting(start, 'Second'), meeting(at(14, 29), 'Troisième')],
    now: start - 4 * MINUTE,
  });
  await f.reminders.tick();
  assert.deepEqual(
    f.sent.map((text) => text.split(' · ').at(-1)),
    ['Premier', 'Second', 'Troisième'],
  );
});

test('the lead is the one of the settings, the default being five minutes', async () => {
  const start = at(14, 30);
  const f = fixture({ events: [meeting(start)], now: start - 12 * MINUTE });
  await f.reminders.tick();
  assert.deepEqual(f.sent, [], 'five minutes by default');
  assert.equal(f.reminders.settings().reminderMinutes, 5);
  f.reminders.update({ reminderMinutes: 15 });
  await f.reminders.tick();
  assert.deepEqual(f.sent, ['Rendez-vous dans 12 min · 14:30–15:00 · Revue hebdomadaire']);
  const short = fixture({ events: [meeting(start)], now: start - 2 * MINUTE, settings: { reminderMinutes: 1 } });
  await short.reminders.tick();
  assert.deepEqual(short.sent, [], 'one minute: not yet at two');
  short.state.now = start - MINUTE;
  await short.reminders.tick();
  assert.equal(short.sent.length, 1);
});

test('nothing is sent when Slack is not carrying the reminders, and a choice of the owner beats the default', async () => {
  const start = at(14, 30);
  const events = [meeting(start)];
  const now = start - 3 * MINUTE;
  const off = fixture({ events, now, settings: { slack: false } });
  await off.reminders.tick();
  assert.deepEqual(off.sent, [], 'turned off');
  assert.equal(
    off.db.connection.prepare('SELECT COUNT(*) AS n FROM calendar_reminders').get().n,
    0,
    'and nothing is written',
  );
  off.reminders.update({ slack: true });
  await off.reminders.tick();
  assert.equal(off.sent.length, 1, 'turned on inside the window: told');

  const shared = fixture({ events, now, others: 1 });
  await shared.reminders.tick();
  assert.deepEqual(shared.sent, [], 'another machine is declared: off by default');
  shared.reminders.update({ slack: true });
  await shared.reminders.tick();
  assert.equal(shared.sent.length, 1, 'chosen on this one');

  const unset = fixture({ events, now, configured: false, settings: { slack: true } });
  await unset.reminders.tick();
  assert.deepEqual(unset.sent, [], 'Slack is not set up');
  assert.deepEqual(unset.logged, []);
});

test('a message Slack refuses stays in the view, is tried again each minute until the meeting starts, then is told once', async () => {
  const start = at(14, 30);
  const f = fixture({ events: [meeting(start)], now: start - 5 * MINUTE });
  f.state.failure = 'ratelimited';
  await f.reminders.tick();
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.reminders.view().slackError, { message: 'ratelimited', at: start - 5 * MINUTE });
  assert.deepEqual(f.logged, [['Agenda : rappel de réunion non envoyé.', 'ratelimited']]);
  assert.equal(f.db.connection.prepare('SELECT COUNT(*) AS n FROM calendar_reminders').get().n, 0, 'not told');

  assert.equal(RETRY_MS, MINUTE);
  f.state.now = start - 5 * MINUTE + MINUTE - 1;
  await f.reminders.tick();
  assert.equal(f.sent.length, 1, 'not before a minute');
  f.state.now = start - 5 * MINUTE + MINUTE;
  await f.reminders.tick();
  assert.equal(f.sent.length, 2, 'a minute later');
  assert.equal(f.logged.length, 2);

  f.state.failure = null;
  f.state.now = start - 3 * MINUTE;
  await f.reminders.tick();
  assert.equal(f.sent.length, 3);
  assert.match(f.sent[2], /^Rendez-vous dans 3 min/, 'the minutes left, not those of the lead');
  assert.equal(f.reminders.view().slackError, null, 'a message that goes through clears the refusal');
  assert.equal(f.db.connection.prepare('SELECT COUNT(*) AS n FROM calendar_reminders').get().n, 1);
  f.state.now = start - 2 * MINUTE;
  await f.reminders.tick();
  assert.equal(f.sent.length, 3);

  const missed = fixture({ events: [meeting(start)], now: start - 1 * MINUTE });
  missed.state.failure = 'down';
  await missed.reminders.tick();
  missed.state.now = start + MINUTE;
  missed.state.failure = null;
  await missed.reminders.tick();
  assert.equal(missed.sent.length, 1, 'once it began, no more tries');
});

test('a meeting that Slack refuses does not hold back the next one, and one pass at a time is made', async () => {
  const start = at(14, 30);
  const f = fixture({ events: [meeting(start, 'Premier'), meeting(start, 'Second')], now: start - 2 * MINUTE });
  f.state.failure = 'down';
  await f.reminders.tick();
  assert.equal(f.sent.length, 2, 'both were tried in the same pass');

  const slow = fixture({ events: [meeting(start)], now: start - 2 * MINUTE });
  let release;
  slow.state.delay = new Promise((resolve) => {
    release = resolve;
  });
  const first = slow.reminders.tick();
  await slow.reminders.tick();
  release();
  await first;
  assert.equal(slow.sent.length, 1, 'a pass that starts while another runs does nothing');
});

test('the service tells by itself every few milliseconds once started, and stops when asked', async () => {
  const start = at(14, 30);
  const f = fixture({ events: [meeting(start)], now: start - 2 * MINUTE });
  let told;
  const arrived = new Promise((resolve) => {
    told = resolve;
  });
  const reminders = new AgendaReminders(
    f.db,
    f.store,
    { status: () => ({ enabled: true, events: f.state.events, fetchedAt: null, error: null }) },
    {
      send: async (text) => {
        f.sent.push(text);
        told();
      },
      slackConfigured: () => true,
      otherMachines: () => 0,
      now: () => f.state.now,
      intervalMs: 5,
    },
  );
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const before = timers();
  reminders.start();
  assert.equal(timers(), before, 'the timer of the service does not hold the process up');
  reminders.start();
  // The timer of the service does not hold the process up: this one does, for as long as a message may take.
  const guard = setTimeout(() => told(), 3000);
  await arrived;
  clearTimeout(guard);
  reminders.stop();
  reminders.stop();
  assert.equal(f.sent.length, 1);
  f.state.events = [meeting(start, 'Autre')];
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(f.sent.length, 1, 'stopped: nothing more');
  reminders.start();
  await until(() => f.sent.length === 2);
  reminders.stop();
  assert.match(f.sent[1], /Autre/, 'started again after a stop');

  const broken = [];
  const failing = new AgendaReminders(
    f.db,
    f.store,
    {
      status: () => {
        throw new Error('flux illisible');
      },
    },
    {
      send: async () => {},
      slackConfigured: () => true,
      otherMachines: () => 0,
      log: (cause, message) => broken.push([message, cause.message]),
      intervalMs: 5,
    },
  );
  failing.start();
  await new Promise((resolve) => setTimeout(resolve, 60));
  failing.stop();
  assert.ok(broken.length > 0);
  assert.deepEqual(broken[0], ['Agenda : rappels de réunion interrompus.', 'flux illisible']);
});

test('a notice of the agenda goes at once, whatever the reminders are set to, and says which machine when there are several', async () => {
  const f = fixture({ settings: { slack: false } });
  f.reminders.notice('« Revue du matin » a échoué : quota');
  await Promise.resolve();
  assert.deepEqual(f.sent, ['« Revue du matin » a échoué : quota']);
  const shared = fixture({ others: 2 });
  shared.reminders.notice('« Revue du matin » n’a pas été lancée : Planificateur suspendu');
  assert.deepEqual(shared.sent, ['[Atelier-2] « Revue du matin » n’a pas été lancée : Planificateur suspendu']);
  const unnamed = fixture({ others: 2, machineName: '' });
  unnamed.reminders.notice('sans nom');
  assert.deepEqual(unnamed.sent, ['sans nom'], 'a machine that has no name is not announced by an empty one');
  const unset = fixture({ configured: false });
  unset.reminders.notice('rien');
  assert.deepEqual(unset.sent, [], 'without Slack the run says it in the agenda');
  assert.deepEqual(unset.logged, []);
});

test('a notice Slack refuses is logged and shown beside the setting, until a message goes through', async () => {
  const f = fixture();
  f.state.failure = 'channel_not_found';
  f.reminders.notice('a');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.reminders.view().slackError, { message: 'channel_not_found', at: f.state.now });
  assert.deepEqual(f.logged, [['Agenda : message Slack non envoyé.', 'channel_not_found']]);
  f.state.failure = null;
  f.reminders.notice('b');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.reminders.view().slackError, null);
});

test('the view tells the settings, the state of Slack and why a file was not read', () => {
  const f = fixture({ configured: true, others: 1 });
  assert.deepEqual(f.reminders.view(), {
    reminderMinutes: 5,
    slack: null,
    slackConfigured: true,
    otherMachines: 1,
    slackOn: false,
    slackError: null,
    fileError: null,
  });
  assert.deepEqual(parseReminderView(JSON.parse(JSON.stringify(f.reminders.view()))), f.reminders.view());
  assert.deepEqual(f.reminders.update({ slack: true, reminderMinutes: 20 }).view, {
    reminderMinutes: 20,
    slack: true,
    slackConfigured: true,
    otherMachines: 1,
    slackOn: true,
    slackError: null,
    fileError: null,
  });
  assert.deepEqual(f.reminders.update({ reminderMinutes: 0 }), {
    error: 'Le rappel est un nombre entier de minutes, de 1 à 120',
  });
  writeFileSync(join(f.directory, 'settings', REMINDERS_FILE), 'pas du JSON');
  assert.match(f.reminders.view().fileError, /^agenda-reminders\.json : /);
  assert.match(f.reminders.update({ slack: false }).error, /est illisible/);
  const view = JSON.parse(JSON.stringify(f.reminders.view()));
  assert.notEqual(parseReminderView(view), null);
  for (const broken of [
    null,
    { ...view, reminderMinutes: '5' },
    { ...view, reminderMinutes: 5.5 },
    { ...view, slack: 'oui' },
    { ...view, slackConfigured: 1 },
    { ...view, slackOn: undefined },
    { ...view, otherMachines: 1.5 },
    { ...view, slackError: { message: 4, at: 1 } },
    { ...view, slackError: { message: 'x', at: '1' } },
    { ...view, slackError: 'x' },
    { ...view, slackError: undefined },
    { ...view, fileError: 4 },
  ])
    assert.equal(parseReminderView(broken), null, JSON.stringify(broken));
});

// The routes, over a server whose Slack and calendar are the test's.

const clock = { at: at(10, 10) };

async function serveApp(t, reminders = {}, scheduler = undefined, calendar = new CalendarFeed(undefined)) {
  rmSync(join(dataDir, REMINDERS_FILE), { force: true });
  clock.at = at(10, 10);
  const app = await buildServer({
    calendar,
    now: () => clock.at,
    reminders: { intervalMs: 3_600_000, ...reminders },
    ...(scheduler === undefined ? {} : { scheduler }),
  });
  t.after(() => app.close());
  return app;
}

async function serve(...parameters) {
  const app = await serveApp(...parameters);
  return (method, url, payload) => app.inject({ method, url, payload });
}

const until = async (condition) => {
  const deadline = Date.now() + 5000;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
};

test('GET /api/agenda/reminders tells the settings and the state of Slack, PATCH changes them and says what is wrong', async (t) => {
  const call = await serve(t);
  const first = await call('GET', '/api/agenda/reminders');
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json(), {
    reminderMinutes: 5,
    slack: null,
    slackConfigured: false,
    otherMachines: 0,
    slackOn: false,
    slackError: null,
    fileError: null,
  });
  const patched = await call('PATCH', '/api/agenda/reminders', { reminderMinutes: 10 });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().reminderMinutes, 10);
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, REMINDERS_FILE), 'utf8')), {
    reminderMinutes: 10,
    slack: null,
  });
  assert.equal((await call('GET', '/api/agenda/reminders')).json().reminderMinutes, 10);

  const refused = await call('PATCH', '/api/agenda/reminders', { reminderMinutes: 500 });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error, 'Le rappel est un nombre entier de minutes, de 1 à 120');
  const unknown = await call('PATCH', '/api/agenda/reminders', { beep: true });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.json().error, 'Réglages des rappels invalides : reminderMinutes ou slack attendus');
  assert.equal((await call('GET', '/api/agenda/reminders')).json().reminderMinutes, 10, 'a refusal writes nothing');

  writeFileSync(join(dataDir, REMINDERS_FILE), 'pas du JSON');
  assert.match((await call('GET', '/api/agenda/reminders')).json().fileError, /^agenda-reminders\.json : /);
  const locked = await call('PATCH', '/api/agenda/reminders', { slack: true });
  assert.equal(locked.statusCode, 400);
  assert.match(locked.json().error, /^Le fichier agenda-reminders\.json est illisible/);
});

test('with Slack set up and no other machine, the reminders go by default; the choice of the owner is kept', async (t) => {
  const call = await serve(t, { slackConfigured: () => true, otherMachines: () => 0, send: async () => {} });
  assert.equal((await call('GET', '/api/agenda/reminders')).json().slackOn, true);
  const off = await call('PATCH', '/api/agenda/reminders', { slack: false });
  assert.deepEqual([off.json().slack, off.json().slackOn, off.json().slackConfigured], [false, false, true]);
  const back = await call('PATCH', '/api/agenda/reminders', { slack: null });
  assert.deepEqual([back.json().slack, back.json().slackOn], [null, true]);

  const shared = await serve(t, { slackConfigured: () => true, otherMachines: () => 1, send: async () => {} });
  assert.equal((await shared('GET', '/api/agenda/reminders')).json().slackOn, false);
});

test('GET /api/calendar carries the lead of the reminders, and an older machine without it still parses', async (t) => {
  const call = await serve(t);
  const status = (await call('GET', '/api/calendar')).json();
  assert.equal(status.reminderMinutes, 5);
  assert.notEqual(parseCalendarStatus(status), null);
  await call('PATCH', '/api/agenda/reminders', { reminderMinutes: 15 });
  assert.equal((await call('GET', '/api/calendar')).json().reminderMinutes, 15);
  const { reminderMinutes, ...legacy } = status;
  assert.equal(reminderMinutes, 5, 'what the first reading said');
  const parsed = parseCalendarStatus(legacy);
  assert.notEqual(parsed, null);
  assert.equal(parsed.reminderMinutes, undefined);
  assert.equal(parseCalendarStatus({ ...status, reminderMinutes: '5' }), null);
});

test('the notice of a run that failed reaches Slack through the server', async (t) => {
  const sent = [];
  const call = await serve(
    t,
    { slackConfigured: () => true, otherMachines: () => 0, send: async (text) => void sent.push(text) },
    {
      now: () => clock.at,
      intervalMs: 20,
      pickAccount: async () => ({ account: null, load: 0 }),
      createSession: async () => {
        throw new Error('plus de place dans le terminal');
      },
    },
  );
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = db.createProject('Atelier', root);
  const created = await call('POST', '/api/scheduled-items', {
    kind: 'template',
    title: 'Revue du matin',
    instructions: 'Lire les messages',
    recurrence: { kind: 'once', at: at(10, 11) },
    execution: { type: 'new-session' },
    projectId: project.id,
  });
  assert.equal(created.statusCode, 201, created.body);
  clock.at = at(10, 11, 5);
  const deadline = Date.now() + 5000;
  while (sent.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(sent, ['« Revue du matin » a échoué : plus de place dans le terminal']);
});

test('the server tells the meetings of its calendar by itself, and stops when it closes', async (t) => {
  const events = [meeting(at(10, 13), 'Revue hebdomadaire', { location: 'salle Ada' })];
  const calendar = { start() {}, stop() {}, status: () => ({ enabled: true, events, fetchedAt: null, error: null }) };
  const sent = [];
  const logged = [];
  const app = await serveApp(
    t,
    {
      intervalMs: 20,
      slackConfigured: () => true,
      otherMachines: () => 0,
      send: async (text) => void sent.push(text),
      log: (cause, message) => logged.push(message),
    },
    undefined,
    calendar,
  );
  await until(() => sent.length > 0);
  assert.deepEqual(sent, ['Rendez-vous dans 3 min · 10:13–10:43 · Revue hebdomadaire · salle Ada']);
  await app.close();
  events.push(meeting(at(10, 12), 'Autre'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(sent.length, 1, 'a closed server tells nothing more');
  assert.deepEqual(logged, [], 'and does not go on trying over a closed database');
});

test('a machine without Slack has no direct message to send to', async () => {
  const db = new CerebroDatabase(':memory:');
  const manager = new SessionManager(db, createServices(db));
  const notifier = new SlackNotifier(manager, db, {
    ready: Promise.resolve(),
    owns: () => true,
    setSlackPoster: () => {},
  });
  assert.equal(notifier.status().enabled, false);
  await assert.rejects(notifier.agendaMessage('rien'), { message: "Slack n'est pas configuré" });
  notifier.stop();
});

test('the machines declared in remotes.json decide the default of the direct message', async (t) => {
  const call = await serve(t, { slackConfigured: () => true });
  const first = (await call('GET', '/api/agenda/reminders')).json();
  assert.deepEqual([first.otherMachines, first.slackOn], [0, true]);
  writeFileSync(join(dataDir, 'remotes.json'), JSON.stringify([{ id: 'bureau', url: 'http://bureau.example:4317' }]));
  t.after(() => rmSync(join(dataDir, 'remotes.json'), { force: true }));
  const second = (await call('GET', '/api/agenda/reminders')).json();
  assert.equal(second.otherMachines, 1);
  assert.equal(second.slackOn, false, 'two machines that read the same agenda would each send the reminder');
});

test('startServer builds the server with its timers: the analyzer, the scheduler and the reminders', () => {
  const source = readFileSync(new URL('../server/index.ts', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export async function startServer'));
  assert.match(body, /scheduler: \{\}/);
  assert.match(body, /reminders: \{\}/);
});
