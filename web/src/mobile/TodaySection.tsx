import { useTodayAgenda } from '../agenda/useTodayAgenda.ts';
import type { TodayEntry } from '../home/today-model.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { todayLines, type TodayLines } from './today.ts';

function Row({ entry }: { entry: TodayEntry }) {
  const { phase } = entry;
  return (
    <li className={`m-today-row${entry.kind === 'run' ? ' run' : ''}`}>
      <time className="m-today-hours" dateTime={new Date(entry.start).toISOString()}>
        {entry.hours}
      </time>
      <span className="m-today-title">
        {entry.kind === 'run' ? <span className="m-today-kind">Exécution </span> : null}
        {entry.title}
        {entry.project === null ? null : <span className="m-today-project"> · {entry.project}</span>}
      </span>
      {phase === null ? null : <span className={`m-today-phase ${phase.tone}`}>{phase.label}</span>}
    </li>
  );
}

/** What the section says for `lines`: null before the first reading. Separate from the reading, to be shown as such. */
export function TodayLinesView({ lines }: { lines: TodayLines | null }) {
  return (
    <section className="m-section" aria-labelledby="m-today-title">
      <h3 className="m-section-title" id="m-today-title">
        Aujourd’hui
      </h3>
      {lines === null ? (
        <p className="m-hint" role="status">
          Chargement…
        </p>
      ) : (
        <>
          {lines.error === null ? null : (
            <p className="form-error" role="alert">
              Lecture de l’agenda impossible : {lines.error}
              {lines.note === null ? null : <span className="m-today-note"> {lines.note}</span>}
            </p>
          )}
          {lines.empty === null ? null : <p className="m-hint">{lines.empty}</p>}
          {lines.today.length === 0 ? null : (
            <ul className="m-today-list">
              {lines.today.map((entry) => (
                <Row key={entry.key} entry={entry} />
              ))}
            </ul>
          )}
          {lines.tomorrow.length === 0 ? null : (
            <>
              <h4 className="m-today-day">Demain</h4>
              <ul className="m-today-list">
                {lines.tomorrow.map((entry) => (
                  <Row key={entry.key} entry={entry} />
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * [SPEC-AG-6] [SPEC-UI-13] « Aujourd'hui » on the mobile home: the meetings and the runs of the day and of tomorrow of the
 * machine on show, read like the desktop home does.
 */
export function TodaySection() {
  const now = useNow();
  const { projects } = useStore();
  const reading = useTodayAgenda(null);
  const nameOf = (id: string | null): string | null => projects.find((project) => project.id === id)?.name ?? null;
  return <TodayLinesView lines={todayLines(reading.view, reading.failure, reading.planningUnavailable, now, nameOf)} />;
}
