import type { Session, Task } from '../../../shared/types.ts';
import { sessionTitle, STATUS_LABEL } from '../format.ts';
import type { PickerItem } from '../picker.ts';
import { taskLabel } from './tasks.ts';

// [SPEC-UI-15] What the search fields of the backlog list: an epic, a task, a session, a project command.

/** Row of the epic list that stands for no epic: its id cannot be the id of an epic. */
export const NO_EPIC = 'no-epic';

export function epicPickerItems(epics: readonly { id: string; title: string }[], maxTitle = 80): PickerItem[] {
  return [
    { id: NO_EPIC, label: 'Sans epic' },
    ...epics.map((epic) => ({ id: epic.id, label: epic.title.slice(0, maxTitle) })),
  ];
}

/** The epic a picked row stands for, in the form the backlog stores: '' for « Sans epic ». */
export const epicIdOfPick = (item: PickerItem): string => (item.id === NO_EPIC ? '' : item.id);

/** Title of the epic written on the button of its field; « Sans epic » for no epic or one that is gone. */
export function epicValueLabel(
  epics: readonly { id: string; title: string }[],
  epicId: string,
  maxTitle: number,
): string {
  const epic = epics.find((candidate) => candidate.id === epicId);
  return epic === undefined ? 'Sans epic' : epic.title.slice(0, maxTitle);
}

/** Tasks to choose among, a finished one saying so. */
export function taskPickerItems(tasks: readonly Task[], maxTitle = 80): PickerItem[] {
  return tasks.map((task) => ({
    id: task.id,
    label: taskLabel(task, maxTitle),
    ...(task.status === 'done' ? { detail: 'terminée' } : {}),
  }));
}

export function sessionPickerItems(sessions: readonly Session[]): PickerItem[] {
  return sessions.map((session) => ({
    id: session.id,
    label: sessionTitle(session.title),
    detail: STATUS_LABEL[session.status],
  }));
}

export function commandPickerItems(commands: readonly { id: string; name: string }[]): PickerItem[] {
  return commands.map((command) => ({ id: command.id, label: command.name }));
}
