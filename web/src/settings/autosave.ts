// [SPEC-UI-9] Rules of the settings that save by themselves: a choice at the click, a free text when the field is left.
// A setting that looks saved while it is not would be worse than a button: what a control shows always comes from the
// server's copy of the project, and a refused save is told next to the control.

const chains = new Map<string, Promise<void>>();

/**
 * Runs `task` once every task queued before it for the same key has settled, whatever their outcome. Two saves of one
 * project never overlap, so the answers reach the store in the order the changes were made. The caller still gets the
 * failure of its own task.
 */
export function enqueueSave<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();
  const result = previous.then(task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return result;
}

/** Resolves once every save already queued for the key has settled, whatever its outcome. */
export function settleSaves(key: string): Promise<void> {
  return enqueueSave(key, async () => undefined);
}

/**
 * Leaving a free-text field: nothing is sent when the text is the server's, and the field shows the server's value
 * again whatever the outcome. A save that failed leaves the stored value, a save that went through replaced it, and
 * the server may have normalized what was typed. Resolves to false when the save was refused: a window waiting on it
 * stays open, with the error in view.
 */
export async function saveDraft(
  draft: string,
  stored: string,
  save: (value: string) => Promise<boolean>,
  showStored: () => void,
): Promise<boolean> {
  if (draft === stored) return true;
  const saved = await save(draft);
  showStored();
  return saved;
}
