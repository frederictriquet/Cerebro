import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Epic, Session } from '../../../shared/types.ts';
import { AgentLogo } from '../AgentLabel.tsx';
import { attentionHeadline, attentionKind } from '../attention-items.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { displayStatus, needsAttention, plural, sessionTitle, STATUS_LABEL } from '../format.ts';
import { href, parseMachine } from '../route.ts';
import { groupedSessionTitle } from '../session-groups.ts';
import { StatusDot } from '../StatusDot.tsx';
import { readStored, useStoredFlag, writeStored } from '../storage.ts';
import {
  epicGroupOpenByDefault,
  filterSessionList,
  parseSessionListFilter,
  sessionSections,
  sessionSuivi,
  shortRelativeTime,
  suiviLabel,
  type EpicGroupModel,
  type SessionListFilter,
} from '../sessions/model.ts';
import '../sessions/sessions.css';
import './session-view.css';

const FILTER_KEY = 'cerebro.sessionListFilter';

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
  const attention = sessions.filter(needsAttention).length;
  const active = filterSessionList(sessions, 'active', now).length;
  const shown = useMemo(
    () => sessionSections(filterSessionList(sessions, filter, now), epics, now),
    [sessions, epics, filter, now],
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
        <span className="st-count">{sessions.length}</span>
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
  itemRef,
}: {
  session: Session;
  grouped: boolean;
  active: boolean;
  now: number;
  itemRef?: RefObject<HTMLAnchorElement | null>;
}) {
  const shown = displayStatus(session, now);
  const kind = attentionKind(session);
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
        <span className="st-agent">
          <AgentLogo agent={session.agent} />
        </span>
        {headline !== null ? <span className="sl-reason">{headline}</span> : <span className="sl-reason" />}
        {session.pendingFindings > 0 ? (
          <span className="sl-chip review" title="Findings de review à importer">
            {plural(session.pendingFindings, 'finding')}
          </span>
        ) : null}
        {suivi.kind !== 'none' ? (
          <span className="sl-chip" title="Sous-tâches terminées sur le total">
            {suiviLabel(suivi)}
          </span>
        ) : null}
      </span>
    </a>
  );
}
