import type { Project } from '../../../shared/types.ts';
import type { ProjectPatch } from '../store.tsx';

// [SPEC-UI-9] Pure rules of the « Général » and « Copies de travail » cards.

export const PROJECT_COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#0090ff', '#6e56cf', '#d6409f'];

/** Colour the custom field shows while the project has none. */
export const NO_COLOR_FIELD = '#888888';

export type IdentityChange =
  { kind: 'unchanged' } | { kind: 'invalid'; message: string } | { kind: 'patch'; patch: ProjectPatch };

/** What the « Enregistrer » of the name and folder sends: only what changed, trimmed. */
export function identityChange(project: Pick<Project, 'name' | 'path'>, name: string, path: string): IdentityChange {
  const nextName = name.trim();
  const nextPath = path.trim();
  if (nextName === project.name && nextPath === project.path) return { kind: 'unchanged' };
  if (nextName === '' || nextPath === '') return { kind: 'invalid', message: 'Le nom et le dossier sont requis' };
  const patch: ProjectPatch = {};
  if (nextName !== project.name) patch.name = nextName;
  if (nextPath !== project.path) patch.path = nextPath;
  return { kind: 'patch', patch };
}

export const regenerablePathsText = (paths: readonly string[]): string => paths.join('\n');

/** One path per line, blank lines dropped. */
export function parseRegenerablePaths(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}
