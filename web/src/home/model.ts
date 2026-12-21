import type { CalendarEvent, PipelineWatchInfo, PipelineWatchList } from '../../../shared/machine.ts';
import type { Project, Session } from '../../../shared/types.ts';
import { countdown } from '../calendar.ts';
import { attentionCounts } from '../format.ts';
import { failingTargets, latestTargets, targetsOfSessions, type CiTarget } from '../git/ci.ts';
import { sessionBucket } from '../sessions/model.ts';

// [SPEC-UI-4] What the indicator strip and the panels of the home read from the data the machine serves. Whatever
// has no source yet (indicators « en file », « à trancher », « exécutions restantes », « topics enrichis ») is not
// computed here: the frame does not show an element before the lot that creates its data. « copies à intégrer »
// counts `copiesToIntegrate` (`web/src/git/copies.ts`) and « pipelines en échec » `failingPipelines`, below.

/** The numbers of the strip. Each one counts the lines of the list it leads to. */
export interface HomeIndicators {
  /** Sessions starting or working that nothing stops. */
  running: number;
  /** Sessions the bell counts, and how many of them wait for a permission or an answer. */
  attention: number;
  questions: number;
  /** Idle or ended sessions that are not dormant and need nothing. */
  inactive: number;
}

/** The sessions are given already restricted to the scope. Dormant sessions have no indicator. */
export function homeIndicators(sessions: readonly Session[], now: number): HomeIndicators {
  const { total, waiting } = attentionCounts(sessions);
  let running = 0;
  let inactive = 0;
  for (const session of sessions) {
    const bucket = sessionBucket(session, now);
    if (bucket === 'running') running += 1;
    else if (bucket === 'inactive') inactive += 1;
  }
  return { running, attention: total, questions: waiting, inactive };
}

/**
 * [SPEC-UI-4] [SPEC-UI-8] The pipelines the strip counts as failing: the targets whose most recent watch ended in
 * failure less than 48 hours ago, followed by the sessions of the scope (every target for « Tous »), the latest first.
 * The CI column of the repositories reads the same targets.
 */
export function failingPipelines(
  list: PipelineWatchList | null,
  sessions: readonly Session[],
  projectId: string | null,
  now: number,
): CiTarget[] {
  const targets = latestTargets(list, now);
  if (projectId === null) return failingTargets(targets);
  const ids = new Set(sessions.filter((session) => session.projectId === projectId).map((session) => session.id));
  return failingTargets(targetsOfSessions(targets, ids));
}

/** « Sessions » panel: the most recently active first. */
export function byActivity(sessions: readonly Session[]): Session[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
}

export interface AgendaDay {
  /** « Demain », « jeudi 24 décembre ». */
  label: string;
  events: CalendarEvent[];
}

/** « Aujourd'hui » panel: the meetings of the day, then those of the next 48 hours. */
export interface AgendaPlan {
  today: CalendarEvent[];
  following: AgendaDay[];
}

const DAY_MS = 86_400_000;

/**
 * How far ahead the plan looks. The machine reads the calendar further ([SPEC-AG-1]); the panel and the list keep the
 * former 48 hours until the Agenda screen and the panel are rebuilt ([SPEC-AG-6]).
 */
export const PLAN_AHEAD_MS = 48 * 3_600_000;

export function startOfDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function dayLabel(day: number, today: number): string {
  // Rounded: a day is 23 or 25 hours long when the clock changes.
  const offset = Math.round((day - today) / DAY_MS);
  if (offset === 1) return 'Demain';
  return new Date(day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}

/**
 * Events not ended yet that start within `PLAN_AHEAD_MS`, sorted by start. A meeting in progress belongs to today, even
 * when it started the day before. The following days are at most two.
 */
export function agendaPlan(events: readonly CalendarEvent[], now: number): AgendaPlan {
  const today = startOfDay(now);
  const days = new Map<number, CalendarEvent[]>();
  const sorted = [...events].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const event of sorted) {
    if (event.end <= now || event.start >= now + PLAN_AHEAD_MS) continue;
    const day = event.start <= now ? today : startOfDay(event.start);
    days.set(day, [...(days.get(day) ?? []), event]);
  }
  const following = [...days]
    .filter(([day]) => day > today)
    .sort(([a], [b]) => a - b)
    .map(([day, list]) => ({ label: dayLabel(day, today), events: list }));
  return { today: days.get(today) ?? [], following };
}

/** Within the hour the row counts down; a meeting in progress says so. */
const SOON_MS = 60 * 60_000;

export function eventPhase(event: CalendarEvent, now: number): { label: string; tone: 'current' | 'soon' } | null {
  if (event.start <= now) return { label: 'en cours', tone: 'current' };
  if (event.start - now <= SOON_MS) return { label: countdown(event.start, now), tone: 'soon' };
  return null;
}

/** A project of the scope with commits to pull (`GET /api/projects/git`, already read for the scope tabs). */
export interface BehindRow {
  project: Pick<Project, 'id' | 'name' | 'color'>;
  behind: number;
}

export function behindRows(
  projects: readonly Project[],
  behind: Readonly<Record<string, number>>,
  projectId: string | null,
): BehindRow[] {
  return projects
    .filter((project) => (projectId === null || project.id === projectId) && !project.paused)
    .map((project) => ({ project, behind: behind[project.id] ?? 0 }))
    .filter((row) => row.behind > 0);
}

/** The pipelines followed by the sessions of the scope. */
export function scopedWatches(
  watches: readonly PipelineWatchInfo[],
  sessions: readonly Session[],
  projectId: string | null,
): PipelineWatchInfo[] {
  if (projectId === null) return [...watches];
  const ids = new Set(sessions.filter((session) => session.projectId === projectId).map((session) => session.id));
  return watches.filter((watch) => ids.has(watch.sessionId));
}
