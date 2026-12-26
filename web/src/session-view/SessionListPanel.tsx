import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { EpicRun } from '../../../shared/backlog.ts';
import type { AgentInfo, Epic, Session } from '../../../shared/types.ts';
import { ATTENTION_KIND_LABEL, attentionHeadline, attentionKind } from '../attention-items.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useEpicRuns } from '../epic-runs.ts';
import { displayStatus, needsAttention, plural, sessionTitle, STATUS_LABEL } from '../format.ts';
import { href, parseMachine } from '../route.ts';
import { groupedSessionTitle } from '../session-groups.ts';
import { StatusDot } from '../StatusDot.tsx';
import { useStore } from '../store.tsx';
import { readStored, useStoredFlag, writeStored } from '../storage.ts';
import {
  epicGroupOpenByDefault,
  filterSessionList,
  listedSessions,
  parseSessionListFilter,
  sessionSections,
  sessionSuivi,
  shortRelativeTime,
  type EpicGroupModel,
  type SessionListFilter,
  type Suivi,
} from '../sessions/model.ts';
import '../sessions/sessions.css';
import { sessionModelLabel } from './model-label.ts';
import './session-view.css';

const FILTER_KEY = 'cerebro.sessionListFilter';

/** « 4/7 sous-tâches » (« 1/1 sous-tâche »), or « 2 ouvertes » when the machine only tells how many are open. */
function suiviText(suivi: Suivi): string {
  if (suivi.kind === 'ratio') return `${suivi.done}/${suivi.total} ${suivi.total > 1 ? 'sous-tâches' : 'sous-tâche'}`;
  if (suivi.kind === 'open') return suivi.open > 1 ? `${suivi.open} ouvertes` : '1 ouverte';
  return '';
}

/**
 * [SPEC-UI-5] The list of the session view, kept at the left of the terminal and reduced to the scope: À traiter,
 * Actives or Toutes, in the parts of the Sessions space. It replaces the row of session tabs.
 */
export function SessionListPanel({
  sessions,
  epics,
  currentId,
  scopeName,
  now,
}: {
  sessions: readonly Session[];
  epics: readonly Epic[];
  currentId: string;
  scopeName: string;
  now: number;
}) {
  const [filter, setFilterState] = useState<SessionListFilter>(() => parseSessionListFilter(readStored(FILTER_KEY)));
  const setFilter = (next: SessionListFilter): void => {
    setFilterState(next);
    writeStored(FILTER_KEY, next);
  };
  const { agents } = useStore();
  // An epic step that waits for its validation says so on its line: that is read from the last run of its epic.
  const epicIds = useMemo(
    () => sessions.filter(needsAttention).flatMap((session) => (session.epic === null ? [] : [session.epic.id])),
    [sessions],
  );
  const { runs, error: runsError } = useEpicRuns(epicIds);
  const listed = useMemo(() => listedSessions(sessions), [sessions]);
  const attention = listed.filter(needsAttention).length;
  const active = filterSessionList(listed, 'active', now).length;
  const shown = useMemo(
    () => sessionSections(filterSessionList(listed, filter, now), epics, now),
    [listed, epics, filter, now],
  );
  const activeItem = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    activeItem.current?.scrollIntoView({ block: 'nearest' });
  }, [currentId]);

  const item = (session: Session, grouped = false) => (
    <SessionListItem
      key={session.id}
      session={session}
      grouped={grouped}
      active={session.id === currentId}
      now={now}
      agents={agents}
      run={session.epic === null ? null : (runs.get(session.epic.id) ?? null)}
      itemRef={session.id === currentId ? activeItem : undefined}
    />
  );
  const parts: { key: string; title: string; sessions: Session[] }[] = [
    { key: 'attention', title: 'À traiter', sessions: shown.attention },
    { key: 'running', title: 'En cours', sessions: shown.running },
  ];
  const after: { key: string; title: string; sessions: Session[] }[] = [
    { key: 'inactive', title: 'Inactives', sessions: shown.inactive },
    { key: 'dormant', title: 'En sommeil', sessions: shown.dormant },
  ];
  const section = (part: { key: string; title: string; sessions: Session[] }) =>
    part.sessions.length === 0 ? null : (
      <div key={part.key} className="sl-section">
        <h3 className="sl-section-head">
          {part.title} <span className="st-count">{part.sessions.length}</span>
        </h3>
        {part.sessions.map((session) => item(session))}
      </div>
    );
  const empty =
    shown.attention.length +
      shown.running.length +
      shown.epics.length +
      shown.inactive.length +
      shown.dormant.length ===
    0;

  return (
    <aside className="session-list" aria-label="Sessions">
      <div className="sl-head">
        <h2>Sessions</h2>
        <span className="st-count">{listed.length}</span>
        <span className="sl-scope" title={scopeName}>
          {scopeName}
        </span>
      </div>
      <ChoiceGroup<SessionListFilter>
        label="Sessions à afficher"
        compact
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'attention', label: `À traiter ${attention}` },
          { value: 'active', label: `Actives ${active}` },
          { value: 'all', label: 'Toutes' },
        ]}
      />
      <nav className="sl-body" aria-label="Sessions du projet">
        {parts.map(section)}
        {shown.epics.map((group) => (
          <SessionListGroup key={JSON.stringify([group.projectId, group.epic.id])} group={group} currentId={currentId}>
            {group.sessions.map((session) => item(session, true))}
          </SessionListGroup>
        ))}
        {after.map(section)}
        {empty ? (
          <p className="empty-hint sl-empty">
            {filter === 'attention'
              ? 'Rien à traiter.'
              : filter === 'active'
                ? 'Aucune session active.'
                : 'Aucune session.'}
          </p>
        ) : null}
        {runsError !== null ? (
          <p className="form-error sl-error" role="alert">
            {runsError}
          </p>
        ) : null}
      </nav>
    </aside>
  );
}

