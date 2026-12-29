import { useState } from 'react';
import { parseCopyChanges, parseCopyDiff, type CopyChanges, type CopyDiff } from '../../../shared/worktrees.ts';
import type { WorktreeView } from '../../../shared/worktrees.ts';
import { apiPath } from '../api.ts';
import { changesTotal, DIFF_LINES_SHOWN, diffLines, selectedFile, signed, STATUS_WORD } from './copy-changes.ts';
import { startingOrigins } from './copies.ts';
import { useLoaded, type Loaded } from './use-loaded.ts';

/** [SPEC-UI-8] « Fichiers » of the inspector: what the copy changes against its target, then the diff of one file. */

/** The list of changed files, one button per file; the file chosen is the one whose diff is below. */
export function ChangedFiles({
  state,
  selected,
  origins,
  onSelect,
}: {
  state: Loaded<CopyChanges>;
  selected: string | null;
  /** Files that hold content copied from the project when the copy was made. */
  origins: ReadonlyMap<string, 'départ' | 'mêlé'>;
  onSelect: (path: string) => void;
}) {
  return (
    <section className="git-inspector-section" aria-label="Fichiers">
      <h3>
        Fichiers{' '}
        {state.status === 'ready' ? <span className="git-section-total">{changesTotal(state.value)}</span> : null}
      </h3>
      {state.status === 'loading' ? <p className="meta">Lecture des fichiers…</p> : null}
      {state.status === 'error' ? (
        <p className="form-error" role="alert">
          Les fichiers de la copie ne sont pas lus : {state.message}
        </p>
      ) : null}
      {state.status === 'ready' && state.value.files.length === 0 ? (
        <p className="meta">Aucun fichier ne diffère de {state.value.target}.</p>
      ) : null}
      {state.status === 'ready' && state.value.files.length > 0 ? (
        <ul className="git-files">
          {state.value.files.map((file) => {
            const origin = origins.get(file.path);
            return (
              <li key={file.path}>
                <button
                  type="button"
                  className={`git-file${file.path === selected ? ' on' : ''}`}
                  aria-pressed={file.path === selected}
                  title={`${file.path} : ${STATUS_WORD[file.status]}${file.uncommitted ? ', pas encore commité' : ''}`}
                  onClick={() => onSelect(file.path)}
                >
                  <code className="git-file-path">{file.path}</code>
                  {file.uncommitted ? (
                    <span className="git-file-flag" title="Changement non commité">
                      <span aria-hidden="true">●</span>
                      <span className="sr-only">non commité</span>
                    </span>
                  ) : null}
                  {origin ? (
                    <span
                      className="pill"
                      title={
                        origin === 'départ'
                          ? 'Changements recopiés du projet à la création de la copie'
                          : 'Changements recopiés du projet, mêlés au travail fait depuis'
                      }
                    >
                      {origin === 'départ' ? 'recopié du projet' : 'en partie recopié du projet'}
                    </span>
                  ) : null}
                  <span className="git-file-count">
                    <span className="plus">{signed(file.added, '+')}</span>{' '}
                    <span className="minus">{signed(file.removed, '−')}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/** The hunks of the file chosen, numbered, added lines and removed lines marked as in the mockups. */
export function DiffView({ path, state }: { path: string; state: Loaded<CopyDiff> }) {
  return (
    <section className="git-inspector-section" aria-label={`Diff de ${path}`}>
      <h3 title={path}>
        <code className="git-diff-path">{path}</code>
      </h3>
      {state.status === 'loading' ? <p className="meta">Lecture du diff…</p> : null}
      {state.status === 'error' ? (
        <p className="form-error" role="alert">
          Le diff n’est pas lu : {state.message}
        </p>
      ) : null}
      {state.status === 'ready' ? <DiffLines diff={state.value} /> : null}
    </section>
  );
}

function DiffLines({ diff }: { diff: CopyDiff }) {
  if (diff.binary) return <p className="meta">Fichier binaire : pas d’aperçu des lignes.</p>;
  if (diff.patch === '') return <p className="meta">Aucune ligne ne change : seul le mode du fichier change.</p>;
  const lines = diffLines(diff.patch);
  const shown = lines.slice(0, DIFF_LINES_SHOWN);
  return (
    <>
      <div className="git-diff" role="table" aria-label="Lignes modifiées">
        {shown.map((line, index) => (
          <div key={index} className={`dl ${line.kind}`} role="row">
            <span role="cell">{line.number ?? ''}</span>
            <span role="cell">
              {line.kind === 'add' || line.kind === 'del' ? (
                <span className="sr-only">{line.kind === 'add' ? 'ajoutée : ' : 'supprimée : '}</span>
              ) : null}
              {line.text}
            </span>
          </div>
        ))}
      </div>
      {lines.length > shown.length ? (
        <p className="meta">… et {lines.length - shown.length} lignes de plus, non affichées.</p>
      ) : null}
      {diff.truncated ? <p className="meta">Le diff est coupé : le fichier change sur plus de 512 Ko.</p> : null}
    </>
  );
}

/**
 * [SPEC-UI-8] Reads the changes of the copy from the server, and the diff of the file chosen (the first one at the
 * start). Both are read again when the copy changes (its fingerprint), without blanking what is shown.
 * A choice belongs to one copy: another copy starts from its first file.
 */
export function CopyChangesPanel({ view }: { view: WorktreeView }) {
  const changes = useLoaded(apiPath`/api/worktrees/${view.id}/changes`, parseCopyChanges, view.fingerprint);
  const [chosen, setChosen] = useState<{ copy: string; path: string } | null>(null);
  const files = changes.status === 'ready' ? changes.value.files : [];
  const selected = selectedFile(files, chosen, view.id);
  const diff = useLoaded(
    selected === null ? null : apiPath`/api/worktrees/${view.id}/diff?path=${selected}`,
    parseCopyDiff,
    view.fingerprint,
  );
  return (
    <>
      <ChangedFiles
        state={changes}
        selected={selected}
        origins={startingOrigins(view)}
        onSelect={(path) => setChosen({ copy: view.id, path })}
      />
      {selected !== null ? <DiffView path={selected} state={diff} /> : null}
    </>
  );
}
