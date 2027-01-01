import {
  stepsBefore,
  subtaskLabel,
  taskExcerpt,
  type AnalysisTrigger,
  type TaskEvent,
  type TaskQuestion,
  type TaskSubtask,
  type TaskVerdict,
} from '../../../shared/analysis.ts';
import type { AnalysisSummary } from '../../../shared/task-decision.ts';
import type { SessionTaskStatus } from '../../../shared/backlog.ts';
import { formatConfidence } from './triage-cell.ts';

// [SPEC-PL-10] What the decision inspector says, as pure functions: the words of the verdicts and of the sub-task
// statuses, the prerequisite a sub-task waits for, the history that mixes analyses and events.

export const VERDICT_LABELS: Record<TaskVerdict, string> = {
  autonomous: 'Autonome',
  human: 'Humain',
  prerequisite: 'Prérequis',
};

export const SUBTASK_STATUS_LABELS: Record<SessionTaskStatus, string> = {
  todo: 'À faire',
  in_progress: 'En cours',
  blocked: 'Bloquée',
  done: 'Terminée',
  cancelled: 'Annulée',
};

export const TRIGGER_LABELS: Record<AnalysisTrigger, string> = {
  created: 'à la création',
  'dependency-done': 'une dépendance s’est terminée',
  'description-changed': 'la description a changé',
  manual: 'à votre demande',
  bulk: 'analyse des tâches ouvertes',
  correction: 'correction du verdict',
};

/** [SPEC-PL-4] The button that validates the task and starts it, with or without the review at the end. */
export function launchLabel(review: boolean): string {
  return review ? 'Lancer, relecture à la fin' : 'Lancer';
}

/** What a sub-task waits for, in words: « après c2d8·1 », « la réponse à « Quel prestataire ? » ». Empty: nothing. */
export function waitsFor(
  subtask: TaskSubtask,
  subtasks: readonly TaskSubtask[],
  questions: readonly TaskQuestion[],
): string[] {
  const order = subtasks.map((candidate) => candidate.id);
  const found: string[] = [];
  for (const prerequisite of subtask.prerequisites) {
    if (prerequisite.kind === 'subtask') {
      const before = subtasks.find((candidate) => candidate.id === prerequisite.ref);
      if (before !== undefined && before.status !== 'done' && before.status !== 'cancelled')
        found.push(`après ${subtaskLabel(subtask.taskId, order, before.id)}`);
      continue;
    }
    const question = questions.find((candidate) => candidate.id === prerequisite.ref);
    if (question === undefined || question.status !== 'open') continue;
    found.push(
      question.kind === 'confirm'
        ? 'votre validation'
        : question.kind === 'action'
          ? `l’action « ${taskExcerpt(question.text)} »`
          : `la réponse à « ${taskExcerpt(question.text)} »`,
    );
  }
  return found;
}

export interface HistoryLine {
  at: number;
  kind: 'analysis' | 'event';
  text: string;
  /** The failure message of an analysis, when it has one. */
  detail?: string;
}

