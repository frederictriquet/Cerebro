import type { EpicRun } from '../../../shared/backlog.ts';
import type { Epic, Project, Task } from '../../../shared/types.ts';
import { byDueDate } from './due.ts';
import type { LinkState } from './gutter.ts';
import { ALL_EPICS, NO_EPIC, type Selection } from './list-model.ts';
import { dependencyOrder, holdsDependents } from './tasks.ts';

// [SPEC-DP-4] The Carte of the Tâches space: the levels, the cycles, the critical path and the bottlenecks of the
// dependencies between tasks, and the lanes the map lays them in. Pure calculation on the tasks the interface already
// holds, in two parts: `analyse` reads the tasks of the whole machine (a prerequisite may belong to another project,
// [SPEC-DP-2]) and does not depend on what is shown; `taskGraph` picks what the map shows from it.

/** What `analyse` finds out about the tasks of the machine. */
export interface Analysis {
  /**
   * Topological level of every task: 0 without an open dependency, else 1 + the highest level of its open dependencies.
   * A finished task holds nothing back, so it is not a prerequisite here. The tasks of a cycle, and those that wait for
   * one, come after all the others.
   */
  level: ReadonlyMap<string, number>;
  /** The tasks inside a cycle of open tasks (old data: the server refuses to create one). */
  cyclic: ReadonlySet<string>;
  /** The tasks that wait for a cycle without being in it. */
  afterCycle: ReadonlySet<string>;
  /** The tasks of each cycle, in the order of `tasks`. */
  cycles: readonly (readonly string[])[];
  /** The open tasks an open task holds back, directly or through a chain. */
  unlocks: ReadonlyMap<string, number>;
  /** The open tasks that name an open task themselves. */
  directUnlocks: ReadonlyMap<string, number>;
}

// The strongly connected components of a graph, the ones a node reaches before it: for `next` giving the dependencies
// of a task, every task comes after its dependencies. Iterative (Tarjan): a long chain must not exhaust the stack.
function components(ids: readonly string[], next: (id: string) => readonly string[]): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const found: string[][] = [];
  let counter = 0;
  const lowOf = (id: string): number => low.get(id) ?? 0;
  for (const root of ids) {
    if (index.has(root)) continue;
    const work: { id: string; edges: readonly string[]; at: number }[] = [];
    const visit = (id: string): void => {
      index.set(id, counter);
      low.set(id, counter);
      counter += 1;
      stack.push(id);
      onStack.add(id);
      work.push({ id, edges: next(id), at: 0 });
    };
    visit(root);
    for (let frame = work[work.length - 1]; frame !== undefined; frame = work[work.length - 1]) {
      const to = frame.edges[frame.at];
      if (to !== undefined) {
        frame.at += 1;
        if (!index.has(to)) visit(to);
        else if (onStack.has(to)) low.set(frame.id, Math.min(lowOf(frame.id), index.get(to) ?? 0));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) low.set(parent.id, Math.min(lowOf(parent.id), lowOf(frame.id)));
      if (lowOf(frame.id) !== index.get(frame.id)) continue;
      const members: string[] = [];
      for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
        onStack.delete(id);
        members.push(id);
        if (id === frame.id) break;
      }
      found.push(members);
    }
  }
  return found;
}

// The dependencies of `task` that are still open among `byId`: a finished one holds nothing back, a missing one is ignored.
function openDependencies(task: Task, byId: ReadonlyMap<string, Task>): string[] {
  return [...new Set(task.dependsOn)].filter((id) => {
    const dependency = byId.get(id);
    return dependency !== undefined && holdsDependents(dependency);
  });
}

