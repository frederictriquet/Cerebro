/** [SPEC-UI-11] Shown while G waits for its letter: the only sign that the key was taken, and the list of what follows. */
export function ShortcutHint() {
  return (
    <div className="shortcut-hint" role="status">
      <kbd>G</kbd> puis <kbd>A</kbd> Agenda · <kbd>T</kbd> Tâches · <kbd>C</kbd> Carte · <kbd>G</kbd> Git
    </div>
  );
}
