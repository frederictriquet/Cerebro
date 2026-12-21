import { useState } from 'react';
import type { Epic } from '../../../shared/types.ts';
import { useAsyncAction } from '../async-action.ts';
import { sessionTitle, STATUS_LABEL } from '../format.ts';
import { entrustEpic } from '../pipeline/pipeline-api.ts';
import { useStore } from '../store.tsx';
import { entrustCandidates } from './entrust-model.ts';
import './backlog.css';

// [SPEC-PL-8] « Confier à une session »: the owner picks a session of the project, which then receives the sub-tasks of
// the epic one at a time. Handing it over validates the tasks of the epic.
export function EntrustEpic({ epic }: { epic: Epic }) {
  const { sessions } = useStore();
  const [open, setOpen] = useState(false);
  const candidates = entrustCandidates(sessions, epic.projectId);
  const { run, busy, error } = useAsyncAction(
    async (sessionId: string) => {
      await entrustEpic(epic.id, sessionId);
      setOpen(false);
    },
    { fallback: 'Impossible de confier l’epic à cette session' },
  );
  return (
    <>
      <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        Confier à une session…
      </button>
      {open ? (
        <div className="entrust-panel" role="group" aria-label="Confier à une session">
          <p className="meta">
            La session reçoit les sous-tâches de chaque tâche de l’epic, une à une, dans l’ordre. Confier l’epic valide
            ses tâches ; ses questions ouvertes continuent de retenir leurs sous-tâches.
          </p>
          {candidates.length === 0 ? (
            <p className="meta">Aucune session ouverte dans ce projet.</p>
          ) : (
            <ul className="entrust-sessions">
              {candidates.map((session) => (
                <li key={session.id}>
                  <button type="button" className="btn" disabled={busy} onClick={() => void run(session.id)}>
                    {sessionTitle(session.title)}
                    <span className="meta"> · {STATUS_LABEL[session.status]}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error === null ? null : (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : null}
    </>
  );
}
