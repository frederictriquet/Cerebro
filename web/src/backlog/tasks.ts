import type { Epic, Session, Task } from '../../../shared/types.ts';
import { TASK_STATUS_LABEL } from '../format.ts';
import type { CopyWork } from '../integrations/integration-model.ts';
import { sessionStopped } from './session-wait.ts';

export function taskTitle(text: string): string {
  return (
    text
      .split('\n')
      .find((line) => line.trim() !== '')
      ?.trim() ?? text
  );
}

/** Titre d'une tâche tronqué pour une liste, une option ou un titre de modale. */
export function taskLabel(task: Pick<Task, 'text'>, max: number): string {
  return taskTitle(task.text).slice(0, max);
}

/** [SPEC-PL-1] How the interface names a task: the first four characters of its identifier (`c2d8`). */
export function taskCode(task: Pick<Task, 'id'>): string {
  return task.id.slice(0, 4);
}

/**
 * Title of a task for a list or a hint, followed by « ↗ projet » when the task is not of `homeProjectId`
 * ([SPEC-DP-2]): a dependency may belong to another project of the machine.
 */
export function taskLabelIn(
  task: Task,
  homeProjectId: string,
  projectName: (projectId: string) => string,
  max: number,
): string {
  const label = taskLabel(task, max);
  return task.projectId === homeProjectId ? label : `${label} ↗ ${projectName(task.projectId)}`;
}

/** A task that holds back the tasks that depend on it: one that is not finished. The line and the gutter agree on it. */
export function holdsDependents(task: Task): boolean {
  return task.status !== 'done';
}

