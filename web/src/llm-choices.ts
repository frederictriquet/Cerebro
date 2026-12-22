import type { AgentInfo, Effort, SessionDefaults } from '../../shared/types.ts';

export type LlmSelection = Pick<SessionDefaults, 'agent' | 'model' | 'effort'>;

// Effort used when none is chosen: `high` when offered, otherwise the first level. Mirror of `defaultEffort` (server/catalog.ts).
export function defaultEffort(efforts: Effort[]): Effort | null {
  return efforts.includes('high') ? 'high' : (efforts[0] ?? null);
}

// Model and effort actually shown and launched: null resolves like `parseTuning` on the server.
export function llmChoices(agents: AgentInfo[], value: LlmSelection) {
  const info = agents.find((item) => item.agent === value.agent);
  const models = info?.models ?? [];
  const model = value.model ?? info?.defaultModel ?? null;
  const efforts = (model === null ? info?.efforts : models.find((item) => item.value === model)?.efforts) ?? [];
  const effort = value.effort ?? defaultEffort(efforts);
  return { info, models, efforts, model, effort };
}
