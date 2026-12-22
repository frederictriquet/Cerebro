import type { AgentInfo, Session } from '../../../shared/types.ts';

/** The model of a session as the agent's list names it (« Opus 5.5 »), the raw value when the list lacks it; null for the default. */
export function sessionModelLabel(
  session: Pick<Session, 'agent' | 'model'>,
  agents: readonly AgentInfo[],
): string | null {
  if (session.model === null) return null;
  const known = agents
    .find((candidate) => candidate.agent === session.agent)
    ?.models.find((m) => m.value === session.model);
  return known?.label ?? session.model;
}
