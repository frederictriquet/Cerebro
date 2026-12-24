import {
  normalizeMode,
  type Agent,
  type Effort,
  type Mode,
  type ModeChoice,
  type Project,
} from '../../../shared/types.ts';
import type { LlmSelection } from '../llm-choices.ts';

// [SPEC-UI-9] Pure model of the global project settings panel (scope « Tous »): derives the value shared across every
// project of the machine (paused projects included), flags disagreements with `MIXED` and empty lists with `NONE`, and
// computes per-project updates such as extension toggles without touching each project's other extensions.

/** Marker returned when at least two projects disagree on a setting. */
export const MIXED: unique symbol = Symbol('mixed');

/** Marker returned when there are no projects to compare. */
export const NONE: unique symbol = Symbol('none');

export type Mixed = typeof MIXED;
export type None = typeof NONE;
export type CommonValue<T> = T | Mixed | None;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Deep value equality for JSON-like setting values (primitives, null, arrays and plain objects such as time windows). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length && keysA.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
  }
  return false;
}

/** Type guard: true when `value` is shared by all projects (neither `MIXED` nor `NONE`). */
export function isSharedValue<T>(value: CommonValue<T>): value is T {
  return value !== MIXED && value !== NONE;
}

/**
 * [SPEC-UI-9] Returns the value picked from every project (paused projects included) when they all agree, `MIXED` when
 * at least one project differs, and `NONE` when `projects` is empty.
 */
export function commonValue<P, T>(
  projects: readonly P[],
  pick: (project: P) => T,
  equals: (a: T, b: T) => boolean = sameValue,
): CommonValue<T> {
  if (projects.length === 0) return NONE;
  const first = pick(projects[0]);
  for (let i = 1; i < projects.length; i++) {
    if (!equals(first, pick(projects[i]))) return MIXED;
  }
  return first;
}

/** Independent common state of `agent`, `model` and `effort`: one field can be shared even when the others diverge. */
export interface CommonLlm {
  agent: CommonValue<Agent>;
  model: CommonValue<string | null>;
  effort: CommonValue<Effort | null>;
}

/** [SPEC-UI-9] Computes `agent`, `model` and `effort` independently across all projects (paused included). */
export function commonLlm<P>(projects: readonly P[], pick: (project: P) => LlmSelection): CommonLlm {
  return {
    agent: commonValue(projects, (project) => pick(project).agent),
    model: commonValue(projects, (project) => pick(project).model),
    effort: commonValue(projects, (project) => pick(project).effort),
  };
}

/** [SPEC-UI-9] Shared session or conflict-resolution mode after normalizing legacy `default` to `auto`. */
export function commonMode<P>(projects: readonly P[], pick: (project: P) => Mode): CommonValue<ModeChoice> {
  return commonValue(projects, (project) => normalizeMode(pick(project)));
}

/** State of a boolean switch across all projects: `true`, `false`, `MIXED`, or `NONE` when there are no projects. */
export type ToggleState = CommonValue<boolean>;

/** [SPEC-UI-9] Returns `true` when on everywhere, `false` when off everywhere, `MIXED` on disagreement, `NONE` if empty. */
export function commonToggle<P>(projects: readonly P[], pick: (project: P) => boolean): ToggleState {
  return commonValue(projects, pick);
}

/**
 * [SPEC-UI-9] State of one extension across all projects: `true` when enabled in every project, `false` when enabled in
 * none, `MIXED` when enabled in only part of the projects, and `NONE` when `projects` is empty.
 */
export function commonExtension(projects: readonly Pick<Project, 'extensionIds'>[], extId: string): ToggleState {
  return commonToggle(projects, (project) => project.extensionIds.includes(extId));
}

/**
 * [SPEC-UI-9] Returns the `extensionIds` list to send to `project` when `extId` is set to `checked` globally, keeping
 * the project's other extensions in their order without duplicates or mutation.
 */
export function extensionIdsFor(project: Pick<Project, 'extensionIds'>, extId: string, checked: boolean): string[] {
  const unique = [...new Set(project.extensionIds)];
  if (!checked) return unique.filter((id) => id !== extId);
  return unique.includes(extId) ? unique : [...unique, extId];
}
