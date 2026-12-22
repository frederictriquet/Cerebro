import { useEffect, useRef, useState, type Ref } from 'react';
import type { AgendaView } from '../../../shared/agenda.ts';
import type { TodayAgenda } from '../agenda/useTodayAgenda.ts';
import { useNow } from '../polling.tsx';
import { href, scopeHash } from '../route.ts';
import { useStore } from '../store.tsx';
import { HomePanel } from './HomePanel.tsx';
import { scrollToRow } from './scroll-to-row.ts';
import { openingEntry, todayPlan, visibleEntries, type TodayEntry, type TodayKinds } from './today-model.ts';

const Icon = ({ kind }: { kind: TodayEntry['kind'] }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {kind === 'meeting' ? (
      <>
        <rect x="5" y="11" width="14" height="9" rx="2" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      </>
    ) : (
      <>
        <path d="M4 12a8 8 0 0 1 14-5.3L20 9" />
        <path d="M20 4v5h-5" />
        <path d="M20 12a8 8 0 0 1-14 5.3L4 15" />
        <path d="M4 20v-5h5" />
      </>
    )}
  </svg>
);

const RESULT_PILL = { ok: 'running', bad: 'failed', muted: 'exited' } as const;

function EntryRow({
  entry,
  showProject,
  marker,
}: {
  entry: TodayEntry;
  showProject: boolean;
  /** Set on the line the panel opens on. */
  marker?: Ref<HTMLLIElement>;
}) {
  const { phase, result } = entry;
  const title = entry.kind === 'meeting' ? `${entry.title} · ${entry.hours}` : entry.title;
  return (
    <li
      ref={marker}
      className={`home-event ${entry.kind}${entry.past ? ' past' : ''}${phase === null ? '' : ` ${phase.tone}`}`}
    >
      <time className="home-event-hours" dateTime={new Date(entry.start).toISOString()}>
        {entry.hours.split('–')[0]}
      </time>
      <span className="home-event-icon" title={entry.kind === 'meeting' ? 'Rendez-vous' : 'Exécution planifiée'}>
        <Icon kind={entry.kind} />
      </span>
      <span className="home-event-title" title={entry.project === null ? title : `${title} · ${entry.project}`}>
        {title}
      </span>
      <span className="home-event-end">
        {phase === null ? null : (
          <span className={`pill status ${phase.tone === 'current' ? 'running' : 'waiting'}`}>{phase.label}</span>
        )}
        {result === null ? null : (
          <span className={`pill status result ${RESULT_PILL[result.tone]}`} title={result.label}>
            {result.label}
          </span>
        )}
        {showProject && entry.project !== null ? <span className="home-pcx">{entry.project}</span> : null}
      </span>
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
  // The two kinds of line, as the mockup's legend: each can be hidden.
  const [shown, setShown] = useState<TodayKinds>({ meeting: true, run: true });
  const full = view === null ? null : todayPlan(view, now, projectId, nameOf, true);
  const plan = full === null ? null : visibleEntries(full, shown);
  // The panel opens on the line of the current hour.
  const mark = plan === null ? undefined : openingEntry(plan.today)?.key;
  const marker = useRef<HTMLLIElement>(null);
  const opened = useRef(false);
  const loaded = view !== null;
  useEffect(() => {
    if (!loaded || opened.current) return;
    opened.current = true;
    const body = marker.current?.closest('.home-panel-body');
    if (marker.current !== null && body instanceof HTMLElement) scrollToRow(marker.current, body);
  }, [loaded]);
  const entries = full === null ? [] : [...full.today, ...full.tomorrow];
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
    <HomePanel
      title="Aujourd’hui"
      className="home-today"
      sub={new Date(now).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}
      tools={
        <>
          {(['meeting', 'run'] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={`home-legend ${kind}`}
              aria-pressed={shown[kind]}
              title={kind === 'meeting' ? 'Rendez-vous de l’agenda' : 'Exécutions planifiées'}
              onClick={() => setShown({ ...shown, [kind]: !shown[kind] })}
            >
              <Icon kind={kind} />
              {kind === 'meeting' ? 'Rendez-vous' : 'Planifiées'}
            </button>
          ))}
          <a className="home-more-link" href={href(scopeHash(projectId, 'agenda'))}>
            Agenda ›
          </a>
        </>
      }
    >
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
                : full !== null && full.today.length > 0
                  ? 'Tout ce qui est prévu aujourd’hui est masqué par la légende.'
                  : 'Rien de prévu aujourd’hui.'}
            </p>
          ) : (
            <ul className="home-events">
              {plan.today.map((entry) => (
                <EntryRow
                  key={entry.key}
                  entry={entry}
                  showProject={projectId === null}
                  marker={entry.key === mark ? marker : undefined}
                />
              ))}
            </ul>
          )}
          {plan.tomorrow.length === 0 ? null : (
            <section className="home-day" aria-label="Demain">
              <h3>Demain</h3>
              <ul className="home-events">
                {plan.tomorrow.map((entry) => (
                  <EntryRow key={entry.key} entry={entry} showProject={projectId === null} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </HomePanel>
  );
}
