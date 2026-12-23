import { useMemo, useState } from 'react';
import { Modal } from '../Dialog.tsx';
import { useMachineName } from '../MachineSwitcher.tsx';
import { NewSessionForm } from '../NewSessionForm.tsx';
import { go } from '../route.ts';
import { projectPickerItems } from '../picker.ts';
import { SearchPicker } from '../SearchPicker.tsx';
import { useStore } from '../store.tsx';
import { WorkspaceModeControl } from '../WorkspaceModeControl.tsx';

/**
 * [SPEC-UI-10] Window of « + Session »: the form of the scope's project; with the scope « Tous », it starts with a
 * search field over the projects. `initialPrompt` is the text that the palette brings ([SPEC-UI-11], « Nouvelle session
 * avec ce texte… »): it fills the field in place of the draft of the project, which stays as it is, and nothing is
 * launched until the user launches.
 */
export function NewSessionWindow({
  projectId,
  initialPrompt,
  onClose,
}: {
  projectId: string | null;
  initialPrompt?: string;
  onClose: () => void;
}) {
  const { projects, createSession } = useStore();
  const [chosen, setChosen] = useState(projectId);
  const project = projects.find((candidate) => candidate.id === chosen);
  const items = useMemo(() => projectPickerItems(projects), [projects]);
  const machineName = useMachineName();

  return (
    <Modal
      title="Nouvelle session"
      help={
        project === undefined
          ? undefined
          : 'Agent, modèle, effort, mode et dossier sont enregistrés pour ce projet à chaque clic : Réglages › Sessions par défaut montre les mêmes valeurs.'
      }
      onClose={onClose}
      head={
        project === undefined ? undefined : (
          <>
            <span className="window-head-project">
              {project.color === null ? null : (
                <span className="window-head-swatch" style={{ background: project.color }} aria-hidden="true" />
              )}
              {project.name}
            </span>
            <span className="window-head-machine">{machineName}</span>
            <kbd className="window-head-key">Échap</kbd>
          </>
        )
      }
    >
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
          {...(initialPrompt === undefined ? { draftKey: `project.${project.id}` } : { initialPrompt })}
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
