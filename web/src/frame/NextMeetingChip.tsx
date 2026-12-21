import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useReminderChannels } from '../agenda/reminder-channels.ts';
import { getCalendar } from '../api.ts';
import {
  acknowledgeEvent,
  agendaView,
  alertKey,
  chipSummary,
  clock,
  countdown,
  dueAlerts,
  eventHours,
  parseAgendaSeen,
  reminderLeadMs,
  trackNewEvents,
  type AgendaSeen,
  type AgendaView,
} from '../calendar.ts';
import { errorMessage } from '../format.ts';
import { rememberMeetings } from '../meeting-state.ts';
import { beepAgenda, showAgendaNotification } from '../notify.ts';
import { usePolling } from '../polling.tsx';
import { readJson, writeJson } from '../storage.ts';
import type { CalendarEvent, CalendarStatus } from '../../../shared/machine.ts';
import { Popover } from './Popover.tsx';

// [SPEC-UI-1] [SPEC-AG-4] Chip « next meeting » of the top bar: the reminder before a meeting, at the lead of the machine
// (beep and system notification), the new events to acknowledge, the two switches. The channels are those of the
// Settings card « Agenda Outlook » (`useReminderChannels`). [SPEC: Calendrier Outlook > Widget]
const REFRESH_MS = 60_000;
const CLOCK_MS = 10_000;

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function useAgenda(machine: string | null) {
  const seenKey = `cerebro.agendaSeen.${machine ?? 'local'}`;
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [storeError, setStoreError] = useState<string | null>(null);
  const lastSeen = useRef<AgendaSeen | null>(null);
  // [SPEC: Calendrier Outlook > Widget] Re-read before each update: other tabs share this state.
  const storedSeen = (): AgendaSeen | null => parseAgendaSeen(readJson(seenKey)) ?? lastSeen.current;
  const saveSeen = (next: AgendaSeen): void => {
    lastSeen.current = next;
    setFresh(new Set(next.fresh));
    setStoreError(writeJson(seenKey, next));
  };
  const acknowledge = (key: string): void => {
    const state = storedSeen();
    if (state !== null) saveSeen(acknowledgeEvent(state, key));
  };
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const channels = useReminderChannels();
  const { beep, notification: notify } = channels;
  const lead = reminderLeadMs(status);
  const signalled = useRef(new Set<string>());
  const now = useClock();
  usePolling(getCalendar, REFRESH_MS, {
    pauseHidden: false,
    onData: (value) => {
      setStatus(value);
      setFailure(null);
      // [SPEC-AG-4] « Silence pendant les réunions Outlook » reads the meetings of the last reading.
      rememberMeetings(value.enabled ? value.events : []);
      if (value.enabled && value.fetchedAt !== null) {
        saveSeen(trackNewEvents(storedSeen(), value.events, value.fetchedAt, value.windowEnd));
      }
    },
    onError: (cause) => setFailure(errorMessage(cause, 'erreur inconnue')),
  });

  const events = status?.enabled ? status.events : null;
  useEffect(() => {
    if (events === null) return;
    const due = dueAlerts(events, now, signalled.current, lead);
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
  }, [events, now, beep, notify, lead]);

  return {
    status,
    failure,
    storeError,
    fresh,
    acknowledge,
    now,
    lead,
    notify,
    toggleNotify: (): void => channels.setNotification(!notify),
    beep,
    setBeep: channels.setBeep,
    permission: channels.permission,
    channelError: channels.storeError,
  };
}

type Agenda = ReturnType<typeof useAgenda>;

