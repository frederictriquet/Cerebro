process.env.TZ = 'Europe/Paris';

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import {
  countOccurrences,
  nextOccurrence,
  occurrencesAfter,
  occurrencesBetween,
  parseRecurrence,
  previousOccurrence,
} from '../shared/recurrence.ts';

// [SPEC-AG-2] The recurrence of a scheduled item, in the time zone of the machine. The tests that read the clock of the
// machine run in Paris (pinned above); the clock changes of the other zones run in subprocesses of their own zone.

/** A local time written « 2027-03-28 03:30 », as an instant. */
function at(text) {
  const [day, time] = text.split(' ');
  const [year, month, date] = day.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return new Date(year, month - 1, date, hour, minute).getTime();
}

const local = (instant) => new Date(instant).toLocaleString('sv-SE', { hourCycle: 'h23' }).slice(0, 16);
/** Local time and the instant in UTC: the two readings of a time the clock shows twice differ only by the second. */
const both = (instant) => `${local(instant)} → ${new Date(instant).toISOString().slice(0, 16)}Z`;

function make(raw) {
  const parsed = parseRecurrence(raw);
  assert.ok(!('error' in parsed), `la récurrence est refusée : ${parsed.error}`);
  return parsed;
}

const runs = (raw, after, through, limit = 500) =>
  occurrencesBetween(make(raw), at(after), at(through), limit).times.map(local);

test('a recurrence is read into its type: keys normalized, days sorted, expression on one line', () => {
  assert.deepEqual(parseRecurrence({ kind: 'once', at: 1_790_000_000_000 }), { kind: 'once', at: 1_790_000_000_000 });
  assert.deepEqual(parseRecurrence({ kind: 'daily', time: '08:30' }), { kind: 'daily', time: '08:30', end: null });
  assert.deepEqual(parseRecurrence({ kind: 'weekdays', time: '00:00', end: '2027-01-31' }), {
    kind: 'weekdays',
    time: '00:00',
    end: '2027-01-31',
  });
  assert.deepEqual(parseRecurrence({ kind: 'weekly', time: '23:59', days: [7, 1, 3, 3], end: null }), {
    kind: 'weekly',
    time: '23:59',
    days: [1, 3, 7],
    end: null,
  });
  assert.deepEqual(parseRecurrence({ kind: 'cron', expression: '  0   9  *  * 1-5 ' }), {
    kind: 'cron',
    expression: '0 9 * * 1-5',
    end: null,
  });
  // 29 February exists in 2028: a date that does not exist is refused, one that does is not.
  assert.equal(parseRecurrence({ kind: 'daily', time: '08:30', end: '2028-02-29' }).end, '2028-02-29');
});

test('a recurrence that cannot be one says why', () => {
  const refused = [
    [null, 'un objet est attendu'],
    [[], 'un objet est attendu'],
    ['daily', 'un objet est attendu'],
    [{}, 'type « undefined » inconnu'],
    [{ kind: 'monthly', time: '08:30' }, 'type « monthly » inconnu'],
    [{ kind: 'daily', time: '08:30', ends: '2027-01-01' }, 'champ « ends » inconnu pour le type « daily »'],
    [{ kind: 'once', at: 1, time: '08:30' }, 'champ « time » inconnu pour le type « once »'],
    [{ kind: 'once' }, 'instant de départ'],
    [{ kind: 'once', at: -1 }, 'instant de départ'],
    [{ kind: 'once', at: 1.5 }, 'instant de départ'],
    [{ kind: 'once', at: '1790000000000' }, 'instant de départ'],
    [{ kind: 'daily' }, 'heure « undefined » invalide'],
    [{ kind: 'daily', time: '8:30' }, 'heure « 8:30 » invalide'],
    [{ kind: 'daily', time: '24:00' }, 'heure « 24:00 » invalide'],
    [{ kind: 'weekdays', time: '08:60' }, 'heure « 08:60 » invalide'],
    [{ kind: 'daily', time: '08:30', end: '2027-02-30' }, 'date de fin « 2027-02-30 » invalide'],
    [{ kind: 'daily', time: '08:30', end: '2027-2-3' }, 'date de fin « 2027-2-3 » invalide'],
    [{ kind: 'daily', time: '08:30', end: 20_270_101 }, 'date de fin « 20270101 » invalide'],
    [{ kind: 'weekly', time: '08:30' }, 'choisir au moins un jour'],
    [{ kind: 'weekly', time: '08:30', days: [] }, 'choisir au moins un jour'],
    [{ kind: 'weekly', time: '08:30', days: [0] }, 'choisir au moins un jour'],
    [{ kind: 'weekly', time: '08:30', days: [8] }, 'choisir au moins un jour'],
    [{ kind: 'weekly', time: '08:30', days: [1.5] }, 'choisir au moins un jour'],
    [{ kind: 'weekly', time: '08:30', days: 'lundi' }, 'choisir au moins un jour'],
    [{ kind: 'cron' }, 'l’expression est attendue'],
    [{ kind: 'cron', expression: 5 }, 'l’expression est attendue'],
    [{ kind: 'cron', expression: '0 9 * * *', end: 'demain' }, 'date de fin « demain » invalide'],
  ];
  for (const [raw, fragment] of refused) {
    const parsed = parseRecurrence(raw);
    assert.ok('error' in parsed, `${JSON.stringify(raw)} devrait être refusée`);
    assert.ok(parsed.error.includes(fragment), `${JSON.stringify(raw)} : « ${parsed.error} » sans « ${fragment} »`);
  }
});

