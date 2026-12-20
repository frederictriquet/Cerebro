import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { CalendarFeed, expandCalendar } from '../server/calendar.ts';
import {
  acknowledgeEvent,
  agendaView,
  alertKey,
  chipSummary,
  countdown,
  dueAlerts,
  parseAgendaSeen,
  trackNewEvents,
} from '../web/src/calendar.ts';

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
  assert.deepEqual(
    ok.events.map((event) => event.title),
    ['Occurrence isolée', 'Réunion New York', '(sans titre)', 'Point hebdo (déplacé)', 'Point hebdo (avancé)'],
  );

  await calendar.refresh();
  assert.equal(calendar.status().error, 'Lecture du calendrier impossible (HTTP 404)');
  await calendar.refresh();
  assert.equal(calendar.status().error, 'Lecture du calendrier impossible (ENOTFOUND)');
  await calendar.refresh();
  assert.match(calendar.status().error, /^Calendrier illisible : /);
  assert.deepEqual(calendar.status().events, ok.events);
  assert.equal(calendar.status().fetchedAt, ok.fetchedAt);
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
  assert.deepEqual(calendar.status(), { enabled: false, events: [], fetchedAt: null, error: null });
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