/** [SPEC-DP-4] The levels, cycles and bottlenecks of the tasks of the machine. Always ends, cycles or not. */
export function analyse(tasks: readonly Task[]): Analysis {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const position = new Map(tasks.map((task, index) => [task.id, index]));
  const waitsFor = new Map<string, string[]>();
  const waiting = new Map<string, string[]>();
  for (const task of tasks) {
    const open = openDependencies(task, byId);
    waitsFor.set(task.id, open);
    if (!holdsDependents(task)) continue;
    for (const id of open) {
      const list = waiting.get(id);
      if (list === undefined) waiting.set(id, [task.id]);
      else list.push(task.id);
    }
  }

  const found = components(
    tasks.map((task) => task.id),
    (id) => waitsFor.get(id) ?? [],
  );
  const componentOf = new Map<string, number>();
  found.forEach((members, at) => members.forEach((id) => componentOf.set(id, at)));
  const outside = (members: readonly string[], at: number): string[] =>
    members.flatMap((id) => waitsFor.get(id) ?? []).filter((id) => componentOf.get(id) !== at);
  const loops = found.map(
    (members) => members.length > 1 || members.some((id) => (waitsFor.get(id) ?? []).includes(id)),
  );

  // A first pass levels what waits for no cycle; the tasks of a cycle and what waits for one come after all of them.
  const level = new Map<string, number>();
  const late = new Set<number>();
  let ceiling = 0;
  found.forEach((members, at) => {
    const dependencies = outside(members, at);
    if (loops[at] || dependencies.some((id) => late.has(componentOf.get(id) ?? -1))) {
      late.add(at);
      return;
    }
    const value = dependencies.reduce((high, id) => Math.max(high, (level.get(id) ?? 0) + 1), 0);
    for (const id of members) level.set(id, value);
    ceiling = Math.max(ceiling, value + 1);
  });
  found.forEach((members, at) => {
    if (!late.has(at)) return;
    const value = outside(members, at).reduce((high, id) => Math.max(high, (level.get(id) ?? 0) + 1), ceiling);
    for (const id of members) level.set(id, value);
  });
  const inOrder = (a: string, b: string): number => (position.get(a) ?? 0) - (position.get(b) ?? 0);
  const cyclic = new Set(found.flatMap((members, at) => (loops[at] ? members : [])).sort(inOrder));
  const afterCycle = new Set(found.flatMap((members, at) => (late.has(at) && !loops[at] ? members : [])).sort(inOrder));
  const cycles = found
    .flatMap((members, at) => (loops[at] ? [[...members].sort(inOrder)] : []))
    .sort((a, b) => inOrder(a[0] ?? '', b[0] ?? ''));

  // What an open task holds back: the open tasks that wait for it, and those that wait for them.
  const unlocks = new Map<string, number>();
  const directUnlocks = new Map<string, number>();
  for (const task of tasks) {
    if (!holdsDependents(task)) continue;
    const first = waiting.get(task.id) ?? [];
    directUnlocks.set(task.id, first.length);
    const seen = new Set<string>([task.id, ...first]);
    const queue = [...seen].slice(1);
    for (let at = 0; at < queue.length; at += 1) {
      for (const id of waiting.get(queue[at] ?? '') ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        queue.push(id);
      }
    }
    unlocks.set(task.id, seen.size - 1);
  }
  return { level, cyclic, afterCycle, cycles, unlocks, directUnlocks };
}

/** What the map shows of the tasks. */
export interface GraphView {
  /** The project of the map, or null for every project of the machine (« Tous »). */
  projectId: string | null;
  /** « Terminées masquées ». */
  hideDone: boolean;
  /** « Autres projets »: the prerequisites and delegations of other projects, in a lane of their own. */
  showOthers: boolean;
  /**
   * The « Epic » filter: `ALL_EPICS` (or nothing) for every lane, `NO_EPIC` for the tasks without epic, or the id of the one
   * epic whose lane the map keeps. The map then leaves out the lanes of the others, the strip and « Autres projets »: a link
   * to a card it does not show is not drawn, and the line under the card still says what the task waits for.
   */
  epic?: string;
}