test('a cron expression that cannot run says which field is wrong', () => {
  const refused = [
    ['', '5 champs attendus (minute, heure, jour du mois, mois, jour de la semaine), 0 trouvé(s)'],
    ['* * * *', '4 trouvé(s)'],
    ['* * * * * *', '6 trouvé(s)'],
    ['@daily', '« @daily » n’est pas pris en charge'],
    ['60 * * * *', 'minute : « 60 » hors de 0-59'],
    ['* 24 * * *', 'heure : « 24 » hors de 0-23'],
    ['* * 0 * *', 'jour du mois : « 0 » hors de 1-31'],
    ['* * 32 * *', 'jour du mois : « 32 » hors de 1-31'],
    ['* * * 13 *', 'mois : « 13 » hors de 1-12'],
    ['* * * 0 *', 'mois : « 0 » hors de 1-12'],
    ['* * * * 8', 'jour de la semaine : « 8 » hors de 0-7'],
    ['*/0 * * * *', 'minute : pas « 0 » invalide'],
    ['*/x * * * *', 'minute : pas « x » invalide'],
    ['*/ * * * *', 'minute : pas «  » invalide'],
    ['5-1 * * * *', 'minute : plage « 5-1 » à l’envers'],
    ['5/15 * * * *', 'minute : « 5/15 » non pris en charge, écrire « 5-59/15 »'],
    ['1,,2 * * * *', 'minute : «  » invalide'],
    ['1, * * * *', 'minute : «  » invalide'],
    ['1- * * * *', 'minute : «  » invalide'],
    ['-5 * * * *', 'minute : «  » invalide'],
    ['1-2-3 * * * *', 'minute : « 1-2-3 » invalide'],
    ['*/5/2 * * * *', 'minute : « */5/2 » invalide'],
    ['a * * * *', 'minute : « a » invalide'],
    ['* * * FOO *', 'mois : « FOO » invalide'],
    ['* * * * MONDAY', 'jour de la semaine : « MONDAY » invalide'],
    ['* * * * MON-', 'jour de la semaine : «  » invalide'],
    ['0 0 31 2 *', 'aucun jour du calendrier ne correspond à « 0 0 31 2 * »'],
    ['0 0 30 2 *', 'aucun jour du calendrier'],
    ['0 0 31 4,6,9,11 *', 'aucun jour du calendrier'],
  ];
  for (const [expression, fragment] of refused) {
    const parsed = parseRecurrence({ kind: 'cron', expression });
    assert.ok('error' in parsed, `« ${expression} » devrait être refusée`);
    assert.ok(parsed.error.startsWith('Cron'), `« ${expression} » : « ${parsed.error} »`);
    assert.ok(parsed.error.includes(fragment), `« ${expression} » : « ${parsed.error} » sans « ${fragment} »`);
  }
  // Refused when it is parsed, and by the functions too when an object skipped the parser: nothing stops running quietly.
  assert.throws(
    () => nextOccurrence({ kind: 'cron', expression: '0 0 31 2 *', end: null }, 0),
    /aucun jour du calendrier/,
  );
});

