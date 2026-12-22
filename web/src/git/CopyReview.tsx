import { parseSavedReports } from '../../../shared/backlog.ts';
import { apiPath } from '../api.ts';
import { href } from '../route.ts';
import { reviewSummary } from './copy-changes.ts';
import { useLoaded } from './use-loaded.ts';

/** [SPEC-UI-8] « Review » of the inspector: the latest review of the conversation of the copy, linked to its findings. */
export function CopyReview({ sessionId, refreshKey }: { sessionId: string | null; refreshKey: string | null }) {
  const reports = useLoaded(
    sessionId === null ? null : apiPath`/api/sessions/${sessionId}/findings`,
    parseSavedReports,
    refreshKey,
  );
  if (sessionId === null) return <span className="meta">La conversation de cette copie n’existe plus.</span>;
  if (reports.status === 'loading') return <span className="meta">Lecture…</span>;
  if (reports.status === 'error')
    return (
      <span className="form-error" role="alert">
        Les reviews ne sont pas lues : {reports.message}
      </span>
    );
  const summary = reviewSummary(reports.value, Date.now());
  if (summary === null) return <span className="meta">Aucune review de cette conversation.</span>;
  return <a href={href(`#/s/${sessionId}/findings`)}>{summary}</a>;
}
