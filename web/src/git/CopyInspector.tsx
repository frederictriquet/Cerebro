import { useState } from 'react';
import type { StartingContentDiscard, WorktreeView } from '../../../shared/worktrees.ts';
import { copyEditor, type EditorTarget } from '../CodeEditor.tsx';
import { formatDateTime } from '../format.ts';
import { SessionReviewDialog } from '../GitActions.tsx';
import { IntegrationHold } from '../integrations/IntegrationHold.tsx';
import { useIntegrations } from '../integrations/context.ts';
import { needsTarget } from '../integrations/integration-model.ts';
import { copyHold } from './copy-hold.ts';
import { href } from '../route.ts';
import { IntegrateStep } from '../worktrees/IntegrateStep.tsx';
import {
  branchName,
  copyHash,
  copyTitle,
  createdLabel,
  journey,
  removalBlockers,
  type Resolver,
  type WorktreeActions,
} from '../worktrees/model.ts';
import { SaveStep } from '../worktrees/SaveStep.tsx';
import { Step } from '../worktrees/Step.tsx';
import { UpdateStep } from '../worktrees/UpdateStep.tsx';
import {
  copyAtWork,
  copyChecks,
  copyLocks,
  copyState,
  integrateReason,
  operationNotice,
  publishState,
  removeButton,
  updateReason,
} from './copies.ts';
import { INSPECTOR_ID } from './CopiesTable.tsx';
import { CopyChangesPanel } from './CopyChanges.tsx';
import { CopyReview } from './CopyReview.tsx';

const CHECK_MARK = { ok: '✓', blocked: '✕', info: '○' } as const;
const CHECK_WORD = { ok: 'Vérifié', blocked: 'Bloqué', info: 'À savoir' } as const;
const CHECK_TONE = { ok: 'ok', blocked: 'error', info: 'info' } as const;

/**
 * [SPEC-UI-8] Inspector of one copy, in the order of the mockups: where it is (project, branch → target, state), the
 * actions, what the server checks as pills, the review, the files it changes and the diff of one of them; then the four
 * steps of its journey (commit, update, integrate, publish), folded, and its removal.
 */
