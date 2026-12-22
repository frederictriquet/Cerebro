import type { Provenance } from '../../../shared/git.ts';
import type { AgentUsage } from '../../../shared/machine.ts';
import type { GitInfo, Session } from '../../../shared/types.ts';
import { plural } from '../format.ts';

// [SPEC-UI-5] What the Suivi tab of the inspector tells about a session besides its sub-tasks: the table « Contexte »,
// the files the session touched, and the quota of its account. Pure functions: the component only draws them.

/** `refs/heads/master` and `master` both give `master`; a detached or unknown branch gives null. */
export const branchName = (ref: string | null | undefined): string | null =>
  ref === null || ref === undefined || ref === '' ? null : ref.replace(/^refs\/heads\//, '');

/** « master · 3 modifiés »: the count is left out while it is not known. */
export function branchText(branch: string, modified: number | null): string {
  return modified === null ? branch : `${branch} · ${plural(modified, 'modifié', 'modifiés')}`;
}

/**
 * The usage of the account the session runs under: the Claude account it was launched with (the first Claude entry when
 * it follows the default one), or the entry of its agent.
 */
export function usageOf(
  usage: readonly AgentUsage[],
  session: Pick<Session, 'agent' | 'claudeAccount'>,
): AgentUsage | null {
  const ofAgent = usage.filter((entry) => entry.agent === session.agent);
  if (session.agent !== 'claude' || session.claudeAccount === null) return ofAgent[0] ?? null;
  return ofAgent.find((entry) => entry.account?.id === session.claudeAccount) ?? null;
}

/** « 2 % de la fenêtre de 5 h »; the reason when the account reports no window; null when nothing is known of it. */
export function quotaText(entry: AgentUsage | null): string | null {
  const window = entry?.windows[0];
  if (window !== undefined) return `${Math.round(window.percent)} % de la fenêtre de ${window.label}`;
  return entry?.error ? `indisponible : ${entry.error}` : null;
}

/** Branch and number of modified files of the folder the session works in, where each of them can be read. */
export function folderState(
  workspace: Provenance['workspace'] | undefined,
  changes: Provenance['changes'],
  git: Pick<GitInfo, 'branch' | 'dirty'> | null,
): { branch: string | null; modified: number | null } {
  if (workspace === undefined) return { branch: null, modified: null };
  const own = branchName(workspace.branch);
  if (workspace.mode === 'isolated') return { branch: own, modified: changes.length };
  // The project's own folder is on whichever branch it is on now: only its Git state says which.
  if (workspace.mode === 'shared') return { branch: own ?? git?.branch ?? null, modified: git?.dirty ?? null };
  return { branch: own, modified: null };
}

/** A long path keeps its last folders (`…/repos/fournil`); the row keeps the whole path in its title. */
export function shortPath(path: string, max = 30): string {
  if (path.length <= max) return path;
  const parts = path.split('/').filter((part) => part !== '');
  let text = parts[parts.length - 1] ?? path;
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    const longer = `${parts[index]}/${text}`;
    if (longer.length + 2 > max) break;
    text = longer;
  }
  return `…/${text}`;
}

export interface ContextRow {
  name: string;
  value: string;
  /** The whole fact when `value` is a shortened form of it. */
  title?: string;
}

export interface ContextInput {
  session: Pick<Session, 'agent' | 'claudeAccount' | 'extensionIds' | 'status'>;
  workspace: Provenance['workspace'] | undefined;
  /** Branch of the folder, from the workspace or, for the project's own folder, from its Git state. */
  branch: string | null;
  /** Files modified and not committed in that folder; null while unknown. */
  modified: number | null;
  /** Name other sessions write to; null when no process carries the session. */
  peerName: string | null;
  quota: string | null;
}

/** Rows of the table « Contexte », in the order of the mockup; a fact that does not apply to the agent is not listed. */
export function contextRows(input: ContextInput): ContextRow[] {
  const { session, workspace, branch, modified, peerName, quota } = input;
  const rows: ContextRow[] = [];
  if (workspace !== undefined) rows.push({ name: 'Dossier', value: shortPath(workspace.path), title: workspace.path });
  if (branch !== null) rows.push({ name: 'Branche', value: branchText(branch, modified) });
  if (session.agent === 'claude') rows.push({ name: 'Compte', value: session.claudeAccount ?? 'principal (auto)' });
  rows.push({
    name: 'Extensions',
    value: session.extensionIds.length > 0 ? session.extensionIds.join(', ') : 'aucune',
  });
  if (session.agent === 'claude' && session.status !== 'exited') rows.push({ name: 'Nom', value: peerName ?? '—' });
  if (quota !== null) rows.push({ name: 'Quota', value: quota });
  return rows;
}

export interface TouchedFiles {
  /** « Fichiers touchés » for a copy of its own, « Fichiers modifiés » for the folder shared with the others. */
  title: string;
  paths: { path: string; note: string | null }[];
  /** True when more files are modified than the list holds. */
  truncated: boolean;
}

/**
 * The files to show under the context. In its own copy the changes are those of the session (the provenance says which
 * are certain); in the project's folder nothing tells the session's changes from the others', so the list is that of the
 * modified files of the folder, and says so.
 */
export function touchedFiles(
  workspace: Provenance['workspace'] | undefined,
  changes: Provenance['changes'],
  git: Pick<GitInfo, 'dirtyFiles'> | null,
): TouchedFiles | null {
  if (workspace === undefined) return null;
  if (workspace.mode === 'isolated') {
    return {
      title: 'Fichiers touchés',
      paths: changes.map((change) => ({
        path: change.path,
        note: change.certainty === 'uncertain' ? 'auteur incertain' : null,
      })),
      truncated: false,
    };
  }
  if (workspace.mode === 'shared' && git?.dirtyFiles !== undefined) {
    return {
      title: 'Fichiers modifiés du dossier',
      paths: git.dirtyFiles.paths.map((path) => ({ path, note: null })),
      truncated: git.dirtyFiles.truncated,
    };
  }
  return null;
}
