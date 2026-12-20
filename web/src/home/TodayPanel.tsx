import { useMemo, useState } from 'react';
import type { CalendarEvent, CalendarStatus } from '../../../shared/machine.ts';
import { getCalendar } from '../api.ts';
import { clock } from '../calendar.ts';
import { errorMessage } from '../format.ts';
import { useNow, usePolling } from '../polling.tsx';
import { HomePanel } from './HomePanel.tsx';
import { agendaPlan, eventPhase } from './model.ts';

const REFRESH_MS = 60_000;

function EventRow({ event, now }: { event: CalendarEvent; now: number }) {
  const phase = eventPhase(event, now);
  return (
    <li className={`home-event${phase === null ? '' : ` ${phase.tone}`}`}>
      <time className="home-event-hours" dateTime={new Date(event.start).toISOString()}>
        {clock(event.start)}–{clock(event.end)}
      </time>
      <span className="home-event-title" title={event.title}>
        {event.title}
      </span>
      {phase === null ? null : (
        <span className={`pill status ${phase.tone === 'current' ? 'running' : 'waiting'}`}>{phase.label}</span>
      )}
    </li>
  );
}

/**
 * [SPEC-UI-4] [SPEC-AG-6] « Aujourd'hui » panel: the meetings of the day read by `GET /api/calendar`, then those of the
 * following days the machine serves, so that the panel is not left with an empty band. The planned runs join them with
 * the lot of the planner.
 */
export function TodayPanel() {
  const now = useNow();
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  usePolling(getCalendar, REFRESH_MS, {
    onData: (value) => {
      setStatus(value);
      setFailure(null);
    },
    onError: (cause) => setFailure(errorMessage(cause, 'erreur inconnue')),
  });
  return <TodayView status={status} failure={failure} now={now} />;
}

/**
 * What the panel shows for the last reading: `status` is the last one that succeeded (null before the first), `failure`
 * the error of the reading that followed it, if any.
 */
export function TodayView({
  status,
  failure,
  now,
}: {
  status: CalendarStatus | null;
  failure: string | null;
  now: number;
}) {
  const events = status?.enabled ? status.events : null;
  const plan = useMemo(() => agendaPlan(events ?? [], now), [events, now]);
  const readError = failure ?? status?.error ?? null;

  return (
    <HomePanel title="Aujourd’hui" className="home-today">
      {readError !== null ? (
        <p className="form-error" role="alert">
          Lecture de l’agenda impossible : {readError}
          {events !== null && events.length > 0 ? (
            <span className="home-error-note">Les rendez-vous affichés sont ceux de la dernière lecture réussie.</span>
          ) : null}
        </p>
      ) : null}
      {status === null && failure === null ? (
        <p className="empty-hint" role="status">
          Chargement…
        </p>
      ) : status !== null && !status.enabled ? (
        <p className="empty-hint">Aucun agenda n’est configuré sur cette machine (CEREBRO_CALENDAR_ICS_URL).</p>
      ) : events === null ? null : (
        <>
          {plan.today.length === 0 ? (
            <p className="empty-hint">Aucun rendez-vous aujourd’hui.</p>
          ) : (
            <ul className="home-events">
              {plan.today.map((event) => (
                <EventRow key={`${event.start}|${event.title}`} event={event} now={now} />
              ))}
            </ul>
          )}
          {plan.following.map((day) => (
            <section key={day.label} className="home-day" aria-label={day.label}>
              <h3>{day.label}</h3>
              <ul className="home-events">
                {day.events.map((event) => (
                  <EventRow key={`${event.start}|${event.title}`} event={event} now={now} />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </HomePanel>
  );
}
