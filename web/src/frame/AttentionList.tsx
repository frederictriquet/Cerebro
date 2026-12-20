import type { CSSProperties } from 'react';
import { AgentLabel } from '../AgentLabel.tsx';
import { relativeTime, sessionTitle } from '../format.ts';
import { href } from '../route.ts';
import { SessionEpicBadge } from '../SessionEpicBadge.tsx';
import { attentionTone, SessionAttention } from '../SessionMeta.tsx';
import { StatusDot } from '../StatusDot.tsx';
import { useStore } from '../store.tsx';
import { WorktreeLabel } from '../WorktreeLabel.tsx';
import type { Session } from '../../../shared/types.ts';

/** Sessions waiting for the user, with what they ask and the direct answers (the panel of the bell until [SPEC-UI-3]). */
export function AttentionList({
  sessions,
  activeSessionId,
  now,
  onNavigate,
}: {
  sessions: readonly Session[];
  activeSessionId: string | null;
  now: number;
  onNavigate: () => void;
}) {
  return (
    <ul className="attention-list">
      {sessions.map((session) => (
        <AttentionItem
          key={session.id}
          session={session}
          active={session.id === activeSessionId}
          now={now}
          onNavigate={onNavigate}
        />
      ))}
    </ul>
  );
}

function AttentionItem({
  session,
  active,
  now,
  onNavigate,
}: {
  session: Session;
  active: boolean;
  now: number;
  onNavigate: () => void;
}) {
  const { projects } = useStore();
  const tone = attentionTone(session);
  const project = projects.find((candidate) => candidate.id === session.projectId);
  const color = project?.color ?? null;
  return (
    <li
      className={color ? 'attention-item colored' : 'attention-item'}
      style={color ? ({ '--project-color': color } as CSSProperties) : undefined}
    >
      <a
        href={href(`#/s/${session.id}`)}
        className={`attention-link ${tone} ${active ? 'active' : ''}`}
        onClick={onNavigate}
      >
        <StatusDot status={tone} />
        <span className="session-link-title">{sessionTitle(session.title)}</span>
        <span className="meta">
          {project ? <span className="attention-project">{project.name} · </span> : null}
          <AgentLabel agent={session.agent} /> · {relativeTime(session.updatedAt, now)}
        </span>
        <SessionEpicBadge session={session} />
        {session.worktree ? (
          <span className="attention-worktree">
            <WorktreeLabel worktree={session.worktree} />
          </span>
        ) : null}
      </a>
      <div className="attention-extra">
        <SessionAttention session={session} withKeys onNavigate={onNavigate} />
      </div>
    </li>
  );
}
