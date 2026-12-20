import { useCallback, useState } from 'react';
import { acquireProjectSlack, getProjectSlack } from '../api.ts';
import { useAsyncAction } from '../async-action.ts';
import { usePolling } from '../polling.tsx';
import { useStore } from '../store.tsx';
import type { ProjectSlackStatus } from '../../../shared/machine.ts';

/**
 * [SPEC-SL-2] Project present on several machines: only one sends the Slack results of its operations. The lead is
 * taken, never given back. Absent while the project lives on one machine only.
 */
export function SlackLead({ projectId }: { projectId: string }) {
  const { peersVersion } = useStore();
  const [status, setStatus] = useState<ProjectSlackStatus | null>(null);
  const {
    run: acquire,
    busy,
    error,
  } = useAsyncAction(async () => setStatus(await acquireProjectSlack(projectId)), {
    fallback: 'Prise de main impossible',
  });

  // peersVersion restarts the cycle: a change of peers shows at once.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intended dependency: a new fetcher restarts usePolling.
  const load = useCallback(() => getProjectSlack(projectId), [projectId, peersVersion]);
  usePolling(load, 10_000, {
    onData: setStatus,
    onError: () => {
      /* machine without this feature or unreachable: keep the last value */
    },
  });

  // Same name but another repository: nobody holds the lead, each machine sends the results of its own project.
  if (!status || !status.shared || status.conflict) return null;

  const local = status.owner === 'local';

  const state = local
    ? `Cette machine a la main sur ce projet (aussi présent sur ${status.peerMachine ?? 'une autre machine'}) : elle envoie sur Slack les résultats des opérations lancées ici. Celles lancées sur ${status.peerMachine ?? 'l’autre machine'} ne donnent pas de message Slack. On ne rend pas la main : prends-la depuis l’autre machine.`
    : status.owner === 'remote'
      ? `${status.ownerMachine ?? status.peerMachine ?? 'Une autre machine'} a la main sur ce projet : les résultats des opérations lancées ici ne sont pas envoyés sur Slack. Cocher pour prendre la main.`
      : 'Attribution en cours… Cocher pour prendre la main sur ce projet : les résultats des opérations lancées ici seront alors envoyés sur Slack.';
  return (
    <div className="slack-lead">
      <label className="slack-toggle" title={state}>
        <input
          type="checkbox"
          checked={local}
          disabled={local || busy}
          onChange={() => void acquire()}
          aria-label={state}
        />
        Prise de main Slack
      </label>
      {error ? <span className="form-error">{error}</span> : null}
    </div>
  );
}
