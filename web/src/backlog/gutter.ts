import type { Task } from '../../../shared/types.ts';
import type { BacklogList, Grouping, TaskStatus } from './list-model.ts';
import { holdsDependents } from './tasks.ts';

// [SPEC-DP-3] The « Dép. » gutter of the Liste: one vertical lane per dependency link between two rows the table shows,
// solid while the task waited for is not finished, faded once it is, and a diamond on the row of a task that waits for a
// task of another project. This file is the model: which lane runs through which row. The table draws it, cell by cell
// ([SPEC-UI-15]: rows have unequal heights, so nothing is measured).

/** What the gutter lays its lanes on: the rows of the table, in the order it shows them. */
export interface GutterRow {
  /** The `data-id` of the row; a header of group that holds no task has a key of its own. */
  key: string;
  /**
   * The tasks the row stands for: the task of a line, the tasks a folded epic hides, none for any other row. A link ends
   * on the row of its task, and on the header of the epic when the epic is folded.
   */
  tasks: readonly string[];
}

export type LinkState = 'blocking' | 'satisfied';

/** What one lane does in one row: it passes by, or it begins (`first`) or ends (`last`) there, at the upper or lower end. */
export interface LaneMark {
  lane: number;
  state: LinkState;
  part: 'through' | 'first' | 'last';
  /** At an end: whether the row waits for the other end or is waited for by it (the arrow comes in on the dependent). */
  role?: 'prerequisite' | 'dependent';
  /** At an end: shift of its attach point from the middle of the row, in px, so that the ends of one row do not overlap. */
  offset: number;
}

export interface GutterCell {
  /** In lane order. */
  marks: LaneMark[];
  /** A link ends on the row, or it waits for a task of another project: a node is drawn. */
  node: boolean;
  /** The row waits for a task of another project: a diamond, solid when that task is not finished. */
  external: LinkState | null;
}

export interface Gutter {
  /** Lanes needed and links drawn. */
  lanes: number;
  links: number;
  /** The cell of a row of `rows`; an empty one for any other key. */
  cell(key: string): GutterCell;
  /** The lanes that run between the row `key` and the next one: what a row that is not in `rows` draws under `key`. */
  gap(key: string | null): LaneMark[];
}

// Geometry shared by the model and the cells. The lanes start at `firstLane` and are `lanePitch` apart; with many of them
// the pitch shrinks so that the last one stays in the column.
export const GUTTER_WIDTH = 56;
export const NODE_X = 14;
export const FIRST_LANE_X = 26;
const MAX_PITCH = 5;
const LANE_SPAN = 28;
const MAX_SPREAD = 5;
const SPREAD_SPAN = 14;

export function lanePitch(lanes: number): number {
  return Math.min(MAX_PITCH, LANE_SPAN / Math.max(1, lanes - 1));
}

/** Header of « Sans epic » under the epics, which holds no task. */
export const LOOSE_HEAD = 'loose-head';
/** Header of a status under the grouping by status. */
export const statusHeadKey = (status: TaskStatus): string => `status:${status}`;

const lineRow = (task: Task): GutterRow => ({ key: task.id, tasks: [task.id] });

/**
 * The rows of the table for a list, in the order it shows them. `folded`: whether an epic is folded. A folded epic stands
 * for the tasks the list would show under it, an open one for none.
 */
export function tableRows(list: BacklogList, grouping: Grouping, folded: (epicId: string) => boolean): GutterRow[] {
  if (grouping === 'status') {
    return list.sections.flatMap((section) => [
      { key: statusHeadKey(section.status), tasks: [] },
      ...section.tasks.map(lineRow),
    ]);
  }
  if (grouping === 'none') return list.loose.map(lineRow);
  const rows: GutterRow[] = [];
  for (const group of list.groups) {
    const hidden = folded(group.epic.id);
    rows.push({ key: group.epic.id, tasks: hidden ? group.shown.map((task) => task.id) : [] });
    if (!hidden) rows.push(...group.shown.map(lineRow));
  }
  if (list.loose.length > 0) {
    if (list.groups.length > 0) rows.push({ key: LOOSE_HEAD, tasks: [] });
    rows.push(...list.loose.map(lineRow));
  }
  return rows;
}

interface Link {
  /** Row indexes: of the task waited for, and of the one that waits. */
  from: number;
  to: number;
  state: LinkState;
  lane: number;
}

