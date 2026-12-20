import { needsAttention, plural, relativeTime } from '../format.ts';
import type { GitCommitPreview, GitInfo, Project, Session } from '../../../shared/types.ts';
import { pullBlockedReason, pushBlockedReason } from '../../../shared/types.ts';
import { filterSessions } from '../sessions/model.ts';

export type GapTone = 'ahead' | 'behind' | 'diverged' | 'clean' | 'none';

/** « Écart » of a repository ([SPEC-UI-8]): commits to push (↑) and to pull (↓) against the upstream. */
export function repositoryGap(git: GitInfo): { text: string; tone: GapTone; title: string } {
  if (git.error !== undefined || !git.repository)
    return { text: '—', tone: 'none', title: git.error ?? 'Pas un dépôt Git' };
  if (git.branch === null) return { text: 'HEAD détachée', tone: 'none', title: 'Aucune branche : rien à comparer' };
  if (!git.hasUpstream)
    return { text: 'sans upstream', tone: 'none', title: 'La branche ne suit aucune branche distante' };
  const ahead = git.ahead ?? 0;
  const behind = git.behind ?? 0;
  if (ahead > 0 && behind > 0) {
    return {
      text: `↑${ahead} ↓${behind}`,
      tone: 'diverged',
      title: `${plural(ahead, 'commit')} à pousser, ${plural(behind, 'commit')} à tirer`,
    };
  }
  if (ahead > 0) return { text: `↑${ahead}`, tone: 'ahead', title: `${plural(ahead, 'commit')} à pousser` };
  if (behind > 0) return { text: `↓${behind}`, tone: 'behind', title: `${plural(behind, 'commit')} à tirer` };
  return { text: 'à jour', tone: 'clean', title: 'Identique à la branche distante' };
}

/** Commits to pull, as the tab badge « ↓N » counts them: none while HEAD is detached or without an upstream. */
export function behindOf(git: GitInfo): number {
  return git.branch !== null ? (git.behind ?? 0) : 0;
}

/** « Dernier commit » and « Quand »: dashes when the machine does not serve `lastCommit` or the repository has none. */
export function lastCommitCells(
  git: GitInfo,
  now: number,
): { subject: string | null; when: string | null; date: string | null } {
  const last = git.lastCommit;
  if (last === undefined) return { subject: null, when: null, date: null };
  const at = Date.parse(last.date);
  return { subject: last.subject, when: Number.isNaN(at) ? null : relativeTime(at, now), date: last.date };
}

/** « Sessions » of a repository: the active ones of the project, and how many of them wait for the user. */
export function repositorySessions(
  sessions: readonly Session[],
  projectId: string,
  now: number,
): { active: number; attention: number; text: string } {
  const own = sessions.filter((session) => session.projectId === projectId);
  const active = filterSessions(own, 'active', now).length;
  const attention = own.filter(needsAttention).length;
  return { active, attention, text: plural(active, 'active') };
}

export interface RepositoryActions {
  commit: boolean;
  review: boolean;
  push: string | null;
  pull: string | null;
}

/** Why a button of the row cannot be used (null: it can): the reasons are those of the buttons of the project page. */
export function repositoryActions(git: GitInfo): RepositoryActions {
  const readable = git.repository && git.error === undefined;
  return {
    commit: readable && git.dirty > 0,
    review: readable,
    push: readable ? pushBlockedReason(git) : 'Dépôt illisible',
    pull: readable ? pullBlockedReason(git) : 'Dépôt illisible',
  };
}

/** Tooltip of « Pull »: why it is blocked, or what it does (a diverged branch has its local commits rebased). */
export function pullTitle(git: GitInfo, blocked: string | null): string {
  const behind = git.behind ?? 0;
  const ahead = git.ahead ?? 0;
  if (blocked !== null) return behind > 0 ? `${blocked} (${plural(behind, 'commit')} à tirer)` : blocked;
  if (behind > 0 && ahead > 0) {
    return `Tirer ${plural(behind, 'commit')} et rebaser automatiquement ${plural(ahead, 'commit')} ${ahead > 1 ? 'locaux' : 'local'}`;
  }
  return behind > 0 ? `Tirer ${plural(behind, 'commit')} depuis l’upstream` : 'Tirer les commits de l’upstream';
}

/** Tooltip of « Push »: why it is blocked, or what it does (a diverged branch is rebased first). */
export function pushTitle(git: GitInfo, blocked: string | null): string {
  if (blocked !== null) return blocked;
  const behind = git.behind ?? 0;
  if (behind > 0 && (git.ahead ?? 0) > 0) {
    return `Rebaser sur l’upstream (${plural(behind, 'commit')} à tirer) puis pousser vers les remotes`;
  }
  return 'Pousser les commits locaux vers les remotes';
}

/** The repositories « Tout tirer » pulls: commits to pull and a pull that is not blocked. */
export function pullable(rows: readonly { projectId: string; git: GitInfo | null }[]): string[] {
  return rows
    .filter(
      ({ git }) => git !== null && git.error === undefined && (git.behind ?? 0) > 0 && pullBlockedReason(git) === null,
    )
    .map((row) => row.projectId);
}

/**
 * Tooltip of « Commit… »: the commit split of the project ([SPEC-UI-9]) and whether the commits are then pushed. The
 * dialog applies the same split, so the tooltip says what the click does.
 */
export function commitTitle(project: Pick<Project, 'commitSettings' | 'autoPush'>): string {
  const split = project.commitSettings.strategy === 'atomic' ? 'un commit par intention' : 'un seul commit';
  return `Commiter les changements : ${split}, ${project.autoPush ? 'puis pousser (push auto)' : 'sans pousser'}`;
}

/**
 * Why a list of commits is not shown under a repository: the error of the server, a failed read, or a server that
 * does not list them (an older machine). Null while it loads or when the list is there.
 */
export function previewError(
  preview: GitCommitPreview | undefined,
  serverError: string | undefined,
  loaded: boolean,
  failed: boolean,
): string | null {
  if (serverError) return serverError;
  if (preview) return null;
  if (failed) return 'Impossible de charger les commits. Nouvelle tentative dans quelques instants.';
  return loaded ? 'Aperçu indisponible sur cette machine.' : null;
}
