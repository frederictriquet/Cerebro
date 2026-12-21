// [SPEC-AG-2] When a scheduled item runs: once, every day, on weekdays, on chosen days of the week, or by a cron
// expression of five fields, at a local time, until an optional end date. Times are those of the clock of the machine,
// clock changes included: the functions read the time zone of the process, like the rest of the server.
//
// Choices of the implementation (the spec only says « fuseau de la machine, passage à l'heure d'hiver et d'été compris »):
//   - a local time the clock skips (02:30 on the night the clock goes forward) runs at the same elapsed offset, 03:30:
//     a daily item is never lost to a clock change;
//   - a local time the clock shows twice (02:30 on the night it goes back) runs once, the first time it is shown;
//     every local time of an expression runs at most once a day, so an hourly expression runs 24 times that day;
//   - « Jours ouvrés » are Monday to Friday, public holidays are not known;
//   - the end date is included: an item that ends on a day still runs that day;
//   - the occurrences after an instant are strictly after it, those up to another one include it: `(after, through]`.

const DAY_MS = 86_400_000;
/**
 * How many days without an occurrence end a search. Nine years hold the longest wait of a real expression, 29 February
 * across the century year that is not a leap year (2096 to 2104).
 */
const SEARCH_DAYS = 366 * 9;

export type Recurrence =
  | { kind: 'once'; at: number }
  | { kind: 'daily'; time: string; end: string | null }
  | { kind: 'weekdays'; time: string; end: string | null }
  /** `days`: 1 = Monday … 7 = Sunday, sorted, without duplicates. */
  | { kind: 'weekly'; time: string; days: number[]; end: string | null }
  | { kind: 'cron'; expression: string; end: string | null };

export type RecurrenceKind = Recurrence['kind'];

export const RECURRENCE_KINDS: readonly RecurrenceKind[] = ['once', 'daily', 'weekdays', 'weekly', 'cron'];

const KEYS: Record<RecurrenceKind, readonly string[]> = {
  once: ['kind', 'at'],
  daily: ['kind', 'time', 'end'],
  weekdays: ['kind', 'time', 'end'],
  weekly: ['kind', 'time', 'days', 'end'],
  cron: ['kind', 'expression', 'end'],
};

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The UTC midnight that stands for a calendar day: calendar arithmetic is done in UTC, where every day has 24 hours. */
function dayStart(text: string): number | null {
  const match = CALENDAR_DAY.exec(text);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const value = Date.UTC(year, month - 1, day);
  // A day or a month that does not exist rolls over into another month: the month is no longer the one that was written.
  return new Date(value).getUTCMonth() === month - 1 ? value : null;
}

