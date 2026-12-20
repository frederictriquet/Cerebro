import type { Project } from '../../../shared/types.ts';
import { Modal } from '../Dialog.tsx';
import { PullReport, usePullOperation } from '../GitActions.tsx';

function PullLine({ project, onSettled }: { project: Project; onSettled: () => void }) {
  const pull = usePullOperation(project.id, onSettled);
  return (
    <section className="git-pull-line" aria-label={`Pull de ${project.name}`}>
      <h3>{project.name}</h3>
      <PullReport pull={pull} />
    </section>
  );
}

/**
 * [SPEC-UI-8] « Tout tirer »: one dialog that starts the pull of every repository it is given (the caller keeps those
 * with commits to pull and a pull that is not blocked) and reports each of them. The repositories are independent, so
 * the pulls run together.
 */
export function PullAllDialog({
  projects,
  onSettled,
  onClose,
}: {
  projects: readonly Project[];
  onSettled: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title="Tout tirer" onClose={onClose}>
      <div className="automatic-commit git-pull-all">
        {projects.map((project) => (
          <PullLine key={project.id} project={project} onSettled={onSettled} />
        ))}
        <div className="row-actions">
          <button type="button" className="btn" onClick={onClose}>
            Fermer
          </button>
        </div>
      </div>
    </Modal>
  );
}
