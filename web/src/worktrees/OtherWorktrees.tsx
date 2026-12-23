import type { WorktreeView } from '../../../shared/worktrees.ts';
import { plural } from '../format.ts';
import { Help } from '../Help.tsx';
import { branchName } from './model.ts';
import { WorktreeDiffs } from './WorktreeDiffs.tsx';

/** The project's main folder and the Git copies Cerebro cannot attribute to a conversation. */
export function OtherWorktrees({
  other,
  showProject,
  onCommit,
}: {
  other: WorktreeView[];
  showProject: boolean;
  onCommit: (view: WorktreeView) => void;
}) {
  return (
    <details className="worktrees-other">
      <summary>
        <Help text="Le dossier principal se traite avec « Commit / push du projet ». Les copies non associées restent visibles ici pour retrouver leur contenu.">
          Dossier principal et autres copies Git
        </Help>{' '}
        ({other.length})
      </summary>
      {other.map((view) => (
        <details className="worktree-other" key={view.id}>
          <summary>
            <Help
              text={
                view.primary
                  ? 'C’est le dossier utilisé par le projet et les conversations historiques. Il n’a pas à être intégré dans lui-même.'
                  : 'Les données de création de cette copie ne sont pas disponibles. Cerebro ne peut ni attribuer son contenu à une conversation, ni la retirer automatiquement.'
              }
            >
              {view.primary ? 'Dossier principal du projet' : 'Copie sans conversation identifiée'}
            </Help>
            {showProject ? ` · ${view.projectName}` : ''} ·{' '}
            {view.dirty === null ? 'état non lu' : plural(view.dirty, 'fichier modifié', 'fichiers modifiés')}
          </summary>
          <p className="path">{view.path}</p>
          <p className="meta">Branche : {branchName(view.branch ?? view.expectedBranch)}</p>
          {view.error ? <p className="form-error">{view.error}</p> : null}
          {!view.primary ? <WorktreeDiffs view={view} /> : null}
          {view.primary && view.projectExists && view.projectId ? (
            <button type="button" className="btn" onClick={() => onCommit(view)}>
              Commit / push du projet
            </button>
          ) : null}
        </details>
      ))}
    </details>
  );
}
