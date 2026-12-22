import { scopeHash } from '../route.ts';
import { PLAN_RECURRING, type FocusSpace } from '../focus-request.ts';
import type { PaletteEntry } from './palette-model.ts';

// [SPEC-UI-11] [SPEC-TP-7] What Enter does with an entry of the palette. Opening a session, a task (of a project or of
// the global backlog), a topic or a meeting only navigates.
// « Nouvelle session avec ce texte… » opens the window and launches nothing. « Ajouter au backlog » is the one entry that
// writes, and its title says so before it is chosen.

export interface PaletteEnv {
  /** The project of the scope when the palette opened: null for every project. */
  scopeProjectId: string | null;
  go: (hash: string) => void;
  /** Asks the space to pick the item once it shows ([SPEC-UI-11], web/src/focus-request.ts). */
  focus: (space: FocusSpace, key: string, text?: string) => void;
  openNewSession: (request: { projectId: string | null; prompt: string }) => void;
  /** Adds the task to the backlog of the project, or to the global backlog when `projectId` is null. */
  addTask: (projectId: string | null, text: string) => Promise<void>;
  close: () => void;
}

export type PaletteOutcome =
  | { kind: 'opened' }
  /** A task was written: the palette stays open to say so. */
  | { kind: 'added'; projectId: string | null; text: string };

/** Runs `entry`. A refused write rejects: the caller shows the error and keeps the palette open. */
export async function runEntry(entry: PaletteEntry, env: PaletteEnv): Promise<PaletteOutcome> {
  const { target } = entry;
  switch (target.kind) {
    case 'session':
      env.close();
      env.go(`#/s/${encodeURIComponent(target.sessionId)}`);
      return { kind: 'opened' };
    case 'task':
      env.focus('tasks', target.taskId);
      env.close();
      env.go(scopeHash(target.projectId, 'tasks'));
      return { kind: 'opened' };
    case 'global-task':
      env.focus('tasks', target.taskId);
      env.close();
      env.go(scopeHash(null, 'tasks'));
      return { kind: 'opened' };
    case 'topic':
      env.focus('topics', target.topicId);
      env.close();
      env.go(scopeHash(target.projectId ?? env.scopeProjectId, 'topics'));
      return { kind: 'opened' };
    case 'meeting':
      env.focus('agenda', target.key);
      env.close();
      env.go(scopeHash(env.scopeProjectId, 'agenda'));
      return { kind: 'opened' };
    case 'new-session':
      env.close();
      env.openNewSession({ projectId: env.scopeProjectId, prompt: target.prompt });
      return { kind: 'opened' };
    case 'plan-recurring':
      env.focus('agenda', PLAN_RECURRING, target.text);
      env.close();
      env.go(scopeHash(env.scopeProjectId, 'agenda'));
      return { kind: 'opened' };
    case 'add-task':
      await env.addTask(target.projectId, target.text);
      return { kind: 'added', projectId: target.projectId, text: target.text };
  }
}
