import { EFFORTS, type AgentInfo, type Effort, type SessionDefaults } from '../../shared/types.ts';

export type LlmSelection = Pick<SessionDefaults, 'agent' | 'model' | 'effort'>;

// Effort used when none is chosen: `high` when offered, otherwise the first level. Mirror of `defaultEffort` (server/catalog.ts).
export function defaultEffort(efforts: Effort[]): Effort | null {
  return efforts.includes('high') ? 'high' : (efforts[0] ?? null);
}

// Model and effort actually shown and launched: null resolves like `parseTuning` on the server; an absent field
// (`undefined`) leaves its choice unchecked when projects disagree.
export function llmChoices(agents: AgentInfo[], value: Partial<LlmSelection>) {
  const info = value.agent === undefined ? undefined : agents.find((item) => item.agent === value.agent);
  const models = info?.models ?? [];
  const model = value.model === undefined ? null : (value.model ?? info?.defaultModel ?? null);
  const efforts =
    (value.model === undefined
      ? info?.efforts && info.efforts.length > 0
        ? info.efforts
        : EFFORTS.filter((item) => models.some((m) => m.efforts?.includes(item)))
      : model === null
        ? info?.efforts
        : models.find((item) => item.value === model)?.efforts) ?? [];
  const effort = value.effort === undefined ? null : (value.effort ?? defaultEffort(efforts));
  return { info, models, efforts, model, effort };
}
