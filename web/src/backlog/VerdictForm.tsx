import { useState } from 'react';
import type { TaskVerdict } from '../../../shared/analysis.ts';
import type { Task } from '../../../shared/types.ts';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useStore } from '../store.tsx';
import { correctVerdict } from './decision-api.ts';
import { VERDICT_LABELS } from './decision-model.ts';
import { taskCode, taskTitle } from './tasks.ts';
import './backlog.css';

const VERDICTS: TaskVerdict[] = ['autonomous', 'human', 'prerequisite'];
const MAX_LISTED = 40;

/** What a correction needs before it is sent: a note for « Humain », a task for « Prérequis ». Null: it can go. */
export function verdictProblem(verdict: TaskVerdict, note: string, dependsOn: readonly string[]): string | null {
  if (verdict === 'human' && note.trim() === '') return 'Dites en une phrase ce que vous voulez faire vous-même';
  if (verdict === 'prerequisite' && dependsOn.length === 0) return 'Choisissez au moins une tâche à attendre';
  return null;
}

// [SPEC-PL-4] « Corriger le verdict » : the owner's word replaces the verdict until the next analysis; the analysis it
// corrects stays in the history.
export function VerdictForm({ task, onClose }: { task: Task; onClose: () => void }) {
  const { tasks } = useStore();
  const [verdict, setVerdict] = useState<TaskVerdict>(task.triage?.verdict ?? 'human');
  const [note, setNote] = useState('');
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const { run, busy, error } = useAsyncAction(
    async () => {
      await correctVerdict(task.id, verdict, note.trim(), verdict === 'prerequisite' ? dependsOn : []);
      onClose();
    },
    { fallback: 'Correction impossible' },
  );
  const candidates = tasks.filter(
    (other) => other.projectId === task.projectId && other.id !== task.id && other.status !== 'done',
  );
  const problem = verdictProblem(verdict, note, dependsOn);
  return (
    <form
      className="decision-verdict"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem === null) void run();
      }}
    >
      <ChoiceGroup
        compact
        label="Verdict"
        value={verdict}
        disabled={busy}
        options={VERDICTS.map((value) => ({ value, label: VERDICT_LABELS[value] }))}
        onChange={setVerdict}
      />
      {verdict === 'prerequisite' ? (
        <div className="decision-chips" role="group" aria-label="Tâches à attendre">
          {candidates.slice(0, MAX_LISTED).map((other) => {
            const picked = dependsOn.includes(other.id);
            return (
              <button
                key={other.id}
                type="button"
                className={picked ? 'btn primary' : 'btn'}
                aria-pressed={picked}
                title={taskTitle(other.text)}
                disabled={busy}
                onClick={() =>
                  setDependsOn(picked ? dependsOn.filter((id) => id !== other.id) : [...dependsOn, other.id])
                }
              >
                {taskCode(other)} · {taskTitle(other.text).slice(0, 28)}
              </button>
            );
          })}
          {candidates.length > MAX_LISTED ? (
            <span className="meta">
              {candidates.length - MAX_LISTED} autres tâches : ajoutez-les par « Dépendances »
            </span>
          ) : null}
        </div>
      ) : (
        <textarea
          rows={2}
          aria-label="Note"
          placeholder={verdict === 'human' ? 'Ce que vous voulez faire vous-même' : 'Pourquoi (facultatif)'}
          value={note}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
      )}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="row-actions">
        <button type="submit" className="btn primary" disabled={busy || problem !== null} title={problem ?? undefined}>
          Corriger
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Annuler
        </button>
      </div>
    </form>
  );
}
