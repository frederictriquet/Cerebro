import type { Session } from '../../../shared/types.ts';

// [SPEC-PL-8] « Confier à une session »: the sessions an epic can be handed to. The server holds the last word (a session
// that belongs to a sub-task or already works an epic is refused with its reason); this is what is worth offering.

/** The sessions of the epic's project that are still alive, the ones the owner works in first. */
export function entrustCandidates(sessions: readonly Session[], projectId: string): Session[] {
  return sessions
    .filter((session) => session.projectId === projectId && session.status !== 'exited')
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
