import { useCallback, useState, type ReactNode } from 'react';
import { ActivityStatus } from '../ActivityStatus.tsx';
import { plural, sessionTitle } from '../format.ts';
import { usePolling } from '../polling.tsx';
import type { GitCommitPreview, GitInfo, Project, Session } from '../../../shared/types.ts';
import { previewError } from './repositories.ts';
import { readGitPreviews } from './useProjectGits.ts';

const REFRESH_MS = 10_000;

/** Fichiers comptés comme modifiés, dans l'ordre de `git status` ; un dossier non suivi y figure une fois (`dossier/`). */
export function DirtyFileList({ git, noteClassName }: { git: GitInfo; noteClassName: string }) {
  const files = git.dirtyFiles;
  if (!files) return <p className={noteClassName}>Liste indisponible sur cette machine.</p>;
  return (
    <>
      <ul className="git-file-list">
        {/* Un même chemin peut figurer deux fois (`git rm --cached` : supprimé de l'index et non suivi). */}
        {files.paths.map((path, index) => (
          <li key={`${index}:${path}`}>
            <code>{path}</code>
          </li>
        ))}
      </ul>
      {files.truncated ? (
        <p className={noteClassName}>
          Les {files.paths.length} premiers fichiers sont affichés sur {git.dirty}.
        </p>
      ) : null}
    </>
  );
}

/** Session en tour dans le dossier du projet : le serveur refuse alors le commit automatique (automatic-commits.ts). */
export function workingInProjectFolder(session: Session): boolean {
  return session.worktree === null && session.status !== 'idle' && session.status !== 'exited';
}

/** Ce qui arrêtera un commit automatique du projet, dit avant de cliquer. */
export function CommitBlockers({ git, busy }: { git: GitInfo; busy: readonly Session[] }) {
  const staged = git.staged ?? 0;
  if (busy.length === 0 && staged === 0) return null;
  return (
    <ul className="commit-blockers" aria-label="Avant de commiter">
      {busy.length > 0 ? (
        <li>
          {busy.length === 1
            ? `« ${sessionTitle(busy[0]?.title ?? '')} » travaille encore dans ce dossier`
            : `${busy.length} sessions travaillent encore dans ce dossier`}{' '}
          : le commit automatique sera refusé jusqu’à la fin de leur tour.
        </li>
      ) : null}
      {staged > 0 ? (
        <li>
          {plural(staged, 'fichier déjà indexé', 'fichiers déjà indexés')} : le commit automatique s’arrêtera s’il
          touche les mêmes lignes.
        </li>
      ) : null}
    </ul>
  );
}

export function CommitPreviewSection({
  id,
  label,
  count,
  preview,
  error,
  heading,
}: {
  id: string;
  label: string;
  count: number;
  preview: GitCommitPreview | undefined;
  error: string | null;
  heading: (upstream: string) => ReactNode;
}) {
  return (
    <section id={id} className="git-preview" aria-label={label}>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : preview ? (
        <>
          <p className="meta">{heading(preview.upstream)}</p>
          <ol className="git-pending-list">
            {preview.commits.map((commit) => (
              <li key={commit.hash}>
                <code title={commit.hash}>{commit.hash.slice(0, 8)}</code>
                <span className="git-commit-subject">{commit.subject}</span>
                <span className="meta git-commit-author">Auteur : {commit.author}</span>
              </li>
            ))}
          </ol>
          {preview.truncated ? (
            <p className="meta">
              Les {preview.commits.length} commits les plus récents sont affichés sur {count}.
            </p>
          ) : null}
        </>
      ) : (
        <p className="meta">
          <ActivityStatus>Chargement des commits…</ActivityStatus>
        </p>
      )}
    </section>
  );
}

/**
 * [SPEC-UI-8] What a repository unfolds in the Git space, and the table does not say: the blockers of an automatic
 * commit, the modified files, the commits to pull and the commits to push. `previews` is the answer of the server
 * with the two lists of commits (null until it arrives), `failed` that the last read of it failed.
 */
export function RepositoryDetailsView({
  id,
  git,
  busy,
  previews,
  failed,
}: {
  id: string;
  git: GitInfo;
  busy: readonly Session[];
  previews: GitInfo | null;
  failed: boolean;
}) {
  const ahead = git.ahead ?? 0;
  const behind = git.behind ?? 0;
  const loaded = previews !== null;
  const nothing = busy.length === 0 && (git.staged ?? 0) === 0 && git.dirty === 0 && ahead === 0 && behind === 0;
  return (
    <div className="git-details" id={id}>
      <CommitBlockers git={git} busy={busy} />
      {git.dirty > 0 ? (
        <section className="git-preview" aria-label="Fichiers modifiés">
          <p className="meta">{plural(git.dirty, 'fichier modifié', 'fichiers modifiés')}</p>
          <DirtyFileList git={git} noteClassName="meta" />
        </section>
      ) : null}
      {behind > 0 ? (
        <CommitPreviewSection
          id={`${id}-incoming`}
          label="Commits à tirer"
          count={behind}
          preview={previews?.incomingCommits}
          error={previewError(previews?.incomingCommits, previews?.incomingCommitsError, loaded, failed)}
          heading={(upstream) => (
            <>
              Commits distants sur <strong>{upstream}</strong> absents localement
            </>
          )}
        />
      ) : null}
      {ahead > 0 ? (
        <CommitPreviewSection
          id={`${id}-pending`}
          label="Commits à pousser"
          count={ahead}
          preview={previews?.pendingCommits}
          error={previewError(previews?.pendingCommits, previews?.pendingCommitsError, loaded, failed)}
          heading={(upstream) => (
            <>
              Commits locaux absents de <strong>{upstream}</strong>
            </>
          )}
        />
      ) : null}
      {nothing ? (
        <p className="meta">Rien à signaler : aucun fichier modifié, aucun commit à pousser ni à tirer.</p>
      ) : null}
    </div>
  );
}

/**
 * The details of a repository row. The files and the blockers come from the row; the lists of commits, which the
 * server builds only on request, are read when the row unfolds and again every 10 seconds while it stays so.
 */
export function RepositoryDetails({
  id,
  project,
  git,
  sessions,
}: {
  id: string;
  project: Project;
  git: GitInfo;
  sessions: readonly Session[];
}) {
  const ahead = git.ahead ?? 0;
  const behind = git.behind ?? 0;
  const [previews, setPreviews] = useState<GitInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(
    () => readGitPreviews(project.id, { push: ahead > 0, pull: behind > 0 }),
    [project.id, ahead, behind],
  );
  usePolling(load, REFRESH_MS, {
    enabled: ahead > 0 || behind > 0,
    onData: (info) => {
      setPreviews(info);
      setFailed(false);
    },
    onError: () => setFailed(true),
  });
  const busy = sessions.filter((session) => session.projectId === project.id && workingInProjectFolder(session));
  return <RepositoryDetailsView id={id} git={git} busy={busy} previews={previews} failed={failed} />;
}
