import type { CSSProperties } from 'react';
import type { OwnerAnswers, PipelineColumn } from '../../../shared/pipeline.ts';
import type { Project } from '../../../shared/types.ts';
import { setTasksView } from '../backlog/tasks-view.ts';
import { taskTitle } from '../backlog/tasks.ts';
import {
  cardWhy,
  columnCount,
  decisionsByTask,
  headFacts,
  KIND_WORDS,
  nextDepartures,
  type TaskDecisions,
} from '../pipeline/pipeline-model.ts';
import type { PipelineState } from '../pipeline/usePipeline.ts';
import { plural } from '../format.ts';
import { useNow } from '../polling.tsx';
import { go, href, scopeHash, taskHash } from '../route.ts';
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
 * [SPEC-PL-10] [SPEC-UI-4] « Pipeline » panel of the home: how many tasks each column holds, what waits for the owner's
 * answer under the task that asks it, with a button to answer, and the next departures, the ones that start without the owner. The numbers come
 * from the view the home reads once for the strip too; « Répondre » opens the task in the inspector of the list, every
 * other link opens the Pipeline view of the Tâches space.
 */
export function PipelinePanel({
  projectId,
  state,
  answers,
  decisionsError,
  projectOf,
}: {
  projectId: string | null;
  state: PipelineState;
  /** « Attend ta réponse » of the scope, as the strip and the rail count it. */
  answers: OwnerAnswers;
  decisionsError: string | null;
  projectOf: (id: string) => ProjectRef | undefined;
}) {
  const { view, error, missing, retry } = state;
  const now = useNow();
  const tasks = href(scopeHash(projectId, 'tasks'));
  const open = (): void => setTasksView('pipeline');
  const launch = view === null ? undefined : headFacts(view).find((fact) => fact.key === 'launch');
  const departures = view === null ? null : nextDepartures(view);
  const answer = (task: Pick<TaskDecisions, 'projectId' | 'taskId'>): void => {
    setTasksView('list');
    go(href(taskHash(task.projectId, task.taskId)));
  };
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
                  <a href={tasks} title={`${label} : ouvrir le Pipeline`} onClick={open}>
                    <b>{shown}</b>
                    <span>{label}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {decisionsError === null ? null : (
        <p className="form-error" role="alert">
          {decisionsError}
        </p>
      )}
      {answers.count === 0 ? null : (
        <section aria-label="Attend ta réponse">
          <h3 className="home-section warn">Attend ta réponse · {answers.count}</h3>
          <ul className="home-lines">
            {answers.stopped.map((card) => (
              <li key={card.key} className="home-decision">
                <div className="home-line">
                  <span className="home-line-id">{card.label}</span>
                  <span className="home-line-title" title={card.title}>
                    {card.subtask?.title ?? card.title}
                  </span>
                  {card.taskId === null ? null : (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => answer({ projectId: card.projectId, taskId: card.taskId as string })}
                    >
                      Ouvrir
                    </button>
                  )}
                  {projectId === null ? <ProjectTag project={projectOf(card.projectId)} /> : null}
                </div>
                <ul className="home-questions" aria-label="Raison">
                  <li className="home-question" title={card.detail}>
                    <span className="home-question-kind">Bloquée</span>
                    <span className="home-line-title">{card.detail}</span>
                  </li>
                </ul>
              </li>
            ))}
            {decisionsByTask(answers.now).map((task) => (
              <li key={task.taskId} className="home-decision">
                <div className="home-line">
                  <span className="home-line-id">{task.taskId.slice(0, 4)}</span>
                  <span className="home-line-title" title={task.taskTitle}>
                    {taskTitle(task.taskTitle)}
                  </span>
                  {task.blocked > 0 ? (
                    <span
                      className="home-line-block"
                      title={plural(task.blocked, 'sous-tâche bloquée', 'sous-tâches bloquées')}
                    >
                      bloque {task.blocked}
                    </span>
                  ) : null}
                  <button type="button" className="btn sm" onClick={() => answer(task)}>
                    Répondre
                  </button>
                  {projectId === null ? <ProjectTag project={projectOf(task.projectId)} /> : null}
                </div>
                <ul className="home-questions" aria-label="Questions">
                  {task.questions.map((question) => (
                    <li key={question.id} className="home-question" title={question.text}>
                      <span className={`home-question-kind ${question.kind}`}>{KIND_WORDS[question.kind]}</span>
                      <span className="home-line-title">{question.text}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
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
                    title={`${card.title} : ouvrir le Pipeline`}
                    onClick={open}
                  >
                    {card.label === '' ? null : <span className="home-line-id">{card.label}</span>}
                    <span className="home-line-title">{card.subtask?.title ?? card.title}</span>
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