/** What the map is made from. */
export interface GraphData {
  /** Every task, epic and project of the machine. */
  tasks: readonly Task[];
  epics: readonly Epic[];
  projects: readonly Project[];
  analysis: Analysis;
}

export interface GraphNode {
  task: Task;
  level: number;
  /** Still waiting for an open dependency. */
  blocked: boolean;
  /** A task of another project than the map's: it sits in the lane « Autres projets ». */
  external: boolean;
  cyclic: boolean;
  afterCycle: boolean;
  /** On the critical path. */
  critical: boolean;
  open: boolean;
  unlocks: number;
  directUnlocks: number;
}

export type LaneKind = 'epic' | 'loose' | 'others';

export interface GraphLane {
  /** Stable key: the epic's id, or `loose:<project>`, or `others`. */
  key: string;
  kind: LaneKind;
  /** The project the lane belongs to; null for « Autres projets », whose tasks belong to several. */
  projectId: string | null;
  /** The epic's title, « Sans epic » or « Autres projets ». */
  title: string;
  /** The name of the project the lane belongs to, in the scope « Tous » only (the lanes carry it as a prefix). */
  projectName: string | null;
  epicId: string | null;
  /** Finished and total tasks of the epic, whatever the map hides. */
  done: number;
  total: number;
  /** The due date of the epic; null for a lane that is no epic. */
  dueDate: string | null;
  /** Finished tasks of the epic that the map leaves out (« Terminées masquées »). */
  hidden: number;
  nodes: GraphNode[];
}

export interface GraphLink {
  id: string;
  /** The task waited for (a dependency), or the task handed over (a delegation). */
  from: string;
  /** The task that waits, or the copy that carries the delegation. */
  to: string;
  kind: 'dependency' | 'delegation';
  state: LinkState;
  /** The two tasks belong to different projects. */
  otherProject: boolean;
  /** Both ends are on the critical path, one after the other. */
  critical: boolean;
}

/** A column of the map: a level that holds a card. The levels with none are left out, the numbers stay true. */
export interface GraphColumn {
  level: number;
  /** After a cycle: no real level, the tasks are placed after the others. */
  afterCycle: boolean;
}

export interface TaskGraph {
  lanes: GraphLane[];
  /** « Hors graphe »: the tasks without epic and without any link, a strip of their own. */
  unlinked: GraphNode[];
  columns: GraphColumn[];
  links: GraphLink[];
  /** Ids of the longest chain of open tasks, in order; empty when no task waits for another. */
  criticalPath: string[];
  /** The open cards that hold back others, the ones that hold back most first. */
  bottlenecks: GraphNode[];
  /** Every card of the map, in a lane or in the strip. */
  nodes: ReadonlyMap<string, GraphNode>;
  /** The cycles that touch a task of the map. */
  cycles: string[][];
  /** Finished tasks of the map's own tasks (the N of « Terminées masquées (N) »), hidden or not. */
  done: number;
  /** Tasks of other projects the map would show in « Autres projets » (the N of the button), shown or not. */
  others: number;
}

// The tasks of the map before any filter: those of its project (every task for « Tous »), and, for a project, the tasks
// of other projects it is tied to by a prerequisite or a delegation.
function ownAndOthers(tasks: readonly Task[], projectId: string | null): { own: Task[]; others: Task[] } {
  if (projectId === null) return { own: [...tasks], others: [] };
  const own = tasks.filter((task) => task.projectId === projectId);
  const ownIds = new Set(own.map((task) => task.id));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const tied = new Set<string>();
  for (const task of own) {
    for (const id of task.dependsOn) tied.add(id);
    if (task.originTaskId !== null) tied.add(task.originTaskId);
  }
  for (const task of tasks) if (task.originTaskId !== null && ownIds.has(task.originTaskId)) tied.add(task.id);
  const others = [...tied]
    .map((id) => byId.get(id))
    .filter((task): task is Task => task !== undefined && task.projectId !== projectId);
  return { own, others };
}

