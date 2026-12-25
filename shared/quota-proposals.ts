import { isRecord } from './parse.ts';

/** [SPEC-PL-19] A Claude account in a proposal: the name the usage bar gives it (« claude 2 ») and its rounded load. */
export interface QuotaAccount {
  /** `null`: the main account. */
  id: string | null;
  name: string;
  percent: number;
}

/** [SPEC-PL-19] What waits for another account: an open session, or the sub-task that a task's imposed account holds. */
export type QuotaCase = { kind: 'session'; sessionId: string } | { kind: 'task'; taskId: string; subtaskId: string };

/** [SPEC-PL-19] « Quota atteint : proposer une nouvelle session »: nothing starts until the owner clicks. */
export type QuotaProposal = QuotaCase & {
  /** The same for the same case on the same account. */
  id: string;
  projectId: string;
  /** The quota cap applied, in percent. */
  cap: number;
  from: QuotaAccount;
  to: QuotaAccount;
};

function parseQuotaAccount(v: unknown): QuotaAccount | null {
  if (!isRecord(v) || (v.id !== null && typeof v.id !== 'string')) return null;
  if (typeof v.name !== 'string' || typeof v.percent !== 'number') return null;
  return { id: v.id, name: v.name, percent: v.percent };
}

function parseQuotaCase(v: Record<string, unknown>): QuotaCase | null {
  if (v.kind === 'session' && typeof v.sessionId === 'string') return { kind: 'session', sessionId: v.sessionId };
  if (v.kind === 'task' && typeof v.taskId === 'string' && typeof v.subtaskId === 'string')
    return { kind: 'task', taskId: v.taskId, subtaskId: v.subtaskId };
  return null;
}

/** The proposals of an event; one that cannot be read is left out. */
export function parseQuotaProposals(v: unknown): QuotaProposal[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((item: unknown) => {
    if (!isRecord(item)) return [];
    const { id, projectId, cap } = item;
    const about = parseQuotaCase(item);
    const from = parseQuotaAccount(item.from);
    const to = parseQuotaAccount(item.to);
    if (about === null || from === null || to === null) return [];
    if (typeof id !== 'string' || typeof projectId !== 'string' || typeof cap !== 'number') return [];
    return [{ ...about, id, projectId, cap, from, to }];
  });
}