function minuteOfDay(time: string): number {
  const match = TIME.exec(time);
  if (match === null) throw new Error(`Heure invalide : ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * [SPEC-AG-2] The recurrence a client or the database gives, as a `Recurrence`, or why it cannot be one. Strict: a key
 * the type does not have is refused (a misspelled key would otherwise be dropped without a word).
 */
export function parseRecurrence(raw: unknown): Recurrence | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { error: 'Récurrence : un objet est attendu' };
  const object = raw as Record<string, unknown>;
  const kind = object.kind;
  if (typeof kind !== 'string' || !(RECURRENCE_KINDS as readonly string[]).includes(kind))
    return { error: `Récurrence : type « ${String(kind)} » inconnu (${RECURRENCE_KINDS.join(', ')})` };
  const known = KEYS[kind as RecurrenceKind];
  const extra = Object.keys(object).find((key) => !known.includes(key));
  if (extra !== undefined) return { error: `Récurrence : champ « ${extra} » inconnu pour le type « ${kind} »` };

  if (kind === 'once') {
    const at = object.at;
    if (typeof at !== 'number' || !Number.isInteger(at) || at < 0)
      return { error: 'Récurrence « une fois » : l’instant de départ est attendu, en millisecondes' };
    return { kind, at };
  }

  const end = object.end ?? null;
  if (end !== null && (typeof end !== 'string' || dayStart(end) === null))
    return { error: `Récurrence : date de fin « ${String(end)} » invalide (AAAA-MM-JJ attendu)` };

  if (kind === 'cron') {
    if (typeof object.expression !== 'string') return { error: 'Récurrence cron : l’expression est attendue' };
    const cron = compileCron(object.expression);
    if ('error' in cron) return cron;
    return { kind, expression: cron.expression, end };
  }

  const time = object.time;
  if (typeof time !== 'string' || !TIME.test(time))
    return { error: `Récurrence : heure « ${String(time)} » invalide (HH:MM attendu)` };
  if (kind === 'weekly') {
    const days = object.days;
    if (!Array.isArray(days) || days.length === 0 || days.some((day) => !Number.isInteger(day) || day < 1 || day > 7))
      return { error: 'Récurrence hebdomadaire : choisir au moins un jour (1 = lundi … 7 = dimanche)' };
    return { kind, time, days: [...new Set(days as number[])].sort((a, b) => a - b), end };
  }
  return { kind: kind as 'daily' | 'weekdays', time, end };
}

interface Cron {
  /** The fields joined by one space. */
  expression: string;
  minutesOfDay: number[];
  months: Set<number>;
  days: Set<number>;
  /** 0 = Sunday … 6. */
  weekdays: Set<number>;
  daysRestricted: boolean;
  weekdaysRestricted: boolean;
}

interface FieldSpec {
  label: string;
  min: number;
  max: number;
  names?: Record<string, number>;
}

const MINUTES: FieldSpec = { label: 'minute', min: 0, max: 59 };
const HOURS: FieldSpec = { label: 'heure', min: 0, max: 23 };
const DAYS: FieldSpec = { label: 'jour du mois', min: 1, max: 31 };
const MONTHS: FieldSpec = {
  label: 'mois',
  min: 1,
  max: 12,
  names: { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 },
};
/** Sunday is 0 and 7: 7 is read as 0 once the field is expanded. */
const WEEKDAYS: FieldSpec = {
  label: 'jour de la semaine',
  min: 0,
  max: 7,
  names: { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 },
};

function invalid(spec: FieldSpec, detail: string): { error: string } {
  return { error: `Cron, ${spec.label} : ${detail}` };
}

function parseValue(token: string, spec: FieldSpec): number | { error: string } {
  if (/^\d+$/.test(token)) {
    const value = Number(token);
    return value < spec.min || value > spec.max ? invalid(spec, `« ${token} » hors de ${spec.min}-${spec.max}`) : value;
  }
  const named = spec.names?.[token.toUpperCase()];
  return named === undefined ? invalid(spec, `« ${token} » invalide`) : named;
}

/** One item of a list: a star, a value or a range `a-b`, with an optional step written after a slash. */
function parseItem(item: string, spec: FieldSpec): number[] | { error: string } {
  const [base, step, ...rest] = item.split('/');
  if (rest.length > 0) return invalid(spec, `« ${item} » invalide`);
  let low: number;
  let high: number;
  if (base === '*') {
    low = spec.min;
    high = spec.max;
  } else {
    const [first, second, ...more] = base.split('-');
    if (more.length > 0) return invalid(spec, `« ${item} » invalide`);
    const a = parseValue(first, spec);
    if (typeof a !== 'number') return a;
    if (second === undefined) {
      if (step !== undefined)
        return invalid(spec, `« ${item} » non pris en charge, écrire « ${a}-${spec.max}/${step} »`);
      return [a];
    }
    const b = parseValue(second, spec);
    if (typeof b !== 'number') return b;
    if (a > b) return invalid(spec, `plage « ${base} » à l’envers`);
    low = a;
    high = b;
  }
  let by = 1;
  if (step !== undefined) {
    if (!/^\d+$/.test(step) || Number(step) < 1) return invalid(spec, `pas « ${step} » invalide (entier d’au moins 1)`);
    by = Number(step);
  }
  const values: number[] = [];
  for (let value = low; value <= high; value += by) values.push(value);
  return values;
}

function parseField(text: string, spec: FieldSpec): { values: number[]; restricted: boolean } | { error: string } {
  const values = new Set<number>();
  for (const item of text.split(',')) {
    const parsed = parseItem(item, spec);
    if (!Array.isArray(parsed)) return parsed;
    for (const value of parsed) values.add(value);
  }
  // A field that starts with `*` is not a restriction, whatever its step.
  return { values: [...values].sort((a, b) => a - b), restricted: !text.startsWith('*') };
}

/** The classic rule: when both day fields are restricted a day matches either, otherwise it matches both. */
function matchesDay(cron: Cron, month: number, day: number, weekday: number): boolean {
  if (!cron.months.has(month)) return false;
  const byDay = cron.days.has(day);
  const byWeekday = cron.weekdays.has(weekday);
  return cron.daysRestricted && cron.weekdaysRestricted ? byDay || byWeekday : byDay && byWeekday;
}

/** Whether some day of the calendar matches: `0 0 31 2 *` never does, and an item that never runs must be refused. */
function matchesSomeDay(cron: Cron): boolean {
  const start = Date.UTC(2024, 0, 1); // a leap year: 29 February exists
  for (let index = 0; index < SEARCH_DAYS; index++) {
    const day = new Date(start + index * DAY_MS);
    if (matchesDay(cron, day.getUTCMonth() + 1, day.getUTCDate(), day.getUTCDay())) return true;
  }
  return false;
}

const CRON_CACHE = new Map<string, Cron>();

function compileCron(expression: string): Cron | { error: string } {
  const text = expression.trim();
  if (text.startsWith('@')) return { error: `Cron : « ${text} » n’est pas pris en charge, écrire les 5 champs` };
  const fields = text.split(/\s+/);
  const normalized = fields.join(' ');
  const cached = CRON_CACHE.get(normalized);
  if (cached !== undefined) return cached;
  if (fields.length !== 5)
    return {
      error: `Cron : 5 champs attendus (minute, heure, jour du mois, mois, jour de la semaine), ${text === '' ? 0 : fields.length} trouvé(s)`,
    };
  const specs = [MINUTES, HOURS, DAYS, MONTHS, WEEKDAYS];
  const parsed = [];
  for (const [index, spec] of specs.entries()) {
    const field = parseField(fields[index], spec);
    if ('error' in field) return field;
    parsed.push(field);
  }
  const [minutes, hours, days, months, weekdays] = parsed;
  const cron: Cron = {
    expression: normalized,
    minutesOfDay: hours.values.flatMap((hour) => minutes.values.map((minute) => hour * 60 + minute)),
    months: new Set(months.values),
    days: new Set(days.values),
    weekdays: new Set(weekdays.values.map((value) => value % 7)),
    daysRestricted: days.restricted,
    weekdaysRestricted: weekdays.restricted,
  };
  if (!matchesSomeDay(cron)) return { error: `Cron : aucun jour du calendrier ne correspond à « ${normalized} »` };
  if (CRON_CACHE.size >= 200) CRON_CACHE.clear();
  CRON_CACHE.set(normalized, cron);
  return cron;
}

/** The expression of a recurrence that was parsed: it compiles, or the caller gave an object `parseRecurrence` did not make. */
function cronOf(expression: string): Cron {
  const cron = compileCron(expression);
  if ('error' in cron) throw new Error(cron.error);
  return cron;
}

/** What a recurrence repeats: the days it covers and the minutes of those days, until its last day. */
interface Plan {
  onDay(month: number, day: number, weekday: number): boolean;
  minutesOfDay: number[];
  lastDay: number | null;
}

function planOf(recurrence: Exclude<Recurrence, { kind: 'once' }>): Plan {
  const lastDay = recurrence.end === null ? null : dayStart(recurrence.end);
  if (recurrence.end !== null && lastDay === null) throw new Error(`Date de fin invalide : ${recurrence.end}`);
  switch (recurrence.kind) {
    case 'daily':
      return { onDay: () => true, minutesOfDay: [minuteOfDay(recurrence.time)], lastDay };
    case 'weekdays':
      return {
        onDay: (_month, _day, weekday) => weekday >= 1 && weekday <= 5,
        minutesOfDay: [minuteOfDay(recurrence.time)],
        lastDay,
      };
    case 'weekly': {
      const days = new Set(recurrence.days.map((day) => day % 7));
      return {
        onDay: (_month, _day, weekday) => days.has(weekday),
        minutesOfDay: [minuteOfDay(recurrence.time)],
        lastDay,
      };
    }
    case 'cron': {
      const cron = cronOf(recurrence.expression);
      return {
        onDay: (month, day, weekday) => matchesDay(cron, month, day, weekday),
        minutesOfDay: cron.minutesOfDay,
        lastDay,
      };
    }
  }
}

/**
 * The instant of a wall-clock time of the machine. A time the clock skips is moved forward by the length of the gap and a
 * time it shows twice is the first one: this is how `Date` reads local fields.
 */
function localInstant(year: number, month: number, day: number, minutes: number): number {
  return new Date(year, month, day, Math.floor(minutes / 60), minutes % 60).getTime();
}

function* walk(plan: Plan, after: number): Generator<number, void, undefined> {
  const from = new Date(after);
  let day = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  let last = after;
  let idle = 0;
  while (idle < SEARCH_DAYS) {
    if (plan.lastDay !== null && day > plan.lastDay) return;
    const calendar = new Date(day);
    let produced = false;
    if (plan.onDay(calendar.getUTCMonth() + 1, calendar.getUTCDate(), calendar.getUTCDay())) {
      const instants = plan.minutesOfDay
        .map((minutes) =>
          localInstant(calendar.getUTCFullYear(), calendar.getUTCMonth(), calendar.getUTCDate(), minutes),
        )
        .sort((a, b) => a - b);
      for (const at of instants) {
        // Strictly increasing: two local times moved to the same instant by a clock change run once.
        if (at <= last) continue;
        last = at;
        produced = true;
        yield at;
      }
    }
    idle = produced ? 0 : idle + 1;
    day += DAY_MS;
  }
}

/** The occurrences strictly after `after`, in order, without end except the end date of the recurrence. */
export function* occurrencesAfter(recurrence: Recurrence, after: number): Generator<number, void, undefined> {
  if (!Number.isFinite(after)) throw new RangeError('Instant invalide');
  if (recurrence.kind === 'once') {
    if (recurrence.at > after) yield recurrence.at;
    return;
  }
  yield* walk(planOf(recurrence), after);
}

/** The first occurrence strictly after `after`, null when the recurrence has ended (or never comes again). */
export function nextOccurrence(recurrence: Recurrence, after: number): number | null {
  for (const at of occurrencesAfter(recurrence, after)) return at;
  return null;
}

/**
 * The latest occurrence up to `through` (included) and strictly after `floor`, null when there is none. The search
 * looks back one day, then two, then four…, so the cost follows how close the occurrence is: an expression that runs
 * every minute does not make the search walk through years.
 */
export function previousOccurrence(recurrence: Recurrence, through: number, floor = -Infinity): number | null {
  for (let span = DAY_MS; ; span *= 2) {
    const from = Math.max(floor, through - span);
    let found: number | null = null;
    for (const at of occurrencesAfter(recurrence, from)) {
      if (at > through) break;
      found = at;
    }
    if (found !== null) return found;
    if (from <= floor || span > SEARCH_DAYS * DAY_MS) return null;
  }
}

/** The occurrences in `(after, through]`, the first `limit` of them; `truncated` says there are more. */
export function occurrencesBetween(
  recurrence: Recurrence,
  after: number,
  through: number,
  limit: number,
): { times: number[]; truncated: boolean } {
  const times: number[] = [];
  for (const at of occurrencesAfter(recurrence, after)) {
    if (at > through) break;
    if (times.length >= limit) return { times, truncated: true };
    times.push(at);
  }
  return { times, truncated: false };
}

/** How many occurrences fall in `(after, through]`, counted up to `cap` (an expression that runs every minute has thousands). */
export function countOccurrences(
  recurrence: Recurrence,
  after: number,
  through: number,
  cap: number,
): { count: number; capped: boolean } {
  let count = 0;
  for (const at of occurrencesAfter(recurrence, after)) {
    if (at > through) break;
    if (count >= cap) return { count, capped: true };
    count++;
  }
  return { count, capped: false };
}
