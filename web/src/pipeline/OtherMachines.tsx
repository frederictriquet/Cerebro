import type { RemoteRow } from './pipeline-model.ts';
import { useOtherMachines } from './useOtherMachines.ts';

const COLUMN_WORD: Record<RemoteRow['column'], string> = { running: 'en cours', queue: 'en file' };

/**
 * [SPEC-PL-10] « Sur une autre machine »: what each other machine does for tasks, read from its own Pipeline and never
 * changed from here. Nothing is drawn while no other machine answers.
 */
export function OtherMachines() {
  const { machines, error } = useOtherMachines();
  if (error === null && (machines === null || machines.length === 0)) return null;
  return (
    <section className="pipeline-others" aria-label="Sur une autre machine">
      <h3>Sur une autre machine</h3>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {(machines ?? []).map((machine) => (
        <div key={machine.id ?? 'local'} className="pipeline-other">
          <h4>{machine.name}</h4>
          {machine.error !== null ? (
            <p className="form-error" role="alert">
              {machine.error}
            </p>
          ) : machine.rows.length === 0 ? (
            <p className="meta">Rien en cours ni en file.</p>
          ) : (
            <ul className="pipeline-other-rows">
              {machine.rows.map((row) => (
                <li key={row.key} className={`pipeline-other-row ${row.column}`}>
                  <span className="pill status idle">{COLUMN_WORD[row.column]}</span>
                  {row.label === '' ? null : <span className="pipeline-label">{row.label}</span>}
                  <span className="pipeline-other-title">{row.title}</span>
                  <span className="meta">{[row.project, row.wait].filter((part) => part !== '').join(' · ')}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}
