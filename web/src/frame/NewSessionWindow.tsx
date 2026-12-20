import { useMemo, useState } from 'react';
import { Modal } from '../Dialog.tsx';
import { NewSessionForm } from '../NewSessionForm.tsx';
import { go } from '../route.ts';
import { projectPickerItems } from '../picker.ts';
import { SearchPicker } from '../SearchPicker.tsx';
import { useStore } from '../store.tsx';
import { WorkspaceModeControl } from '../WorkspaceModeControl.tsx';

/**
 * [SPEC-UI-10] Window of « + Session »: the form of the scope's project; with the scope « Tous », it starts with a
 * search field over the projects.
 */
export function NewSessionWindow({ projectId, onClose }: { projectId: string | null; onClose: () => void }) {
  const { projects, createSession } = useStore();
  const [chosen, setChosen] = useState(projectId);
  const project = projects.find((candidate) => candidate.id === chosen);
  const items = useMemo(() => projectPickerItems(projects), [projects]);

  return (
    <Modal title={project === undefined ? 'Nouvelle session' : `Nouvelle session · ${project.name}`} onClose={onClose}>
      {project === undefined ? (
        <SearchPicker
          items={items}
          label="Projet de la session"
          placeholder="Chercher un projet…"
          emptyText="Aucun projet correspondant."
          autoFocus
          onPick={(item) => setChosen(item.id)}
        />
      ) : (
        <NewSessionForm
          key={project.id}
          className="bare"
          projectId={project.id}
          draftKey={`project.${project.id}`}
          autoFocus
          extraChoices={
            <div className="tuning" key={`workspace-${project.id}`}>
              <span className="field-label">Dossier</span>
              <WorkspaceModeControl project={project} />
            </div>
          }
          onLaunch={async (spec) => {
            const session = await createSession(project.id, spec);
            onClose();
            go(`#/s/${session.id}`);
          }}
          onCancel={onClose}
        />
      )}
    </Modal>
  );
}