test('a cron expression that can run is accepted, even when one day field alone could never match', () => {
  for (const expression of [
    '0 0 29 2 *',
    '0 0 31 * *',
    '0 0 31 2 1',
    '*/5 * * * *',
    '0 0 1 JAN,jul *',
    '0 9 * * mon-fri',
    '0-59/15 0-23 1-31 1-12 0-7',
  ])
    assert.ok(!('error' in parseRecurrence({ kind: 'cron', expression })), expression);
});

test('a cron expression runs at the minutes, hours, days, months and weekdays it names', () => {
  const cases = [
    ['a step over a star', '*/20 9 * * *', '2026-12-21 08:00', '2026-12-21 10:00', ['09:00', '09:20', '09:40']],
    ['a step over a range', '10-50/20 9 * * *', '2026-12-21 08:00', '2026-12-21 10:00', ['09:10', '09:30', '09:50']],
    [
      'a list of values and ranges',
      '1,5-6,30 9 * * *',
      '2026-12-21 08:00',
      '2026-12-21 10:00',
      ['09:01', '09:05', '09:06', '09:30'],
    ],
    ['a list of hours', '0 9,17 * * *', '2026-12-21 08:00', '2026-12-21 23:00', ['09:00', '17:00']],
    ['a range of one value', '30-30 9 * * *', '2026-12-21 08:00', '2026-12-21 10:00', ['09:30']],
  ];
  for (const [label, expression, after, through, times] of cases) {
    const day = after.slice(0, 10);
    assert.deepEqual(
      runs({ kind: 'cron', expression }, after, through),
      times.map((time) => `${day} ${time}`),
      label,
    );
  }
});

test('a cron expression follows the days of the month and of the week, Sunday being 0 and 7', () => {
  const weekdays = runs({ kind: 'cron', expression: '0 9 * * 1-5' }, '2026-12-24 12:00', '2026-12-29 12:00');
  assert.deepEqual(weekdays, ['2026-12-25 09:00', '2026-12-28 09:00', '2026-12-29 09:00']);

  const sunday = ['2026-12-27 09:00'];
  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 * * 0' }, '2026-12-24 12:00', '2026-12-29 12:00'), sunday);
  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 * * 7' }, '2026-12-24 12:00', '2026-12-29 12:00'), sunday);
  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 * * 5-7' }, '2026-12-24 12:00', '2026-12-29 12:00'), [
    '2026-12-25 09:00',
    '2026-12-26 09:00',
    '2026-12-27 09:00',
  ]);
  assert.deepEqual(
    runs({ kind: 'cron', expression: '0 9 * * MON-FRI' }, '2026-12-24 12:00', '2026-12-29 12:00'),
    weekdays,
    'names stand for numbers',
  );
  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 * * sun' }, '2026-12-24 12:00', '2026-12-29 12:00'), sunday);

  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 15 * *' }, '2026-12-01 00:00', '2027-01-31 00:00'), [
    '2026-12-15 09:00',
    '2027-01-15 09:00',
  ]);
  assert.deepEqual(runs({ kind: 'cron', expression: '0 0 1 1,JUL *' }, '2026-12-31 00:00', '2027-12-31 00:00'), [
    '2027-01-01 00:00',
    '2027-07-01 00:00',
  ]);
  assert.deepEqual(runs({ kind: 'cron', expression: '0 0 31 * *' }, '2026-12-31 00:00', '2027-06-30 00:00'), [
    '2027-01-31 00:00',
    '2027-03-31 00:00',
    '2027-05-31 00:00',
  ]);
  assert.deepEqual(
    nextOccurrence(make({ kind: 'cron', expression: '0 0 29 2 *' }), at('2026-12-21 00:00')),
    at('2028-02-29 00:00'),
  );
});

