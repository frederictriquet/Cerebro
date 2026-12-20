// [SPEC-UI-15] The pinned session of a project opens when the home of that project (`#/p/<id>`) is reached from outside
// its scope, except when coming from that session. Moving between the spaces of the project never redirects.

export interface PinnedRedirectState {
  /** Project whose scope, in any of its spaces, is on screen. */
  shownProject: string | null;
  /** Arrival in a project scope, decided once the first snapshot has arrived. */
  arrival: { projectId: string; from: string | null } | null;
  /** Session shown before the current route, when that route is outside any project scope. */
  previousSession: string | null;
}

export const INITIAL_REDIRECT_STATE: PinnedRedirectState = { shownProject: null, arrival: null, previousSession: null };

export interface PinnedRedirectInput {
  /** Project of the route scope, null outside a project scope. */
  projectId: string | null;
  /** Whether the route is the home of that project, not one of its other spaces. */
  atHome: boolean;
  /** Session of a session route, null otherwise. */
  sessionId: string | null;
  /** Whether the first snapshot has arrived. */
  loaded: boolean;
  sessions: readonly { id: string; projectId: string; pinned: boolean }[];
}

/** One step of the redirect: the next state and the session to open in place of the route, if any. */
export function stepPinnedRedirect(
  state: PinnedRedirectState,
  { projectId, atHome, sessionId, loaded, sessions }: PinnedRedirectInput,
): { state: PinnedRedirectState; target: string | null } {
  if (projectId === null) {
    return { state: { shownProject: null, arrival: null, previousSession: sessionId }, target: null };
  }
  let { shownProject, arrival, previousSession } = state;
  if (shownProject !== projectId) {
    shownProject = projectId;
    arrival = { projectId, from: previousSession };
    previousSession = null;
  }
  if (arrival === null || !loaded) return { state: { shownProject, arrival, previousSession }, target: null };
  const pending = arrival;
  const pinned = atHome
    ? sessions.find((session) => session.projectId === pending.projectId && session.pinned)
    : undefined;
  return {
    state: { shownProject, arrival: null, previousSession },
    target: pinned !== undefined && pinned.id !== pending.from ? pinned.id : null,
  };
}
