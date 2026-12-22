import { useEffect, useState } from 'react';
import type { Project } from '../../shared/types.ts';

// [SPEC-UI-1] [SPEC-UI-15] Spaces of the rail other than the home. The `kind` of a route says its scope (`home`: every
// project, `project`: one project) and `space` its screen; without a space, the screen is the home. The mobile view
// keeps reading `kind` alone.
export const SPACES = ['sessions', 'tasks', 'agenda', 'topics', 'git', 'council', 'stats', 'settings'] as const;
export type Space = (typeof SPACES)[number];

export type Route =
  | { kind: 'home'; space?: Space; topicId?: string }
  | { kind: 'project'; projectId: string; space?: Space; taskId?: string; topicId?: string }
  | { kind: 'session'; sessionId: string; panel?: 'findings' }
  | { kind: 'council'; councilId: string };

export function isSpace(value: string | undefined): value is Space {
  return SPACES.some((space) => space === value);
}

/** Hash of a screen within a scope: `#/`, `#/git`, `#/p/<id>` (home of a project), `#/p/<id>/git`. */
export function scopeHash(projectId: string | null, space?: Space): string {
  if (projectId === null) return space === undefined ? '#/' : `#/${space}`;
  const base = `#/p/${encodeURIComponent(projectId)}`;
  return space === undefined ? base : `${base}/${space}`;
}

/** [SPEC-UI-15] A task of a project, selected in its Tâches space: `#/p/<projectId>/tasks/<taskId>`. */
export function taskHash(projectId: string, taskId: string): string {
  return `${scopeHash(projectId, 'tasks')}/${encodeURIComponent(taskId)}`;
}

/** [SPEC-TP-7] A topic, selected in the Topics space: `#/topics/<topicId>`, `#/p/<projectId>/topics/<topicId>`. */
export function topicHash(projectId: string | null, topicId: string): string {
  return `${scopeHash(projectId, 'topics')}/${encodeURIComponent(topicId)}`;
}

const MACHINE_ID = /^[a-z0-9-]{1,32}$/;

function hashParts(hash: string): string[] {
  return hash
    .replace(/^#/, '')
    .split('/')
    .filter((part) => part.length > 0);
}

function machineIdFromParts(parts: string[]): string | null {
  const id = parts[0] === 'm' ? parts[1] : undefined;
  if (id === undefined || id === 'local' || !MACHINE_ID.test(id)) return null;
  return id;
}

export function parseMachine(hash: string): string | null {
  return machineIdFromParts(hashParts(hash));
}

export function parseHash(hash: string): Route {
  const parts = hashParts(hash);
  const machine = machineIdFromParts(parts);
  const routeParts = machine === null ? parts : parts.slice(2);
  if (routeParts[0] === 'p' && routeParts[1] !== undefined && routeParts[1].length > 0) {
    const space = routeParts[2];
    const item = routeParts[3];
    return {
      kind: 'project',
      projectId: decodeURIComponent(routeParts[1]),
      ...(isSpace(space) ? { space } : {}),
      ...(space === 'tasks' && item !== undefined ? { taskId: decodeURIComponent(item) } : {}),
      ...(space === 'topics' && item !== undefined ? { topicId: decodeURIComponent(item) } : {}),
    };
  }
  if (routeParts[0] === 's' && routeParts[1] !== undefined && routeParts[1].length > 0) {
    return {
      kind: 'session',
      sessionId: decodeURIComponent(routeParts[1]),
      ...(routeParts[2] === 'findings' ? { panel: 'findings' as const } : {}),
    };
  }
  if (routeParts[0] === 'c' && routeParts[1] !== undefined && routeParts[1].length > 0) {
    return { kind: 'council', councilId: decodeURIComponent(routeParts[1]) };
  }
  const space = routeParts[0];
  if (space === 'topics' && routeParts[1] !== undefined) {
    return { kind: 'home', space, topicId: decodeURIComponent(routeParts[1]) };
  }
  return isSpace(space) ? { kind: 'home', space } : { kind: 'home' };
}

function assignHash(hash: string): void {
  if (window.location.hash === hash) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  window.location.hash = hash;
}

export function href(path: string): string {
  const hash = path.startsWith('#') ? path : `#${path}`;
  const machine = parseMachine(window.location.hash);
  if (machine === null || hash.startsWith('#/m/')) return hash;
  const rest = hash.slice(1);
  if (rest === '' || rest === '/') return `#/m/${machine}/`;
  return `#/m/${machine}${rest.startsWith('/') ? rest : `/${rest}`}`;
}

export function go(path: string): void {
  assignHash(href(path));
}

/**
 * Hash ouvert en basculant sur la machine `id` (null : locale) : son projet épinglé, sinon son accueil.
 * `projects` : dernier état connu de la machine, absent tant que sa surveillance n'a pas reçu de snapshot.
 */
export function machineHash(
  id: string | null,
  projects?: readonly (Pick<Project, 'id' | 'pinned'> & { paused?: boolean })[],
): string {
  const home = id === null || id === 'local' ? '#/' : `#/m/${id}/`;
  const pinned = projects?.find((project) => project.pinned && !project.paused);
  return pinned === undefined ? home : `${home}p/${encodeURIComponent(pinned.id)}`;
}

export function goMachine(
  id: string | null,
  projects?: readonly (Pick<Project, 'id' | 'pinned'> & { paused?: boolean })[],
): void {
  assignHash(machineHash(id, projects));
}

// replaceState ne déclenche pas hashchange : cet événement resynchronise les hooks du routeur
// sans réveiller les écouteurs hashchange, réservés aux navigations.
const ROUTE_REPLACED = 'cerebro:route-replaced';

export function replaceRoute(path: string): void {
  const hash = href(path);
  if (window.location.hash === hash) return;
  window.history.replaceState(window.history.state, '', hash);
  window.dispatchEvent(new Event(ROUTE_REPLACED));
}

function useHashState<T>(read: (hash: string) => T): T {
  const [state, setState] = useState(() => ({ hash: window.location.hash, value: read(window.location.hash) }));
  useEffect(() => {
    const sync = (): void => {
      setState({ hash: window.location.hash, value: read(window.location.hash) });
    };
    window.addEventListener('hashchange', sync);
    window.addEventListener(ROUTE_REPLACED, sync);
    // Rattrape un changement survenu entre le rendu et l'abonnement : la redirection de la vue mobile, montée
    // après le premier snapshot, part d'un effet de layout, avant ces écouteurs.
    setState((prev) =>
      prev.hash === window.location.hash ? prev : { hash: window.location.hash, value: read(window.location.hash) },
    );
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener(ROUTE_REPLACED, sync);
    };
  }, [read]);
  return state.value;
}

export function useRoute(): Route {
  return useHashState(parseHash);
}

export function useMachine(): string | null {
  return useHashState(parseMachine);
}