test('a cron expression with a day of the month and a day of the week runs on either; a star keeps both', () => {
  // February 2027: Fridays are the 5th, 12th, 19th and 26th, the 13th is a Saturday.
  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 13 * 5' }, '2027-02-01 00:00', '2027-02-28 23:00'), [
    '2027-02-05 09:00',
    '2027-02-12 09:00',
    '2027-02-13 09:00',
    '2027-02-19 09:00',
    '2027-02-26 09:00',
  ]);
  // `*/2` starts with a star: the day of the month is not a restriction, so the days must be Mondays and odd (1st, 15th).
  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 */2 * 1' }, '2027-02-01 00:00', '2027-02-28 23:00'), [
    '2027-02-01 09:00',
    '2027-02-15 09:00',
  ]);
  assert.deepEqual(runs({ kind: 'cron', expression: '0 9 1-7 * 1' }, '2027-02-01 00:00', '2027-02-28 23:00'), [
    '2027-02-01 09:00',
    '2027-02-02 09:00',
    '2027-02-03 09:00',
    '2027-02-04 09:00',
    '2027-02-05 09:00',
    '2027-02-06 09:00',
    '2027-02-07 09:00',
    '2027-02-08 09:00',
    '2027-02-15 09:00',
    '2027-02-22 09:00',
  ]);
});

test('the fixed-time recurrences list their days', () => {
  assert.deepEqual(runs({ kind: 'daily', time: '08:30' }, '2026-12-21 08:30', '2026-12-24 08:30'), [
    '2026-12-22 08:30',
    '2026-12-23 08:30',
    '2026-12-24 08:30',
  ]);
  // Monday 21 December 2026: the weekend of the 26th and 27th is skipped.
  assert.deepEqual(runs({ kind: 'weekdays', time: '08:30' }, '2026-12-24 12:00', '2026-12-29 12:00'), [
    '2026-12-25 08:30',
    '2026-12-28 08:30',
    '2026-12-29 08:30',
  ]);
  assert.deepEqual(runs({ kind: 'weekly', time: '18:00', days: [1, 3, 7] }, '2026-12-21 00:00', '2027-01-04 00:00'), [
    '2026-12-21 18:00',
    '2026-12-23 18:00',
    '2026-12-27 18:00',
    '2026-12-28 18:00',
    '2026-12-30 18:00',
    '2027-01-03 18:00',
  ]);
  assert.deepEqual(runs({ kind: 'weekly', time: '18:00', days: [6] }, '2026-12-21 00:00', '2027-01-04 00:00'), [
    '2026-12-26 18:00',
    '2027-01-02 18:00',
  ]);
});

test('the occurrences after an instant are strictly after it, those up to another instant include it', () => {
  const daily = make({ kind: 'daily', time: '08:30' });
  assert.equal(nextOccurrence(daily, at('2026-12-21 08:29')), at('2026-12-21 08:30'));
  assert.equal(nextOccurrence(daily, at('2026-12-21 08:30')), at('2026-12-22 08:30'));
  assert.equal(nextOccurrence(daily, at('2026-12-21 08:30') + 1), at('2026-12-22 08:30'));
  assert.deepEqual(occurrencesBetween(daily, at('2026-12-21 08:30'), at('2026-12-22 08:30'), 10), {
    times: [at('2026-12-22 08:30')],
    truncated: false,
  });
  assert.deepEqual(occurrencesBetween(daily, at('2026-12-21 08:30'), at('2026-12-22 08:29'), 10), {
    times: [],
    truncated: false,
  });
  assert.deepEqual(occurrencesBetween(daily, at('2026-12-22 08:30'), at('2026-12-21 08:30'), 10), {
    times: [],
    truncated: false,
  });

  const once = make({ kind: 'once', at: at('2026-12-24 09:15') });
  assert.equal(nextOccurrence(once, at('2026-12-24 09:14')), at('2026-12-24 09:15'));
  assert.equal(nextOccurrence(once, at('2026-12-24 09:15')), null);
  assert.deepEqual(runs({ kind: 'once', at: at('2026-12-24 09:15') }, '2026-12-24 09:14', '2026-12-24 09:15'), [
    '2026-12-24 09:15',
  ]);
  assert.deepEqual(runs({ kind: 'once', at: at('2026-12-24 09:15') }, '2026-12-24 09:14', '2026-12-24 09:14'), []);
});