// Dépendances de `task` encore ouvertes parmi `tasks` : tant qu'il en reste, la tâche ne se lance pas. `tasks` : celles
// de la machine, une dépendance pouvant être d'un autre projet ([SPEC-DP-2]) ; une dépendance absente est ignorée.
export function openBlockers(task: Task, tasks: readonly Task[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return task.dependsOn.map((id) => byId.get(id)).filter((t): t is Task => t !== undefined && holdsDependents(t));
}

/** A task reached from another through dependencies. */
export interface TaskLink {
  task: Task;
  /** Not named by the task itself: reached through other tasks. */
  indirect: boolean;
}

// Tasks reachable from `start`, nearest first: the neighbours of `start`, then theirs, each task once. A cycle ends
// the walk and never lists `start` itself.
function reach(start: Task, neighbours: (task: Task) => readonly Task[]): TaskLink[] {
  const seen = new Set<string>([start.id]);
  const links: TaskLink[] = [];
  let level: Task[] = [start];
  for (let depth = 0; level.length > 0; depth += 1) {
    const next: Task[] = [];
    for (const current of level) {
      for (const task of neighbours(current)) {
        if (seen.has(task.id)) continue;
        seen.add(task.id);
        links.push({ task, indirect: depth > 0 });
        next.push(task);
      }
    }
    level = next;
  }
  return links;
}

/**
 * [SPEC-DP-3] « Amont » of `task`: the tasks it waits for, those it names first, then, level by level, the ones they
 * wait for. `tasks`: every task of the machine.
 */
export function upstream(task: Task, tasks: readonly Task[]): TaskLink[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return reach(task, (current) => current.dependsOn.flatMap((id) => byId.get(id) ?? []));
}

/** [SPEC-DP-3] « Aval » of `task`: the tasks waiting for it, those that name it first, then, level by level, the rest. */
export function downstream(task: Task, tasks: readonly Task[]): TaskLink[] {
  const waiting = new Map<string, Task[]>();
  for (const t of tasks) {
    for (const id of t.dependsOn) waiting.set(id, [...(waiting.get(id) ?? []), t]);
  }
  return reach(task, (current) => waiting.get(current.id) ?? []);
}

/**
 * [SPEC-DP-2] The tasks `task` can be made to wait for without a cycle, among the tasks of the machine: not itself,
 * not what it already waits for, not what waits for it. Those of its own project come first, then the other projects
 * in the order they first appear.
 */
export function dependencyCandidates(task: Task, tasks: readonly Task[]): Task[] {
  const excluded = new Set([task.id, ...task.dependsOn, ...downstream(task, tasks).map((link) => link.task.id)]);
  const open = tasks.filter((candidate) => !excluded.has(candidate.id));
  const rank = new Map<string, number>([[task.projectId, -1]]);
  for (const candidate of open) if (!rank.has(candidate.projectId)) rank.set(candidate.projectId, rank.size);
  return open.sort((a, b) => (rank.get(a.projectId) as number) - (rank.get(b.projectId) as number));
}

// Ordre de traitement des tâches : chacune après celles dont elle dépend parmi `tasks`, sinon dans
// l'ordre de création. Les dépendances hors de `tasks` sont ignorées.
export function dependencyOrder(tasks: Task[]): Task[] {
  const ids = new Set(tasks.map((t) => t.id));
  const placed = new Set<string>();
  const ordered: Task[] = [];
  let remaining = tasks;
  while (remaining.length > 0) {
    const ready = remaining.filter((t) => t.dependsOn.every((id) => !ids.has(id) || placed.has(id)));
    // Un cycle est refusé par le serveur ; par prudence on place le reste tel quel.
    const batch = ready.length > 0 ? ready.slice(0, 1) : remaining;
    for (const t of batch) {
      placed.add(t.id);
      ordered.push(t);
    }
    remaining = remaining.filter((t) => !placed.has(t.id));
  }
  return ordered;
}

// Prompt de la session qui pilote l'epic : le serveur ordonne les tâches et confie chacune à sa propre étape.
export function epicPrompt(epic: Epic, singleSession = false): string {
  return `Traiter l’epic « ${epic.title} ». Le serveur calcule l’ordre, lance chaque tâche et attend sa clôture explicite. ${
    singleSession
      ? 'Traite uniquement l’étape demandée à chaque tour : la même session recevra les suivantes.'
      : 'Ne traite que l’étape confiée à chaque session.'
  }
${epic.description}`;
}

export interface TaskPill {
  label: string;
  className: string;
  /** The whole sentence, for the tooltip, when the label does not say it all. */
  title?: string;
}

/** Every sub-task is done: only the integration of the copy is left, and no session has to be started for it. */
export function onlyIntegrationLeft(task: Task): boolean {
  const { subtasksDone = 0, subtasksTotal = 0 } = task.triage ?? {};
  // « Annuler l’exécution » takes the task out of the automation: it can be started again by hand.
  return (
    task.status === 'started' && task.automation !== 'manual' && subtasksTotal > 0 && subtasksDone === subtasksTotal
  );
}

// Une tâche lancée suit l'état de sa session : « En cours » tant que l'agent travaille,
// puis « À valider » une fois son travail fini (la clôture reste manuelle). [SPEC-PL-7] Une session arrêtée avant la
// fin (erreur, sous-tâche non close) n'a rien à faire valider : « Session arrêtée ». Entre deux sous-tâches, aucune
// session n'est ouverte et la tâche reste « En cours ». Une exécution en échec la dit « Bloquée », comme le Pipeline. `conflicts` : ce que fait la session qui résout les conflits
// de sa copie, une fois le travail fini ou entre deux sous-tâches ; `held` : la mise à jour de la copie attend
// l'utilisateur.
export function taskPill(
  task: Task,
  session: Session | undefined,
  blocked: boolean,
  conflicts: CopyWork = null,
): TaskPill {
  if (task.failedRun)
    return {
      label: 'Bloquée',
      className: 'waiting',
      title: `Son exécution s’est arrêtée : ${task.failedRun.reason ?? 'raison inconnue'}. Choisis la tâche pour la relancer ou l’annuler`,
    };
  if (task.status === 'todo' && blocked) return { label: 'Bloquée', className: 'blocked' };
  if (task.status !== 'started') return { label: TASK_STATUS_LABEL[task.status], className: task.status };
  if (task.execution?.type === 'command') return { label: 'Commande — voir résultat', className: 'started' };
  if (conflicts === 'question')
    return {
      label: 'En attente',
      className: 'waiting',
      title: 'La session qui résout les conflits de sa copie attend ta réponse',
    };
  if (conflicts === 'held')
    return {
      label: 'En attente',
      className: 'waiting',
      title: 'La mise à jour de sa copie t’attend : choisis la tâche pour voir pourquoi et débloquer la suite',
    };
  if (conflicts === 'resolving')
    return {
      label: 'Conflits en cours de résolution',
      className: 'started',
      title: 'Une session résout les conflits de sa copie : rien à faire pour l’instant',
    };
  if (sessionStopped(task, session))
    return {
      label: 'Session arrêtée',
      className: 'waiting',
      title: 'Sa session s’est arrêtée avant la fin : choisis la tâche pour voir pourquoi et la reprendre',
    };
  const { subtasksDone = 0, subtasksTotal = 0 } = task.triage ?? {};
  if (session === undefined && subtasksDone > 0 && subtasksDone < subtasksTotal)
    return { label: 'En cours', className: 'started' };
  switch (session?.status) {
    case 'starting':
    case 'running':
      return { label: 'En cours', className: 'started' };
    case 'waiting':
      return { label: 'En attente', className: 'waiting' };
    default:
      return { label: 'À valider', className: 'review' };
  }
}

/**
 * Tâche qu'on peut rattacher à une session en cours (POST /api/sessions/:id/claim) : ouverte, à traiter par un
 * agent, pas déjà confiée à une session active ni traitée dans un autre projet. Le serveur refuse aussi une
 * tâche réservée par un epic en cours d'exécution.
 */
export function claimableTask(task: Task, sessions: Session[], tasks: Task[]): boolean {
  if (task.status === 'done' || task.execution?.type === 'command') return false;
  if (tasks.some((t) => t.originTaskId === task.id)) return false;
  if (task.status !== 'started') return true;
  const holder = sessions.find((s) => s.id === task.sessionId);
  return holder === undefined || holder.status === 'exited';
}
