import type { SavedReport } from '../../../shared/backlog.ts';
import type { CopyChanges, CopyFileChange } from '../../../shared/worktrees.ts';
import { plural, relativeTime } from '../format.ts';

/** [SPEC-UI-8] Pure parts of what the inspector of a copy shows of its changes: the files, their diff, the review. */

export interface DiffLine {
  kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note';
  /** Line number in the copy for an added or kept line, in the target for a removed one; null on the other kinds. */
  number: number | null;
  text: string;
}

/** A longer diff is cut here, and the viewer says how many lines it leaves out. */
export const DIFF_LINES_SHOWN = 2000;

/** The lines of the hunks of a unified diff, numbered the way the mockups number them (one column). */
export function diffLines(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNumber = 0;
  let newNumber = 0;
  const rows = patch.split('\n');
  if (rows.at(-1) === '') rows.pop();
  for (const row of rows) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      lines.push({ kind: 'hunk', number: null, text: row });
    } else if (row.startsWith('+')) lines.push({ kind: 'add', number: newNumber++, text: row.slice(1) });
    else if (row.startsWith('-')) lines.push({ kind: 'del', number: oldNumber++, text: row.slice(1) });
    else if (row.startsWith('\\')) lines.push({ kind: 'note', number: null, text: 'Pas de retour à la ligne final' });
    else {
      oldNumber += 1;
      lines.push({ kind: 'ctx', number: newNumber++, text: row.slice(1) });
    }
  }
  return lines;
}

/** « +412 » or « −41 »; a dash when the count is not known (a binary file). */
export const signed = (count: number | null, sign: '+' | '−'): string => (count === null ? '—' : `${sign}${count}`);

/** What a read of the server gave, for the path it was asked for. */
export type Loaded<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; value: T };

/** The result kept for `path`: a result kept for another path is not an answer to this one, it still loads. */
export function resultFor<T>(kept: { path: string; result: Loaded<T> } | null, path: string): Loaded<T> {
  return kept !== null && kept.path === path ? kept.result : { status: 'loading' };
}

/** The file whose diff is shown: the one chosen in this copy while it is still listed, the first one otherwise. */
export function selectedFile(
  files: readonly CopyFileChange[],
  chosen: { copy: string; path: string } | null,
  copy: string,
): string | null {
  return chosen !== null && chosen.copy === copy && files.some((file) => file.path === chosen.path)
    ? chosen.path
    : (files[0]?.path ?? null);
}

/** « 7 · +980 −120 », with the number of files not listed when the list is cut. */
export function changesTotal(changes: CopyChanges): string {
  const cut = changes.count > changes.files.length ? ` (${changes.files.length} listés)` : '';
  return `${changes.count}${cut} · ${signed(changes.added, '+')} ${signed(changes.removed, '−')}`;
}

/** What a file stands for in its row: a new, deleted or changed file. */
export const STATUS_WORD: Record<CopyFileChange['status'], string> = {
  added: 'ajouté',
  modified: 'modifié',
  deleted: 'supprimé',
};

/** « 2 findings, 1 à traiter · il y a 25 min » for the latest review of the conversation; null without any. */
export function reviewSummary(reports: readonly SavedReport[], now: number): string | null {
  const latest = reports.reduce<SavedReport | null>(
    (best, report) => (best === null || report.createdAt > best.createdAt ? report : best),
    null,
  );
  if (latest === null) return null;
  const pending = latest.findings.filter((finding) => latest.imported[finding.id] === undefined).length;
  const findings = latest.findings.length === 0 ? 'aucun finding' : plural(latest.findings.length, 'finding');
  const todo = latest.findings.length > 0 && pending > 0 ? `, ${pending} à traiter` : '';
  return `${findings}${todo} · ${relativeTime(latest.createdAt, now)}`;
}
