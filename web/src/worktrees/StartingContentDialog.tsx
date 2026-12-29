import { useEffect, useState } from 'react';
import { normalizeMode, parseSession } from '../../../shared/types.ts';
import {
  parseStartingContentDiscard,
  parseStartingContentPlan,
  type StartingContentDiscard,
  type StartingContentPlan,
  type StartingContentStep,
  type WorktreeView,
} from '../../../shared/worktrees.ts';
import { ActivityStatus } from '../ActivityStatus.tsx';
import { apiParsed } from '../api.ts';
import { useAsyncAction } from '../async-action.ts';
import { Modal } from '../Dialog.tsx';
import { AGENT_LABEL, errorMessage, MODE_CHIP, plural } from '../format.ts';
import { useStore } from '../store.tsx';
import { branchName, copyTitle, needsReading, originLabel, startingAdvice, type Resolver } from './model.ts';

const ACTION_LABEL: Record<StartingContentStep['action'], string> = {
  restore: 'changements recopiés retirés',
  separate: 'changements recopiés retirés, travail fait dans la copie gardé',
  settle: 'gardé tel quel, sans changement recopié restant',
  keep: 'à examiner',
};
function PlanStep({
  step,
  target,
  confirmed,
  disabled,
  onConfirm,
}: {
  step: StartingContentStep;
  target: string;
  confirmed: boolean;
  disabled: boolean;
  onConfirm: (step: StartingContentStep, checked: boolean) => void;
}) {
  return (
    <li>
      <code>{step.path}</code> : {ACTION_LABEL[step.action]}
      <div className="meta">Changements recopiés : {originLabel(step.origin, target)}</div>
      {step.reason ? <div className={needsReading(step) ? 'worktree-warning' : 'meta'}>{step.reason}</div> : null}
      {step.diff ? (
        <details>
          <summary>{step.action === 'keep' ? 'Changements non commités' : 'Travail gardé'}</summary>
          <pre>{step.diff}</pre>
        </details>
      ) : null}
      {step.action === 'keep' && step.state === 'mixed' && step.version ? (
        <label className="worktree-reviewed">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={disabled}
            onChange={(event) => onConfirm(step, event.target.checked)}
          />{' '}
          Vérifié : ne contient que le travail de la conversation
        </label>
      ) : null}
    </li>
  );
}
/** What to do, the files that need the owner, then the others folded: the removal settles them by itself. */
export function StartingPlan({
  plan,
  target,
  confirmed,
  disabled,
  onConfirm,
}: {
  plan: StartingContentPlan;
  target: string;
  confirmed: ReadonlyMap<string, string>;
  disabled: boolean;
  onConfirm: (step: StartingContentStep, checked: boolean) => void;
}) {
  const automatic = plan.steps.filter((step) => !needsReading(step));
  const list = (steps: StartingContentStep[]) => (
    <ul className="worktree-plan">
      {steps.map((step) => (
        <PlanStep
          key={step.path}
          step={step}
          target={target}
          confirmed={confirmed.has(step.path)}
          disabled={disabled}
          onConfirm={onConfirm}
        />
      ))}
    </ul>
  );
  return (
    <>
      <div className="worktree-notice">
        {startingAdvice(plan.steps).map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </div>
      {automatic.length < plan.steps.length ? list(plan.steps.filter(needsReading)) : null}
      {automatic.length ? (
        <details>
          <summary>{plural(automatic.length, 'fichier traité', 'fichiers traités')} automatiquement</summary>
          {list(automatic)}
        </details>
      ) : null}
      {plan.targetUpdate ? (
        <p className="meta">
          La copie reçoit aussi{' '}
          {plan.targetUpdate.commits === 1 ? 'le nouveau commit' : `les ${plan.targetUpdate.commits} nouveaux commits`}{' '}
          de {branchName(plan.targetUpdate.branch)}, par un commit de merge.
        </p>
      ) : null}
    </>
  );
}
/** Preview, then removal of the content copied from the project when the copy was created. */
export function StartingContentDialog({
  view,
  onClose,
  onDone,
  onResolving,
}: {
  view: WorktreeView;
  onClose: () => void;
  onDone: (result: StartingContentDiscard) => void;
  onResolving: (session: Resolver) => void;
}) {
  const { projects } = useStore();
  const settings = projects.find((project) => project.id === view.projectId)?.resolutionSettings;
  const [plan, setPlan] = useState<StartingContentPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Kept files checked as holding only the conversation's work, with the content they were checked with.
  const [confirmed, setConfirmed] = useState<Map<string, string>>(() => new Map());
  const target = branchName(view.targetBranch);
  // No apiBase() check: switching machines remounts the whole tree (StoreProvider keyed by machine in App).
  const discard = useAsyncAction(
    async () => {
      const result = await apiParsed(`/api/worktrees/${view.id}/discard-inherited`, parseStartingContentDiscard, {
        method: 'POST',
        body: JSON.stringify({ confirmed: [...confirmed].map(([path, version]) => ({ path, version })) }),
      });
      onDone(result);
    },
    { onError: setError },
  );
  // The files left for a manual review go to a session working in the copy, with the project's LLM settings.
  const resolution = useAsyncAction(
    async () => {
      const session = await apiParsed(`/api/worktrees/${view.id}/resolve-starting-content`, parseSession, {
        method: 'POST',
      });
      onResolving(session);
    },
    { onError: setError },
  );
  const busy = loading ? 'loading' : discard.busy ? 'running' : resolution.busy ? 'resolving' : null;
  useEffect(() => {
    let disposed = false;
    apiParsed(`/api/worktrees/${view.id}/starting-content`, parseStartingContentPlan)
      .then((value) => {
        if (!disposed) setPlan(value);
      })
      .catch((cause) => {
        if (!disposed) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [view.id]);
  const run = discard.run;
  const resolve = resolution.run;
  const actionable = plan?.steps.some((step) => step.action !== 'keep') || confirmed.size > 0;
  const confirm = (step: StartingContentStep, checked: boolean): void =>
    setConfirmed((current) => {
      const next = new Map(current);
      if (checked && step.version) next.set(step.path, step.version);
      else next.delete(step.path);
      return next;
    });
  const toReview = plan?.steps.filter((step) => step.action === 'keep').length ?? 0;
  return (
    <Modal title="Retirer les changements recopiés du projet" onClose={onClose}>
      <p>{copyTitle(view)}</p>
      <p className="meta">
        À sa création, la copie a reçu les changements non commités du dossier du projet. Ils ne font pas partie du
        travail de la copie et l’empêchent d’être commitée. Les retirer garde ce travail et ne modifie pas le dossier du
        projet.
      </p>
      {busy === 'loading' ? (
        <p>
          <ActivityStatus active>Analyse des fichiers…</ActivityStatus>
        </p>
      ) : null}
      {plan ? (
        <StartingPlan plan={plan} target={target} confirmed={confirmed} disabled={busy !== null} onConfirm={confirm} />
      ) : null}
      {toReview ? (
        <p className="meta">
          « Résoudre avec l’IA » lance une session dans la copie, qui sépare les changements recopiés du travail fait
          dans {toReview === 1 ? 'le fichier' : `les ${toReview} fichiers`} à examiner. Elle ne commite rien : relisez
          ensuite ses changements, puis rouvrez cette fenêtre.
          {settings
            ? ` Session : ${AGENT_LABEL[settings.agent]} · ${settings.model ?? 'modèle par défaut'} · ${settings.effort ?? 'effort par défaut'} · ${MODE_CHIP[normalizeMode(settings.mode)]} (Réglages LLM, onglet Réglages du projet).`
            : ''}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row-actions">
        <button
          type="button"
          className="btn primary"
          disabled={busy !== null || !actionable}
          onClick={() => void run()}
        >
          <ActivityStatus active={busy === 'running'}>
            {busy === 'running' ? 'Retrait des changements recopiés…' : 'Retirer les changements recopiés'}
          </ActivityStatus>
        </button>
        {toReview ? (
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void resolve()}>
            <ActivityStatus active={busy === 'resolving'}>
              {busy === 'resolving' ? 'Lancement de la session…' : 'Résoudre avec l’IA'}
            </ActivityStatus>
          </button>
        ) : null}
        <button type="button" className="btn" disabled={busy === 'running' || busy === 'resolving'} onClick={onClose}>
          Annuler
        </button>
      </div>
    </Modal>
  );
}
