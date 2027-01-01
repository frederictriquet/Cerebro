import type { CSSProperties } from 'react';
import type { PipelineColumn } from '../../../shared/pipeline.ts';
import type { Project } from '../../../shared/types.ts';
import { setTasksView } from '../backlog/tasks-view.ts';
import { cardStep, cardWhy, columnCount, headFacts, nextDepartures } from '../pipeline/pipeline-model.ts';
import type { PipelineState } from '../pipeline/usePipeline.ts';
import { plural } from '../format.ts';
import { useNow } from '../polling.tsx';
import { href, scopeHash } from '../route.ts';
import { HomePanel } from './HomePanel.tsx';
import './home.css';

type ProjectRef = Pick<Project, 'id' | 'name' | 'color'>;

/** The cells under the title, in the order of the screen: the column and the short word the mockup gives it. */
const CELLS: readonly { column: PipelineColumn; label: string }[] = [
  { column: 'analysis', label: 'analyse' },
  { column: 'answer', label: 'ta réponse' },
  { column: 'task', label: 'une tâche' },
  { column: 'queue', label: 'en file' },
  { column: 'running', label: 'en cours' },
  { column: 'validate', label: 'à valider' },
];

function ProjectTag({ project }: { project: ProjectRef | undefined }) {
  if (project === undefined) return null;
  return (
    <span className="home-pcx" style={project.color ? ({ '--c': project.color } as CSSProperties) : undefined}>
      {project.name}
    </span>
  );
}

/**
 * [SPEC-PL-10] [SPEC-UI-4] « Pipeline » panel of the home: how many tasks each column holds and the next
 * departures, the ones that start without the owner. What waits for the owner is in « À traiter » only: the count « ta
 * réponse » leads there, every other link opens the Pipeline view of the Tâches space.
 */
export function PipelinePanel({
  projectId,
  state,
  onShowAttention,
  projectOf,
}: {
  projectId: string | null;
  state: PipelineState;
  /** Goes to « À traiter » of the same screen, where what waits for the owner is listed and answered. */
  onShowAttention: () => void;
  projectOf: (id: string) => ProjectRef | undefined;
}) {
  const { view, error, missing, retry } = state;
  const now = useNow();
  const tasks = href(scopeHash(projectId, 'tasks'));
  const open = (): void => setTasksView('pipeline');
  const launch = view === null ? undefined : headFacts(view).find((fact) => fact.key === 'launch');
  const departures = view === null ? null : nextDepartures(view);
  return (
    <HomePanel
      title="Pipeline"
      className="home-pipeline"
      sub={
        view === null
          ? undefined
          : `${view.launch.state === 'on' ? 'lancement automatique' : view.launch.state === 'suspended' ? 'lancement suspendu' : 'lancement arrêté'} · ${view.places.machine.used}/${view.places.machine.max} sessions`
      }
      tools={
        <a className="btn sm" href={tasks} onClick={open}>
          Ouvrir ›
        </a>
      }
    >
      {missing ? <p className="empty-hint">Cette machine n’a pas encore le pipeline.</p> : null}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}{' '}
          <button type="button" className="btn sm" onClick={retry}>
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
            {CELLS.map(({ column, label }) => {
              const count = columnCount(view, column);
              const shown = column === 'running' ? `${count}/${view.places.machine.max}` : String(count);
              const tone = column === 'answer' && count > 0 ? ' warn' : column === 'running' && count > 0 ? ' run' : '';
              return (
                <li key={column} className={`home-pipeline-count${count === 0 ? ' zero' : ''}${tone}`}>
                  {column === 'answer' ? (
                    <button type="button" title="ta réponse : aller au panneau « À traiter »" onClick={onShowAttention}>
                      <b>{shown}</b>
                      <span>{label}</span>
                    </button>
                  ) : (
                    <a href={tasks} title={`${label} : ouvrir le Pipeline`} onClick={open}>
                      <b>{shown}</b>
                      <span>{label}</span>
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {view === null ? null : (
        <section aria-label="Prochains départs, sans toi">
          <h3 className="home-section run">Prochains départs, sans toi</h3>
          {departures === null || departures.cards.length === 0 ? (
            <p className="empty-hint">Rien en file : aucune tâche ne partira toute seule.</p>
          ) : (
            <ul className="home-lines">
              {departures.cards.map((card) => (
                <li key={card.key} className="home-line">
                  <a
                    className="home-line-main"
                    href={tasks}
                    title={`${[card.title, cardStep(card)].filter((part) => part !== null).join(' · ')} : ouvrir le Pipeline`}
                    onClick={open}
                  >
                    {card.label === '' ? null : <span className="home-line-id">{card.label}</span>}
                    <span className="home-line-title">{card.title}</span>
                  </a>
                  <span className="home-line-why">{cardWhy(card, now).text}</span>
                  {projectId === null ? <ProjectTag project={projectOf(card.projectId)} /> : null}
                </li>
              ))}
            </ul>
          )}
          {departures === null || departures.more === 0 ? null : (
            <a className="home-more" href={tasks} onClick={open}>
              et {plural(departures.more, 'autre')} en file
            </a>
          )}
        </section>
      )}
    </HomePanel>
  );
}
