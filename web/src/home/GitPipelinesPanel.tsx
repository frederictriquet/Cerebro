import type { CSSProperties } from 'react';
import type { Session } from '../../../shared/types.ts';
import { plural } from '../format.ts';
import { usePipelineWatchList, PROVIDER_LABEL, targetRef } from '../PipelineWatches.tsx';
import { href, scopeHash } from '../route.ts';
import { useStore } from '../store.tsx';
import { HomePanel } from './HomePanel.tsx';
import { behindRows, scopedWatches } from './model.ts';

/**
 * [SPEC-UI-4] « Git et pipelines » panel: the projects of the scope with commits to pull (read for the scope tabs, no
 * request of its own) and the pipelines the sessions follow, as they are read. The copies to integrate join them with
 * the Git space, and the failed pipelines with the retention of the finished ones ([SPEC-UI-8], step C).
 */
export function GitPipelinesPanel({ projectId, sessions }: { projectId: string | null; sessions: readonly Session[] }) {
  const { projects, projectBehind } = useStore();
  const watchList = usePipelineWatchList();
  const behind = behindRows(projects, projectBehind, projectId);
  const watches = scopedWatches(watchList.list?.watches ?? [], sessions, projectId);

  return (
    <HomePanel title="Git et pipelines" count={behind.length + watches.length} className="home-git">
      {watchList.error !== null ? (
        <p className="form-error" role="alert">
          {watchList.error}
        </p>
      ) : null}
      {behind.length === 0 && watches.length === 0 && watchList.error === null ? (
        <p className="empty-hint">Rien à tirer, aucun pipeline surveillé.</p>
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
