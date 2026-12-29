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

export type SplitTone = 'ok' | 'warn' | 'info';

/** One row of « Découpage »: the sub-task, what it waits for as pills, and its status in words. */
export interface SplitRow {
  id: string;
  /** `·2`, the name without the task. */
  short: string;
  title: string;
  needs: { text: string; tone: SplitTone }[];
  status: string;
  /** `w` when the sub-task waits for the owner. */
  statusTone: 'w' | '';
}

export interface SplitView {
  rows: SplitRow[];
  /** `·1 → ·3`: the sub-tasks that follow another, with what they follow. */
  chain: { after: string[]; short: string; owner: boolean }[];
  /** « 2 sous-tâches sur 4, ·1 puis ·3 ; ta réponse libère ·2, puis ·4 ». */
  withoutYou: string;
  plan: string;
}

const NEEDS_OWNER: Record<TaskQuestion['kind'], string> = {
  question: 'ta réponse',
  session: 'ta réponse',
  action: 'ton action',
  confirm: 'ta validation',
};

/**
 * [SPEC-PL-10] « Découpage » as the mockup reads it: each sub-task with what it waits for, the chains of sub-tasks, and
 * what starts without the owner against what the owner's answers free. Pure: computed from the rows of the analysis.
 */
export function splitView(subtasks: readonly TaskSubtask[], questions: readonly TaskQuestion[]): SplitView {
  const short = (subtask: TaskSubtask): string => `·${subtasks.indexOf(subtask) + 1}`;
  const alive = (subtask: TaskSubtask | undefined): subtask is TaskSubtask =>
    subtask !== undefined && subtask.status !== 'done' && subtask.status !== 'cancelled';
  const openQuestion = (ref: string): TaskQuestion | undefined =>
    questions.find((question) => question.id === ref && question.status === 'open');
  const byId = new Map(subtasks.map((subtask) => [subtask.id, subtask]));
  const gated = new Map<string, boolean>();
  const gatedByOwner = (subtask: TaskSubtask, seen: ReadonlySet<string> = new Set()): boolean => {
    const known = gated.get(subtask.id);
    if (known !== undefined) return known;
    if (seen.has(subtask.id)) return false;
    const next = new Set(seen).add(subtask.id);
    const answer = subtask.prerequisites.some((prerequisite) =>
      prerequisite.kind === 'question'
        ? openQuestion(prerequisite.ref) !== undefined
        : alive(byId.get(prerequisite.ref)) && gatedByOwner(byId.get(prerequisite.ref)!, next),
    );
    gated.set(subtask.id, answer);
    return answer;
  };
  const rows = subtasks.map((subtask): SplitRow => {
    const needs: SplitRow['needs'] = [];
    const waits: string[] = [];
    for (const prerequisite of subtask.prerequisites) {
      if (prerequisite.kind === 'question') {
        const asked = openQuestion(prerequisite.ref);
        if (asked !== undefined) {
          needs.push({ text: NEEDS_OWNER[asked.kind], tone: 'warn' });
          waits.push('question posée');
        }
        continue;
      }
      const before = byId.get(prerequisite.ref);
      if (alive(before)) {
        needs.push({ text: short(before), tone: gatedByOwner(before) ? 'warn' : 'info' });
        waits.push(short(before));
      }
    }
    const done = subtask.status === 'done' || subtask.status === 'cancelled';
    const questionAsked = waits.includes('question posée');
    const after = waits.filter((wait) => wait !== 'question posée');
    const status = done
      ? SUBTASK_STATUS_LABELS[subtask.status]
      : subtask.status === 'in_progress'
        ? SUBTASK_STATUS_LABELS.in_progress
        : waits.length === 0
          ? SUBTASK_STATUS_LABELS.todo
          : `Bloquée · ${[...(questionAsked ? ['question posée'] : []), ...(after.length > 0 ? [`attend ${after.join(' et ')}`] : [])].join(' · ')}`;
    return {
      id: subtask.id,
      short: short(subtask),
      title: subtask.title,
      needs: needs.length === 0 ? [{ text: 'aucun', tone: 'ok' }] : needs,
      status,
      statusTone: !done && questionAsked ? 'w' : '',
    };
  });
  const remaining = subtasks.filter(alive);
  const free = remaining.filter((subtask) => !gatedByOwner(subtask));
  const freed = remaining.filter((subtask) => gatedByOwner(subtask));
  const names = (list: readonly TaskSubtask[], joiner: string): string => list.map(short).join(joiner);
  const chain = remaining.flatMap((subtask) => {
    const after = subtask.prerequisites
      .filter((prerequisite) => prerequisite.kind === 'subtask' && alive(byId.get(prerequisite.ref)))
      .map((prerequisite) => short(byId.get(prerequisite.ref)!));
    return after.length === 0 ? [] : [{ after, short: short(subtask), owner: gatedByOwner(subtask) }];
  });
  const withoutYou =
    remaining.length === 0
      ? 'rien à faire'
      : free.length === 0
        ? 'rien ne part sans ta réponse'
        : `${free.length} sous-tâche${free.length > 1 ? 's' : ''} sur ${remaining.length}, ${names(free, ' puis ')}${
            freed.length > 0 ? ` ; ta réponse libère ${names(freed, ', puis ')}` : ''
          }`;
  const plan =
    remaining.length === 0
      ? 'Toutes les sous-tâches sont terminées ou annulées.'
      : `${free.length === 0 ? 'Aucune sous-tâche ne part sans toi.' : `${names(free, ' puis ')} ${free.length > 1 ? 'partent' : 'part'} sans toi.`}${
          freed.length > 0 ? ` Ta réponse libère ${names(freed, ', puis ')}.` : ''
        }`;
  return { rows, chain, withoutYou, plan };
}
