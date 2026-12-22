import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { CalendarFeed, expandCalendar } from '../server/calendar.ts';
import { calendarWindow } from '../shared/calendar-window.ts';
import { parseCalendarStatus } from '../shared/machine.ts';
import {
  acknowledgeEvent,
  agendaView,
  alertKey,
  chipSummary,
  countdown,
  dueAlerts,
  eventHours,
  parseAgendaSeen,
  trackNewEvents,
} from '../web/src/calendar.ts';

// The window of a read is made of local days ([SPEC-AG-1]): the zone is pinned so that its edges are known. The test
// of the zones of the process runs its own processes with their own `TZ`.
process.env.TZ = 'Europe/Paris';

// [SPEC: Calendrier Outlook] Synthetic feed in Outlook's shape: Windows zone names with their VTIMEZONE.
const ROMANCE = [
  'BEGIN:VTIMEZONE',
  'TZID:Romance Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T030000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
];
const EASTERN = [
  'BEGIN:VTIMEZONE',
  'TZID:Eastern Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:-0400',
  'TZOFFSETTO:-0500',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=1SU;BYMONTH=11',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0400',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=2SU;BYMONTH=3',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
];

function vevent(lines) {
  return ['BEGIN:VEVENT', ...lines, 'DTSTAMP:20261101T000000Z', 'END:VEVENT'];
}

const ICS = [
  'BEGIN:VCALENDAR',
  'METHOD:PUBLISH',
  'PRODID:Microsoft Exchange Server 2010',
  'VERSION:2.0',
  ...ROMANCE,
  ...EASTERN,
  // Weekly on Tuesdays at 10:00 Paris, one occurrence removed, one moved.
  ...vevent([
    'UID:weekly',
    'SUMMARY:Point hebdo',
    'DTSTART;TZID=Romance Standard Time:20261103T100000',
    'DTEND;TZID=Romance Standard Time:20261103T103000',
    'RRULE:FREQ=WEEKLY;UNTIL=20261222T090000Z;INTERVAL=1;BYDAY=TU;WKST=MO',
    'EXDATE;TZID=Romance Standard Time:20261110T100000',
  ]),
  ...vevent([
    'UID:weekly',
    'RECURRENCE-ID;TZID=Romance Standard Time:20261117T100000',
    'SUMMARY:Point hebdo (déplacé)',
    'DTSTART;TZID=Romance Standard Time:20261119T140000',
    'DTEND;TZID=Romance Standard Time:20261119T150000',
  ]),
  // A later occurrence moved back into the window.
  ...vevent([
    'UID:weekly',
    'RECURRENCE-ID;TZID=Romance Standard Time:20261215T100000',
    'SUMMARY:Point hebdo (avancé)',
    'DTSTART;TZID=Romance Standard Time:20261120T090000',
    'DTEND;TZID=Romance Standard Time:20261120T093000',
  ]),
  // Exception whose series is not in the feed.
  ...vevent([
    'UID:orphan',
    'RECURRENCE-ID;TZID=Romance Standard Time:20261118T110000',
    'SUMMARY:Occurrence isolée',
    'DTSTART;TZID=Romance Standard Time:20261118T113000',
    'DTEND;TZID=Romance Standard Time:20261118T120000',
  ]),
  ...vevent([
    'UID:ny',
    'SUMMARY:Réunion New York',
    'DTSTART;TZID=Eastern Standard Time:20261118T090000',
    'DTEND;TZID=Eastern Standard Time:20261118T100000',
  ]),
  ...vevent(['UID:allday', 'SUMMARY:Congé', 'DTSTART;VALUE=DATE:20261118', 'DTEND;VALUE=DATE:20261119']),
  ...vevent([
    'UID:cancelled',
    'SUMMARY:Annulé',
    'STATUS:CANCELLED',
    'DTSTART;TZID=Romance Standard Time:20261118T160000',
    'DTEND;TZID=Romance Standard Time:20261118T170000',
  ]),
  ...vevent(['UID:untitled', 'DTSTART:20261119T080000Z', 'DTEND:20261119T081500Z']),
  'END:VCALENDAR',
  '',
].join('\r\n');

