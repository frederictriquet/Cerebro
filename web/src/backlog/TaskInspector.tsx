import { useState, type ReactNode } from 'react';
import type { Task } from '../../../shared/types.ts';
import { errorMessage, formatDateTime, sessionTitle } from '../format.ts';
import { useConflictWork } from '../integrations/useConflictWork.ts';
import { href } from '../route.ts';
import { useStore } from '../store.tsx';
import { CommandRunView } from './CommandRunView.tsx';
import { useBacklog } from './context.ts';
import { AnalysisCard, LaterCard, QuestionBlock } from './DecisionCards.tsx';
import { historyLines, latestResult, stepsBeforeAction } from './decision-model.ts';
import { DecisionSubtasks } from './DecisionSubtasks.tsx';
import { ExecutionTable } from './ExecutionTable.tsx';
import { descriptionOf, isAnalyzable } from './inspector-model.ts';
import { taskState } from './task-state.ts';
import { taskCode } from './tasks.ts';
import { TaskHead } from './TaskHead.tsx';
import { TaskRelations } from './TaskRelations.tsx';
import { projectThreshold, triageCell } from './triage-cell.ts';
import { useTaskDecision } from './useTaskDecision.ts';
import { VerdictForm } from './VerdictForm.tsx';
import './inspector.css';

