import { neverAnalyzedOpenTasks } from '../../../shared/analysis.ts';
import { useAsyncAction } from '../async-action.ts';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';

const FALLBACK = 'Analyse impossible';

/**
 * [SPEC-PL-2] [SPEC-PL-10] « N tâches ouvertes jamais analysées · Analyser », under the rule of the column Analyse: no
 * analysis runs back in time on its own, the owner asks for it while some tasks wait. The line is there only if some
 * wait (same rule as `POST /api/projects/:id/analyze-open`). In « Tous » one button calls the route of each project that
 * has some, in turn; a project that fails is named in the message under the line, the others are analyzed.
 */
export function UnanalyzedLine({ projectId }: { projectId: string | null }) {
  const { tasks, projects, analyzeOpenTasks } = useStore();
  const waiting = projects
    .filter((project) => projectId === null || project.id === projectId)
    .map((project) => ({ project, count: neverAnalyzedOpenTasks(tasks, project.id).length }))
    .filter((entry) => entry.count > 0);
  const { run, busy, error } = useAsyncAction(
    async () => {
      const failures: string[] = [];
      for (const { project } of waiting) {
        try {
          await analyzeOpenTasks(project.id);
        } catch (cause) {
          const reason = errorMessage(cause, FALLBACK);
          failures.push(projectId === null ? `${project.name} : ${reason}` : reason);
        }
      }
      if (failures.length > 0) throw new Error(failures.join(' · '));
    },
    { fallback: FALLBACK },
  );
  const total = waiting.reduce((sum, entry) => sum + entry.count, 0);
  if (total === 0) return null;
  const byProject =
    waiting.length > 1 ? waiting.map(({ project, count }) => `${project.name} ${count}`).join(' · ') : undefined;
  return (
    <div className="pl-unseen">
      <span title={byProject}>
        {total === 1 ? '1 tâche ouverte jamais analysée' : `${total} tâches ouvertes jamais analysées`}
      </span>
      <button type="button" className="btn sm" disabled={busy} onClick={() => void run()}>
        Analyser
      </button>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
