import { useCallback, useEffect, useState } from 'react';
import { ActivityStatus } from '../ActivityStatus.tsx';
import { deleteCouncil, listCouncils } from '../api.ts';
import { CouncilLaunch } from '../CouncilLaunch.tsx';
import { CouncilRunView } from '../CouncilRunView.tsx';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { COUNCIL_STATUS_LABEL, errorMessage, plural, truncate } from '../format.ts';
import { useNow, usePolling } from '../polling.tsx';
import { useStore } from '../store.tsx';
import type { CouncilRun } from '../../../shared/types.ts';
import { councilRowMeta, councilSelection, NEW_COUNCIL, type CouncilPick } from './council-list.ts';
import { Help } from '../Help.tsx';
import '../frame/space.css';
import './council-space.css';

const QUESTION_PREVIEW = 120;
// Follows the councils under way, without a real-time event.
const REFRESH_MS = 5000;

export function CouncilRow({
  run,
  meta,
  selected,
  onPick,
}: {
  run: CouncilRun;
  meta: string;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={`council-row ${run.status}${selected ? ' selected' : ''}`}
        aria-current={selected ? 'true' : undefined}
        title={run.question}
        onClick={onPick}
      >
        <span className={`council-run-status ${run.status}`}>{COUNCIL_STATUS_LABEL[run.status].toLowerCase()}</span>
        <span className="council-row-question">{truncate(run.question, QUESTION_PREVIEW)}</span>
        <span className="council-row-meta">{meta}</span>
      </button>
    </li>
  );
}

/**
 * [SPEC-UI-12] The Council space: the councils of the scope at the left (the form that convenes a new one first), the
 * detail at the right: that form, or the report of the council picked. `projectId` is the scope (absent: every project);
 * `councilId` is the council `#/c/<id>` opens.
 */
export function CouncilSpace({ projectId, councilId }: { projectId?: string; councilId?: string }) {
  const { projects } = useStore();
  const now = useNow();
  const [runs, setRuns] = useState<CouncilRun[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [picked, setPicked] = useState<CouncilPick | null>(null);
  // A link to a council (`#/c/<id>`) replaces what was picked by hand: the shell does not remount this space when the
  // route changes.
  const [routed, setRouted] = useState(councilId);
  if (routed !== councilId) {
    setRouted(councilId);
    setPicked(null);
  }
  const selection = councilSelection(picked, councilId);

  const fetchRuns = useCallback(() => listCouncils(projectId), [projectId]);
  const running = runs?.some((run) => run.status === 'running') ?? false;
  const loadRuns = usePolling(fetchRuns, REFRESH_MS, {
    enabled: running,
    immediate: false,
    onData: (list) => {
      setRuns(list);
      setReadError(null);
    },
    onError: (cause) => setReadError(errorMessage(cause)),
  });
  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const remove = async (id: string): Promise<void> => {
    try {
      await deleteCouncil(id);
      setRuns((current) => current?.filter((run) => run.id !== id) ?? current);
      setPicked((current) => {
        const open = councilSelection(current, councilId);
        return open.kind === 'run' && open.id === id ? NEW_COUNCIL : current;
      });
      setDeleteError(null);
    } catch (cause) {
      setDeleteError(errorMessage(cause));
    }
  };

  return (
    <section className="council-space" aria-label="Council">
      <header className="space-head">
        <h1>Council</h1>
        {runs === null ? null : <span className="space-count">{plural(runs.length, 'council')}</span>}
      </header>
      {readError !== null ? (
        <p className="form-error space-error" role="alert">
          Historique indisponible : {readError}
        </p>
      ) : null}
      {deleteError !== null ? (
        <p className="form-error space-error" role="alert">
          Suppression impossible : {deleteError}
        </p>
      ) : null}
      <div className="space-split detail-wide">
        <div className="council-list-column">
          <ul className="council-list" aria-label="Councils">
            <li>
              <button
                type="button"
                className={`council-row council-row-new${selection.kind === 'new' ? ' selected' : ''}`}
                aria-current={selection.kind === 'new' ? 'true' : undefined}
                onClick={() => setPicked(NEW_COUNCIL)}
              >
                Nouveau council
              </button>
            </li>
            {(runs ?? []).map((run) => (
              <CouncilRow
                key={run.id}
                run={run}
                meta={councilRowMeta(run, now, projectId === undefined ? projects : null)}
                selected={selection.kind === 'run' && selection.id === run.id}
                onPick={() => setPicked({ kind: 'run', id: run.id })}
              />
            ))}
          </ul>
          {runs === null && readError === null ? <ActivityStatus>Chargement…</ActivityStatus> : null}
          {runs !== null && runs.length === 0 ? <p className="empty-hint">Aucun council pour l’instant.</p> : null}
        </div>
        <div className="council-detail">
          <ErrorBoundary zone="Council" resetKey={selection.kind === 'new' ? 'new' : selection.id}>
            {selection.kind === 'new' ? (
              <>
                <h2>
                  <Help text="Soumettez une question à plusieurs conseillers, relus anonymement puis synthétisés.">
                    Nouveau council
                  </Help>
                </h2>
                <CouncilLaunch
                  projectId={projectId}
                  onOpened={(id) => {
                    setPicked({ kind: 'run', id });
                    void loadRuns();
                  }}
                />
              </>
            ) : (
              <CouncilRunView
                key={selection.id}
                councilId={selection.id}
                onDelete={(id) => void remove(id)}
                onLeave={() => setPicked(NEW_COUNCIL)}
              />
            )}
          </ErrorBoundary>
        </div>
      </div>
    </section>
  );
}
