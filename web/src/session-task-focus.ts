// [SPEC-UI-5] Where the focus goes when a subtask leaves the list because its new status is hidden by the filter.

/**
 * The subtask whose status button takes the focus once `id` is gone from the visible rows `ids`: the next row, else the
 * previous one, null when `id` was the only one (the filter controls then take it).
 */
export function neighbourAfterHiding(ids: readonly string[], id: string): string | null {
  const index = ids.indexOf(id);
  if (index < 0) return null;
  return ids[index + 1] ?? ids[index - 1] ?? null;
}