export function CopyInspector({
  view,
  locked,
  result,
  resolver,
  actions,
  onChanged,
  onClose,
  onEditor,
}: {
  view: WorktreeView;
  /** Another Git action of the panel is running. */
  locked: boolean;
  result: StartingContentDiscard | undefined;
  resolver: Resolver | undefined;
  actions: WorktreeActions;
  /** Something changed on the copy from its block « Intégration ». */
  onChanged: () => void;
  onClose: () => void;
  onEditor: (target: EditorTarget) => void;
}) {
  const [reviewing, setReviewing] = useState(false);
  const { pending } = useIntegrations();
  const hold = copyHold(view, pending);
  const plan = journey(view);
  const target = branchName(view.targetBranch);
  const title = copyTitle(view);
  const hash = copyHash(view);
  const state = copyState(view, plan);
  const working = copyAtWork(view);
  const { disabled, workBlocked } = copyLocks(view, locked);
  const integrateWhy = integrateReason(view, locked);
  const updateWhy = updateReason(view, locked);
  const notice = operationNotice(view);
  const checks = copyChecks(view);
  const remove = removeButton(view, locked);
  // Ignored files to keep do not block: the confirmation lists them for an explicit deletion.
  const removeBlocked = removalBlockers(view);
  const integrateTitle = view.mergeBlockers.join('\n') || `Intégrer dans ${target}`;
  const removeAction = (
    <button
      type="button"
      className="btn danger-ghost"
      disabled={remove.disabled}
      title={remove.title}
      onClick={() => void actions.prepare(view, 'remove', !!view.ignored)}
    >
      Retirer la copie
    </button>
  );
  return (
    <aside className="git-inspector" id={INSPECTOR_ID} aria-label={`Copie : ${title}`}>
      <header className="git-inspector-head">
        <div className="git-inspector-line">
          <span className="git-inspector-project" title={view.projectName}>
            {view.projectName}
            {view.projectExists ? '' : ' (projet retiré)'}
          </span>
          <span className="git-inspector-branches">
            <code>{branchName(view.branch ?? view.expectedBranch)}</code> → <code>{target}</code>
          </span>
          <span className={`pill git-copy-state ${state.tone}`} title={state.title}>
            {state.text}
          </span>
          <button type="button" className="icon-btn" aria-label="Fermer l’inspecteur" title="Fermer" onClick={onClose}>
            ×
          </button>
        </div>
        <strong className="git-inspector-title" title={title}>
          {hash !== null ? <a href={href(hash)}>{title}</a> : title}
        </strong>
      </header>
      <div className="git-inspector-actions">
        <button
          type="button"
          className={`btn${integrateWhy === null ? ' primary' : ''}`}
          disabled={integrateWhy !== null}
          title={integrateWhy ?? integrateTitle}
          onClick={() => void actions.prepare(view, 'merge')}
        >
          {view.taskRun?.status === 'to-validate' ? 'Valider' : `Intégrer dans ${target}`}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!view.session || !view.projectId}
          title={
            view.session
              ? 'Code review des changements de cette conversation'
              : 'La conversation de cette copie n’existe plus : la review part d’une conversation'
          }
          onClick={() => setReviewing(true)}
        >
          Code review
        </button>
        <button
          type="button"
          className="btn"
          disabled={updateWhy !== null}
          title={updateWhy ?? `Fusionner ${target} dans la copie, pour régler les conflits dans la copie`}
          onClick={() => void actions.act(view, 'update-from-target')}
        >
          Mettre à jour avec {target}
        </button>
        <button
          type="button"
          className="btn"
          title="Ouvrir le dossier de la copie dans VS Code"
          onClick={() => onEditor(copyEditor(view, title))}
        >
          VS Code
        </button>
      </div>
      {hold !== null ? (
        <IntegrationHold copy={hold.copy} run={hold.run} since={hold.since} hold={hold.hold} onDone={onChanged} />
      ) : working !== null ? (
        <p className="worktree-guidance">
          {working.title}{' '}
          {working.session === null ? null : <a href={href(`#/s/${working.session.id}`)}>Ouvrir la session</a>}
        </p>
      ) : plan.next ? (
        <p className="worktree-guidance">{plan.next}</p>
      ) : null}
      {view.error && hold === null ? (
        <p className="form-error" role="alert">
          {view.error}
        </p>
      ) : null}
      {notice && !(notice.tone === 'error' && hold?.hold !== undefined) ? (
        <div
          className={`worktree-operation-status ${notice.tone === 'error' ? 'worktree-operation-error' : ''}`}
          role="status"
        >
          {notice.text}
        </div>
      ) : null}
      <dl className="git-kv">
        <dt>Vérifications</dt>
        <dd>
          <ul className="git-checks" aria-label="Vérifications">
            {checks.map((check) => (
              <li key={check.id}>
                <span
                  className={`pill git-check ${CHECK_TONE[check.state]}`}
                  title={`${check.label} : ${check.detail}`}
                >
                  <span className="git-check-mark" aria-hidden="true">
                    {CHECK_MARK[check.state]}
                  </span>
                  <span className="sr-only">{CHECK_WORD[check.state]} : </span>
                  {check.pill}
                </span>
              </li>
            ))}
          </ul>
          {checks
            .filter((check) => hold === null && check.state === 'blocked' && check.id !== 'state')
            .map((check) => (
              <p key={check.id} className="git-check-reason">
                {check.detail}
              </p>
            ))}
        </dd>
        <dt>Review</dt>
        <dd>
          <CopyReview sessionId={view.session?.id ?? null} refreshKey={view.fingerprint} />
        </dd>
      </dl>
      <CopyChangesPanel view={view} />
      <p className="meta git-inspector-origin">
        Créée le {createdLabel(view)} · <span className="path">{view.path}</span>
      </p>
      <details className="git-journey" open={needsTarget(view)}>
        <summary>Parcours en quatre étapes</summary>
        <ol className="worktree-steps">
          <SaveStep
            view={view}
            plan={plan}
            target={target}
            result={result}
            resolver={resolver}
            commitBlocked={workBlocked}
            showDetails
            actions={actions}
          />
          <UpdateStep
            view={view}
            plan={plan}
            target={target}
            disabled={disabled}
            commitBlocked={workBlocked}
            actions={actions}
          />
          <IntegrateStep
            view={view}
            plan={plan}
            target={target}
            disabled={disabled}
            integrateTitle={integrateTitle}
            actions={actions}
          />
          <Step number={4} title="Publier" state={publishState(view)}>
            {view.integration === 'integrated' && view.published ? (
              <p>Tout le travail de la copie est sur le dépôt distant de {target}.</p>
            ) : (
              <p>
                L’intégration reste locale à cette machine. Pour envoyer le travail vers le dépôt distant, utilisez «
                Push » du projet, dans Git › Dépôts ({target}).
              </p>
            )}
          </Step>
        </ol>
      </details>
      {view.operation?.output ? (
        <details>
          <summary>Résultat Git</summary>
          <pre>{view.operation.output}</pre>
        </details>
      ) : null}
      <details className="worktree-cleanup">
        <summary>Retirer cette copie</summary>
        <p>
          Le retrait est distinct de la suppression de la conversation. Il est disponible uniquement quand les
          changements sont intégrés. Il a lieu automatiquement à l’arrêt ou à la suppression de la conversation quand
          aucune donnée locale ne risque d’être effacée.
        </p>
        {view.autoCleanup && view.autoCleanup.status !== 'removed' ? (
          <p>
            Nettoyage automatique {view.autoCleanup.status === 'failed' ? 'échoué' : 'non effectué'} le{' '}
            {formatDateTime(view.autoCleanup.at)} : {view.autoCleanup.reasons.join(' ')}
          </p>
        ) : null}
        {view.ignored ? (
          <p>
            {view.ignored} fichier(s) ignoré(s) par Git sont présents (par exemple dépendances ou configuration locale).
            Ce ne sont pas des changements à intégrer. Ils empêchent le nettoyage automatique ; le retrait les liste et
            ne les supprime qu’après confirmation. Un chemin qu’une compilation recrée peut être déclaré régénérable («
            Éditer » le projet).
          </p>
        ) : null}
        {removeBlocked.length ? (
          <ul>
            {removeBlocked.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        {removeAction}
      </details>
      {reviewing && view.session && view.projectId ? (
        <SessionReviewDialog
          sessionId={view.session.id}
          projectId={view.projectId}
          onClose={() => setReviewing(false)}
        />
      ) : null}
    </aside>
  );
}
