import { Fragment, useState, type CSSProperties } from 'react';
import type { Project, Session } from '../../../shared/types.ts';
import { AutomaticCommitDialog } from '../AutomaticCommitDialog.tsx';
import { plural } from '../format.ts';
import { PullDialog, PushDialog, RepoReviewDialog } from '../GitActions.tsx';
import { targetRef } from '../PipelineWatches.tsx';
import { href, scopeHash } from '../route.ts';
import { repositoryCi, targetsOfSessions, type CiState, type CiTarget } from './ci.ts';
import { PullAllDialog } from './PullAllDialog.tsx';
import {
  commitTitle,
  lastCommitCells,
  pullable,
  repositoryActions,
  repositoryGap,
  repositorySessions,
} from './repositories.ts';
import { RepositoryDetails } from './RepositoryDetails.tsx';
import type { ProjectGit } from './useProjectGits.ts';

type Open = { kind: 'pull' | 'push' | 'review' | 'commit'; project: Project } | 'pull-all' | null;

const CI_MARK: Record<CiState, string> = { failure: '✕', running: '●', success: '✓', other: '·' };
const CI_WORD: Record<CiState, string> = {
  failure: 'en échec',
  running: 'en cours',
  success: 'réussi',
  other: 'terminé',
};

function CiCell({ targets }: { targets: readonly CiTarget[] }) {
  const ci = repositoryCi(targets);
  if (ci === null) return <>—</>;
  const { shown, moreFailures } = ci;
  const ref = targetRef(shown);
  return (
    <span className="git-ci">
      <a
        className={`git-ci-link ${shown.state}`}
        href={shown.page}
        target="_blank"
        rel="noreferrer"
        title={`${shown.project} · ${ref} : ${CI_WORD[shown.state]}`}
      >
        <span aria-hidden="true">{CI_MARK[shown.state]}</span> {ref}
        <span className="sr-only"> {CI_WORD[shown.state]}</span>
      </a>
      {moreFailures > 0 ? (
        <span className="git-ci-more" title={`${plural(moreFailures, 'autre cible')} en échec`}>
          +{moreFailures}
        </span>
      ) : null}
    </span>
  );
}

/**
 * [SPEC-UI-8] « Dépôts »: one row per project of the scope, with what Git says of it, its sessions and its CI, and the
 * actions that the project page offers (Push, Pull, Commit…, Review), plus VS Code. « Actualiser » reads every
 * repository again, « Tout tirer » pulls all those that have commits to pull.
 */