function SessionListGroup({
  group,
  currentId,
  children,
}: {
  group: EpicGroupModel;
  currentId: string;
  children: ReactNode;
}) {
  const storageKey = `cerebro.sessionEpic.${JSON.stringify([parseMachine(window.location.hash), group.projectId, group.epic.id])}`;
  const [open, setOpen] = useStoredFlag(storageKey, () => epicGroupOpenByDefault(group.sessions), ['open', 'closed']);
  // The group of the open session stays open: the list always shows where it is.
  const holdsCurrent = group.sessions.some((session) => session.id === currentId);
  const visible = open || holdsCurrent;
  const { running, attention } = group.counters;
  return (
    <div className="sl-section sl-group">
      <button
        type="button"
        className="sl-group-head"
        aria-expanded={visible}
        aria-label={`${visible ? 'Replier' : 'Déplier'} les sessions de l’epic ${group.epic.title}`}
        disabled={holdsCurrent}
        onClick={() => setOpen(!open)}
      >
        <span className="st-chevron" aria-hidden="true">
          {visible ? '▾' : '▸'}
        </span>
        <span className="epic-badge">Epic</span>
        <span className="sl-group-title">{group.epic.title}</span>
        <span className="sl-group-counters">
          {running > 0 ? <span className="pill status running">{running}</span> : null}
          {attention > 0 ? <span className="pill status waiting">{attention}</span> : null}
        </span>
      </button>
      {visible ? children : null}
    </div>
  );
}

function SessionListItem({
  session,
  grouped,
  active,
  now,
  agents,
  run,
  itemRef,
}: {
  session: Session;
  grouped: boolean;
  active: boolean;
  now: number;
  agents: readonly AgentInfo[];
  run: EpicRun | null;
  itemRef?: RefObject<HTMLAnchorElement | null>;
}) {
  const shown = displayStatus(session, now);
  const kind = attentionKind(session, run);
  const model = sessionModelLabel(session, agents);
  const headline = attentionHeadline(session);
  const suivi = sessionSuivi(session);
  const title = grouped ? groupedSessionTitle(session) : sessionTitle(session.title);
  const className = [
    'sl-item',
    active ? 'active' : '',
    kind !== null ? `attention ${session.status === 'waiting' ? 'waiting' : kind}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <a
      ref={itemRef}
      className={className}
      href={href(`#/s/${session.id}`)}
      aria-current={active ? 'page' : undefined}
      title={headline !== null ? `${sessionTitle(session.title)}\n${headline}` : sessionTitle(session.title)}
    >
      <span className="sl-line">
        <StatusDot status={shown} title={STATUS_LABEL[shown]} />
        <span className="sl-title">{title}</span>
        <time className="sl-time" dateTime={new Date(session.updatedAt).toISOString()}>
          {shortRelativeTime(session.updatedAt, now)}
        </time>
      </span>
      <span className="sl-meta">
        <span className={`sl-agent ${session.agent}`}>{session.agent}</span>
        {model !== null ? <span className="sl-model">{model}</span> : null}
        {kind === 'permission' || kind === 'question' ? (
          <span className="sl-chip warn">{ATTENTION_KIND_LABEL[kind]}</span>
        ) : null}
        {kind === 'epic-step' ? <span className="sl-chip accent">étape à valider</span> : null}
        {kind === 'turn' && headline !== null ? <span className="sl-reason">{headline}</span> : null}
        {session.pendingFindings > 0 ? (
          <span className="sl-chip review" title="Findings de review à importer">
            {plural(session.pendingFindings, 'finding')}
          </span>
        ) : null}
        {suivi.kind !== 'none' ? (
          <span className="sl-suivi" title="Sous-tâches terminées sur le total">
            {suiviText(suivi)}
          </span>
        ) : null}
      </span>
    </a>
  );
}
