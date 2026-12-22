import type { RemoteRow } from './pipeline-model.ts';
import { useOtherMachines } from './useOtherMachines.ts';

const COLUMN_WORD: Record<RemoteRow['column'], string> = { running: 'en cours', queue: 'en file' };

/**
 * [SPEC-PL-10] « Sur une autre machine »: what each other machine does for tasks, read from its own Pipeline and never
 * changed from here. It stands in the column En cours. Nothing is drawn while no other machine answers.
 */
export function OtherMachines() {
  const { machines, error } = useOtherMachines();
  if (error === null && (machines === null || machines.length === 0)) return null;
  return (
    <section className="pl-others" aria-label="Sur une autre machine">
      <div className="pl-sec">Sur une autre machine</div>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {(machines ?? []).map((machine) =>
        machine.error !== null ? (
          <p key={machine.id ?? 'local'} className="form-error" role="alert">
            {machine.name} : {machine.error}
          </p>
        ) : machine.rows.length === 0 ? (
          <div key={machine.id ?? 'local'} className="pl-hist">
            <span className="pl-trunc">{machine.name}</span>
            <span className="pl-faint">rien en cours ni en file</span>
          </div>
        ) : (
          machine.rows.map((row) => {
            const detail = [COLUMN_WORD[row.column], row.project, row.wait].filter((part) => part !== '').join(' · ');
            return (
              <div key={`${machine.id ?? 'local'}:${row.key}`} className="pl-hist" title={`${row.title} · ${detail}`}>
                <span className="pl-trunc">{machine.name}</span>
                <span className="pl-trunc">
                  {row.label === '' ? null : <span className="pl-id">{row.label}</span>} {row.title} · {detail}
                </span>
              </div>
            );
          })
        ),
      )}
    </section>
  );
}