const worst = (a: LinkState | undefined, b: LinkState): LinkState =>
  a === 'blocking' || b === 'blocking' ? 'blocking' : 'satisfied';
const upper = (link: Link): number => Math.min(link.from, link.to);
const lower = (link: Link): number => Math.max(link.from, link.to);

/**
 * The gutter of `rows`. `tasks`: every task of the machine, a prerequisite being allowed to belong to another project
 * ([SPEC-DP-2]); `projectId`: the project of the table. A link is drawn when both of its tasks are on a row; a
 * prerequisite the table does not show draws nothing (« Attend : … » still names it), unless it belongs to another
 * project, which is the diamond. Links between the tasks of one folded epic are dropped, and several links between the
 * same two rows are one. A prerequisite that no longer exists is ignored.
 */
export function gutter(rows: readonly GutterRow[], tasks: readonly Task[], projectId: string): Gutter {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const indexOf = new Map(rows.map((row, index) => [row.key, index]));
  const rowOfTask = new Map<string, number>();
  rows.forEach((row, index) => row.tasks.forEach((id) => rowOfTask.set(id, index)));

  const links = new Map<string, Link>();
  const external = new Map<number, LinkState>();
  rows.forEach((row, to) => {
    for (const id of row.tasks) {
      for (const dependencyId of byId.get(id)?.dependsOn ?? []) {
        const dependency = byId.get(dependencyId);
        if (dependency === undefined) continue;
        const state: LinkState = holdsDependents(dependency) ? 'blocking' : 'satisfied';
        const from = rowOfTask.get(dependencyId);
        if (from === undefined) {
          if (dependency.projectId !== projectId) external.set(to, worst(external.get(to), state));
        } else if (from !== to) {
          const key = `${from}>${to}`;
          links.set(key, { from, to, state: worst(links.get(key)?.state, state), lane: -1 });
        }
      }
    }
  });

  // Lanes: the shortest link first, each on the first lane whose links do not meet it (rows shared count as meeting), so
  // that a short link sits next to the rows and a long one goes around it.
  const ordered = [...links.values()].sort(
    (a, b) => lower(a) - upper(a) - (lower(b) - upper(b)) || upper(a) - upper(b) || a.from - b.from || a.to - b.to,
  );
  const taken: Array<Array<[number, number]>> = [];
  for (const link of ordered) {
    const top = upper(link);
    const bottom = lower(link);
    let lane = taken.findIndex((spans) => spans.every(([a, b]) => bottom < a || top > b));
    if (lane === -1) {
      lane = taken.length;
      taken.push([]);
    }
    taken[lane].push([top, bottom]);
    link.lane = lane;
  }

  const atRow: LaneMark[][] = rows.map(() => []);
  const under: LaneMark[][] = rows.map(() => []);
  for (const link of ordered) {
    const top = upper(link);
    const bottom = lower(link);
    const mark = (part: LaneMark['part'], role?: LaneMark['role']): LaneMark => ({
      lane: link.lane,
      state: link.state,
      part,
      ...(role === undefined ? {} : { role }),
      offset: 0,
    });
    const role = (index: number): LaneMark['role'] => (index === link.from ? 'prerequisite' : 'dependent');
    atRow[top].push(mark('first', role(top)));
    for (let index = top + 1; index < bottom; index += 1) atRow[index].push(mark('through'));
    atRow[bottom].push(mark('last', role(bottom)));
    for (let index = top; index < bottom; index += 1) under[index].push(mark('through'));
  }
  for (const marks of atRow) {
    marks.sort((a, b) => a.lane - b.lane);
    const ends = marks.filter((mark) => mark.part !== 'through');
    const step = Math.min(MAX_SPREAD, SPREAD_SPAN / Math.max(1, ends.length - 1));
    ends.forEach((mark, index) => {
      mark.offset = (index - (ends.length - 1) / 2) * step;
    });
  }
  for (const marks of under) marks.sort((a, b) => a.lane - b.lane);

  return {
    lanes: taken.length,
    links: links.size,
    cell(key) {
      const index = indexOf.get(key);
      if (index === undefined) return { marks: [], node: false, external: null };
      const marks = atRow[index];
      const diamond = external.get(index) ?? null;
      return { marks, node: diamond !== null || marks.some((mark) => mark.part !== 'through'), external: diamond };
    },
    gap(key) {
      const index = key === null ? undefined : indexOf.get(key);
      return index === undefined ? [] : under[index];
    },
  };
}
