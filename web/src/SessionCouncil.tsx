import { useState } from 'react';
import { getSessionTranscript, type SessionTranscript } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { CouncilLaunch } from './CouncilLaunch.tsx';
import { Modal } from './Dialog.tsx';
import { CouncilIcon } from './SessionIcons.tsx';
import type { Session } from '../../shared/types.ts';

// « Council » : la conversation de la session (y compris issue d'un council) devient le contexte d'un nouveau
// council du projet ; question et participants restent à choisir. La conversation est relue à chaque ouverture.
export function SessionCouncilButton({
  session,
  onError,
  onDone,
}: {
  session: Session;
  onError: (message: string) => void;
  /** The window is closed: the menu that holds the button closes too. */
  onDone: () => void;
}) {
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null);
  const { run: open, busy } = useAsyncAction(async () => setTranscript(await getSessionTranscript(session.id)), {
    fallback: 'Conversation illisible',
    onError: (message) => {
      if (message !== null) onError(message);
    },
  });
  return (
    <>
      <button
        type="button"
        className="sv-menu-item"
        aria-busy={busy}
        disabled={busy}
        title="Council : soumettre cette conversation à un council ; elle devient le contexte de la question posée aux conseillers"
        onClick={() => void open()}
      >
        <CouncilIcon />
        Soumettre à un council
      </button>
      {transcript !== null ? (
        <Modal
          title="Soumettre la session à un council"
          help={
            transcript.complete
              ? 'Le contexte reprend la conversation : demandes de l’utilisateur et réponses de l’agent, sans les appels d’outils.'
              : undefined
          }
          onClose={() => {
            setTranscript(null);
            onDone();
          }}
        >
          {transcript.complete && !transcript.truncated ? null : (
            <p className="state-note">
              {transcript.complete
                ? ''
                : 'Transcript introuvable : le contexte ne reprend que la demande initiale de la session.'}
              {transcript.truncated
                ? ' Trop longue, elle est abrégée : la demande initiale et les derniers échanges sont gardés.'
                : ''}
            </p>
          )}
          <CouncilLaunch
            projectId={session.projectId}
            draftKey={`session-${session.id}`}
            initialContext={transcript.text}
          />
        </Modal>
      ) : null}
    </>
  );
}