test('the end date is the last day an item runs, included', () => {
  const daily = { kind: 'daily', time: '08:30', end: '2026-12-23' };
  assert.deepEqual(runs(daily, '2026-12-21 00:00', '2026-12-30 00:00'), [
    '2026-12-21 08:30',
    '2026-12-22 08:30',
    '2026-12-23 08:30',
  ]);
  assert.equal(nextOccurrence(make(daily), at('2026-12-23 08:30')), null);
  assert.equal(nextOccurrence(make({ ...daily, end: null }), at('2026-12-23 08:30')), at('2026-12-24 08:30'));
  assert.equal(
    nextOccurrence(make({ kind: 'weekdays', time: '08:30', end: '2026-12-26' }), at('2026-12-25 08:30')),
    null,
  );
  assert.deepEqual(
    runs({ kind: 'cron', expression: '0 9,23 * * *', end: '2026-12-22' }, '2026-12-21 00:00', '2026-12-30 00:00'),
    ['2026-12-21 09:00', '2026-12-21 23:00', '2026-12-22 09:00', '2026-12-22 23:00'],
  );
  // An end date in the past: no occurrence, and the search stops instead of walking on.
  assert.equal(nextOccurrence(make({ kind: 'daily', time: '08:30', end: '2020-01-01' }), at('2026-12-21 00:00')), null);
});

test('a list of occurrences can be cut, counted without being listed, and looked at backwards', () => {
  const daily = make({ kind: 'daily', time: '08:30' });
  const from = at('2026-12-21 00:00');
  const through = at('2026-12-25 23:59');
  assert.equal(occurrencesBetween(daily, from, through, 5).times.length, 5);
  assert.equal(occurrencesBetween(daily, from, through, 5).truncated, false, 'five fit exactly');
  assert.deepEqual(occurrencesBetween(daily, from, through, 4), {
    times: [at('2026-12-21 08:30'), at('2026-12-22 08:30'), at('2026-12-23 08:30'), at('2026-12-24 08:30')],
    truncated: true,
  });
  assert.deepEqual(countOccurrences(daily, from, through, 100), { count: 5, capped: false });
  assert.deepEqual(countOccurrences(daily, from, through, 5), { count: 5, capped: false });
  assert.deepEqual(countOccurrences(daily, from, through, 3), { count: 3, capped: true });

  assert.equal(previousOccurrence(daily, at('2026-12-21 08:30')), at('2026-12-21 08:30'), 'included');
  assert.equal(previousOccurrence(daily, at('2026-12-21 08:29')), at('2026-12-20 08:30'));
  assert.equal(
    previousOccurrence(daily, at('2026-12-21 12:00'), at('2026-12-21 08:30')),
    null,
    'the floor is excluded',
  );
  assert.equal(previousOccurrence(daily, at('2026-12-21 12:00'), at('2026-12-21 08:29')), at('2026-12-21 08:30'));
  assert.equal(previousOccurrence(make({ kind: 'once', at: at('2026-12-24 09:15') }), at('2026-12-24 09:14')), null);
  assert.equal(
    previousOccurrence(make({ kind: 'once', at: at('2026-12-24 09:15') }), at('2027-12-24 09:14')),
    at('2026-12-24 09:15'),
  );
  // Monday morning: the last weekday occurrence is the Friday before.
  assert.equal(
    previousOccurrence(make({ kind: 'weekdays', time: '08:30' }), at('2026-12-28 08:00')),
    at('2026-12-25 08:30'),
  );
  // An item that has ended has no latest occurrence after its last day.
  assert.equal(
    previousOccurrence(make({ kind: 'daily', time: '08:30', end: '2026-12-23' }), at('2026-12-30 00:00')),
    at('2026-12-23 08:30'),
  );
});

test('a sparse expression is found far away and a dense one is not enumerated to be counted or looked back at', () => {
  const leapDay = make({ kind: 'cron', expression: '0 0 29 2 *' });
  assert.equal(previousOccurrence(leapDay, at('2027-12-21 00:00')), at('2024-02-29 00:00'), 'three years back');
  assert.equal(nextOccurrence(leapDay, at('2096-03-01 00:00')), at('2104-02-29 00:00'), 'across the year 2100');
  assert.equal(previousOccurrence(leapDay, at('2027-12-21 00:00'), at('2024-02-29 00:00')), null);

  const everyMinute = make({ kind: 'cron', expression: '* * * * *' });
  const started = Date.now();
  // Two weeks of sleep: the latest occurrence and a bounded count do not walk through 20,000 minutes one by one.
  assert.equal(previousOccurrence(everyMinute, at('2026-12-21 09:30') + 20_000), at('2026-12-21 09:30'));
  assert.deepEqual(countOccurrences(everyMinute, at('2026-12-07 09:30'), at('2026-12-21 09:30'), 50), {
    count: 50,
    capped: true,
  });
  assert.ok(Date.now() - started < 2_000, `trop lent : ${Date.now() - started} ms`);
});

