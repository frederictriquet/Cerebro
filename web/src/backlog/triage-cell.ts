import type { Task } from '../../../shared/types.ts';
import { plural } from '../format.ts';
import { taskCode } from './tasks.ts';

// [SPEC-DP-3] [SPEC-PL-1] The « Triage » column of the list: the verdict of the analysis and its confidence
// (« Autonome · 0,95 », « Humain · 1 question », « Attend d41f, 9a77 »), what the analysis is doing, or why it failed.
// « heure posée » of a scheduled command comes with the agenda of lot 6 ([SPEC-AG-2]).

export type TriageTone = 'none' | 'autonomous' | 'human' | 'prerequisite' | 'running' | 'failed' | 'command';

export interface TriageCell {
  text: string;
  tone: TriageTone;
  /** The whole sentence, for the tooltip. */
  title: string;
}

/** The confidence a project asks for before one of its tasks leaves alone; null for a project the list does not know. */
export function projectThreshold(
  projects: readonly { id: string; automationSettings?: { threshold: number } }[],
  projectId: string,
): number | null {
  return projects.find((project) => project.id === projectId)?.automationSettings?.threshold ?? null;
}

/** `0,95`: the confidence as the specs write it. */
export const formatConfidence = (value: number): string => value.toFixed(2).replace('.', ',');

/**
 * The cell of a task, or null for a finished one (its row has nothing left to decide). `threshold`: the confidence the
 * project asks for before a task leaves alone (null when the project is not known); `blockers`: the open tasks it waits
 * for.
 */
export function triageCell(task: Task, threshold: number | null, blockers: readonly Task[]): TriageCell | null {
  if (task.status === 'done') return null;
  if (task.execution?.type === 'command') {
    return {
      text: 'Commande',
      tone: 'command',
      title: 'Une tâche de commande n’est jamais analysée',
    };
  }
  const triage = task.triage;
  if (triage === null) return { text: '—', tone: 'none', title: 'Cette tâche n’a jamais été analysée' };
  const latest = triage.analysis;
  if (latest !== null && (latest.status === 'queued' || latest.status === 'running')) {
    const text = latest.status === 'queued' ? 'Analyse en file' : 'Analyse en cours';
    return { text, tone: 'running', title: `${text} : le verdict suivra` };
  }
  if (latest?.status === 'failed' && triage.verdict === null) {
    return {
      text: 'Analyse échouée',
      tone: 'failed',
      title: latest.error === null ? 'L’analyse a échoué' : `L’analyse a échoué : ${latest.error}`,
    };
  }
  const confidence = triage.confidence === null ? '' : ` · ${formatConfidence(triage.confidence)}`;
  const under =
    threshold !== null && triage.confidence !== null && triage.confidence < threshold ? ' · sous le seuil' : '';
  const corrected = triage.corrected ? ' · corrigé' : '';
  switch (triage.verdict) {
    case 'autonomous':
      return {
        text: `Autonome${confidence}${under}${corrected}`,
        tone: 'autonomous',
        title:
          under === ''
            ? 'Un agent peut la traiter seul'
            : `Un agent peut la traiter seul, mais sa confiance est sous le seuil de ${formatConfidence(threshold ?? 0)}`,
      };
    case 'human': {
      const asked = triage.openQuestions > 0 ? ` · ${plural(triage.openQuestions, 'question')}` : '';
      return {
        text: `Humain${asked}${corrected}`,
        tone: 'human',
        title: 'Une question, une action ou une confirmation attend votre décision',
      };
    }
    case 'prerequisite': {
      const names = blockers.map((blocker) => taskCode(blocker)).join(', ');
      return {
        text: names === '' ? `Attend une tâche${corrected}` : `Attend ${names}${corrected}`,
        tone: 'prerequisite',
        title: 'Elle attend la fin d’une autre tâche',
      };
    }
    default:
      return { text: '—', tone: 'none', title: 'Cette tâche n’a pas de verdict' };
  }
}
