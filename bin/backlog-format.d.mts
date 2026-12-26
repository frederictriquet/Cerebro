interface FormattedTask {
  id: string;
  status: string;
  text: string;
  dependsOn: string[];
  epicId: string | null;
  mine: boolean;
  assigned: boolean;
}

interface FormattedEpic {
  id: string;
  title: string;
  description: string;
  mine: boolean;
  tasks: string[];
}

export function firstLine(text: string): string;
export function formatProjects(projects: { id: string; name: string; current: boolean }[]): string;
export function formatTasks(tasks: FormattedTask[], epics: FormattedEpic[], full?: boolean): string;
export function formatEpics(epics: FormattedEpic[], tasks: FormattedTask[], full?: boolean): string;
export function formatAdded(
  added: {
    tasks: { id: string; text: string; dependsOn: string[]; epicId: string | null }[];
    epic: { id: string; title: string } | null;
  },
  project: string | null,
): string;