// The longest chain of open tasks among `nodes`, from the first task to the last. The tasks of a cycle, and those that
// wait for one, take no part: they have no order. A tie goes to the chain that ends first in `nodes`.
function longestChain(nodes: readonly Task[], analysis: Analysis): string[] {
  const settled = (task: Task): boolean =>
    holdsDependents(task) && !analysis.cyclic.has(task.id) && !analysis.afterCycle.has(task.id);
  const open = nodes.filter(settled);
  const levelOf = (task: Task): number => analysis.level.get(task.id) ?? 0;
  const depth = new Map<string, number>();
  const before = new Map<string, string>();
  for (const task of [...open].sort((a, b) => levelOf(a) - levelOf(b))) {
    let best = 0;
    for (const id of task.dependsOn) {
      // Only the open tasks of `nodes` have a depth: a finished or missing dependency counts for nothing.
      const length = depth.get(id) ?? 0;
      if (length <= best) continue;
      best = length;
      before.set(task.id, id);
    }
    depth.set(task.id, best + 1);
  }
  let end: Task | undefined;
  for (const task of open)
    if ((depth.get(task.id) ?? 0) > (end === undefined ? 1 : (depth.get(end.id) ?? 0))) end = task;
  if (end === undefined) return [];
  const chain: string[] = [];
  for (let id: string | undefined = end.id; id !== undefined; id = before.get(id)) chain.unshift(id);
  return chain;
}

/**
 * [SPEC-DP-4] The map of `view`: a lane per epic, « Sans epic » for the tasks that have a link, a lane for the tasks of
 * other projects the map is tied to, and the strip of the tasks that have none. In « Tous » the lanes carry the name of
 * their project and no task is « of another project ». `data.analysis` is `analyse(data.tasks)`: it does not change with
 * the view, so a toggle of the map does not recalculate it.
 */
