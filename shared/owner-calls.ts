import { literal, number, object, parser, string, type Parser } from './parse.ts';

export const OWNER_CALL_KINDS = ['question', 'action', 'confirm', 'stopped'] as const;

/** [SPEC-PL-3] A task began to wait for its owner: what the browser beeps and notifies about, with what is asked. */
export interface OwnerCall {
  taskId: string;
  projectId: string;
  projectName: string;
  /** The first line of the task. */
  title: string;
  /** `stopped`: work that stopped without asking a question, with its reason as `text`. */
  kind: (typeof OWNER_CALL_KINDS)[number];
  text: string;
  /** What the task began to ask at the same time; `kind` and `text` are those of the first. */
  count: number;
}

export const parseOwnerCall: Parser<OwnerCall> = parser(
  object<OwnerCall>({
    taskId: string,
    projectId: string,
    projectName: string,
    title: string,
    kind: literal(...OWNER_CALL_KINDS),
    text: string,
    count: number,
  }),
);