export function NextMeetingChip({ machine }: { machine: string | null }) {
  const agenda = useAgenda(machine);
  const { status, failure, fresh, now, lead } = agenda;
  if (status === null && failure === null) return null;
  if (status !== null && !status.enabled) return null;
  const view = agendaView(status?.events ?? [], now, fresh, lead);
  const summary = chipSummary(view, now);
  const failed = failure !== null || Boolean(status?.error);
  const label =
    summary === null
      ? 'Agenda : aucun rendez-vous à venir'
      : `Prochain rendez-vous : ${summary.title}, ${summary.when}`;

  return (
    <Popover
      label="Agenda"
      className="meeting"
      trigger={({ open, toggle, panelId }) => (
        <button
          type="button"
          className={`meeting-chip${view.alert ? ' alert' : ''}${failed ? ' failed' : ''}${summary === null ? ' empty' : ''}`}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={failed ? 'Agenda indisponible' : label}
          title={failure ?? status?.error ?? label}
          onClick={toggle}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3.5" y="5" width="17" height="15" rx="2" />
            <path d="M3.5 10h17M8 3v4M16 3v4" />
          </svg>
          {failed ? (
            <span className="meeting-title">Agenda indisponible</span>
          ) : summary === null ? (
            <span className="meeting-title">Aucun rendez-vous</span>
          ) : (
            <>
              <span className="meeting-title">{summary.title}</span>
              <span className="meeting-when">{summary.when}</span>
            </>
          )}
          {fresh.size > 0 ? <span className="meeting-new" role="status" aria-label="Nouveau rendez-vous" /> : null}
        </button>
      )}
    >
      {() => <AgendaPanel agenda={agenda} view={view} />}
    </Popover>
  );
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
  fresh,
  onAcknowledge,
}: {
  event: CalendarEvent;
  now: number;
  note: string;
  alert?: boolean;
  fresh: ReadonlySet<string>;
  onAcknowledge: (key: string) => void;
}) {
  const label = `${eventHours(event, now)} ${event.title}`;
  const key = alertKey(event);
  if (!fresh.has(key)) {
    return (
      <li className={`agenda-event${alert ? ' alert' : ''}`} title={label}>
        <span className="agenda-hours">{eventHours(event, now)}</span>
        <span className="agenda-title">{event.title}</span>
        <span className="agenda-note">{note}</span>
      </li>
    );
  }
  // [SPEC: Calendrier Outlook > Widget] New event: blinks until clicked.
  const onKeyDown = (keyEvent: KeyboardEvent<HTMLLIElement>): void => {
    if (keyEvent.key !== 'Enter' && keyEvent.key !== ' ') return;
    keyEvent.preventDefault();
    onAcknowledge(key);
  };
  return (
    <li
      className={`agenda-event fresh${alert ? ' alert' : ''}`}
      role="button"
      tabIndex={0}
      title={`Nouveau rendez-vous, cliquer pour le marquer comme vu : ${label}`}
      onClick={() => onAcknowledge(key)}
      onKeyDown={onKeyDown}
    >
      <span className="agenda-hours">{eventHours(event, now)}</span>
      <span className="agenda-title">{event.title}</span>
      <span className="agenda-note">{note === '' ? 'nouveau' : `nouveau · ${note}`}</span>
    </li>
  );
}

function AgendaPanel({ agenda, view }: { agenda: Agenda; view: AgendaView }) {
  const {
    status,
    failure,
    storeError,
    channelError,
    fresh,
    acknowledge,
    now,
    notify,
    toggleNotify,
    beep,
    setBeep,
    permission,
  } = agenda;
  return (
    <section className="popover-section agenda-panel" aria-live="polite">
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
      {channelError !== null ? (
        <p className="form-error">Réglage des rappels non gardé par ce navigateur : {channelError}</p>
      ) : null}
      {failure !== null ? <p className="form-error">Agenda indisponible : {failure}</p> : null}
      {storeError !== null ? (
        <p className="form-error">Rendez-vous vus non enregistrés dans ce navigateur : {storeError}</p>
      ) : null}
      {status?.error ? (
        <p className="form-error">
          {status.error}
          {status.fetchedAt === null ? '' : ` · dernière lecture réussie à ${clock(status.fetchedAt)}`}
        </p>
      ) : null}
      {status === null ? null : view.current.length === 0 && view.next.length === 0 && view.later.length === 0 ? (
        <p className="empty-hint">Aucun rendez-vous à venir</p>
      ) : (
        <ul className="agenda-list">
          {view.current.map((event) => (
            <EventLine
              key={`c-${event.start}-${event.title}`}
              event={event}
              now={now}
              note={`en cours, jusqu'à ${clock(event.end)}`}
              fresh={fresh}
              onAcknowledge={acknowledge}
            />
          ))}
          {view.next.map((event) => (
            <EventLine
              key={`n-${event.start}-${event.title}`}
              event={event}
              now={now}
              alert={view.alert}
              note={view.alert ? countdown(event.start, now) : 'à venir'}
              fresh={fresh}
              onAcknowledge={acknowledge}
            />
          ))}
          {view.later.map((event) => (
            <EventLine
              key={`l-${event.start}-${event.title}`}
              event={event}
              now={now}
              note=""
              fresh={fresh}
              onAcknowledge={acknowledge}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
