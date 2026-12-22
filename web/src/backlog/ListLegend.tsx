import { pluralize } from '../format.ts';
import './backlog.css';

// [SPEC-UI-6] [SPEC-DP-3] The line under the Liste, as the mockup has it: how many tasks and epics the project holds, and
// what the marks of the table mean (the verdicts, the dependency lines of the gutter).
export function ListLegend({ tasks, epics, loose }: { tasks: number; epics: number; loose: number }) {
  return (
    <footer className="list-legend" aria-label="Légende de la liste">
      <span className="list-legend-count">
        {tasks} {pluralize(tasks, 'tâche')} · {epics} {pluralize(epics, 'epic')} · {loose} sans epic
      </span>
      <span className="list-legend-key triage-autonomous">
        <i aria-hidden="true" />
        autonome
      </span>
      <span className="list-legend-key triage-human">
        <i aria-hidden="true" />
        humain
      </span>
      <span className="list-legend-key triage-prerequisite">
        <i aria-hidden="true" />
        prérequis
      </span>
      <span className="list-legend-key triage-started">
        <i aria-hidden="true" />
        en cours
      </span>
      <span className="list-legend-key triage-running">
        <i className="dotted" aria-hidden="true" />
        en analyse
      </span>
      <span className="list-legend-line" title="Une tâche qui en attend une autre : la ligne du Dép. la relie à elle">
        <svg width="22" height="8" viewBox="0 0 22 8" aria-hidden="true">
          <path d="M1 4h20" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        dépendance bloquante
      </span>
      <span className="list-legend-line" title="La tâche attendue est terminée">
        <svg width="22" height="8" viewBox="0 0 22 8" aria-hidden="true">
          <path d="M1 4h20" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" />
        </svg>
        satisfaite
      </span>
      <span className="list-legend-line" title="La tâche attendue est dans un autre projet">
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        autre projet
      </span>
    </footer>
  );
}
