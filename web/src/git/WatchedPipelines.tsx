import type { Session } from '../../../shared/types.ts';
import { sessionTitle } from '../format.ts';
import { PROVIDER_LABEL, targetRef, type PipelineWatchState } from '../PipelineWatches.tsx';
import { href } from '../route.ts';
import {
  durationText,
  failedJobSummary,
  failuresTitle,
  pipelineRows,
  scopePipelineList,
  type PipelineRow,
} from './pipelines.ts';

function PipelineTable({
  rows,
  sessions,
  label,
}: {
  rows: readonly PipelineRow[];
  sessions: ReadonlyMap<string, Session>;
  label: string;
}) {
  return (
    <div className="st-wrap">
      <table className="st-table git-table git-pipelines" aria-label={label}>
        <colgroup>
          <col className="git-col-session" />
          <col className="git-col-host" />
          <col className="git-col-target" />
          <col className="git-col-state" />
          <col className="git-col-duration" />
          <col className="git-col-jobs" />
          <col className="git-col-delivery" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Session</th>
            <th scope="col">Hébergeur</th>
            <th scope="col">Cible</th>
            <th scope="col">État</th>
            <th scope="col" className="git-num">
              Durée
            </th>
            <th scope="col">Jobs en échec</th>
            <th scope="col">Notifiée</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const session = sessions.get(row.sessionId);
            const ref = targetRef(row);
            const jobs = failedJobSummary(row.failedJobs);
            return (
              <tr key={row.id} className={`git-pipeline ${row.state}`}>
                <td>
                  {session !== undefined ? (
                    <a href={href(`#/s/${session.id}`)} title={`Ouvrir la session qui surveille ${ref}`}>
                      {sessionTitle(session.title)}
                    </a>
                  ) : (
                    <span className="meta" title="Cette session n’existe plus">
                      session supprimée
                    </span>
                  )}
                </td>
                <td>{PROVIDER_LABEL[row.provider]}</td>
                <td>
                  <a
                    href={row.page}
                    target="_blank"
                    rel="noreferrer"
                    title={`${row.label ?? ref} — ${row.project} : ouvrir la page suivie`}
                  >
                    {row.project} · {ref} ↗
                  </a>
                </td>
                <td>
                  <span className={`git-state ${row.state}`}>{row.stateText}</span>
                  {row.failures > 0 ? (
                    <span
                      className="git-read-failure"
                      title={failuresTitle(row)}
                      role="img"
                      aria-label={failuresTitle(row)}
                    >
                      ⚠
                    </span>
                  ) : null}
                </td>
                <td className="git-num">{durationText(row.durationMs)}</td>
                <td>
                  {row.failedJobs.length === 0 ? (
                    '—'
                  ) : (
                    <span className="git-jobs">
                      {jobs.shown.map((job) => (
                        <a key={job.url} href={job.url} target="_blank" rel="noreferrer" title={job.stage ?? job.name}>
                          {job.name}
                        </a>
                      ))}
                      {jobs.more !== null ? (
                        <span className="meta" title={row.failedJobs.map((job) => job.name).join(', ')}>
                          {jobs.more}
                        </span>
                      ) : null}
                    </span>
                  )}
                </td>
                <td>
                  {row.delivery === null ? (
                    '—'
                  ) : (
                    <span className={`git-delivery ${row.delivery.tone}`} title={row.delivery.title}>
                      {row.delivery.text}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * [SPEC-UI-8] « Pipelines surveillés »: the watches in progress and the finished ones whose result is not given to
 * their session yet, then « Terminées · dernières 48 h ». A machine that serves no `finished` has no second block.
 */
export function WatchedPipelines({
  state,
  sessions,
  projectId,
  now,
}: {
  state: PipelineWatchState;
  sessions: readonly Session[];
  /** The project of the scope, null for « Tous ». */
  projectId: string | null;
  now: number;
}) {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const scopeIds =
    projectId === null
      ? null
      : new Set(sessions.filter((session) => session.projectId === projectId).map((session) => session.id));
  const rows = state.list === null ? null : pipelineRows(scopePipelineList(state.list, scopeIds), now);
  return (
    <section className="git-section" aria-label="Pipelines surveillés">
      <div className="git-section-head">
        <h2>Pipelines surveillés</h2>
        {rows === null ? null : <span className="st-count">{rows.open.length}</span>}
      </div>
      {state.error !== null ? (
        <p className="form-error" role="alert">
          {state.error}
        </p>
      ) : null}
      {rows === null ? (
        state.error === null ? (
          <p className="empty-hint">Lecture des surveillances…</p>
        ) : null
      ) : (
        <>
          {rows.open.length === 0 ? (
            <p className="empty-hint">
              Aucun pipeline surveillé : une session en ajoute avec « cerebro-pipeline-watch add ».
            </p>
          ) : (
            <PipelineTable rows={rows.open} sessions={byId} label="Pipelines surveillés" />
          )}
          {rows.finished === null ? null : (
            <>
              <div className="git-section-head git-subhead">
                <h3>Terminées · dernières 48 h</h3>
                <span className="st-count">{rows.finished.length}</span>
              </div>
              {rows.finished.length === 0 ? (
                <p className="empty-hint">Aucune surveillance terminée depuis 48 h.</p>
              ) : (
                <PipelineTable rows={rows.finished} sessions={byId} label="Pipelines terminés depuis 48 heures" />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
