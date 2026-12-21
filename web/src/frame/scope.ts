import { attentionCounts } from '../format.ts';
import { scopeHash, type Route, type Space } from '../route.ts';
import type { Project, Session } from '../../../shared/types.ts';

// [SPEC-UI-1] [SPEC-UI-15] What the frame derives from a route: the scope (every project, or one) and the rail item.

/** The home or one space of the rail. */
export type RailItem = 'home' | Space;

/** The space a route shows (a council run opens in Council); undefined for the home and for a session. */
export function routeSpace(route: Route): Space | undefined {
  if (route.kind === 'council') return 'council';
  return route.kind === 'home' || route.kind === 'project' ? route.space : undefined;
}

/** Project of the route or of the open session; null for the home of every project and for a council run. */
export function routeProjectId(route: Route, sessions: readonly Pick<Session, 'id' | 'projectId'>[]): string | null {
  if (route.kind === 'project') return route.projectId;
  if (route.kind === 'session') return sessions.find((session) => session.id === route.sessionId)?.projectId ?? null;
  return null;
}

/** Rail item lit by a route: a session belongs to Sessions and a council run to Council. */
export function routeRailItem(route: Route): RailItem {
  if (route.kind === 'session') return 'sessions';
  if (route.kind === 'council') return 'council';
  return route.space ?? 'home';
}

/**
 * Projects that have a tab in the top bar, in the order shown: a paused project only while it is the open scope.
 * ⌘1 to ⌘9 ([SPEC-UI-11]) count these tabs.
 */
export function visibleProjects<P extends Pick<Project, 'id' | 'paused'>>(
  projects: readonly P[],
  activeProjectId: string | null,
): P[] {
  return projects.filter((project) => !project.paused || project.id === activeProjectId);
}

/** Hash of a rail item in a scope. */
export function railHash(projectId: string | null, item: RailItem): string {
  return scopeHash(projectId, item === 'home' ? undefined : item);
}

/** Hash opened by a scope tab: the same space in the other scope, or that scope's home from a session. */
export function scopeTabHash(route: Route, projectId: string | null): string {
  return scopeHash(projectId, routeSpace(route));
}

/** Sessions that stop for the user, within the scope: the badge of the Sessions item and the bell. */
export function scopeAttention(
  sessions: readonly Session[],
  projectId: string | null,
): { total: number; waiting: number } {
  return attentionCounts(projectId === null ? sessions : sessions.filter((session) => session.projectId === projectId));
}
