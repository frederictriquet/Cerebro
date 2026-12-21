import type { Task, TaskRunSettings } from '../../../shared/types.ts';
import { useAsyncAction } from '../async-action.ts';
import { LlmSelector, type LlmSelection } from '../LlmSelector.tsx';
import { useStore } from '../store.tsx';
import './backlog.css';

/** What the sessions of the task will use: its own settings over the ones of the project. */
export function effectiveRunSelection(
  project: { sessionDefaults?: LlmSelection } | undefined,
  runSettings: TaskRunSettings | null,
): LlmSelection {
  const defaults = project?.sessionDefaults ?? { agent: 'claude' as const, model: null, effort: null };
  return {
    agent: runSettings?.agent ?? defaults.agent,
    model: runSettings === null || runSettings.model === undefined ? defaults.model : runSettings.model,
    effort: runSettings === null || runSettings.effort === undefined ? defaults.effort : runSettings.effort,
  };
}

// [SPEC-PL-10] [SPEC-PL-11] « Exécution » of the decision inspector: the agent, model and effort of the sessions of the
// task, and whether its result is read before it is closed. A setting that is not set follows the project. The account,
// mode and folder come with the scheduler of lot 5, which is what uses them.
export function ExecutionSettings({ task }: { task: Task }) {
  const { agents, projects, updateTask } = useStore();
  const project = projects.find((candidate) => candidate.id === task.projectId);
  const settings = task.runSettings ?? null;
  const { run, busy, error } = useAsyncAction(
    (next: TaskRunSettings | null) => updateTask(task.id, { runSettings: next }),
    {
      fallback: 'Modification impossible',
    },
  );
  const own =
    settings !== null &&
    (settings.agent !== undefined || settings.model !== undefined || settings.effort !== undefined);
  return (
    <section className="decision-section" aria-label="Exécution">
      <h3>Exécution</h3>
      <LlmSelector
        agents={agents}
        value={effectiveRunSelection(project, settings)}
        disabled={busy}
        onChange={(selection) =>
          void run({ ...settings, agent: selection.agent, model: selection.model, effort: selection.effort })
        }
      />
      <label className="slack-toggle">
        <input
          type="checkbox"
          checked={settings?.review === true}
          disabled={busy}
          onChange={(event) => void run({ ...settings, review: event.target.checked })}
        />
        Relecture à la fin
      </label>
      <div className="row-actions">
        {own ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            title="Reprendre l’agent, le modèle et l’effort des sessions par défaut du projet"
            onClick={() => void run(settings?.review === true ? { review: true } : null)}
          >
            Suivre le projet
          </button>
        ) : (
          <span className="meta">Agent, modèle et effort suivent le projet.</span>
        )}
      </div>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
