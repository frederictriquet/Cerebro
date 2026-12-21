import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

// [SPEC-AG-1] The window of a read of the published calendar: from the earlier of the Monday of the current week and the
// 1st of the month, to the later of the end of the next week and the end of the month, in local days.
//
// Each case gives a local « now » and the local days that must bound the window (`to` is the midnight that ends the
// last day). The days are the same in every zone: the cases run in zones whose clocks change inside the weeks they
// cover, where a bound built from multiples of 24 hours would miss midnight.
const CASES = [
  // [what the case shows, [year, month (1-12), day, hour, minute], from, to]
  ['a Monday that is not the 1st: the month opens the window', [2026, 12, 21, 0, 0], '2026-12-01', '2027-01-04'],
  ['a Wednesday: the next week ends after the month does', [2026, 12, 23, 10, 30], '2026-12-01', '2027-01-04'],
  ['the last minute of the Sunday still belongs to its week', [2026, 12, 27, 23, 59], '2026-12-01', '2027-01-04'],
  ['the first minute of the next Monday moves the end by a week', [2026, 12, 28, 0, 0], '2026-12-01', '2027-01-11'],
  ['the 1st is a Tuesday: the Monday before it opens the window', [2026, 12, 2, 12, 0], '2026-11-30', '2027-01-01'],
  [
    'the 1st is a Thursday and now a Friday: the week began in the month before',
    [2027, 4, 2, 9, 0],
    '2027-03-29',
    '2027-05-01',
  ],
  ['the 1st is a Monday: the week starts with the month', [2026, 6, 3, 9, 0], '2026-06-01', '2026-07-01'],
  ['near the end of the month the month wins over the next week', [2027, 1, 5, 9, 0], '2027-01-01', '2027-02-01'],
  ['the next week wins over the month when it reaches further', [2027, 1, 28, 9, 0], '2027-01-01', '2027-02-08'],
  [
    'the week before the clock change in Paris reaches into the week after it',
    [2027, 3, 24, 10, 0],
    '2027-03-01',
    '2027-04-05',
  ],
  ['the week before the clock change back in Paris', [2027, 10, 27, 10, 0], '2027-10-01', '2027-11-08'],
  ['the weeks around the clock change back in Auckland', [2027, 3, 31, 10, 0], '2027-03-01', '2027-04-12'],
];

const SCRIPT = [
  "import('./shared/calendar-window.ts').then(({ calendarWindow }) => {",
  '  const local = (at) => new Date(at).toLocaleString("sv-SE", { hourCycle: "h23" });',
  '  const out = JSON.parse(process.argv[1]).map(([y, m, d, h, min]) => {',
  '    const { from, to } = calendarWindow(new Date(y, m - 1, d, h, min).getTime());',
  '    return [local(from), local(to)];',
  '  });',
  '  process.stdout.write(JSON.stringify(out));',
  '});',
].join('\n');

for (const zone of ['Europe/Paris', 'America/Los_Angeles', 'Pacific/Auckland', 'UTC']) {
  test(`the window is bounded by local midnights in ${zone}`, () => {
    const output = execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '-e', SCRIPT, JSON.stringify(CASES.map((one) => one[1]))],
      { env: { ...process.env, TZ: zone }, encoding: 'utf8' },
    );
    const windows = JSON.parse(output);
    CASES.forEach(([label, , from, to], index) => {
      assert.deepEqual(windows[index], [`${from} 00:00:00`, `${to} 00:00:00`], `${zone}: ${label}`);
    });
  });
}

test('the window always holds its own instant, from the first week to the second', async () => {
  const { calendarWindow, startOfWeek } = await import('../shared/calendar-window.ts');
  const day = 86_400_000;
  for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2028, 0, 1); at += 5 * day + 3_600_000) {
    const { from, to } = calendarWindow(at);
    assert.ok(from <= startOfWeek(at) && from <= at, `${new Date(at).toISOString()} starts at or before its Monday`);
    assert.ok(to > at + 6 * day, `${new Date(at).toISOString()} reaches past the next week`);
    assert.ok(to - from <= 46 * day, 'the longest month and two weeks at most');
    assert.equal(new Date(from).getHours() + new Date(from).getMinutes(), 0, 'from is a midnight');
    assert.equal(new Date(to).getHours() + new Date(to).getMinutes(), 0, 'to is a midnight');
  }
  // The Monday of a Sunday night and of a Monday morning.
  assert.equal(startOfWeek(new Date(2026, 11, 27, 23, 59).getTime()), new Date(2026, 11, 21).getTime());
  assert.equal(startOfWeek(new Date(2026, 11, 28, 0, 0).getTime()), new Date(2026, 11, 28).getTime());
});
