import type { Provenance } from '../../../shared/git.ts';
import type { AgentUsage } from '../../../shared/machine.ts';
import type { GitInfo, Session } from '../../../shared/types.ts';
import { HEURISTIC_IDLE_REASON } from '../../../shared/sessions.ts';
import { AGENT_LABEL, displayStatus, formatDateTime, MODE_LABEL, plural, STATUS_LABEL } from '../format.ts';

// [SPEC-UI-5] What the session view tells about a session besides its sub-tasks: its state, the facts listed in the menu
// « … », the files it touched, and the quota of its account. Pure functions: the component only draws them.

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

const WORKSPACE_LABEL: Record<Provenance['workspace']['mode'], string> = {
  isolated: 'copie isolée',
  shared: 'dossier du projet',
  unknown: 'provenance inconnue',
};

export interface DetailInput {
  session: Pick<
    Session,
    'agent' | 'effort' | 'mode' | 'claudeAccount' | 'status' | 'exitCode' | 'worktree' | 'createdAt'
  >;
  modelLabel: string | null;
  workspace: Provenance['workspace'] | undefined;
  /** Branch of the folder, from the workspace or, for the project's own folder, from its Git state. */
  branch: string | null;
  /** Files modified and not committed in that folder; null while unknown. */
  modified: number | null;
  epicTitle: string | null;
  extensionNames: readonly string[];
  quota: string | null;
}

/** [SPEC-UI-5] The facts of the session listed in the menu « … » of its header; one that does not apply is left out. */
export function sessionDetails(input: DetailInput): [string, string][] {
  const { session, modelLabel, workspace, branch, modified, epicTitle, extensionNames, quota } = input;
  const rows: [string, string][] = [
    ['Agent', AGENT_LABEL[session.agent]],
    ['Modèle', modelLabel ?? 'par défaut'],
    ['Effort', session.effort ?? 'par défaut'],
    ['Mode', MODE_LABEL[session.mode]],
  ];
  if (session.agent === 'claude') rows.push(['Compte', session.claudeAccount ?? 'principal (auto)']);
  if (quota !== null) rows.push(['Quota', quota]);
  if (workspace !== undefined) rows.push(['Dossier', `${WORKSPACE_LABEL[workspace.mode]} · ${workspace.path}`]);
  if (branch !== null) rows.push(['Branche', branchText(branch, modified)]);
  if (session.worktree !== null)
    rows.push(['Copie de travail', session.worktree.name + (session.worktree.removed ? ' (retirée)' : '')]);
  if (epicTitle !== null) rows.push(['Epic', epicTitle]);
  if (extensionNames.length > 0) rows.push(['Extensions', extensionNames.join(', ')]);
  rows.push(['Démarrage', formatDateTime(session.createdAt)]);
  if (session.status === 'exited' && session.exitCode !== null) rows.push(['Code de sortie', String(session.exitCode)]);
  return rows;
}

const END_OF_TURN = 'Tour terminé';

/**
 * [SPEC-UI-5] The state written beside the title, and the reason that takes a line of its own under the header. A plain
 * end of turn is the state itself; a permission, a question or an error keeps its line, where it can be read whole.
 */
export function headerState(
  session: Pick<Session, 'status' | 'updatedAt' | 'attentionReason' | 'exitCode'>,
  now: number,
): { text: string; reason: string | null } {
  const reason = session.attentionReason;
  if (session.status !== 'waiting' && reason === END_OF_TURN) return { text: END_OF_TURN, reason: null };
  const label = STATUS_LABEL[displayStatus(session, now)];
  if (reason === HEURISTIC_IDLE_REASON) return { text: label, reason: null };
  const failed = session.status === 'exited' && session.exitCode !== null && session.exitCode !== 0;
  return { text: failed ? `${label} · code ${session.exitCode}` : label, reason };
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