test('a time the clock skips runs at the shifted time, a time it shows twice runs once', () => {
  // Paris: on Sunday 28 March 2027 the clock goes from 02:00 to 03:00; on Sunday 25 October 2026 from 03:00 to 02:00.
  const daily = make({ kind: 'daily', time: '02:30' });
  assert.deepEqual(
    occurrencesBetween(daily, at('2027-03-26 12:00'), at('2027-03-29 12:00'), 10).times.map(both),
    [
      '2027-03-27 02:30 → 2027-03-27T01:30Z',
      '2027-03-28 03:30 → 2027-03-28T01:30Z',
      '2027-03-29 02:30 → 2027-03-29T00:30Z',
    ],
    'the 28th runs once, at 03:30, the instant 02:30 would have been without the change',
  );
  assert.deepEqual(
    occurrencesBetween(daily, at('2026-10-24 12:00'), at('2026-10-27 12:00'), 10).times.map(both),
    [
      '2026-10-25 02:30 → 2026-10-25T00:30Z',
      '2026-10-26 02:30 → 2026-10-26T01:30Z',
      '2026-10-27 02:30 → 2026-10-27T01:30Z',
    ],
    'the 25th runs once, the first time 02:30 is shown',
  );
  assert.deepEqual(
    occurrencesBetween(
      make({ kind: 'weekly', time: '02:00', days: [7] }),
      at('2027-03-21 12:00'),
      at('2027-04-04 12:00'),
      10,
    ).times.map(both),
    ['2027-03-28 03:00 → 2027-03-28T01:00Z', '2027-04-04 02:00 → 2027-04-04T00:00Z'],
    'the start of the skipped hour is moved too',
  );

  // An expression runs once per local time: the hours it names inside the skipped hour land on the hour after.
  const hourly = { kind: 'cron', expression: '0 * * * *' };
  assert.deepEqual(runs(hourly, '2027-03-28 00:00', '2027-03-28 05:00'), [
    '2027-03-28 01:00',
    '2027-03-28 03:00',
    '2027-03-28 04:00',
    '2027-03-28 05:00',
  ]);
  assert.deepEqual(
    occurrencesBetween(make(hourly), at('2026-10-25 00:00'), at('2026-10-25 05:00'), 10).times.map(both),
    [
      '2026-10-25 01:00 → 2026-10-24T23:00Z',
      '2026-10-25 02:00 → 2026-10-25T00:00Z',
      '2026-10-25 03:00 → 2026-10-25T02:00Z',
      '2026-10-25 04:00 → 2026-10-25T03:00Z',
      '2026-10-25 05:00 → 2026-10-25T04:00Z',
    ],
    'no run at the second 02:00: the local times of the day each run once',
  );
  assert.deepEqual(runs({ kind: 'cron', expression: '*/15 2 * * *' }, '2027-03-27 12:00', '2027-03-28 12:00'), [
    '2027-03-28 03:00',
    '2027-03-28 03:15',
    '2027-03-28 03:30',
    '2027-03-28 03:45',
  ]);
  // Two times moved onto the same instant run once.
  assert.deepEqual(runs({ kind: 'cron', expression: '15,30 2,3 * * *' }, '2027-03-27 12:00', '2027-03-28 12:00'), [
    '2027-03-28 03:15',
    '2027-03-28 03:30',
  ]);
  // Every minute of the day: 1,380 on the 23-hour day, 1,440 on the 25-hour one (each local minute once).
  const everyMinute = make({ kind: 'cron', expression: '* * * * *' });
  assert.equal(countOccurrences(everyMinute, at('2027-03-28 00:00') - 1, at('2027-03-28 23:59'), 5_000).count, 1_380);
  assert.equal(countOccurrences(everyMinute, at('2026-10-25 00:00') - 1, at('2026-10-25 23:59'), 5_000).count, 1_440);
  assert.equal(countOccurrences(everyMinute, at('2026-12-21 00:00') - 1, at('2026-12-21 23:59'), 5_000).count, 1_440);
});

