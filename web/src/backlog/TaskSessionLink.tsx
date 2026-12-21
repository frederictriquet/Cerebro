import type { Session } from '../../../shared/types.ts';
import { STATUS_LABEL, sessionTitle } from '../format.ts';
import { href } from '../route.ts';
import { StatusDot } from '../StatusDot.tsx';

// The session that works on a task or an epic: its status and a link to its terminal. A row of the list cuts it to the
// room it has, down to the state dot alone ([SPEC-DP-3]): the title sits in its own element so that it can shrink
// without the dot, and the tooltip holds the whole title and the status.
export function TaskSessionLink({ session }: { session: Session }) {
  const title = sessionTitle(session.title);
  return (
    <a className="task-session" href={href(`#/s/${session.id}`)} title={`${title} · ${STATUS_LABEL[session.status]}`}>
      <StatusDot status={session.status} title={STATUS_LABEL[session.status]} />
      <span className="task-session-title">{title}</span>
    </a>
  );
}
