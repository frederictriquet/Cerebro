import type { Project } from '../../shared/types.ts';

// [SPEC-UI-15] Data of the search pickers that replace the drop-down lists of the desktop.

export interface PickerItem {
  id: string;
  label: string;
  /** Second, muted column: a path, a status, a date. */
  detail?: string;
  /** Color dot, for a project; null: a project without color. */
  color?: string | null;
}

/** Items whose label or detail contains every word of the query, in their original order. */
export function filterPickerItems<T extends PickerItem>(items: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  return items.filter((item) => {
    const text = `${item.label} ${item.detail ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Projects as picker items: name, path and color; a paused project says so. */
export function projectPickerItems(
  projects: readonly Pick<Project, 'id' | 'name' | 'path' | 'color' | 'paused'>[],
): PickerItem[] {
  return projects.map((project) => ({
    id: project.id,
    label: project.paused ? `${project.name} (en pause)` : project.name,
    detail: project.path,
    color: project.color,
  }));
}