const FROM = Date.UTC(2026, 10, 16);
const TO = Date.UTC(2026, 10, 21);
const at = (iso) => Date.parse(iso);

// The 17 November occurrence is replaced by its moved exception: it appears only on the 19th.
test('séries, exceptions déplacées ou orphelines, fuseaux Windows ; journées entières et annulations écartées', () => {
  assert.deepEqual(
    expandCalendar(ICS, FROM, TO),
    [
      { title: 'Réunion New York', start: at('2026-11-18T14:00:00Z'), end: at('2026-11-18T15:00:00Z') },
      { title: 'Occurrence isolée', start: at('2026-11-18T10:30:00Z'), end: at('2026-11-18T11:00:00Z') },
      { title: '(sans titre)', start: at('2026-11-19T08:00:00Z'), end: at('2026-11-19T08:15:00Z') },
      { title: 'Point hebdo (déplacé)', start: at('2026-11-19T13:00:00Z'), end: at('2026-11-19T14:00:00Z') },
      { title: 'Point hebdo (avancé)', start: at('2026-11-20T08:00:00Z'), end: at('2026-11-20T08:30:00Z') },
    ].sort((a, b) => a.start - b.start),
  );
});

test('EXDATE retire l’occurrence, et l’occurrence remplacée par une exception n’est pas dupliquée', () => {
  const events = expandCalendar(ICS, Date.UTC(2026, 10, 9), Date.UTC(2026, 10, 18));
  assert.deepEqual(
    events.filter((event) => event.title.startsWith('Point hebdo')).map((event) => new Date(event.start).toISOString()),
    [],
  );
  const december = expandCalendar(ICS, Date.UTC(2026, 11, 14), Date.UTC(2026, 11, 23));
  assert.deepEqual(
    december.map((event) => new Date(event.start).toISOString()),
    ['2026-12-22T09:00:00.000Z'],
  );
});

test('les heures ne dépendent pas du fuseau du processus', () => {
  const script = [
    "import('./server/calendar.ts').then(({ expandCalendar }) => {",
    '  process.stdout.write(JSON.stringify(expandCalendar(process.argv[1], Number(process.argv[2]), Number(process.argv[3]))));',
    '});',
  ].join('\n');
  for (const tz of ['UTC', 'Pacific/Auckland', 'America/Los_Angeles']) {
    const output = execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '-e', script, ICS, String(FROM), String(TO)],
      {
        env: { ...process.env, TZ: tz },
        encoding: 'utf8',
      },
    );
    assert.deepEqual(JSON.parse(output), expandCalendar(ICS, FROM, TO), tz);
  }
});

const URL_SECRET = 'https://calendar.example/owa/secret-token/calendar.ics';

function feed(responses, now = at('2026-11-18T09:00:00Z')) {
  const errors = [];
  const queue = [...responses];
  const calendar = new CalendarFeed(URL_SECRET, {
    now: () => now,
    onError: (message) => errors.push(message),
    fetch: async (url) => {
      assert.equal(url, URL_SECRET);
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return new Response(next.body, { status: next.status });
    },
  });
  return { calendar, errors };
}

