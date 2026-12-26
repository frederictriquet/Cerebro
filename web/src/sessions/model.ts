import { isDormant } from '../../../shared/sessions.ts';
import type { Epic, Session, SessionEpic } from '../../../shared/types.ts';
import { attentionCounts, needsAttention } from '../format.ts';
import { sessionEpic } from '../session-groups.ts';

// [SPEC-UI-5] The Sessions list and the « Sessions » panel of the home: what part of the list a session belongs to,
// the epic groups with the counters they show folded, and the « Suivi » column. The store gives the sessions in
// creation order, most recent first, and the list keeps that order: a session only moves when its state moves it to
// another part, never because its activity changed.

/**
 * The part of the list a session is in, by what the user has to do about it. « À traiter » is what the bell counts
 * (`needsAttention`, [SPEC-UI-3]), whatever the age of the session: a session waiting for an answer, a finished turn
 * not read yet, findings to import. The others are in progress, idle or dormant.
 */
export type SessionBucket = 'attention' | 'running' | 'inactive' | 'dormant';

/**
 * [SPEC-PL-7] The session of a sub-task, closed by Cerebro when it ended: the task keeps it to be opened, the lists do not
 * show it and a purge does not take it.
 */
export function isClosedSubtaskSession(session: Session): boolean {
  return session.subtaskId !== null && session.status === 'exited';
}

/** The sessions of the lists, and of every count of sessions: a count is the number of lines it leads to. */
export function listedSessions(sessions: readonly Session[]): Session[] {
  return sessions.filter((session) => !isClosedSubtaskSession(session));
}

export function sessionBucket(session: Session, now: number): SessionBucket {
  if (needsAttention(session)) return 'attention';
  if (isDormant(session, now)) return 'dormant';
  if (session.status === 'starting' || session.status === 'running') return 'running';
  return 'inactive';
}

/** Counters of an epic group, shown when it is folded. `attention` follows the bell; `questions` is part of it. */
export interface EpicCounters {
  running: number;
  attention: number;
  questions: number;
  pendingFindings: number;
}

export interface EpicGroupModel {
  epic: SessionEpic;
  projectId: string;
  sessions: Session[];
  counters: EpicCounters;
}

export interface SessionSections {
  attention: Session[];
  running: Session[];
  epics: EpicGroupModel[];
  inactive: Session[];
  dormant: Session[];
}

export function epicCounters(sessions: readonly Session[]): EpicCounters {
  const { total, waiting, pendingFindings } = attentionCounts(sessions);
  return {
    running: sessions.filter((session) => session.status === 'starting' || session.status === 'running').length,
    attention: total,
    questions: waiting,
    pendingFindings,
  };
}

/** Sessions of an epic grouped as the list shows them; the others are returned apart. Both keep the order given. */
export function splitEpicGroups(
  sessions: readonly Session[],
  epics: readonly Epic[],
): { groups: EpicGroupModel[]; loose: Session[] } {
  const groups = new Map<string, EpicGroupModel>();
  const loose: Session[] = [];
  for (const session of sessions) {
    const epic = sessionEpic(session, epics);
    if (epic === null) {
      loose.push(session);
      continue;
    }
    const key = JSON.stringify([session.projectId, epic.id]);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, {
        epic,
        projectId: session.projectId,
        sessions: [session],
        counters: { running: 0, attention: 0, questions: 0, pendingFindings: 0 },
      });
    } else {
      group.sessions.push(session);
    }
  }
  for (const group of groups.values()) group.counters = epicCounters(group.sessions);
  return { groups: [...groups.values()], loose };
}

/** [SPEC-UI-5] À traiter, En cours, groupes d'epic, Inactives, En sommeil. */
export function sessionSections(sessions: readonly Session[], epics: readonly Epic[], now: number): SessionSections {
  const { groups, loose } = splitEpicGroups(listedSessions(sessions), epics);
  const part = (bucket: SessionBucket): Session[] => loose.filter((session) => sessionBucket(session, now) === bucket);
  return {
    attention: part('attention'),
    running: part('running'),
    epics: groups,
    inactive: part('inactive'),
    dormant: part('dormant'),
  };
}

/**
 * A group is open at first when one of its sessions still lives or needs the user; a group whose sessions are all
 * stopped and without attention starts folded (the choice is then kept per browser and machine).
 */
export function epicGroupOpenByDefault(sessions: readonly Session[]): boolean {
  return sessions.some((session) => session.status !== 'exited' || needsAttention(session));
}

/** What « Purger » deletes in the sessions given: dormant ones the server would delete (not protected, no open subtask). */
export function purgeable(sessions: readonly Session[], now: number): Session[] {
  return sessions.filter(
    (session) =>
      !session.protected && session.openSubtasks === 0 && isDormant(session, now) && !isClosedSubtaskSession(session),
  );
}

/** Sessions the « Sessions » panel of the home shows for a tab: the active ones, the dormant ones, all of them. */
export type SessionsFilter = 'active' | 'dormant' | 'all';

export function filterSessions(sessions: readonly Session[], filter: SessionsFilter, now: number): Session[] {
  const shown = listedSessions(sessions);
  if (filter === 'all') return shown;
  return shown.filter((session) => (sessionBucket(session, now) === 'dormant') === (filter === 'dormant'));
}

/**
 * [SPEC-UI-5] The reduced list of the session view: what the scope holds, only what stops the user, or everything
 * but the dormant sessions.
 */
export type SessionListFilter = 'attention' | 'active' | 'all';

export const SESSION_LIST_FILTERS: readonly SessionListFilter[] = ['attention', 'active', 'all'];

export function parseSessionListFilter(raw: string | null): SessionListFilter {
  return SESSION_LIST_FILTERS.find((filter) => filter === raw) ?? 'all';
}

export function filterSessionList(sessions: readonly Session[], filter: SessionListFilter, now: number): Session[] {
  if (filter === 'attention') return sessions.filter(needsAttention);
  if (filter === 'active') return sessions.filter((session) => !isDormant(session, now));
  return [...sessions];
}

/**
 * The « Suivi » column: the subtasks done over the subtasks that are not cancelled. A machine that does not serve
 * `Session.subtasks` only tells how many are open.
 */
export type Suivi = { kind: 'ratio'; done: number; total: number } | { kind: 'open'; open: number } | { kind: 'none' };

export function sessionSuivi(session: Pick<Session, 'subtasks' | 'openSubtasks'>): Suivi {
  if (session.subtasks !== undefined) {
    return session.subtasks.total > 0
      ? { kind: 'ratio', done: session.subtasks.done, total: session.subtasks.total }
      : { kind: 'none' };
  }
  return session.openSubtasks > 0 ? { kind: 'open', open: session.openSubtasks } : { kind: 'none' };
}

/** « 3/5 », « 2 ouvertes » or « — », as the column writes it. */
export function suiviLabel(suivi: Suivi): string {
  if (suivi.kind === 'ratio') return `${suivi.done}/${suivi.total}`;
  if (suivi.kind === 'open') return suivi.open > 1 ? `${suivi.open} ouvertes` : '1 ouverte';
  return '—';
}

/** Share of the bar of the « Suivi » column, from 0 to 1; no bar when only the open count is known. */
export function suiviProgress(suivi: Suivi): number | null {
  return suivi.kind === 'ratio' ? suivi.done / suivi.total : null;
}

/** Activity column: « à l'instant », « 4 min », « 3 h », « 2 j » (the long form is in the tooltip). */
export function shortRelativeTime(ts: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - ts) / 1000));
  if (seconds < 45) return 'à l’instant';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.round(hours / 24)} j`;
}
