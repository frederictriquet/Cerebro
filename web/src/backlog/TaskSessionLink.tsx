import type { Session } from '../../../shared/types.ts';
import { STATUS_LABEL, sessionTitle } from '../format.ts';
import { href } from '../route.ts';
import { StatusDot } from '../StatusDot.tsx';

// Session qui traite une tâche ou un epic : son statut et un lien vers son terminal. Une ligne de la liste la coupe à
// sa largeur : l'info-bulle porte le titre entier et le statut.
export function TaskSessionLink({ session }: { session: Session }) {
  const title = sessionTitle(session.title);
  return (
    <a className="task-session" href={href(`#/s/${session.id}`)} title={`${title} · ${STATUS_LABEL[session.status]}`}>
      <StatusDot status={session.status} title={STATUS_LABEL[session.status]} />
      {title}
    </a>
  );
}