test('lecture : événements non terminés, puis erreurs sans le lien et dernière lecture conservée', async () => {
  const fetchError = new TypeError('fetch failed', {
    cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }),
  });
  const { calendar, errors } = feed([
    { status: 200, body: ICS },
    { status: 404, body: 'not found' },
    fetchError,
    { status: 200, body: 'BEGIN:VCALENDAR\r\nnot ical' },
  ]);
  await calendar.refresh();
  const ok = calendar.status();
  assert.equal(ok.enabled, true);
  assert.equal(ok.error, null);
  assert.equal(ok.fetchedAt, at('2026-11-18T09:00:00Z'));
  assert.equal(ok.windowEnd, at('2026-11-30T23:00:00Z'), 'the window of the read ends with the month');
  assert.deepEqual(
    ok.events.map((event) => event.title),
    [
      'Occurrence isolée',
      'Réunion New York',
      '(sans titre)',
      'Point hebdo (déplacé)',
      'Point hebdo (avancé)',
      'Point hebdo',
    ],
    'the Tuesday of the next week is read too, not only the next 48 hours',
  );

  await calendar.refresh();
  assert.equal(calendar.status().error, 'Lecture du calendrier impossible (HTTP 404)');
  await calendar.refresh();
  assert.equal(calendar.status().error, 'Lecture du calendrier impossible (ENOTFOUND)');
  await calendar.refresh();
  assert.match(calendar.status().error, /^Calendrier illisible : /);
  assert.deepEqual(calendar.status().events, ok.events);
  assert.equal(calendar.status().fetchedAt, ok.fetchedAt);
  assert.equal(calendar.status().windowEnd, ok.windowEnd, 'a failed read keeps the window of the last good one');
  for (const message of errors) assert.equal(message.includes('secret-token'), false, message);
  assert.equal(JSON.stringify(calendar.status()).includes('secret-token'), false);
});

test('sans lien : désactivé, aucune lecture', async () => {
  const calendar = new CalendarFeed(undefined, {
    fetch: async () => {
      throw new Error('ne doit pas être appelé');
    },
  });
  await calendar.refresh();
  assert.deepEqual(calendar.status(), {
    enabled: false,
    events: [],
    spans: [],
    fetchedAt: null,
    windowEnd: null,
    error: null,
  });
});

test('widget : en cours, prochains simultanés et alerte 5 minutes avant le début', () => {
  const events = [
    { title: 'En cours', start: 0, end: 3_600_000 },
    { title: 'A', start: 1_800_000, end: 2_400_000 },
    { title: 'B', start: 1_800_000, end: 3_000_000 },
    { title: 'Plus tard', start: 7_200_000, end: 7_800_000 },
  ];
  const early = agendaView(events, 60_000);
  assert.deepEqual(
    early.current.map((event) => event.title),
    ['En cours'],
  );
  assert.deepEqual(
    early.next.map((event) => event.title),
    ['A', 'B'],
  );
  assert.equal(early.alert, false);
  assert.equal(agendaView(events, 1_800_000 - 5 * 60_000).alert, true);
  assert.equal(agendaView(events, 1_800_000 - 5 * 60_000 - 1).alert, false);
  const started = agendaView(events, 1_800_000);
  assert.deepEqual(
    started.current.map((event) => event.title),
    ['En cours', 'A', 'B'],
  );
  assert.deepEqual(
    started.next.map((event) => event.title),
    ['Plus tard'],
  );
  assert.equal(started.alert, false);
  assert.deepEqual(agendaView([], 0), { current: [], next: [], alert: false, later: [] });
  assert.equal(countdown(1_800_000, 1_800_000 - 4 * 60_000 - 1), 'dans 5 min');
  assert.equal(countdown(1_800_000, 1_800_000 - 4 * 60_000), 'dans 4 min');
  assert.equal(countdown(1_800_000, 1_800_000 - 59_000), 'maintenant');
});

test('signaux : une fois par rendez-vous, dans les 5 minutes qui précèdent le début', () => {
  const a = { title: 'A', start: 1_800_000, end: 2_400_000 };
  const b = { title: 'B', start: 1_800_000, end: 3_000_000 };
  const later = { title: 'Plus tard', start: 7_200_000, end: 7_800_000 };
  const events = [a, b, later];
  assert.deepEqual(dueAlerts(events, 1_800_000 - 5 * 60_000 - 1, new Set()), []);
  assert.deepEqual(dueAlerts(events, 1_800_000 - 5 * 60_000, new Set()), [a, b]);
  assert.deepEqual(dueAlerts(events, 1_800_000 - 1, new Set([alertKey(a)])), [b]);
  assert.deepEqual(dueAlerts(events, 1_800_000, new Set()), []);
  assert.notEqual(alertKey(a), alertKey(b));
});

