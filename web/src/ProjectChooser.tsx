import { useMemo } from 'react';
import { projectPickerItems } from './picker.ts';
import { go, scopeHash } from './route.ts';
import { SearchPicker } from './SearchPicker.tsx';
import { useStore } from './store.tsx';

/** Settings of the scope « Tous »: those of a project open from the search below ([SPEC-UI-9]). */
export function ProjectChooser() {
  const { projects } = useStore();
  const items = useMemo(() => projectPickerItems(projects), [projects]);
  return (
    <section className="card project-chooser" aria-label="Réglages">
      <h2>Réglages</h2>
      <p className="hint">
        Les réglages de la machine (Slack, son, notifications, Advisor, Trust, extensions, consommation) sont dans la
        barre d’état. Choisissez un projet pour ouvrir ses réglages.
      </p>
      <SearchPicker
        items={items}
        label="Projet"
        placeholder="Chercher un projet…"
        emptyText="Aucun projet correspondant."
        onPick={(item) => go(scopeHash(item.id, 'settings'))}
      />
    </section>
  );
}
