import type { TaskRunSettings } from '../../../shared/types.ts';
import type { LlmSelection } from '../LlmSelector.tsx';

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
