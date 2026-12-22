import type { ReactNode } from 'react';
import './backlog.css';

/** Columns of the table, the gutter included. */
export const TASK_TABLE_COLUMNS = 7;
/** What a row that is no task spans next to its gutter cell: the header of an epic, of a group, the note under an epic. */
export const TASK_TABLE_BODY_SPAN = TASK_TABLE_COLUMNS - 1;

// [SPEC-DP-3] The table of the Liste: the code of a task, its title, its status, its due date, how it runs and the
// button that starts it. « Triage » is the verdict of the analysis ([SPEC-PL-1]) or, once the task is under way or
// finished, where it stands: one column, as in the mockup. « Dép. » is the
// gutter of the dependencies, drawn by the cells of the rows ([SPEC-DP-3]). `children`: one `tbody` per group.
export function TaskTable({ children }: { children: ReactNode }) {
  return (
    <table className="task-table">
      <colgroup>
        <col className="col-gutter" />
        <col className="col-code" />
        <col className="col-task" />
        <col className="col-triage" />
        <col className="col-due" />
        <col className="col-execution" />
        <col className="col-actions" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col" title="Dépendances">
            Dép.
          </th>
          <th scope="col">#</th>
          <th scope="col">Tâche</th>
          <th scope="col">Triage</th>
          <th scope="col">Échéance</th>
          <th scope="col" className="col-head-execution">
            Exécution
          </th>
          <th scope="col" className="col-head-actions">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      {children}
    </table>
  );
}
