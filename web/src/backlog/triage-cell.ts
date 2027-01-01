import { analysisWaitingShort, analysisWaitingText } from '../../../shared/analysis.ts';
import type { Task } from '../../../shared/types.ts';
import { plural } from '../format.ts';
import { awaitsAnswer } from './decision-signal.ts';
import { taskCode, type TaskPill } from './tasks.ts';

// [SPEC-DP-3] [SPEC-PL-1] The « Triage » column of the list: the verdict of the analysis and its confidence
// (« Autonome · 0,95 », « Humain · 1 question », « Attend d41f, 9a77 »), what the analysis is doing, or why it failed;
// and, for a task that is under way or finished, where it stands (« En cours », « À valider », « Terminée »), as the
// mockup merges the old « État » column into it.
// « heure posée » of a scheduled command comes with the agenda of lot 6 ([SPEC-AG-2]).

export type TriageTone = 'none' | 'autonomous' | 'human' | 'prerequisite' | 'running' | 'failed' | 'command';

export interface TriageCell {
  text: string;
  tone: TriageTone;
  /** The whole sentence, for the tooltip. */
  title: string;
}

/** What the merged column says of a row, and how it is drawn (the colour follows the tone). */
export interface RowStatus {
  text: string;
  tone: TriageTone | 'todo' | 'blocked' | 'started' | 'waiting' | 'review' | 'done';
  title: string;
}

/**
 * The merged « Triage » cell of a task. A finished task says « Terminée »; one under way says what its session does (the
 * verdict no longer decides anything); a task to do says its verdict, or « À faire » before it has one, and « Bloquée »
 * when it waits for a task its verdict does not already name.
 * [SPEC-PL-3] What waits for the owner comes before the analysis and the prerequisites: the badge of the rail counts it,
 * so the row it comes from has to show it.
 */
export function rowStatus(task: Task, pill: TaskPill, verdict: TriageCell | null): RowStatus {
  if (task.status === 'done') return { text: pill.label, tone: 'done', title: 'Cette tâche est terminée' };
  // Stopped on a failure, before or after its first sub-task: the verdict no longer says what it waits for.
  if (task.failedRun) return { text: pill.label, tone: 'waiting', title: pill.title ?? pill.label };
  const asked = task.triage?.openQuestions ?? 0;
  if (task.status === 'started') {
    if (asked > 0 && pill.className !== 'waiting')
      return { text: `${pill.label} · ${plural(asked, 'question')}`, tone: 'waiting', title: askedTitle(asked) };
    const tone = pill.className === 'waiting' || pill.className === 'review' ? pill.className : 'started';
    return { text: pill.label, tone, title: pill.title ?? `Cette tâche est ${pill.label.toLowerCase()}` };
  }
  const cell = asked > 0 && verdict?.tone !== 'human' ? askedCell(asked, verdict) : verdict;
  if (cell === null || cell.tone === 'none') {
    const blocked = pill.className === 'blocked';
    return {
      text: pill.label,
      tone: blocked ? 'blocked' : 'todo',
      title: blocked ? 'Elle attend la fin d’une autre tâche' : (cell?.title ?? pill.label),
    };
  }
  if (pill.className === 'blocked' && cell.tone !== 'prerequisite')
    return {
      text: `${pill.label} · ${cell.text}`,
      tone: cell.tone,
      title: `${cell.title}. Elle attend la fin d’une autre tâche`,
    };
  return cell;
}

const askedTitle = (asked: number): string =>
  `${plural(asked, 'question')} ${awaitsAnswer(asked)} : choisis la tâche pour répondre`;

/** « Humain · 2 questions » in place of a cell that says something else; what it said goes to the tooltip. */
function askedCell(asked: number, cell: TriageCell | null): TriageCell {
  const title = askedTitle(asked);
  return {
    text: `Humain · ${plural(asked, 'question')}`,
    tone: 'human',
    title: cell === null || cell.tone === 'none' ? title : `${title}. ${cell.title}`,
  };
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
    // [SPEC-PL-2] A queued analysis that cannot start says why in the cell itself, short; the sentence is the tooltip.
    const waiting = latest.status === 'queued' ? (latest.waiting ?? null) : null;
    if (waiting !== null)
      return {
        text: `En attente · ${analysisWaitingShort(waiting)}`,
        tone: 'running',
        title: `Analyse en file, en attente : ${analysisWaitingText(waiting)}`,
      };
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
  // The threshold only decides whether a task starts alone: once it is under way, it holds nothing.
  const under =
    task.status === 'todo' && threshold !== null && triage.confidence !== null && triage.confidence < threshold
      ? ' · sous le seuil'
      : '';
  const corrected = triage.corrected ? ' · corrigé' : '';
  const then = (triage.laterActions ?? 0) > 0 ? ' · puis ton action' : '';
  switch (triage.verdict) {
    case 'autonomous':
      return {
        text: `Autonome${confidence}${under}${corrected}${then}`,
        tone: 'autonomous',
        title:
          then !== ''
            ? 'Un agent la commence seul ; ton action viendra après ses premières sous-tâches'
            : under === ''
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
        text: `Attend ${names === '' ? 'une tâche' : names}${corrected}${then}`,
        tone: 'prerequisite',
        title:
          then === ''
            ? 'Elle attend la fin d’une autre tâche'
            : 'Elle attend la fin d’une autre tâche ; ton action viendra plus tard, rien à faire maintenant',
      };
    }
    default:
      return { text: '—', tone: 'none', title: 'Cette tâche n’a pas de verdict' };
  }
}