test('the occurrences of a year are strictly increasing and a daily item runs once per local day', () => {
  const recurrences = [
    { kind: 'daily', time: '02:30' },
    { kind: 'daily', time: '03:00' },
    { kind: 'weekdays', time: '02:00' },
    { kind: 'weekly', time: '02:59', days: [7, 6] },
    { kind: 'cron', expression: '30 1,2,3 * * *' },
    { kind: 'cron', expression: '*/30 2 * * *' },
    { kind: 'cron', expression: '0 */2 * * *' },
  ].map(make);
  const start = at('2026-12-31 12:00');
  const end = at('2027-12-31 12:00');
  for (const recurrence of recurrences) {
    let previous = -Infinity;
    let count = 0;
    for (const instant of occurrencesAfter(recurrence, start)) {
      if (instant > end) break;
      if (!(instant > previous))
        assert.fail(`${JSON.stringify(recurrence)} : ${both(instant)} ne suit pas ${both(previous)}`);
      previous = instant;
      count++;
    }
    assert.ok(count > 50, `${JSON.stringify(recurrence)} : ${count} occurrences en un an`);
  }
  const daily = recurrences[0];
  assert.equal(countOccurrences(daily, start, end, 1_000).count, 365, 'every local day of the year, once');
});

test('an item that runs every day is listed for as long as it is asked, beyond the nine years a search may wait', () => {
  const daily = make({ kind: 'daily', time: '08:30' });
  const days = Math.round((Date.UTC(2041, 0, 1) - Date.UTC(2027, 0, 1)) / 86_400_000) + 1;
  const { times, truncated } = occurrencesBetween(daily, at('2026-12-31 12:00'), at('2041-01-01 12:00'), 10_000);
  assert.equal(times.length, days);
  assert.equal(truncated, false);
  assert.equal(local(times.at(-1)), '2041-01-01 08:30');
});

test('functions that are given something that is not a parsed recurrence refuse it instead of running quietly', () => {
  assert.throws(() => nextOccurrence({ kind: 'daily', time: '8h30', end: null }, 0), /Heure invalide/);
  assert.throws(() => nextOccurrence({ kind: 'daily', time: '08:30', end: 'demain' }, 0), /Date de fin invalide/);
  assert.throws(() => nextOccurrence(make({ kind: 'daily', time: '08:30' }), Number.NaN), RangeError);
  assert.throws(
    () => occurrencesBetween(make({ kind: 'daily', time: '08:30' }), Number.POSITIVE_INFINITY, 0, 1),
    RangeError,
  );
});

