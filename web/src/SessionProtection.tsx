import { useAsyncAction } from './async-action.ts';
import { ShieldIcon } from './SessionIcons.tsx';
import { useStore } from './store.tsx';
import type { Session } from '../../shared/types.ts';

export const SESSION_PROTECTED_HINT = 'Session protégée. Décochez sa protection avant de la supprimer.';

export function SessionProtection({
  session,
  label,
  onError,
}: {
  session: Session;
  /** Words beside the shield, in the menu of the session header; the lists show the shield alone. */
  label?: string;
  onError: (message: string) => void;
}) {
  const { setSessionProtected } = useStore();
  // Seuls les échecs remontent : le lancement n'efface pas l'erreur affichée par le parent.
  const { run: change, busy } = useAsyncAction((value: boolean) => setSessionProtected(session.id, value), {
    fallback: 'Modification de la protection impossible',
    onError: (message) => {
      if (message !== null) onError(message);
    },
  });

  return (
    <label
      className={`${label === undefined ? 'session-toggle' : 'session-toggle sv-menu-item'}${session.protected ? ' active' : ''}`}
      title={
        session.protected
          ? 'Session protégée — cliquer pour autoriser sa suppression'
          : 'Protéger la session contre la suppression et la purge'
      }
    >
      <input
        type="checkbox"
        aria-label="Protéger la session contre la suppression"
        checked={session.protected}
        disabled={busy}
        onChange={(event) => void change(event.target.checked)}
      />
      <ShieldIcon checked={session.protected} />
      {label}
    </label>
  );
}
