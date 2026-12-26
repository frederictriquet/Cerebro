import type { WorktreeView } from '../../../shared/worktrees.ts';
import { PickerField } from '../PickerField.tsx';
import { branchName, copyTitle, taskAtWork, type Journey, type WorktreeActions } from './model.ts';
import { Step } from './Step.tsx';

/** What the target field says: the branch, « dossier non ouvert » when no open folder holds it, or nothing chosen. */
export function targetLabel(view: Pick<WorktreeView, 'targetBranch' | 'targets'>): string {
  if (view.targetBranch === null) return 'Choisir une branche';
  const open = view.targets.some((target) => target.branch === view.targetBranch);
  return open ? branchName(view.targetBranch) : `${branchName(view.targetBranch)} (dossier non ouvert)`;
}

/** Step 3: merge the copy's commits into the chosen target branch. */
export function IntegrateStep({
  view,
  plan,
  target,
  disabled,
  integrateTitle,
  actions,
}: {
  view: WorktreeView;
  plan: Journey;
  target: string;
  disabled: boolean;
  integrateTitle: string;
  actions: WorktreeActions;
}) {
  return (
    <Step number={3} title={`Intégrer dans ${target}`} state={plan.integrate}>
      <div className="worktree-target">
        {/* [SPEC-UI-15] A search field, not a drop-down list; a div, not a label. */}
        <PickerField
          label="Branche cible"
          value={targetLabel(view)}
          items={view.targets.map((target) => ({
            id: target.branch,
            label: branchName(target.branch),
            detail: target.path,
          }))}
          disabled={disabled}
          title={`Branche cible de ${copyTitle(view)}`}
          placeholder="Chercher une branche…"
          emptyText="Aucune branche ne correspond."
          onPick={(item) => {
            if (item.id !== view.targetBranch) void actions.chooseTarget(view, item.id);
          }}
        />
      </div>
      {view.integration === 'integrated' && !view.ahead ? (
        <p>Tout le travail commité de la copie est dans {target}.</p>
      ) : view.ahead && view.mergeBlockers.length ? (
        <>
          <p>L’intégration attend :</p>
          <ul>
            {view.mergeBlockers.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </>
      ) : view.ahead ? (
        <p>
          {view.ahead === 1 ? 'Le commit sera intégré' : `Les ${view.ahead} commits seront intégrés`} par un merge dans{' '}
          {view.targetPath}.
        </p>
      ) : (
        <p>Aucun commit à intégrer : enregistrez d’abord le travail (étape 1).</p>
      )}
      {view.ahead ? (
        <button
          type="button"
          className={`btn ${view.mergeBlockers.length ? '' : 'primary'}`}
          disabled={disabled || taskAtWork(view) || view.mergeBlockers.length > 0}
          title={integrateTitle}
          onClick={() => void actions.prepare(view, 'merge')}
        >
          {view.taskRun?.status === 'to-validate' ? 'Valider' : `Intégrer dans ${target}`}
        </button>
      ) : null}
    </Step>
  );
}