test('nouveaux rendez-vous : référence initiale, entrée dans la fenêtre silencieuse, ajout réel signalé', () => {
  const H = 3_600_000;
  const a = { title: 'A', start: 2 * H, end: 3 * H };
  const b = { title: 'B', start: 10 * H, end: 11 * H };
  const baseline = trackNewEvents(null, [a, b], 0);
  assert.deepEqual(baseline, { horizon: 48 * H, seen: [alertKey(a), alertKey(b)], fresh: [] });

  const entering = { title: 'Hebdo', start: 48 * H + 60_000, end: 49 * H };
  const added = { title: 'Ajouté', start: 20 * H, end: 21 * H };
  const second = trackNewEvents(baseline, [a, b, added, entering], 5 * 60_000);
  assert.deepEqual(second.fresh, [alertKey(added)]);
  assert.deepEqual(second.seen, [alertKey(a), alertKey(b), alertKey(entering)]);
  assert.equal(second.horizon, 48 * H + 5 * 60_000);

  const moved = { ...b, start: 12 * H, end: 13 * H };
  const third = trackNewEvents(second, [b, added, entering, moved], 3 * H + 1);
  assert.deepEqual(third.seen, [alertKey(b), alertKey(entering)], 'A terminé, retiré');
  assert.deepEqual(third.fresh, [alertKey(added), alertKey(moved)], 'déplacé : nouvelle clé');

  const acked = acknowledgeEvent(third, alertKey(added));
  assert.deepEqual(acked.fresh, [alertKey(moved)]);
  assert.ok(acked.seen.includes(alertKey(added)));
  assert.deepEqual(trackNewEvents(acked, [b, added, entering, moved], 3 * H + 2).fresh, [alertKey(moved)]);

  const gap = trackNewEvents(acked, [b, entering, moved], 3 * H + 3);
  assert.ok(gap.seen.includes(alertKey(added)), 'absent d’une lecture, gardé jusqu’à son début');
  assert.deepEqual(trackNewEvents(gap, [b, added, entering, moved], 3 * H + 4).fresh, [alertKey(moved)]);
  assert.ok(
    !trackNewEvents(gap, [b, entering, moved], added.start).seen.includes(alertKey(added)),
    'commencé : oublié',
  );
});

test('nouveaux rendez-vous : état mémorisé lu prudemment, affichés hors du prochain', () => {
  assert.equal(parseAgendaSeen(null), null);
  assert.equal(parseAgendaSeen({ horizon: 1, seen: [1], fresh: [] }), null);
  assert.deepEqual(parseAgendaSeen({ horizon: 1, seen: ['a'], fresh: [] }), { horizon: 1, seen: ['a'], fresh: [] });

  const next = { title: 'Prochain', start: 1_800_000, end: 2_400_000 };
  const fresh = { title: 'Nouveau', start: 7_200_000, end: 7_800_000 };
  const other = { title: 'Autre', start: 9_000_000, end: 9_600_000 };
  const view = agendaView([next, fresh, other], 0, new Set([alertKey(fresh), alertKey(next)]));
  assert.deepEqual(view.next, [next]);
  assert.deepEqual(view.later, [fresh], 'le prochain n’est pas dupliqué, les connus restent masqués');
});

