import { relativeTime } from '../format.ts';
import type { CouncilRun, Project } from '../../../shared/types.ts';

// [SPEC-UI-12] What the detail of the Council space shows: the form that convenes a council, or the report of one.
export type CouncilPick = { kind: 'new' } | { kind: 'run'; id: string };

export const NEW_COUNCIL: CouncilPick = { kind: 'new' };

/** The row picked; else the council the route names (`#/c/<id>`); else the form. */
export function councilSelection(picked: CouncilPick | null, routeCouncilId: string | undefined): CouncilPick {
  if (picked !== null) return picked;
  return routeCouncilId === undefined ? NEW_COUNCIL : { kind: 'run', id: routeCouncilId };
}

/** Where a council was held: outside any project, in a project that still exists, or in one that was deleted. */
export function councilPlace(
  run: Pick<CouncilRun, 'projectId'>,
  projects: readonly Pick<Project, 'id' | 'name'>[],
): string {
  if (run.projectId === null) return 'Hors projet';
  return projects.find((project) => project.id === run.projectId)?.name ?? 'Projet supprimé';
}

/**
 * Second line of a row: when, where and who. `projects` is given with the scope « Tous », whose rows span projects; the
 * rows of one project do not repeat it.
 */
export function councilRowMeta(
  run: Pick<CouncilRun, 'startedAt' | 'projectId' | 'advisors'>,
  now: number,
  projects: readonly Pick<Project, 'id' | 'name'>[] | null,
): string {
  return [
    relativeTime(run.startedAt, now),
    ...(projects === null ? [] : [councilPlace(run, projects)]),
    run.advisors.map((advisor) => advisor.name).join(' · '),
  ]
    .filter((part) => part !== '')
    .join(' · ');
}
