import { useState } from 'react';
import type { StartingContentDiscard, WorktreeView } from '../../../shared/worktrees.ts';
import { copyEditor, type EditorTarget } from '../CodeEditor.tsx';
import { formatDateTime } from '../format.ts';
import { SessionReviewDialog } from '../GitActions.tsx';
import { href } from '../route.ts';
import { IntegrateStep } from '../worktrees/IntegrateStep.tsx';
import {
  branchName,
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
  copyChecks,
  copyFiles,
  copyLocks,
  copyState,
  integrateReason,
  operationNotice,
  publishState,
  removeButton,
  updateReason,
} from './copies.ts';
import { INSPECTOR_ID } from './CopiesTable.tsx';

const CHECK_MARK = { ok: '✓', blocked: '✕', info: '○' } as const;
const CHECK_WORD = { ok: 'Vérifié', blocked: 'Bloqué', info: 'À savoir' } as const;

/**
 * [SPEC-UI-8] Inspector of one copy: the actions of its journey, what the server checks, its files, then the four
 * steps (commit, update, integrate, publish) with their detail, and its removal.
 */
export function CopyInspector({
  view,
  locked,
  result,
  resolver,
  actions,
  onClose,
  onEditor,
}: {
  view: WorktreeView;
  /** Another Git action of the panel is running. */
  locked: boolean;
  result: StartingContentDiscard | undefined;
  resolver: Resolver | undefined;
  actions: WorktreeActions;
  onClose: () => void;
  onEditor: (target: EditorTarget) => void;
}) {
  const [reviewing, setReviewing] = useState(false);
  const plan = journey(view);
  const target = branchName(view.targetBranch);
  const title = copyTitle(view);
  const state = copyState(view, plan);
  const { disabled, workBlocked } = copyLocks(view, locked);
  const integrateWhy = integrateReason(view, locked);
  const updateWhy = updateReason(view, locked);
  const notice = operationNotice(view);
  const { files, more } = copyFiles(view);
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
        <div className="git-inspector-title">
          <strong title={title}>{view.session ? <a href={href(`#/s/${view.session.id}`)}>{title}</a> : title}</strong>
          <span className={`pill git-copy-state ${state.tone}`} title={state.title}>
            {state.text}
          </span>
        </div>
        <button type="button" className="icon-btn" aria-label="Fermer l’inspecteur" title="Fermer" onClick={onClose}>
          ×
        </button>
      </header>
      <p className="meta">
        {view.projectName}
        {view.projectExists ? '' : ' (projet retiré)'} · <code>{branchName(view.branch ?? view.expectedBranch)}</code> →{' '}
        <code>{target}</code> · créée le {createdLabel(view)}
      </p>
      <p className="path">{view.path}</p>
      <div className="git-inspector-actions">
        <button
          type="button"
          className={`btn${integrateWhy === null ? ' primary' : ''}`}
          disabled={integrateWhy !== null}
          title={integrateWhy ?? integrateTitle}
          onClick={() => void actions.prepare(view, 'merge')}
        >
          Intégrer dans {target}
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
      {plan.next ? <p className="worktree-guidance">{plan.next}</p> : null}
      {view.error ? (
        <p className="form-error" role="alert">
          {view.error}
        </p>
      ) : null}
      {notice ? (
        <div
          className={`worktree-operation-status ${notice.tone === 'error' ? 'worktree-operation-error' : ''}`}
          role="status"
        >
          {notice.text}
        </div>
      ) : null}
      <section className="git-inspector-section" aria-label="Vérifications">
        <h3>Vérifications</h3>
        <ul className="git-checks">
          {copyChecks(view).map((check) => (
            <li key={check.id} className={`git-check ${check.state}`}>
              <span className="git-check-mark" aria-hidden="true">
                {CHECK_MARK[check.state]}
              </span>
              <span className="sr-only">{CHECK_WORD[check.state]} : </span>
              <strong>{check.label}</strong> <span>{check.detail}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="git-inspector-section" aria-label="Fichiers">
        <h3>
          Fichiers <span className="st-count">{view.files.length}</span>
        </h3>
        {files.length === 0 ? (
          <p className="meta">
            Aucun fichier non commité.
            {view.ahead ? ` Le travail de la copie est dans ses ${view.ahead} commits.` : ''}
          </p>
        ) : (
          <ul className="worktree-files">
            {files.map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>
                {file.origin ? (
                  <span
                    className="pill"
                    title={
                      file.origin === 'départ'
                        ? 'Contenu copié du projet à la création de la copie'
                        : 'Contenu copié du projet, mêlé au travail fait depuis'
                    }
                  >
                    {file.origin === 'départ' ? 'contenu de départ' : 'mêlé au contenu de départ'}
                  </span>
                ) : null}
              </li>
            ))}
            {more > 0 ? <li className="meta">… et {more} autres</li> : null}
          </ul>
        )}
      </section>
      <section className="git-inspector-section" aria-label="Parcours en quatre étapes">
        <h3>Parcours en quatre étapes</h3>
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
      </section>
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
