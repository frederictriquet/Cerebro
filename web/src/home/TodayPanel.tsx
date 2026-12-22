import type { AgendaView } from '../../../shared/agenda.ts';
import type { TodayAgenda } from '../agenda/useTodayAgenda.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { HomePanel } from './HomePanel.tsx';
import { todayPlan, type TodayEntry } from './today-model.ts';

function EntryRow({ entry }: { entry: TodayEntry }) {
  const { phase } = entry;
  return (
    <li className={`home-event${entry.kind === 'run' ? ' run' : ''}${phase === null ? '' : ` ${phase.tone}`}`}>
      <time className="home-event-hours" dateTime={new Date(entry.start).toISOString()}>
        {entry.hours}
      </time>
      <span
        className="home-event-title"
        title={entry.project === null ? entry.title : `${entry.title} · ${entry.project}`}
      >
        {entry.kind === 'run' ? (
          <>
            <span className="home-event-kind">Exécution</span>{' '}
          </>
        ) : null}
        {entry.title}
        {entry.project === null ? null : (
          <>
            {' '}
            <span className="home-event-project">{entry.project}</span>
          </>
        )}
      </span>
      {phase === null ? null : (
        <span className={`pill status ${phase.tone === 'current' ? 'running' : 'waiting'}`}>{phase.label}</span>
      )}
    </li>
  );
}

/**
 * [SPEC-UI-4] [SPEC-AG-6] « Aujourd'hui » panel: the meetings and the runs of the day, then those of tomorrow, from the
 * reading of the agenda that the home makes once (`useTodayAgenda`, also the source of the number « exécutions
 * restantes »). On the home of a project only the runs of its items are listed; the meetings belong to no project.
 */
export function TodayPanel({
  projectId,
  reading,
}: {
  projectId: string | null;
  reading: Pick<TodayAgenda, 'view' | 'failure' | 'planningUnavailable'>;
}) {
  const now = useNow();
  const { projects } = useStore();
  const nameOf = (id: string | null): string | null => projects.find((project) => project.id === id)?.name ?? null;
  return (
    <TodayView
      view={reading.view}
      failure={reading.failure}
      planningUnavailable={reading.planningUnavailable}
      now={now}
      projectId={projectId}
      nameOf={nameOf}
    />
  );
}

/**
 * What the panel shows for the last reading: `view` is the last one that succeeded (null before the first), `failure` the
 * error of the reading that followed it, if any. `planningUnavailable`: the machine has no agenda route, `view` holds its
 * meetings alone.
 */
export function TodayView({
  view,
  failure,
  planningUnavailable = false,
  now,
  projectId,
  nameOf,
}: {
  view: AgendaView | null;
  failure: string | null;
  planningUnavailable?: boolean;
  now: number;
  projectId: string | null;
  nameOf: (projectId: string | null) => string | null;
}) {
  const plan = view === null ? null : todayPlan(view, now, projectId, nameOf);
  const entries = plan === null ? [] : [...plan.today, ...plan.tomorrow];
  const readError = failure ?? view?.calendar.error ?? null;
  // A reading that failed leaves the last good one on show; the machine's own failure to read the feed leaves its meetings.
  const note =
    failure !== null
      ? entries.length > 0
        ? 'Ce qui est affiché est la dernière lecture réussie.'
        : null
      : entries.some((entry) => entry.kind === 'meeting')
        ? 'Les rendez-vous affichés sont ceux de la dernière lecture réussie.'
        : null;

  return (
    <HomePanel title="Aujourd’hui" className="home-today">
      {readError !== null ? (
        <p className="form-error" role="alert">
          Lecture de l’agenda impossible : {readError}
          {note === null ? null : <span className="home-error-note">{note}</span>}
        </p>
      ) : null}
      {view === null && failure === null ? (
        <p className="empty-hint" role="status">
          Chargement…
        </p>
      ) : plan === null ? null : (
        <>
          {plan.today.length === 0 ? (
            <p className="empty-hint">
              {view !== null && !view.calendar.enabled && entries.length === 0
                ? `Aucun agenda n’est configuré sur cette machine (CEREBRO_CALENDAR_ICS_URL)${planningUnavailable ? '.' : ' et aucune exécution n’est planifiée aujourd’hui ni demain.'}`
                : 'Rien de prévu aujourd’hui.'}
            </p>
          ) : (
            <ul className="home-events">
              {plan.today.map((entry) => (
                <EntryRow key={entry.key} entry={entry} />
              ))}
            </ul>
          )}
          {plan.tomorrow.length === 0 ? null : (
            <section className="home-day" aria-label="Demain">
              <h3>Demain</h3>
              <ul className="home-events">
                {plan.tomorrow.map((entry) => (
                  <EntryRow key={entry.key} entry={entry} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </HomePanel>
  );
}