export function taskGraph(data: GraphData, view: GraphView): TaskGraph {
  const { tasks, epics, projects, analysis } = data;
  const { own, others } = ownAndOthers(tasks, view.projectId);
  const candidates = [...own, ...others];

  // A task is linked when it takes part in a dependency or a delegation, whatever the map hides: it does not change lane
  // when a filter is toggled.
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const linked = new Set<string>();
  for (const task of tasks) {
    for (const id of task.dependsOn) {
      if (!byId.has(id)) continue;
      linked.add(id);
      linked.add(task.id);
    }
    if (task.originTaskId !== null && byId.has(task.originTaskId)) {
      linked.add(task.originTaskId);
      linked.add(task.id);
    }
  }

  const chain = longestChain(candidates, analysis);
  const onChain = new Set(chain);
  const nodeOf = (task: Task, external: boolean): GraphNode => ({
    task,
    level: analysis.level.get(task.id) ?? 0,
    blocked: openDependencies(task, byId).length > 0,
    external,
    cyclic: analysis.cyclic.has(task.id),
    afterCycle: analysis.afterCycle.has(task.id),
    critical: onChain.has(task.id),
    open: holdsDependents(task),
    unlocks: analysis.unlocks.get(task.id) ?? 0,
    directUnlocks: analysis.directUnlocks.get(task.id) ?? 0,
  });
  const shown = (task: Task): boolean => !(view.hideDone && !holdsDependents(task));

  const epicIds = new Set(epics.map((epic) => epic.id));
  const known = (task: Task): boolean => task.epicId !== null && epicIds.has(task.epicId);
  const projectOrder = new Map(projects.map((project, index) => [project.id, index]));
  const projectName = (id: string): string | null =>
    view.projectId === null ? (projects.find((project) => project.id === id)?.name ?? null) : null;

  // An epic that no longer exists (the map was left on another project, or the epic deleted) filters nothing.
  const chosen = view.epic === NO_EPIC || epicIds.has(view.epic ?? '') ? (view.epic ?? ALL_EPICS) : ALL_EPICS;
  const lanes: GraphLane[] = [];
  const unlinked: GraphNode[] = [];
  const projectIds = view.projectId === null ? projects.map((project) => project.id) : [view.projectId];
  for (const projectId of projectIds) {
    const inProject = own.filter((task) => task.projectId === projectId);
    const epicsOf = epics.filter((epic) => epic.projectId === projectId).sort(byDueDate);
    for (const epic of epicsOf) {
      if (chosen !== ALL_EPICS && chosen !== epic.id) continue;
      const members = inProject.filter((task) => task.epicId === epic.id);
      const nodes = dependencyOrder(members.filter(shown)).map((task) => nodeOf(task, false));
      if (nodes.length === 0) continue;
      lanes.push({
        key: epic.id,
        kind: 'epic',
        projectId,
        title: epic.title,
        projectName: projectName(projectId),
        epicId: epic.id,
        done: members.filter((task) => !holdsDependents(task)).length,
        total: members.length,
        dueDate: epic.dueDate,
        hidden: members.filter((task) => !shown(task)).length,
        nodes,
      });
    }
    const loose =
      chosen === ALL_EPICS || chosen === NO_EPIC ? inProject.filter((task) => !known(task) && shown(task)) : [];
    const withLink = dependencyOrder(loose.filter((task) => linked.has(task.id))).map((task) => nodeOf(task, false));
    if (withLink.length > 0) {
      lanes.push({
        key: `loose:${projectId}`,
        kind: 'loose',
        projectId,
        title: 'Sans epic',
        projectName: projectName(projectId),
        epicId: null,
        done: 0,
        total: 0,
        dueDate: null,
        hidden: 0,
        nodes: withLink,
      });
    }
    unlinked.push(...loose.filter((task) => !linked.has(task.id)).map((task) => nodeOf(task, false)));
  }
  const outsiders =
    view.showOthers && chosen === ALL_EPICS
      ? others
          .filter(shown)
          .sort((a, b) => (projectOrder.get(a.projectId) ?? 0) - (projectOrder.get(b.projectId) ?? 0))
          .map((task) => nodeOf(task, true))
      : [];
  if (outsiders.length > 0) {
    lanes.push({
      key: 'others',
      kind: 'others',
      projectId: null,
      title: 'Autres projets',
      projectName: null,
      epicId: null,
      done: 0,
      total: 0,
      dueDate: null,
      hidden: 0,
      nodes: outsiders,
    });
  }

  const nodes = new Map<string, GraphNode>();
  for (const node of [...lanes.flatMap((lane) => lane.nodes), ...unlinked]) nodes.set(node.task.id, node);

  const links: GraphLink[] = [];
  const seen = new Set<string>();
  const addLink = (from: Task, to: Task, kind: GraphLink['kind']): void => {
    const id = `${kind}:${from.id}>${to.id}`;
    if (seen.has(id) || !nodes.has(from.id) || !nodes.has(to.id)) return;
    seen.add(id);
    const consecutive = chain.some((taskId, at) => taskId === from.id && chain[at + 1] === to.id);
    links.push({
      id,
      from: from.id,
      to: to.id,
      kind,
      state: holdsDependents(kind === 'dependency' ? from : to) ? 'blocking' : 'satisfied',
      otherProject: from.projectId !== to.projectId,
      critical: kind === 'dependency' && consecutive,
    });
  };
  for (const task of candidates) {
    for (const id of task.dependsOn) {
      const dependency = byId.get(id);
      if (dependency !== undefined) addLink(dependency, task, 'dependency');
    }
    const origin = task.originTaskId === null ? undefined : byId.get(task.originTaskId);
    if (origin !== undefined) addLink(origin, task, 'delegation');
  }

  const levels = new Map<number, boolean>();
  for (const lane of lanes) for (const node of lane.nodes) levels.set(node.level, node.afterCycle || node.cyclic);
  const columns = [...levels]
    .map(([level, afterCycle]): GraphColumn => ({ level, afterCycle }))
    .sort((a, b) => a.level - b.level);

  const bottlenecks = [...nodes.values()]
    .filter((node) => node.open && node.unlocks > 0)
    .sort(
      (a, b) =>
        b.unlocks - a.unlocks ||
        b.directUnlocks - a.directUnlocks ||
        a.level - b.level ||
        a.task.id.localeCompare(b.task.id),
    );
  const touched = new Set(candidates.map((task) => task.id));
  return {
    lanes,
    unlinked,
    columns,
    links,
    criticalPath: chain,
    bottlenecks,
    nodes,
    cycles: analysis.cycles.filter((cycle) => cycle.some((id) => touched.has(id))).map((cycle) => [...cycle]),
    done: own.filter((task) => !holdsDependents(task)).length,
    others: others.length,
  };
}