// [SPEC-UI-6] [SPEC-PL-10] The inspector of the task selected in the list, in the order the mockup has: its head (code,
// epic, state, title, gestures), then the question that waits for the owner with where to answer and what the answer
// relaunches, or else the verdict of the analysis; what the task waits for and what waits for it; « Exécution » as a table
// whose values change in place; the description; the sub-tasks, the files the analysis expects to touch, the command of
// a command task and the history.
// Mounted with the id of the task as key: the edition in progress does not follow a change of selection.
export function TaskInspector({
  task,
  onClose,
  children,
}: {
  task: Task;
  onClose?: () => void;
  /** More sections at the end of the body, such as « Dans le graphe » on the Carte. */
  children?: ReactNode;
}) {
  const { sessions, tasks, projects, updateTask } = useStore();
  const { epics, launching, commandActive, reportError } = useBacklog();
  const conflicts = useConflictWork(task.id);
  const state = taskState(task, { sessions, tasks, launching, commandActive: commandActive.has(task.id), conflicts });
  const analyzable = isAnalyzable(task);
  const { decision, events, error, retry } = useTaskDecision(task.id, analyzable);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.text);
  const [correcting, setCorrecting] = useState(false);
  const project = projects.find((candidate) => candidate.id === task.projectId);
  const threshold = projectThreshold(projects, task.projectId);
  const cell = triageCell(task, threshold, state.blockers);
  const explained = decision === null ? null : latestResult(decision.analyses);
  const questions = decision?.questions ?? [];
  const waiting = questions
    .filter((question) => question.status === 'open')
    .map((question) => ({ question, steps: stepsBeforeAction(question, decision?.subtasks ?? []) }));
  // [SPEC-PL-3] An action that other sub-tasks have to make possible first asks nothing of the owner yet.
  const open = waiting.filter(({ steps }) => steps.length === 0).map(({ question }) => question);
  const later = waiting.filter(({ steps }) => steps.length > 0);
  const history = decision === null ? [] : historyLines(decision.analyses, events);
  const description = descriptionOf(task.text);
  const files = explained?.result?.files ?? [];

  const run = (fn: () => Promise<unknown>, fallback: string): void => {
    void fn().catch((err: unknown) => reportError(errorMessage(err, fallback)));
  };
  const setDependencies = (dependsOn: string[]): void => {
    run(() => updateTask(task.id, { dependsOn }), 'Modification des dépendances impossible');
  };
  const save = (): void => {
    if (draft.trim() === '') return;
    run(async () => {
      await updateTask(task.id, { text: draft });
      setEditing(false);
    }, 'Modification impossible');
  };

  return (
    <div className="insp">
      <TaskHead
        task={task}
        state={state}
        hasQuestion={open.length > 0}
        confirmOpen={open.some((question) => question.kind === 'confirm')}
        correcting={correcting}
        onCorrect={() => setCorrecting(true)}
        onEdit={() => {
          setDraft(task.text);
          setEditing(true);
        }}
        onClose={onClose}
      />
      <div className="insp-body">
        {error === null ? null : (
          <p className="form-error" role="alert">
            {error}{' '}
            <button type="button" className="btn sm" onClick={retry}>
              Réessayer
            </button>
          </p>
        )}
        {analyzable && open.length > 0 ? (
          open.map((question, index) => (
            <QuestionBlock
              key={question.id}
              question={question}
              questions={questions}
              subtasks={decision?.subtasks ?? []}
              index={index}
              total={open.length}
              anchor={index === 0 ? `insp-answer-${task.id}` : undefined}
              stamp={explained}
              reanalyzes={project?.automationSettings.analysis.onDescriptionChange ?? false}
            />
          ))
        ) : analyzable && cell !== null ? (
          <AnalysisCard task={task} cell={cell} explained={explained} loading={decision === null && error === null} />
        ) : null}
        {analyzable
          ? later.map(({ question, steps }) => (
              <LaterCard key={question.id} question={question} after={[...state.blockers.map(taskCode), ...steps]} />
            ))
          : null}
        {correcting && task.status === 'todo' ? (
          <section className="insp-sec" aria-label="Corriger le verdict">
            <h3 className="sec">Corriger le verdict</h3>
            <VerdictForm task={task} onClose={() => setCorrecting(false)} />
          </section>
        ) : null}
        {task.execution?.type === 'command' ? <CommandRunView task={task} /> : null}
        <TaskRelations task={task} onChange={setDependencies} />
        <ExecutionTable
          task={task}
          epics={epics}
          questions={open}
          subtasks={decision?.subtasks ?? []}
          threshold={threshold}
        />
        <section className="insp-sec" aria-label="Description">
          <h3 className="sec">Description</h3>
          {editing ? (
            <div className="insp-desc">
              <textarea
                rows={10}
                aria-label="Texte de la tâche"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                autoFocus
              />
              <div className="insp-gestures">
                <button type="button" className="btn sm primary" disabled={draft.trim() === ''} onClick={save}>
                  Enregistrer
                </button>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setDraft(task.text);
                    setEditing(false);
                  }}
                >
                  Annuler
                </button>
              </div>
            </div>
          ) : (
            <div className="desc">
              {description === '' ? (
                <p className="fnt">Pas de description.</p>
              ) : (
                <pre className="task-text">{description}</pre>
              )}
              {state.source ? (
                <a className="meta" href={href(`#/s/${state.source.id}`)}>
                  Issue de « {sessionTitle(state.source.title)} »
                </a>
              ) : null}
            </div>
          )}
        </section>
        {decision === null ? null : (
          <DecisionSubtasks
            subtasks={decision.subtasks}
            questions={decision.questions}
            threshold={task.status === 'todo' ? threshold : null}
          />
        )}
        {files.length > 0 ? (
          <section className="insp-sec" aria-label="Fichiers prévus">
            <h3 className="sec">Fichiers prévus</h3>
            <div className="desc">
              <span className="mono insp-files">{files.join(', ')}</span>
            </div>
          </section>
        ) : null}
        {history.length === 0 ? null : (
          <section className="insp-sec" aria-label="Historique de la décision">
            <h3 className="sec">Historique</h3>
            <ul className="decision-history">
              {history.map((line, index) => (
                <li key={`${line.at}-${index}`} className="hist">
                  <span className="fnt">{formatDateTime(line.at)}</span>
                  <span>
                    {line.text}
                    {line.detail === undefined ? null : <span className="fnt"> — {line.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {children}
      </div>
    </div>
  );
}
