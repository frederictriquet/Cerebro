import { useEffect, useMemo, useState } from 'react';
import type { CalendarEvent, CalendarStatus } from '../../../shared/machine.ts';
import { alertKey, clock, reminderLeadMs } from '../calendar.ts';
import { consumeFocus, usePendingFocus } from '../focus-request.ts';
import { plural } from '../format.ts';
import { PLAN_AHEAD_MS } from '../home/model.ts';
import { useNow } from '../polling.tsx';
import '../frame/space.css';
import './agenda.css';
import { hasMeeting, meetingDays, meetingFacts, pickMeeting } from './model.ts';
import { useCalendarReading } from './useCalendar.ts';

const WINDOW_HOURS = PLAN_AHEAD_MS / 3_600_000;

function Row({
  event,
  now,
  selected,
  onPick,
}: {
  event: CalendarEvent;
  now: number;
  selected: boolean;
  onPick: () => void;
}) {
  const { phase } = meetingFacts(event, now);
  return (
    <li>
      <button
        type="button"
        className={`agenda-row${phase === null ? '' : ` ${phase.tone}`}${selected ? ' selected' : ''}`}
        aria-current={selected ? 'true' : undefined}
        title={event.title}
        onClick={onPick}
      >
        <time className="agenda-hours" dateTime={new Date(event.start).toISOString()}>
          {clock(event.start)}–{clock(event.end)}
        </time>
        <span className="agenda-title">{event.title}</span>
        {phase === null ? null : (
          <span className={`pill status ${phase.tone === 'current' ? 'running' : 'waiting'}`}>{phase.label}</span>
        )}
      </button>
    </li>
  );
}

function Inspector({ event, now, leadMs }: { event: CalendarEvent; now: number; leadMs: number }) {
  const facts = meetingFacts(event, now, leadMs);
  return (
    <aside className="space-inspector" aria-label="Rendez-vous">
      <div className="space-inspector-head">
        <strong>{facts.title}</strong>
        {facts.phase === null ? null : (
          <span className={`pill status ${facts.phase.tone === 'current' ? 'running' : 'waiting'}`}>
            {facts.phase.label}
          </span>
        )}
      </div>
      <dl className="space-facts">
        <dt>Jour</dt>
        <dd>{facts.day}</dd>
        <dt>Horaire</dt>
        <dd>{facts.hours}</dd>
        <dt>Durée</dt>
        <dd>{facts.duration}</dd>
        {facts.reminder === null ? null : (
          <>
            <dt>Rappel</dt>
            <dd>{facts.reminder}</dd>
          </>
        )}
      </dl>
    </aside>
  );
}

/**
 * [SPEC-UI-7] [SPEC-AG-6] The Agenda space before the planner: the meetings read by `GET /api/calendar`, day by day, with
 * the inspector of the one picked. A meeting has no project: the same list shows in every scope. `status` is the last
 * reading that succeeded (null before the first), `failure` the error of the reading that followed it, if any.
 */
export function AgendaView({
  status,
  failure,
  now,
}: {
  status: CalendarStatus | null;
  failure: string | null;
  now: number;
}) {
  const events = status?.enabled ? status.events : null;
  const days = useMemo(() => meetingDays(events ?? [], now), [events, now]);
  const [picked, setPicked] = useState<string | null>(null);
  const meeting = pickMeeting(days, picked);
  // [SPEC-UI-11] « Open » on a meeting of the palette: picked as soon as the reading of the calendar lists it.
  const focus = usePendingFocus('agenda');
  useEffect(() => {
    if (focus === null || !hasMeeting(days, focus.key)) return;
    consumeFocus(focus.seq);
    setPicked(focus.key);
  }, [focus, days]);
  const total = days.reduce((sum, day) => sum + day.events.length, 0);
  const readError = failure ?? status?.error ?? null;

  return (
    <section className="agenda-space" aria-label="Agenda">
      <header className="space-head">
        <h1>Agenda</h1>
        {events === null ? null : <span className="space-count">{plural(total, 'rendez-vous', 'rendez-vous')}</span>}
        {status?.fetchedAt == null ? null : <span className="space-count">lu à {clock(status.fetchedAt)}</span>}
      </header>
      {readError !== null ? (
        <p className="form-error space-error" role="alert">
          Lecture de l’agenda impossible : {readError}
          {total > 0 ? (
            <span className="space-error-note">Les rendez-vous affichés sont ceux de la dernière lecture réussie.</span>
          ) : null}
        </p>
      ) : null}
      {status === null && failure === null ? (
        <p className="empty-hint" role="status">
          Chargement…
        </p>
      ) : status !== null && !status.enabled ? (
        <p className="empty-hint">Aucun agenda n’est configuré sur cette machine (CEREBRO_CALENDAR_ICS_URL).</p>
      ) : events === null ? null : meeting === null ? (
        <p className="empty-hint">Aucun rendez-vous dans les {WINDOW_HOURS} prochaines heures.</p>
      ) : (
        <div className="space-split">
          <div className="agenda-days">
            {days.map((day) => (
              <section key={day.key} className="agenda-day" aria-label={day.label}>
                <h2>{day.label}</h2>
                {day.events.length === 0 ? (
                  <p className="empty-hint">Aucun rendez-vous aujourd’hui.</p>
                ) : (
                  <ul className="agenda-events">
                    {day.events.map((event) => (
                      <Row
                        key={alertKey(event)}
                        event={event}
                        now={now}
                        selected={alertKey(event) === alertKey(meeting)}
                        onPick={() => setPicked(alertKey(event))}
                      />
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
          <Inspector event={meeting} now={now} leadMs={reminderLeadMs(status)} />
        </div>
      )}
    </section>
  );
}

export function AgendaSpace() {
  const now = useNow();
  const { status, failure } = useCalendarReading();
  return <AgendaView status={status} failure={failure} now={now} />;
}