test('puce de la barre du haut : prochain rendez-vous, décompte dans l’heure, sinon le rendez-vous en cours', () => {
  const events = [
    { title: 'En cours', start: 0, end: 3_600_000 },
    { title: 'Bientôt', start: 1_800_000, end: 2_400_000 },
    { title: 'Plus tard', start: 7_200_000, end: 7_800_000 },
  ];
  assert.deepEqual(chipSummary(agendaView(events, 60_000), 60_000), { title: 'Bientôt', when: 'dans 29 min' });
  assert.equal(chipSummary(agendaView(events, 1_800_000 - 30_000), 1_800_000 - 30_000)?.when, 'maintenant');
  const far = chipSummary(agendaView([events[2]], 0), 0);
  assert.equal(far?.title, 'Plus tard');
  assert.match(far?.when ?? '', /\d{2}:\d{2}–\d{2}:\d{2}$/);
  const inProgress = chipSummary(agendaView([events[0]], 60_000), 60_000);
  assert.equal(inProgress?.title, 'En cours');
  assert.match(inProgress?.when ?? '', /^jusqu'à \d{2}:\d{2}$/);
  assert.equal(chipSummary(agendaView([], 0), 0), null);
});

test('[SPEC-AG-1] the process zone used by these tests is Paris, which has a clock change in the window below', () => {
  assert.equal(new Date(2026, 11, 23, 12).getTimezoneOffset(), -60);
  assert.equal(new Date(2027, 5, 23, 12).getTimezoneOffset(), -120);
});

test('[SPEC-AG-1] a read keeps the week and the next one, and the month: an event a week ahead is served, one past the window is not', async () => {
  const now = new Date(2026, 11, 23, 10, 0).getTime();
  const feedOf = (...events) =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      ...events.flatMap(([uid, summary, start, end]) =>
        vevent([`UID:${uid}`, `SUMMARY:${summary}`, `DTSTART:${start}`, `DTEND:${end}`]),
      ),
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  const ics = feedOf(
    ['early', 'Passé du mois', '20261202T120000Z', '20261202T130000Z'],
    ['today', 'Aujourd’hui', '20261223T150000Z', '20261223T160000Z'],
    ['week', 'Dans une semaine', '20261230T120000Z', '20261230T130000Z'],
    ['last', 'Dernier jour', '20270103T120000Z', '20270103T130000Z'],
    ['after', 'Au-delà', '20270104T120000Z', '20270104T130000Z'],
  );
  const { calendar } = feed([{ status: 200, body: ics }], now);
  await calendar.refresh();
  const status = calendar.status();
  assert.deepEqual(
    status.events.map((event) => event.title),
    ['Aujourd’hui', 'Dans une semaine', 'Dernier jour'],
    'what ended before now is not served, nor what starts after the end of the next week',
  );
  assert.equal(status.windowEnd, new Date(2027, 0, 4).getTime(), 'the next week ends on Sunday 3 January at midnight');
  assert.equal(status.windowEnd, calendarWindow(now).to);

  assert.equal(feed([]).calendar.status().windowEnd, null, 'nothing read yet');
});

test('[SPEC-AG-7] a period of the feed holds the meetings that overlap it, the ended ones too, and says what the read covered', async () => {
  const now = new Date(2026, 11, 23, 10, 0).getTime();
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...[
      ['eve', 'Veille tardive', '20261222T223000Z', '20261223T003000Z'],
      ['before', 'Fini à minuit', '20261222T213000Z', '20261222T230000Z'],
      ['ended', 'Terminé', '20261223T070000Z', '20261223T080000Z'],
      ['going', 'En cours', '20261223T083000Z', '20261223T103000Z'],
      ['later', 'À venir', '20261223T150000Z', '20261223T160000Z'],
      ['next', 'Demain à minuit', '20261223T230000Z', '20261224T000000Z'],
    ].flatMap(([uid, summary, start, end]) =>
      vevent([`UID:${uid}`, `SUMMARY:${summary}`, `DTSTART:${start}`, `DTEND:${end}`]),
    ),
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const { calendar, errors } = feed(
    [
      { status: 200, body: ics },
      { status: 500, body: 'down' },
    ],
    now,
  );
  const from = new Date(2026, 11, 23).getTime();
  const to = new Date(2026, 11, 24).getTime();

  assert.deepEqual(calendar.between(from, to), {
    enabled: true,
    events: [],
    spans: [],
    fetchedAt: null,
    windowFrom: null,
    windowTo: null,
    error: null,
  });

  await calendar.refresh();
  const day = calendar.between(from, to);
  assert.deepEqual(
    day.events.map((event) => event.title),
    ['Veille tardive', 'Terminé', 'En cours', 'À venir'],
    'one that ends at the start of the period and one that starts at its end are out; one that crosses the start is in',
  );
  assert.deepEqual(
    calendar.status().events.map((event) => event.title),
    ['En cours', 'À venir', 'Demain à minuit'],
    'the status keeps serving only what has not ended',
  );
  assert.deepEqual(
    [day.enabled, day.fetchedAt, day.windowFrom, day.windowTo, day.error],
    [true, now, calendarWindow(now).from, calendarWindow(now).to, null],
  );
  assert.equal(day.windowFrom, new Date(2026, 11, 1).getTime(), 'the window starts with the month');
  assert.equal(day.windowTo, new Date(2027, 0, 4).getTime());

  await calendar.refresh();
  const failed = calendar.between(from, to);
  assert.deepEqual([failed.events, failed.windowFrom, failed.windowTo], [day.events, day.windowFrom, day.windowTo]);
  assert.match(failed.error, /HTTP 500/, 'a failed read keeps what the last good one gave, and says so');
  assert.equal(errors.length, 1);
  assert.equal(failed.error.includes(URL_SECRET), false);

  const off = new CalendarFeed(undefined);
  assert.deepEqual(off.between(from, to), {
    enabled: false,
    events: [],
    spans: [],
    fetchedAt: null,
    windowFrom: null,
    windowTo: null,
    error: null,
  });
});

test('[SPEC-AG-1] the place of an event is its LOCATION, trimmed, and absent when there is none', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...vevent([
      'UID:room',
      'SUMMARY:Salle',
      'DTSTART:20261118T080000Z',
      'DTEND:20261118T090000Z',
      'LOCATION:  salle Ada ',
    ]),
    ...vevent(['UID:none', 'SUMMARY:Sans lieu', 'DTSTART:20261118T100000Z', 'DTEND:20261118T110000Z']),
    ...vevent(['UID:blank', 'SUMMARY:Lieu vide', 'DTSTART:20261118T120000Z', 'DTEND:20261118T130000Z', 'LOCATION:   ']),
    ...vevent([
      'UID:series',
      'SUMMARY:Série',
      'DTSTART:20261119T080000Z',
      'DTEND:20261119T083000Z',
      'RRULE:FREQ=DAILY;COUNT=2',
      'LOCATION:Teams',
    ]),
    ...vevent([
      'UID:series',
      'RECURRENCE-ID:20261120T080000Z',
      'SUMMARY:Série (déplacée)',
      'DTSTART:20261120T140000Z',
      'DTEND:20261120T143000Z',
      'LOCATION:salle Turing',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const events = expandCalendar(ics, Date.UTC(2026, 10, 18), Date.UTC(2026, 10, 22));
  assert.deepEqual(
    events.map((event) => [event.title, event.location]),
    [
      ['Salle', 'salle Ada'],
      ['Sans lieu', undefined],
      ['Lieu vide', undefined],
      ['Série', 'Teams'],
      ['Série (déplacée)', 'salle Turing'],
    ],
    'a series keeps its place on each occurrence, a moved occurrence has its own',
  );
  for (const event of events.filter((one) => one.location === undefined))
    assert.equal('location' in event, false, `${event.title}: no empty key`);
});

test('[SPEC-AG-1] the status of a machine from before the window is read as it is: no place, no window end', () => {
  const older = { enabled: true, events: [{ title: 'A', start: 1, end: 2 }], fetchedAt: 5, error: null };
  const parsed = parseCalendarStatus(older);
  // The interface always has a list of spans, empty when the machine sent none.
  assert.deepEqual(parsed, { ...older, spans: [] });
  assert.equal(parsed.windowEnd, undefined);
  assert.equal('location' in parsed.events[0], false);

  const current = {
    enabled: true,
    events: [{ title: 'A', start: 1, end: 2, location: 'salle Ada' }],
    fetchedAt: 5,
    windowEnd: 10,
    error: null,
  };
  assert.deepEqual(parseCalendarStatus(current), { ...current, spans: [] });
  assert.equal(parseCalendarStatus({ ...current, windowEnd: null }).windowEnd, null, 'no read yet');
  assert.equal(parseCalendarStatus({ ...current, windowEnd: '10' }), null);
  assert.equal(parseCalendarStatus({ ...current, events: [{ title: 'A', start: 1, end: 2, location: 3 }] }), null);
});

test('[SPEC-AG-1] a new meeting is one that starts before the window end of the previous read, whatever its distance', () => {
  const H = 3_600_000;
  const D = 24 * H;
  const near = { title: 'Proche', start: 2 * H, end: 3 * H };
  const inWeek = { title: 'Dans la semaine', start: 5 * D, end: 5 * D + H };
  const afterWindow = { title: 'Après la fenêtre', start: 12 * D, end: 12 * D + H };
  const baseline = trackNewEvents(null, [near], 0, 10 * D);
  assert.deepEqual(baseline, { horizon: 10 * D, seen: [alertKey(near)], fresh: [] });

  const second = trackNewEvents(baseline, [near, inWeek, afterWindow], 5 * 60_000, 10 * D);
  assert.deepEqual(second.fresh, [alertKey(inWeek)], 'five days ahead, inside the previous window: added, so new');
  assert.deepEqual(second.seen, [alertKey(near), alertKey(afterWindow)], 'past the previous window: it only entered');
  assert.equal(second.horizon, 10 * D);

  // The window moves a week at a time, on Monday: the horizon follows it and never goes back.
  const monday = trackNewEvents(second, [near, inWeek, afterWindow], 7 * D, 17 * D);
  assert.equal(monday.horizon, 17 * D);
  assert.equal(trackNewEvents(monday, [near], 7 * D + 1, 10 * D).horizon, 17 * D, 'a smaller end never lowers it');

  // A machine that sends no window end keeps the 48 hours after the read.
  assert.equal(trackNewEvents(null, [near], 0, undefined).horizon, 48 * H);
  assert.equal(trackNewEvents(null, [near], 0, null).horizon, 48 * H);
});

test('[SPEC-AG-1] the hours of an event name its weekday within the week and its date from a week ahead', () => {
  const now = new Date(2026, 11, 23, 10, 0).getTime(); // Wednesday 23 December
  const on = (day, hour, minute) => new Date(2026, 11, day, hour, minute).getTime();
  const hoursOn = (day) => eventHours({ title: 'R', start: on(day, 9, 30), end: on(day, 10, 0) }, now);
  assert.equal(hoursOn(23), '09:30–10:00', 'today: the hours alone');
  assert.match(hoursOn(24), /^jeu\.? 09:30–10:00$/);
  assert.match(hoursOn(29), /^mar\.? 09:30–10:00$/, 'six days ahead: still the weekday');
  assert.match(hoursOn(30), /^mer\.? 30 déc\.? 09:30–10:00$/, 'seven days ahead: the weekday alone would say today');
  assert.match(hoursOn(31), /^jeu\.? 31 déc\.? 09:30–10:00$/);
  // The clocks of Paris change on Sunday 28 March 2027: a week across it is 167 hours long, and still seven days.
  const friday = new Date(2027, 2, 26, 10, 0).getTime();
  const onApril = (day) => ({
    title: 'R',
    start: new Date(2027, 3, day, 9, 30).getTime(),
    end: new Date(2027, 3, day, 10, 0).getTime(),
  });
  assert.match(eventHours(onApril(1), friday), /^jeu\.? 09:30–10:00$/, 'six days ahead across the change');
  assert.match(eventHours(onApril(2), friday), /^ven\.? 2 avr\.? 09:30–10:00$/, 'seven days ahead across the change');
  const started = { title: 'R', start: on(22, 23, 0), end: on(23, 11, 0) };
  assert.match(eventHours(started, now), /^mar\.? 23:00–11:00$/, 'an event begun yesterday is named by its weekday');
});