// The clock changes of other zones: the same rules, read in a process of that zone.
// [what the case shows, recurrence, after, through, the occurrences: local time → UTC instant]
const ZONES = {
  'Europe/Paris': [
    [
      'daily, the clock goes forward on 28 March 2027',
      { kind: 'daily', time: '02:30' },
      '2027-03-27 12:00',
      '2027-03-29 12:00',
      ['2027-03-28 03:30 → 2027-03-28T01:30Z', '2027-03-29 02:30 → 2027-03-29T00:30Z'],
    ],
    [
      'daily, the clock goes back on 25 October 2026',
      { kind: 'daily', time: '02:30' },
      '2026-10-24 12:00',
      '2026-10-26 12:00',
      ['2026-10-25 02:30 → 2026-10-25T00:30Z', '2026-10-26 02:30 → 2026-10-26T01:30Z'],
    ],
  ],
  'America/Los_Angeles': [
    [
      'daily, the clock goes forward on 14 March 2027',
      { kind: 'daily', time: '02:30' },
      '2027-03-13 12:00',
      '2027-03-15 12:00',
      ['2027-03-14 03:30 → 2027-03-14T10:30Z', '2027-03-15 02:30 → 2027-03-15T09:30Z'],
    ],
    [
      'daily, the clock goes back on 1 November 2026',
      { kind: 'daily', time: '01:30' },
      '2026-10-31 12:00',
      '2026-11-02 12:00',
      ['2026-11-01 01:30 → 2026-11-01T08:30Z', '2026-11-02 01:30 → 2026-11-02T09:30Z'],
    ],
    [
      'hourly, the clock goes back on 1 November 2026',
      { kind: 'cron', expression: '0 * * * *' },
      '2026-11-01 00:30',
      '2026-11-01 03:00',
      [
        '2026-11-01 01:00 → 2026-11-01T08:00Z',
        '2026-11-01 02:00 → 2026-11-01T10:00Z',
        '2026-11-01 03:00 → 2026-11-01T11:00Z',
      ],
    ],
  ],
  'Pacific/Auckland': [
    [
      'daily, the clock goes forward on 27 September 2026',
      { kind: 'daily', time: '02:30' },
      '2026-09-26 12:00',
      '2026-09-28 12:00',
      ['2026-09-27 03:30 → 2026-09-26T14:30Z', '2026-09-28 02:30 → 2026-09-27T13:30Z'],
    ],
    [
      'daily, the clock goes back on 4 April 2027',
      { kind: 'daily', time: '02:30' },
      '2027-04-03 12:00',
      '2027-04-05 12:00',
      ['2027-04-04 02:30 → 2027-04-03T13:30Z', '2027-04-05 02:30 → 2027-04-04T14:30Z'],
    ],
  ],
  'Antarctica/Troll': [
    [
      'the clock goes forward by two hours on 28 March 2027: each time of the expression runs once, in order',
      { kind: 'cron', expression: '15,45 2,3 * * *' },
      '2027-03-27 12:00',
      '2027-03-28 12:00',
      [
        '2027-03-28 03:15 → 2027-03-28T01:15Z',
        '2027-03-28 03:45 → 2027-03-28T01:45Z',
        '2027-03-28 04:15 → 2027-03-28T02:15Z',
        '2027-03-28 04:45 → 2027-03-28T02:45Z',
      ],
    ],
    [
      'daily, the first hour of the skipped two',
      { kind: 'daily', time: '01:30' },
      '2027-03-27 12:00',
      '2027-03-29 12:00',
      ['2027-03-28 03:30 → 2027-03-28T01:30Z', '2027-03-29 01:30 → 2027-03-28T23:30Z'],
    ],
  ],
  UTC: [
    [
      'daily, no clock change',
      { kind: 'daily', time: '02:30' },
      '2027-03-27 12:00',
      '2027-03-29 12:00',
      ['2027-03-28 02:30 → 2027-03-28T02:30Z', '2027-03-29 02:30 → 2027-03-29T02:30Z'],
    ],
    [
      'weekdays across a month end',
      { kind: 'weekdays', time: '23:59' },
      '2027-01-28 12:00',
      '2027-02-02 12:00',
      [
        '2027-01-28 23:59 → 2027-01-28T23:59Z',
        '2027-01-29 23:59 → 2027-01-29T23:59Z',
        '2027-02-01 23:59 → 2027-02-01T23:59Z',
      ],
    ],
  ],
};

const SCRIPT = [
  "import('./shared/recurrence.ts').then(({ occurrencesBetween, parseRecurrence }) => {",
  '  const parts = (text) => text.split(/[- :]/).map(Number);',
  '  const instant = (text) => { const [y, m, d, h, min] = parts(text); return new Date(y, m - 1, d, h, min).getTime(); };',
  '  const local = (at) => new Date(at).toLocaleString("sv-SE", { hourCycle: "h23" }).slice(0, 16);',
  '  const both = (at) => `${local(at)} → ${new Date(at).toISOString().slice(0, 16)}Z`;',
  '  const out = JSON.parse(process.argv[1]).map(([recurrence, after, through]) => {',
  '    const parsed = parseRecurrence(recurrence);',
  '    if ("error" in parsed) return [parsed.error];',
  '    return occurrencesBetween(parsed, instant(after), instant(through), 100).times.map(both);',
  '  });',
  '  process.stdout.write(JSON.stringify(out));',
  '});',
].join('\n');

for (const [zone, cases] of Object.entries(ZONES)) {
  test(`the clock changes are handled in ${zone}`, () => {
    const output = execFileSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '-e',
        SCRIPT,
        JSON.stringify(cases.map(([, recurrence, after, through]) => [recurrence, after, through])),
      ],
      { env: { ...process.env, TZ: zone }, encoding: 'utf8' },
    );
    const found = JSON.parse(output);
    cases.forEach(([label, , , , expected], index) => {
      assert.deepEqual(found[index], expected, `${zone}: ${label}`);
    });
  });
}
