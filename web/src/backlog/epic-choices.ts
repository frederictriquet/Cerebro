import type { Epic } from '../../../shared/types.ts';
import { ALL_EPICS, NO_EPIC } from './list-model.ts';

/** Longest title an « Epic » button carries before it is cut; the whole title stays in the tooltip. */
const EPIC_TITLE_MAX = 28;

/** The buttons of the « Epic » filter of the Liste and of the Carte: « Toutes », one per epic, « Sans epic ». */
export function epicChoices(epics: readonly Epic[]): { value: string; label: string; title?: string }[] {
  return [
    { value: ALL_EPICS, label: 'Toutes' },
    ...epics.map((candidate) => ({
      value: candidate.id,
      label:
        candidate.title.length > EPIC_TITLE_MAX ? `${candidate.title.slice(0, EPIC_TITLE_MAX - 1)}…` : candidate.title,
      title: candidate.title,
    })),
    { value: NO_EPIC, label: 'Sans epic' },
  ];
}
