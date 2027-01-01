import { useState, type ReactNode } from 'react';
import type { TaskQuestion, TaskSubtask } from '../../../shared/analysis.ts';
import type { Epic, Task, TaskRunSettings } from '../../../shared/types.ts';
import { useAsyncAction } from '../async-action.ts';
import { LlmSelector } from '../LlmSelector.tsx';
import { useStore } from '../store.tsx';
import { dueLabel, POSTPONES, postponed, todayIso } from './due.ts';
import { EpicChoice } from './EpicChoice.tsx';
import { effectiveRunSelection } from './run-selection.ts';
import { accountLabel, folderLabel, modeLabel, releaseState, selectionLabel } from './inspector-model.ts';
import './inspector.css';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

// [SPEC-UI-6] [SPEC-PL-10] [SPEC-PL-11] « Exécution » as a key and value table, as the mockup draws it: how the sessions of
// the task open, the agent, model and effort they use, the account, the folder, what happens when the task is free to
// start, the due date and the epic. What the owner may change (model, due date, epic, the review at the end) changes in
// place: a click on the value opens its buttons under the table, with no menu.
export function ExecutionTable({
  task,
  epics,
  questions,
  subtasks,
  threshold,
}: {
  task: Task;
  epics: readonly Epic[];
  questions: readonly TaskQuestion[];
  subtasks: readonly TaskSubtask[];
  threshold: number | null;
}) {
  const { agents, projects, sessions, updateTask } = useStore();
  const [editing, setEditing] = useState<'model' | 'due' | null>(null);
  const project = projects.find((candidate) => candidate.id === task.projectId);
  const session = sessions.find((candidate) => candidate.id === task.sessionId);
  const settings = task.runSettings ?? null;
  const selection = effectiveRunSelection(project, settings);
  const own =
    settings !== null &&
    (settings.agent !== undefined || settings.model !== undefined || settings.effort !== undefined);
  const saveSettings = useAsyncAction((next: TaskRunSettings | null) => updateTask(task.id, { runSettings: next }), {
    fallback: 'Modification impossible',
  });
  const saveDue = useAsyncAction((dueDate: string | null) => updateTask(task.id, { dueDate }), {
    fallback: 'Modification de l’échéance impossible',
  });
  const saveEpic = useAsyncAction((epicId: string | null) => updateTask(task.id, { epicId }), {
    fallback: 'Changement d’epic impossible',
  });
  const release = releaseState(task, questions, threshold);
  const today = todayIso();
  const overdue = task.dueDate !== null && task.status !== 'done' && task.dueDate < today;
  const failure = saveSettings.error ?? saveDue.error ?? saveEpic.error;
  return (
    <section className="insp-sec" aria-label="Exécution">
      <h3 className="sec">Exécution</h3>
      <dl className="insp-kv">
        <Row label="Mode">{modeLabel(task, subtasks.length)}</Row>
        <Row label="Modèle">
          <button
            type="button"
            className="insp-value"
            aria-expanded={editing === 'model'}
            title="Changer l’agent, le modèle et l’effort de cette tâche"
            onClick={() => setEditing(editing === 'model' ? null : 'model')}
          >
            {selectionLabel(agents, selection)}
          </button>
          {own ? <span className="fnt"> propre à la tâche</span> : null}
        </Row>
        {editing === 'model' ? (
          <div className="insp-edit">
            <LlmSelector
              agents={agents}
              value={selection}
              disabled={saveSettings.busy}
              onChange={(next) =>
                void saveSettings.run({ ...settings, agent: next.agent, model: next.model, effort: next.effort })
              }
            />
            <div className="insp-edit-row">
              {own ? (
                <button
                  type="button"
                  className="btn sm"
                  disabled={saveSettings.busy}
                  title="Reprendre l’agent, le modèle et l’effort des sessions par défaut du projet"
                  onClick={() => void saveSettings.run(settings?.review === true ? { review: true } : null)}
                >
                  Suivre le projet
                </button>
              ) : (
                <span className="fnt">Agent, modèle et effort suivent le projet.</span>
              )}
            </div>
          </div>
        ) : null}
        <Row label="Compte">{accountLabel(settings)}</Row>
        <Row label="Dossier">{folderLabel(task, project?.workspaceMode, session)}</Row>
        {release === null ? null : (
          <Row label="Au déblocage">
            <span className="insp-release">
              <span
                className={`pill task-status ${release.tone === 'ok' ? 'running' : release.tone === 'warn' ? 'waiting' : ''}`}
              >
                {release.text}
              </span>
              {release.note === null ? null : <span className="fnt">{release.note}</span>}
            </span>
          </Row>
        )}
        <Row label="Relecture">
          <label className="insp-check">
            <input
              type="checkbox"
              checked={settings?.review === true}
              disabled={saveSettings.busy}
              onChange={(event) => void saveSettings.run({ ...settings, review: event.target.checked })}
            />
            à la fin
          </label>
        </Row>
        <Row label="Échéance">
          <button
            type="button"
            className={`insp-value${overdue ? ' overdue' : ''}`}
            aria-expanded={editing === 'due'}
            title="Modifier l’échéance"
            onClick={() => setEditing(editing === 'due' ? null : 'due')}
          >
            {task.dueDate === null ? 'aucune' : `${dueLabel(task.dueDate, today)}${overdue ? ' · en retard' : ''}`}
          </button>
          <span className="insp-postpone">
            {POSTPONES.map(({ label, short, by }) => (
              <button
                key={label}
                type="button"
                className="insp-link"
                title={`Repousser : ${label}`}
                disabled={saveDue.busy}
                onClick={() => void saveDue.run(postponed(task.dueDate, by, today))}
              >
                {short}
              </button>
            ))}
          </span>
        </Row>
        {editing === 'due' ? (
          <div className="insp-edit insp-edit-row">
            <input
              type="date"
              aria-label="Échéance"
              value={task.dueDate ?? ''}
              disabled={saveDue.busy}
              onChange={(event) => void saveDue.run(event.target.value === '' ? null : event.target.value)}
            />
            {task.dueDate === null ? null : (
              <button type="button" className="btn sm" disabled={saveDue.busy} onClick={() => void saveDue.run(null)}>
                Effacer
              </button>
            )}
          </div>
        ) : null}
        {epics.length > 0 ? (
          <Row label="Epic">
            <EpicChoice
              epics={epics}
              value={task.epicId ?? ''}
              maxTitle={80}
              onChange={(id) => void saveEpic.run(id === '' ? null : id)}
            />
          </Row>
        ) : null}
      </dl>
      {failure === null ? null : (
        <p className="form-error insp-error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
