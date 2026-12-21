// [SPEC-PL-13] What the analysis of the tasks exchanges between the server and the web interface.
import { asNumber, asString, isRecord, parseItems } from './parse.ts';

export const TASK_EVENT_KINDS = [
  'created',
  'due-date',
  'dependency-added',
  'dependency-refused',
  'dependency-removed',
  'launched',
  'validated',
  'note',
] as const;
export type TaskEventKind = (typeof TASK_EVENT_KINDS)[number];

/** One line of the history of a task ([SPEC-PL-13], `task_events`). `text` is the detail, ready to display. */
export interface TaskEvent {
  id: string;
  taskId: string;
  at: number;
  kind: TaskEventKind;
  text: string;
}

/** First line of the text of a task, cut to 50 characters: how a message or a history line names a task. */
export function taskExcerpt(text: string): string {
  const line = (text.trim().split('\n', 1)[0] ?? '').trim();
  return line.length > 50 ? `${line.slice(0, 49)}…` : line;
}

export function parseTaskEvent(v: unknown): TaskEvent | null {
  if (!isRecord(v)) return null;
  const id = asString(v.id);
  const taskId = asString(v.taskId);
  const at = asNumber(v.at);
  const kind = TASK_EVENT_KINDS.find((candidate) => candidate === v.kind);
  if (id === null || taskId === null || at === null || kind === undefined) return null;
  return { id, taskId, at, kind, text: typeof v.text === 'string' ? v.text : '' };
}

export function parseTaskEventList(v: unknown): TaskEvent[] {
  return parseItems(v, parseTaskEvent);
}
