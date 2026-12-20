import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { getPipelineWatches, removePipelineWatch } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { DelayedActionButton } from './DelayedActionButton.tsx';
import { errorMessage, formatDateTime, formatDuration } from './format.ts';
import { useNow } from './polling.tsx';
import { TrashIcon } from './SessionIcons.tsx';
import { useStore } from './store.tsx';
import type { PipelineWatchInfo, PipelineWatchList } from '../../shared/machine.ts';
import './pipeline-watches.css';

export interface PipelineWatchState {
  list: PipelineWatchList | null;
  setList: Dispatch<SetStateAction<PipelineWatchList | null>>;
  error: string | null;
  setError: (error: string | null) => void;
}

/** [SPEC-PW-6] Pipelines surveillés de la machine, relus à chaque changement diffusé et à chaque reconnexion. */
export function usePipelineWatchList(): PipelineWatchState {
  const { pipelineWatchesVersion, connected } = useStore();
  const [list, setList] = useState<PipelineWatchList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getPipelineWatches()
      .then((value) => {
        if (cancelled) return;
        setList(value);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err, 'Surveillances de pipelines indisponibles'));
      });
    return () => {
      cancelled = true;
    };
  }, [pipelineWatchesVersion, connected]);
  return { list, setList, error, setError };
}

export function sessionPipelineWatches(state: PipelineWatchState, sessionId: string): PipelineWatchInfo[] {
  return (state.list?.watches ?? []).filter((watch) => watch.sessionId === sessionId);
}

export const PROVIDER_LABEL: Record<PipelineWatchInfo['provider'], string> = { gitlab: 'GitLab', github: 'GitHub' };

/** « pipeline #12 », « MR !3 », « run #45 », « PR #6 ». */
export function targetRef(watch: Pick<PipelineWatchInfo, 'kind' | 'number'>): string {
  switch (watch.kind) {
    case 'pipeline':
      return `pipeline #${watch.number}`;
    case 'merge_request':
      return `MR !${watch.number}`;
    case 'run':
      return `run #${watch.number}`;
    case 'pull_request':
      return `PR #${watch.number}`;
  }
}

/**
 * [SPEC-PW-6] Pipelines et runs surveillés pour une session (`cerebro-pipeline-watch`), dans le panneau de la vue
 * session ouvert par sa pastille : libellé, fournisseur et projet, cible, état lu, échéance, erreur de lecture,
 * lien vers la page du pipeline ou du run, et retrait.
 */
export function PipelineWatchesPanel({ state, sessionId }: { state: PipelineWatchState; sessionId: string }) {
  const now = useNow();
  const { setList, error, setError } = state;
  // Retirée aussitôt de la liste : la diffusion du serveur peut manquer pendant une reconnexion.
  const remove = useAsyncAction(
    async (watch: PipelineWatchInfo) => {
      await removePipelineWatch(watch.sessionId, watch.id);
      setList((current) =>
        current === null ? current : { watches: current.watches.filter((candidate) => candidate.id !== watch.id) },
      );
    },
    { fallback: 'Suppression impossible', onError: setError },
  );
  const watches = sessionPipelineWatches(state, sessionId);

  return (
    <section className="pipeline-watches" aria-label="Pipelines surveillés">
      <h2>
        Pipelines surveillés <span className="pill">{watches.length}</span>
      </h2>
      {error ? <p className="form-error">{error}</p> : null}
      <ul className="pipeline-watch-list">
        {watches.map((watch) => {
          const where = `${PROVIDER_LABEL[watch.provider]} ${watch.project}`;
          const ref = targetRef(watch);
          const page = watch.link ?? watch.url;
          return (
            <li key={watch.id} className="pipeline-watch">
              <span className="pipeline-watch-main" title={`${watch.label ?? ref} — ${where}`}>
                {/* Sans libellé, la cible figure déjà dans le lien : le fournisseur et le projet en tiennent lieu. */}
                <strong>{watch.label ?? where}</strong>
                {watch.label === undefined ? null : <span className="meta"> {where}</span>}
              </span>
              <a
                className="pipeline-watch-link"
                href={page}
                target="_blank"
                rel="noreferrer"
                title={watch.link === null ? `Ouvrir ${watch.url}` : `Ouvrir la page suivie : ${watch.link}`}
              >
                {ref} ↗
              </a>
              <span className="meta pipeline-watch-state" title="Dernier état lu par Cerebro (toutes les 30 s)">
                {watch.state ?? 'pas encore lu'}
              </span>
              <span className="meta" title={`Expire le ${formatDateTime(watch.expiresAt)}`}>
                {watch.expiresAt > now ? `expire dans ${formatDuration(watch.expiresAt - now)}` : 'expirée'}
              </span>
              <DelayedActionButton
                className="icon-btn danger"
                iconLabel="Ne plus surveiller"
                disabled={remove.busy}
                title={`Ne plus surveiller ${ref} (${where}), après 5 s (second clic ou Échap pour annuler)`}
                onAction={() => void remove.run(watch)}
              >
                <TrashIcon />
              </DelayedActionButton>
              {watch.failures > 0 ? (
                <p className="form-error pipeline-watch-error">
                  {watch.failures} lecture{watch.failures > 1 ? 's' : ''} en échec :{' '}
                  {watch.lastError ?? 'erreur inconnue'}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
