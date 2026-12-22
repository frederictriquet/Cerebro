import type { TopicClassifierStatus, TopicLotEntry, TopicSettingsView } from '../../../shared/topic-views.ts';
import { plural } from '../format.ts';
import { pendingText } from '../settings/topics-settings.ts';

// [SPEC-TP-7] « Collecte et classement »: the lines the section shows, from what `GET /api/topic-lots` and
// `GET /api/topic-settings` answer.

export const clock = (at: number): string =>
  new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** « 5 éléments : 3 par règle, 2 classés »; the parts that are zero are left out, a failed or running lot says so. */
export function lotLine(lot: TopicLotEntry): string {
  if (lot.error !== null) return `échec : ${lot.error}`;
  if (lot.finishedAt === null) return 'en cours';
  const parts = [
    lot.byRule > 0 ? `${lot.byRule} par règle` : null,
    lot.classified > 0 ? plural(lot.classified, 'classé') : null,
    lot.unclassified > 0 ? `${lot.unclassified} à classer` : null,
    lot.proposals > 0 ? plural(lot.proposals, 'topic proposé', 'topics proposés') : null,
  ].filter((part): part is string => part !== null);
  const head = plural(lot.items, 'élément');
  return parts.length === 0 ? head : `${head} : ${parts.join(', ')}`;
}

/** The next batch: held, running, waiting for the quota, or the rhythm and the hour; then what waits and the model. */
export function nextLotLine(settings: TopicSettingsView, status: TopicClassifierStatus | null): string {
  const { settings: machine } = settings;
  const model = `${machine.agent}${machine.model === null ? '' : ` ${machine.model}`}, sans outil ni mémoire`;
  const when = ((): string => {
    if (settings.held) return 'lots retenus sur cette machine';
    if (status?.running) return 'un lot est en cours';
    if (status?.waitingQuota) return 'les lots attendent le quota du compte du modèle';
    const rhythm = `un lot toutes les ${machine.batchMinutes} min`;
    return status?.nextPassAt == null ? rhythm : `${rhythm}, prochain à ${clock(status.nextPassAt)}`;
  })();
  const failures = status === null || status.failures === 0 ? [] : [`${plural(status.failures, 'échec')} de suite`];
  const text = [when, pendingText(settings.pending), ...failures, model].join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
