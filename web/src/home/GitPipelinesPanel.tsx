import type { CSSProperties } from 'react';
import type { Session } from '../../../shared/types.ts';
import type { WorktreeView } from '../../../shared/worktrees.ts';
import type { CiTarget } from '../git/ci.ts';
import { copyState, integrationPhase, type IntegrationPhase } from '../git/copies.ts';
import { plural } from '../format.ts';
import { PROVIDER_LABEL, targetRef, type PipelineWatchState } from '../PipelineWatches.tsx';
import { href, scopeHash } from '../route.ts';
import { useStore } from '../store.tsx';
import { branchName, copyTitle } from '../worktrees/model.ts';
import { HomePanel } from './HomePanel.tsx';
import { behindRows, scopedWatches } from './model.ts';

// The pill of a copy to integrate says « à intégrer », or in red where its integration stands when it failed or was
// interrupted: that copy asks for attention first.
const RETRY_PILL: Partial<Record<IntegrationPhase, string>> = {
  failed: 'intégration échouée',
  interrupted: 'intégration interrompue',
};

/**
 * [SPEC-UI-4] « Git et pipelines » panel: the projects of the scope with commits to pull (read for the scope tabs, no
 * request of its own), the copies to integrate, the pipelines whose latest watch failed less than 48 hours ago
 * and the pipelines the sessions follow, as they are read. The rows of the copies and of the failed pipelines are
 * what the indicators « copies à intégrer » and « pipelines en échec » of the strip count ([SPEC-UI-8]).
 */
export function GitPipelinesPanel({
  projectId,
  sessions,
  watchList,
  copies,
  failing,
}: {
  projectId: string | null;
  sessions: readonly Session[];
  watchList: PipelineWatchState;
  /** The copies of the scope to integrate, and why they could not be read. */
  copies: { copies: readonly WorktreeView[]; error: string | null };
  failing: readonly CiTarget[];
}) {
  const { projects, projectBehind } = useStore();
  const behind = behindRows(projects, projectBehind, projectId);
  const watches = scopedWatches(watchList.list?.watches ?? [], sessions, projectId);
  const rows = behind.length + copies.copies.length + failing.length + watches.length;
  const unreadable = watchList.error !== null || copies.error !== null;

  return (
    <HomePanel title="Git et pipelines" count={rows} className="home-git">
      {watchList.error !== null ? (
        <p className="form-error" role="alert">
          {watchList.error}
        </p>
      ) : null}
      {copies.error !== null ? (
        <p className="form-error" role="alert">
          Copies de conversations illisibles : {copies.error}
        </p>
      ) : null}
      {rows === 0 && !unreadable ? (
        <p className="empty-hint">Rien à tirer ni à intégrer, aucun pipeline surveillé.</p>
      ) : (
        <ul className="home-minis">
          {behind.map(({ project, behind: count }) => (
            <li key={`behind-${project.id}`} className="home-mini">
              <a
                className="home-mini-main"
                href={href(scopeHash(project.id, 'git'))}
                title={`Ouvrir l’espace Git de ${project.name}`}
                style={project.color ? ({ '--project-color': project.color } as CSSProperties) : undefined}
              >
                {project.color ? <span className="st-project-dot" aria-hidden="true" /> : null}
                <span className="home-mini-text">{project.name}</span>
              </a>
              <span className="pill status running" title="Commits du dépôt distant que le dépôt local n’a pas">
                {count} à tirer
              </span>
            </li>
          ))}
          {copies.copies.map((view) => {
            const retry = RETRY_PILL[integrationPhase(view)];
            return (
              <li key={`copy-${view.id}`} className="home-mini">
                <a
                  className="home-watch-main"
                  href={href(scopeHash(view.projectId, 'git'))}
                  title={`${copyTitle(view)} : ${copyState(view).title}`}
                >
                  <span className="home-mini-text">{copyTitle(view)}</span>
                  <span className="meta">
                    {projectId === null ? `${view.projectName} · ` : ''}
                    {branchName(view.branch)}
                  </span>
                </a>
                <span
                  className={`pill status ${retry === undefined ? 'idle' : 'failed'}`}
                  title={
                    retry === undefined
                      ? `${plural(view.ahead ?? 0, 'commit')} à intégrer dans ${branchName(view.targetBranch)}`
                      : copyState(view).title
                  }
                >
                  {retry ?? 'à intégrer'}
                </span>
              </li>
            );
          })}
          {failing.map((target) => {
            const origin = `${PROVIDER_LABEL[target.provider]} ${target.project}`;
            return (
              <li key={`failing-${target.key}`} className="home-mini">
                <a
                  className="home-watch-main"
                  href={href(`#/s/${target.sessionId}`)}
                  title={`${target.label || origin}, ${targetRef(target)} : ouvrir la session qui le surveillait`}
                >
                  <span className="home-mini-text">{target.label || origin}</span>
                  <span className="meta">{target.label ? `${origin} · ${targetRef(target)}` : targetRef(target)}</span>
                </a>
                <span className="pill status failed" title="Terminé en échec depuis moins de 48 h">
                  en échec
                </span>
              </li>
            );
          })}
          {watches.map((watch) => {
            const origin = `${PROVIDER_LABEL[watch.provider]} ${watch.project}`;
            const state =
              watch.failures > 0 ? `${plural(watch.failures, 'lecture')} en échec` : (watch.state ?? 'pas encore lu');
            return (
              <li key={`watch-${watch.id}`} className="home-mini">
                <a
                  className="home-watch-main"
                  href={href(`#/s/${watch.sessionId}`)}
                  title={`${watch.label || origin}, ${targetRef(watch)} : ouvrir la session qui le surveille`}
                >
                  <span className="home-mini-text">{watch.label || origin}</span>
                  <span className="meta">{watch.label ? `${origin} · ${targetRef(watch)}` : targetRef(watch)}</span>
                </a>
                <span
                  className={`pill status ${watch.failures > 0 ? 'waiting' : 'idle'}`}
                  title={watch.failures > 0 ? (watch.lastError ?? state) : `${state} : dernier état lu par Cerebro`}
                >
                  {state}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </HomePanel>
  );
}
