import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getCalendar } from './api.ts';
import { agendaView, alertKey, clock, countdown, dueAlerts, eventHours } from './calendar.ts';
import { errorMessage } from './format.ts';
import { beepAgenda, showAgendaNotification } from './notify.ts';
import { usePolling } from './polling.tsx';
import { useStoredFlag } from './storage.ts';
import type { CalendarEvent, CalendarStatus } from '../../shared/machine.ts';

// [SPEC: Calendrier Outlook > Widget]
const REFRESH_MS = 60_000;
const CLOCK_MS = 10_000;
const NOTIF_KEY = 'cerebro.agendaNotif';
const BEEP_KEY = 'cerebro.agendaBeep';

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function notificationPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

function SignalIcon({ off, children }: { off: boolean; children: ReactNode }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
      {off ? <path d="M3 3l18 18" /> : null}
    </svg>
  );
}

function SignalToggle({
  on,
  label,
  onToggle,
  children,
}: {
  on: boolean;
  label: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  const title = `${label} : ${on ? 'activé' : 'désactivé'}`;
  return (
    <button
      type="button"
      className={`agenda-toggle${on ? '' : ' off'}`}
      aria-pressed={on}
      aria-label={label}
      title={title}
      onClick={onToggle}
    >
      <SignalIcon off={!on}>{children}</SignalIcon>
    </button>
  );
}

function EventLine({
  event,
  now,
  note,
  alert = false,
}: {
  event: CalendarEvent;
  now: number;
  note: string;
  alert?: boolean;
}) {
  return (
    <li className={`agenda-event${alert ? ' alert' : ''}`} title={`${eventHours(event, now)} ${event.title}`}>
      <span className="agenda-hours">{eventHours(event, now)}</span>
      <span className="agenda-title">{event.title}</span>
      <span className="agenda-note">{note}</span>
    </li>
  );
}

export function CalendarWidget() {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notify, setNotify] = useStoredFlag(NOTIF_KEY, true);
  const [beep, setBeep] = useStoredFlag(BEEP_KEY, true);
  const [permission, setPermission] = useState(notificationPermission);
  const signalled = useRef(new Set<string>());
  const now = useClock();
  usePolling(getCalendar, REFRESH_MS, {
    pauseHidden: false,
    onData: (value) => {
      setStatus(value);
      setFailure(null);
    },
    onError: (cause) => setFailure(errorMessage(cause, 'erreur inconnue')),
  });

  const events = status?.enabled ? status.events : null;
  useEffect(() => {
    if (events === null) return;
    const due = dueAlerts(events, now, signalled.current);
    if (due.length === 0) return;
    for (const event of due) signalled.current.add(alertKey(event));
    if (beep) beepAgenda();
    if (notify) {
      for (const event of due) {
        showAgendaNotification(
          alertKey(event),
          `Rendez-vous ${countdown(event.start, now)}`,
          `${eventHours(event, now)} ${event.title}`,
        );
      }
    }
  }, [events, now, beep, notify]);

  const toggleNotify = (): void => {
    const next = !notify;
    setNotify(next);
    if (next && notificationPermission() === 'default') {
      void Notification.requestPermission().then(setPermission);
    }
  };

  if (status === null && failure === null) return null;
  if (status !== null && !status.enabled) return null;
  const view = agendaView(status?.events ?? [], now);
  return (
    <section className={`side-section side-agenda${view.alert ? ' alert' : ''}`} aria-live="polite">
      <h2>
        Agenda
        <span className="agenda-toggles">
          <SignalToggle on={notify} label="Notification système à l'approche d'un rendez-vous" onToggle={toggleNotify}>
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </SignalToggle>
          <SignalToggle on={beep} label="Bip à l'approche d'un rendez-vous" onToggle={() => setBeep(!beep)}>
            <path d="M11 5 6 9H2v6h4l5 4V5z" />
            <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
          </SignalToggle>
        </span>
      </h2>
      {notify && (permission === 'denied' || permission === 'unsupported') ? (
        <p className="form-error">
          {permission === 'denied'
            ? 'Notifications bloquées par le navigateur'
            : 'Notifications système non prises en charge par ce navigateur'}
        </p>
      ) : null}
      {failure !== null ? <p className="form-error">Agenda indisponible : {failure}</p> : null}
      {status?.error ? (
        <p className="form-error">
          {status.error}
          {status.fetchedAt === null ? '' : ` · dernière lecture réussie à ${clock(status.fetchedAt)}`}
        </p>
      ) : null}
      {status === null ? null : view.current.length === 0 && view.next.length === 0 ? (
        <p className="empty-hint">Aucun rendez-vous d'ici 48 h</p>
      ) : (
        <ul className="agenda-list">
          {view.current.map((event) => (
            <EventLine
              key={`c-${event.start}-${event.title}`}
              event={event}
              now={now}
              note={`en cours, jusqu'à ${clock(event.end)}`}
            />
          ))}
          {view.next.map((event) => (
            <EventLine
              key={`n-${event.start}-${event.title}`}
              event={event}
              now={now}
              alert={view.alert}
              note={view.alert ? countdown(event.start, now) : 'à venir'}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