export function RepositoriesTable({
  projects,
  states,
  sessions,
  targets,
  now,
  refresh,
  onCode,
  initiallyUnfolded = null,
}: {
  projects: readonly Project[];
  states: Readonly<Record<string, ProjectGit>>;
  sessions: readonly Session[];
  targets: readonly CiTarget[];
  now: number;
  refresh: () => Promise<void>;
  onCode: (project: Project) => void;
  /** Id of the project whose row starts unfolded. */
  initiallyUnfolded?: string | null;
}) {
  const [open, setOpen] = useState<Open>(null);
  // The repository whose details are unfolded under its row: one at a time, each one reads its commits.
  const [unfolded, setUnfolded] = useState<string | null>(initiallyUnfolded);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const close = (): void => {
    setOpen(null);
    void refresh();
  };
  const reload = (): void => {
    setRefreshError(null);
    refresh().catch((cause: unknown) => setRefreshError(cause instanceof Error ? cause.message : 'Lecture impossible'));
  };
  const toPull = pullable(projects.map((project) => ({ projectId: project.id, git: states[project.id]?.git ?? null })));
  const pullProjects = projects.filter((project) => toPull.includes(project.id));
  return (
    <section className="git-section" aria-label="Dépôts">
      <div className="git-section-head">
        <h2>Dépôts</h2>
        <span className="st-count">{projects.length}</span>
        <span className="git-section-actions">
          <button type="button" className="btn" onClick={reload}>
            Actualiser
          </button>
          <button
            type="button"
            className="btn"
            disabled={pullProjects.length === 0}
            title={
              pullProjects.length === 0
                ? 'Aucun dépôt n’a de commits à tirer avec un pull permis'
                : `Tirer ${plural(pullProjects.length, 'dépôt')} : ${pullProjects.map((project) => project.name).join(', ')}`
            }
            onClick={() => setOpen('pull-all')}
          >
            Tout tirer
          </button>
        </span>
      </div>
      {refreshError !== null ? (
        <p className="form-error" role="alert">
          {refreshError}
        </p>
      ) : null}
      {projects.length === 0 ? (
        <p className="empty-hint">Aucun projet dans cette portée.</p>
      ) : (
        <div className="st-wrap">
          <table className="st-table git-table git-repositories" aria-label="Dépôts">
            <colgroup>
              <col className="git-col-project" />
              <col className="git-col-branch" />
              <col className="git-col-gap" />
              <col className="git-col-dirty" />
              <col />
              <col className="git-col-when" />
              <col className="git-col-sessions" />
              <col className="git-col-ci" />
              <col className="git-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Projet</th>
                <th scope="col">Branche</th>
                <th scope="col">Écart</th>
                <th scope="col" className="git-num">
                  Modif.
                </th>
                <th scope="col">Dernier commit</th>
                <th scope="col">Quand</th>
                <th scope="col">Sessions</th>
                <th scope="col">CI</th>
                <th scope="col" className="git-actions-cell">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => {
                const state = states[project.id];
                const cells = repositorySessions(sessions, project.id, now);
                const own = new Set(
                  sessions.filter((session) => session.projectId === project.id).map((session) => session.id),
                );
                const detailsId = `git-details-${project.id}`;
                const isUnfolded = unfolded === project.id;
                const nameCell = (foldable: boolean) => (
                  <td>
                    {foldable ? (
                      <button
                        type="button"
                        className="git-fold"
                        aria-expanded={isUnfolded}
                        aria-controls={isUnfolded ? detailsId : undefined}
                        title="Fichiers modifiés, commits à pousser et à tirer"
                        onClick={() => setUnfolded(isUnfolded ? null : project.id)}
                      >
                        <span aria-hidden="true">{isUnfolded ? '▾' : '▸'}</span>
                        <span className="sr-only">Détails de {project.name}</span>
                      </button>
                    ) : null}
                    <a
                      className="st-project"
                      href={href(scopeHash(project.id))}
                      title={project.paused ? `${project.path} (projet en pause)` : project.path}
                      style={project.color ? ({ '--project-color': project.color } as CSSProperties) : undefined}
                    >
                      {project.color ? <span className="st-project-dot" aria-hidden="true" /> : null}
                      <span className="st-project-name">{project.name}</span>
                    </a>
                  </td>
                );
                const code = (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onCode(project)}
                    title="Ouvrir le projet dans VS Code"
                  >
                    VS Code
                  </button>
                );
                if (state === undefined) {
                  return (
                    <tr key={project.id} className="git-repository">
                      {nameCell(false)}
                      <td colSpan={7} className="meta" aria-busy="true">
                        Lecture de l’état Git…
                      </td>
                      <td className="git-actions-cell">{code}</td>
                    </tr>
                  );
                }
                const git = state.git;
                if (git === null || git.error !== undefined || !git.repository) {
                  const reason = state.error ?? git?.error ?? 'Pas un dépôt Git';
                  return (
                    <tr key={project.id} className="git-repository">
                      {nameCell(false)}
                      <td
                        colSpan={7}
                        className={git !== null && git.error === undefined ? 'meta' : 'form-error'}
                        role={git !== null && git.error === undefined ? undefined : 'alert'}
                      >
                        {reason}
                      </td>
                      <td className="git-actions-cell">{code}</td>
                    </tr>
                  );
                }
                const gap = repositoryGap(git);
                const last = lastCommitCells(git, now);
                const actions = repositoryActions(git);
                return (
                  <Fragment key={project.id}>
                    <tr className="git-repository">
                      {nameCell(true)}
                      <td>
                        <code className="git-branch" title={git.branch === null ? 'HEAD détachée' : git.branch}>
                          {git.branch ?? 'HEAD détachée'}
                        </code>
                      </td>
                      <td>
                        <span className={`git-gap ${gap.tone}`} title={gap.title}>
                          {gap.text}
                        </span>
                      </td>
                      <td
                        className={`git-num${git.dirty > 0 ? ' git-dirty' : ''}`}
                        title={`${plural(git.dirty, 'fichier modifié', 'fichiers modifiés')} non commité${git.dirty > 1 ? 's' : ''}`}
                      >
                        {git.dirty}
                      </td>
                      <td title={last.subject ?? undefined}>{last.subject ?? '—'}</td>
                      <td title={last.date ?? undefined}>{last.when ?? '—'}</td>
                      <td>
                        <a href={href(scopeHash(project.id, 'sessions'))} title="Ouvrir les sessions du projet">
                          {cells.text}
                        </a>
                        {cells.attention > 0 ? (
                          <span
                            className="git-attention"
                            role="img"
                            title={`${plural(cells.attention, 'session')} à traiter`}
                            aria-label={`${plural(cells.attention, 'session')} à traiter`}
                          >
                            {' '}
                            ⚠
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <CiCell targets={targetsOfSessions(targets, own)} />
                      </td>
                      <td className="git-actions-cell">
                        <button
                          type="button"
                          className="btn"
                          disabled={actions.push !== null}
                          title={actions.push ?? 'Pousser les commits locaux vers les remotes'}
                          onClick={() => setOpen({ kind: 'push', project })}
                        >
                          Push
                        </button>
                        <button
                          type="button"
                          className={`btn${(git.behind ?? 0) > 0 && actions.pull === null ? ' primary' : ''}`}
                          disabled={actions.pull !== null}
                          title={
                            actions.pull ??
                            ((git.behind ?? 0) > 0
                              ? `Tirer ${plural(git.behind ?? 0, 'commit')}`
                              : 'Tirer les commits de l’upstream')
                          }
                          onClick={() => setOpen({ kind: 'pull', project })}
                        >
                          Pull
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={!actions.commit}
                          title={actions.commit ? commitTitle(project) : 'Rien à commiter'}
                          onClick={() => setOpen({ kind: 'commit', project })}
                        >
                          Commit…
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={!actions.review}
                          title="Lancer une session de code review du projet"
                          onClick={() => setOpen({ kind: 'review', project })}
                        >
                          Review
                        </button>
                        {code}
                      </td>
                    </tr>
                    {isUnfolded ? (
                      <tr className="git-details-row">
                        <td colSpan={9}>
                          <RepositoryDetails id={detailsId} project={project} git={git} sessions={sessions} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open === 'pull-all' ? (
        <PullAllDialog projects={pullProjects} onSettled={() => void refresh()} onClose={close} />
      ) : null}
      {open !== null && open !== 'pull-all' ? (
        open.kind === 'pull' ? (
          <PullDialog projectId={open.project.id} onSettled={() => void refresh()} onClose={close} />
        ) : open.kind === 'push' ? (
          <PushDialog projectId={open.project.id} onSettled={() => void refresh()} onClose={close} />
        ) : open.kind === 'review' ? (
          <RepoReviewDialog projectId={open.project.id} onClose={close} />
        ) : (
          <AutomaticCommitDialog
            projectId={open.project.id}
            push={open.project.autoPush === true}
            strategy={open.project.commitSettings.strategy}
            onClose={close}
          />
        )
      ) : null}
    </section>
  );
}
