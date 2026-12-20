import { attentionCounts } from '../format.ts';
import { scopeHash, type Route, type Space } from '../route.ts';
import type { Session } from '../../../shared/types.ts';

// [SPEC-UI-1] [SPEC-UI-15] What the frame derives from a route: the scope (every project, or one) and the rail item.

/** Spaces that have a screen: `agenda` and `topics` are routed but get theirs with the Agenda and Topics spaces. */
export const SCREENS: readonly Space[] = ['sessions', 'tasks', 'git', 'council', 'stats', 'settings'];

/** The home or one space of the rail. */
export type RailItem = 'home' | Space;

/** The space a route shows; undefined for the home, a session or a council run. */
export function routeSpace(route: Route): Space | undefined {
  return route.kind === 'home' || route.kind === 'project' ? route.space : undefined;
}

/** The space to render: a routed space without a screen yet shows the home. */
export function screenSpace(route: Route): Space | undefined {
  const space = routeSpace(route);
  return space !== undefined && SCREENS.includes(space) ? space : undefined;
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
