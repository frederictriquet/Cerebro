import { plural } from '../format.ts';
import type { TopicSettingsView } from '../../../shared/topic-views.ts';
import { CLASSIFIED_SOURCES, type ClassifiedSource } from '../../../shared/topics.ts';

// [SPEC-TP-8] What the cards Topics du projet and Topics de la machine read from the fields and say about the state of
// the batches. The server checks again; these say what is wrong before anything is sent.

/** The names of the sources in the project card; the meeting notes are the ones typed in Cerebro ([SPEC-AG-1]). */
export const PROJECT_SOURCE_LABELS: Readonly<Record<ClassifiedSource, string>> = {
  slack: 'Slack',
  ci: 'Pipelines CI',
  prompt: 'Prompts',
  turn: 'Fins de tour',
  meeting: 'Notes de réunion',
};

/** A score typed with a comma or a point: more than 0 and at most 1, three decimals at most; null for the rest. */
export function parseScoreText(text: string): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (!/^\d(\.\d{1,3})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value > 0 && value <= 1 ? value : null;
}

export const SCORE_MESSAGE = 'Un nombre supérieur à 0 et au plus 1, par exemple 0,75';

export const formatScore = (value: number): string => String(value).replace('.', ',');

/** A whole number from `min` to `max`, typed as digits only; null for anything else. */
export function parseBounded(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}

/** `of`: what is counted with its preposition (« de jours », « d’éléments »). */
export const BOUNDED_MESSAGE = (min: number, max: number, of: string): string =>
  `Un nombre entier ${of}, de ${min} à ${max}`;

/** The sources a box was ticked or cleared on, in the order of `CLASSIFIED_SOURCES`. */
export function withSource(
  current: readonly ClassifiedSource[],
  source: ClassifiedSource,
  on: boolean,
): ClassifiedSource[] {
  return CLASSIFIED_SOURCES.filter((candidate) => (candidate === source ? on : current.includes(candidate)));
}

export const pendingText = (pending: number): string =>
  pending === 0 ? 'aucun élément en attente' : `${plural(pending, 'élément')} en attente`;

export interface HoldLine {
  held: boolean;
  /** « Lots retenus sur cette machine » or « Lots actifs sur cette machine ». */
  label: string;
  /** Why the batches are held: the file that cannot be read, or the key of the file. Null when they are not. */
  cause: string | null;
  pending: string;
}

/** [SPEC-TP-8] The state line of the machine card: whether a batch may go to an agent, why not, what waits. */
export function holdLine(view: TopicSettingsView): HoldLine {
  const pending = pendingText(view.pending);
  if (!view.held) return { held: false, label: 'Lots actifs sur cette machine', cause: null, pending };
  return {
    held: true,
    label: 'Lots retenus sur cette machine',
    cause:
      view.error === null
        ? 'clé held de topics.json : rien n’est envoyé à un agent, la collecte et les règles continuent'
        : `${view.error} : les lots restent retenus tant que le fichier n’est pas lisible`,
    pending,
  };
}