/** The analyses and the events of a task, the most recent first. A running analysis is a line of its own. */
export function historyLines(analyses: readonly AnalysisSummary[], events: readonly TaskEvent[]): HistoryLine[] {
  const lines: HistoryLine[] = [];
  for (const analysis of analyses) {
    const trigger = TRIGGER_LABELS[analysis.trigger];
    if (analysis.trigger === 'correction') {
      const note = analysis.correction?.note ?? '';
      lines.push({
        at: analysis.createdAt,
        kind: 'analysis',
        text: `Verdict corrigé : ${analysis.verdict === null ? '—' : VERDICT_LABELS[analysis.verdict]}${note === '' ? '' : `. ${note}`}`,
      });
      continue;
    }
    switch (analysis.status) {
      case 'done': {
        const verdict = analysis.verdict === null ? '' : ` ${VERDICT_LABELS[analysis.verdict]}`;
        const confidence = analysis.confidence === null ? '' : ` · ${formatConfidence(analysis.confidence)}`;
        lines.push({
          at: analysis.finishedAt ?? analysis.createdAt,
          kind: 'analysis',
          text: `Analyse (${trigger}) :${verdict}${confidence}`,
        });
        break;
      }
      case 'failed':
        lines.push({
          at: analysis.finishedAt ?? analysis.createdAt,
          kind: 'analysis',
          text: `Analyse échouée (${trigger})`,
          ...(analysis.error === null ? {} : { detail: analysis.error }),
        });
        break;
      case 'queued':
        lines.push({ at: analysis.createdAt, kind: 'analysis', text: `Analyse en file (${trigger})` });
        break;
      case 'running':
        lines.push({
          at: analysis.startedAt ?? analysis.createdAt,
          kind: 'analysis',
          text: `Analyse en cours (${trigger})`,
        });
        break;
      case 'interrupted':
        lines.push({
          at: analysis.finishedAt ?? analysis.createdAt,
          kind: 'analysis',
          text: `Analyse interrompue (${trigger})`,
        });
        break;
      case 'obsolete':
        lines.push({
          at: analysis.finishedAt ?? analysis.createdAt,
          kind: 'analysis',
          text: `Analyse périmée (${trigger}) : le texte avait changé`,
        });
        break;
    }
  }
  // The server writes « created » without a text: the line says what happened.
  for (const event of events) {
    const text = event.text !== '' ? event.text : event.kind === 'created' ? 'Tâche créée.' : null;
    if (text !== null) lines.push({ at: event.at, kind: 'event', text });
  }
  return lines.sort((a, b) => b.at - a.at);
}

/** The analysis the inspector explains: the latest one that has a result (a correction has none). */
export function latestResult(analyses: readonly AnalysisSummary[]): AnalysisSummary | null {
  return [...analyses].reverse().find((analysis) => analysis.status === 'done' && analysis.result !== null) ?? null;
}

export const QUESTION_KIND_LABELS: Record<TaskQuestion['kind'], string> = {
  question: 'Question',
  action: 'Action',
  confirm: 'Confirmation',
  session: 'Session',
};

/** What the free field of a question takes. An action without a button is answered in words: done, or what it asks. */
export function answerField(question: TaskQuestion): string {
  if (question.kind === 'session') return 'Réponse à taper dans la session';
  if (question.kind === 'action') return 'C’est fait, ou ce qui est demandé';
  return 'Autre réponse';
}

/** What an option leads to: the details asked for say more than the option did, they take its place. */
export function optionDetail(question: TaskQuestion, index: number): string {
  return question.details?.options[index] || (question.options[index]?.detail ?? '');
}

/** The sub-tasks (`c2d8·2`) that wait for the answer to a question. Empty: it holds the whole task. */
export function blockedLabels(question: TaskQuestion, subtasks: readonly TaskSubtask[]): string[] {
  const order = subtasks.map((subtask) => subtask.id);
  return subtasks
    .filter(
      (subtask) =>
        (subtask.status === 'todo' || subtask.status === 'blocked') &&
        subtask.prerequisites.some(
          (prerequisite) => prerequisite.kind === 'question' && prerequisite.ref === question.id,
        ),
    )
    .map((subtask) => subtaskLabel(question.taskId, order, subtask.id));
}

/** The sub-tasks (`c2d8·1`) to finish before the owner can do what an action asks. Empty: it can be done now. */
export function stepsBeforeAction(question: TaskQuestion, subtasks: readonly TaskSubtask[]): string[] {
  const order = subtasks.map((subtask) => subtask.id);
  const prerequisites = subtasks.flatMap((subtask) =>
    subtask.prerequisites.map((prerequisite) => ({ subtaskId: subtask.id, ...prerequisite })),
  );
  return stepsBefore({ subtasks: [...subtasks], prerequisites }, question).map((id) =>
    subtaskLabel(question.taskId, order, id),
  );
}
