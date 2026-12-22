import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { uploadImage } from '../api.ts';
import { AttachmentStrip, PhotoButtons, useAttachedField } from '../attachments.tsx';
import type { InputOptions } from '../session-input.ts';

// Texte puis Entrée en deux envois : certaines TUI ignorent l'Entrée collée au texte.
const ENTER_DELAY_MS = 150;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/** Instruction for the agent, with images from the gallery or the camera. [SPEC: vue mobile, images jointes] */
export function InstructionForm({
  sessionId,
  send,
  text,
  setText,
  fieldRef,
  onSent,
}: {
  sessionId: string;
  send: (data: string, failure: string, options?: InputOptions) => Promise<boolean>;
  /** Owned by the screen, so the « Demandes » tab can reuse a request in it. */
  text: string;
  setText: (change: (text: string) => string) => void;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  onSent: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const mounted = useRef(true);
  const value = text.trimEnd();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // "[Image #N]" in the text; the file's path on the server replaces it when sending.
  const { images, attach, fieldProps, stripProps } = useAttachedField({
    upload: (image) => uploadImage(sessionId, image),
    text,
    setText: (change) => {
      setText(change);
      setNote(null);
    },
    onError: (message) => {
      if (mounted.current) setNote(message);
    },
    disabled: sending,
  });

  const onSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (sending || images.pending || value.trim() === '') return;
    setSending(true);
    try {
      // Text and images are kept if sending fails; no Enter without the text.
      // [SPEC-TP-2] The instruction is a prompt of the user, the Enter that follows is not.
      if (!(await send(images.expand(value), 'Envoi impossible', { prompt: true }))) return;
      setText(() => '');
      images.reset();
      await delay(ENTER_DELAY_MS);
      await send('\r', 'Texte envoyé, mais Entrée non envoyée');
      onSent();
    } finally {
      if (mounted.current) setSending(false);
    }
  };

  return (
    <form className="m-instruction-form" onSubmit={(event) => void onSubmit(event)}>
      <div className="m-instruction">
        <textarea
          ref={fieldRef}
          className="m-textarea"
          rows={2}
          value={text}
          placeholder="Consigne pour l'agent"
          aria-label="Consigne pour l'agent"
          {...fieldProps}
        />
        <button type="submit" className="m-button primary" disabled={sending || images.pending || value.trim() === ''}>
          {sending ? 'Envoi…' : images.pending ? 'Images…' : 'Envoyer'}
        </button>
      </div>
      <div className="m-photo-row">
        <PhotoButtons disabled={sending} onPick={(files) => files.forEach((file) => attach(file, null))} />
      </div>
      <AttachmentStrip {...stripProps} />
      {note === null ? null : (
        <p className="m-form-error" role="alert">
          {note}
        </p>
      )}
    </form>
  );
}