/** What is picked on the map: a card or a lane head, with the project it belongs to (a card may be of another one). */
export interface MapPick {
  projectId: string;
  selection: Selection;
}

/** [SPEC-DP-4] The pick while it is a card or a lane the map shows, else nothing. */
export function shownPick(graph: TaskGraph, pick: MapPick | null): MapPick | null {
  if (pick === null) return null;
  const { selection } = pick;
  if (selection.kind === 'task') return graph.nodes.has(selection.id) ? pick : null;
  return graph.lanes.some((lane) => lane.epicId === selection.id) ? pick : null;
}

/**
 * [SPEC-DP-4] The pick while the map shows it, else the first card of the critical path that the map shows (the path may
 * start with a prerequisite of a project that « Autres projets » hides), else the first card.
 */
export function pickOnMap(graph: TaskGraph, pick: MapPick | null): MapPick | null {
  const shown = shownPick(graph, pick);
  if (shown !== null) return shown;
  const first =
    graph.criticalPath.find((id) => graph.nodes.has(id)) ??
    graph.lanes[0]?.nodes[0]?.task.id ??
    graph.unlinked[0]?.task.id;
  const node = first === undefined ? undefined : graph.nodes.get(first);
  return node === undefined ? null : { projectId: node.task.projectId, selection: { kind: 'task', id: node.task.id } };
}

/**
 * An epic step that waits for the user and holds back other tasks, a cycle, or a task being analysed that holds back
 * other tasks: what « Alertes du graphe » lists.
 */
export type GraphAlert =
  | { kind: 'cycle'; taskIds: string[] }
  | { kind: 'validation'; taskId: string; epicId: string; holds: number }
  | { kind: 'analysis'; taskId: string; holds: number };

/**
 * [SPEC-DP-4] « Alertes du graphe »: each cycle, then each epic step waiting for validation whose task holds back other
 * tasks of the map, then each open task whose analysis is queued or running and that holds back other tasks: until it
 * ends, nobody knows whether they can start. `runs`: the last run of each epic.
 */
export function graphAlerts(graph: TaskGraph, runs: ReadonlyMap<string, EpicRun | null>): GraphAlert[] {
  const alerts: GraphAlert[] = graph.cycles.map((taskIds) => ({ kind: 'cycle', taskIds }));
  for (const [epicId, run] of runs) {
    if (run === null || run.status !== 'waiting-validation' || run.currentTaskId === null) continue;
    const node = graph.nodes.get(run.currentTaskId);
    if (node === undefined || node.unlocks === 0) continue;
    alerts.push({ kind: 'validation', taskId: node.task.id, epicId, holds: node.unlocks });
  }
  for (const node of graph.nodes.values()) {
    const analysis = node.task.triage?.analysis;
    if (!node.open || node.unlocks === 0 || (analysis?.status !== 'queued' && analysis?.status !== 'running')) continue;
    alerts.push({ kind: 'analysis', taskId: node.task.id, holds: node.unlocks });
  }
  return alerts;
}
