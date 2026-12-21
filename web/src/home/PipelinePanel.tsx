import { setTasksView } from '../backlog/tasks-view.ts';
import { headFacts, columnCounts, nextDepartures, waitsText } from '../pipeline/pipeline-model.ts';
import type { PipelineState } from '../pipeline/usePipeline.ts';
import { plural } from '../format.ts';
import { href, scopeHash } from '../route.ts';
import { HomePanel } from './HomePanel.tsx';
import './home.css';

/**
 * [SPEC-PL-10] [SPEC-UI-4] « Pipeline » panel of the home: how many tasks each column holds, how many decisions wait, and
 * the next departures, the ones that start without the owner. The numbers come from the view the home reads once for the
 * strip too; every link opens the Pipeline view of the Tâches space.
 */
export function PipelinePanel({ projectId, state }: { projectId: string | null; state: PipelineState }) {
  const { view, error, missing, retry } = state;
  const tasks = href(scopeHash(projectId, 'tasks'));
  const open = (): void => setTasksView('pipeline');
  const launch = view === null ? undefined : headFacts(view).find((fact) => fact.key === 'launch');
  const departures = view === null ? null : nextDepartures(view);
  const names = new Map(view?.places.projects.map((project) => [project.projectId, project.name]));
  return (
    <HomePanel title="Pipeline" className="home-pipeline">
      {missing ? <p className="empty-hint">Cette machine n’a pas encore le pipeline.</p> : null}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}{' '}
          <button type="button" className="btn" onClick={retry}>
            Réessayer
          </button>
        </p>
      )}
      {view === null ? (
        missing || error !== null ? null : (
          <p className="empty-hint">Lecture du Pipeline…</p>
        )
      ) : (
        <>
          {launch === undefined || launch.tone === 'plain' ? null : (
            <p className="home-pipeline-launch" role="status">
              {launch.text}
              {view.launch.state === 'suspended' ? ' : rien ne part tout seul.' : '.'}
            </p>
          )}
          <ul className="home-pipeline-counts" aria-label="Tâches par colonne">
            {columnCounts(view).map(({ column, label, count }) => (
              <li key={column} className={count === 0 ? 'home-pipeline-count zero' : 'home-pipeline-count'}>
                <a href={tasks} title={`${label} : ouvrir le Pipeline`} onClick={open}>
                  <b>{count}</b>
                  <span>{label}</span>
                </a>
              </li>
            ))}
            <li className={view.decisions.length === 0 ? 'home-pipeline-count zero' : 'home-pipeline-count decide'}>
              <a
                href={tasks}
                title="Questions, actions et confirmations des analyses : ouvrir le Pipeline"
                onClick={open}
              >
                <b>{view.decisions.length}</b>
                <span>À trancher</span>
              </a>
            </li>
          </ul>
          <h3 className="home-pipeline-title">Prochains départs, sans toi</h3>
          {departures === null || departures.cards.length === 0 ? (
            <p className="empty-hint">Rien en file : aucune tâche ne partira toute seule.</p>
          ) : (
            <ul className="home-minis">
              {departures.cards.map((card) => {
                const project = projectId === null ? names.get(card.projectId) : undefined;
                return (
                  <li key={card.key} className="home-mini">
                    <a
                      className="home-watch-main"
                      href={tasks}
                      title={`${card.title} : ouvrir le Pipeline`}
                      onClick={open}
                    >
                      <span className="home-mini-text">
                        {card.label === '' ? '' : `${card.label} · `}
                        {card.title}
                      </span>
                      <span className="meta">
                        {project === undefined ? '' : `${project} · `}
                        {card.detail === '' ? waitsText(card.waits) : card.detail}
                      </span>
                    </a>
                    <span
                      className={`pill status ${card.waits === 'none' ? 'running' : 'idle'}`}
                      title={waitsText(card.waits)}
                    >
                      {card.rank === null || card.rank === 0 ? waitsText(card.waits) : `n° ${card.rank}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {departures === null || departures.more === 0 ? null : (
            <a className="home-more" href={tasks} onClick={open}>
              et {plural(departures.more, 'autre')} en file
            </a>
          )}
        </>
      )}
    </HomePanel>
  );
}
