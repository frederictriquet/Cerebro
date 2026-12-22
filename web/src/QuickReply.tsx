import { useEffect, useRef, useState, type FormEvent } from 'react';
import { uploadImage } from './api.ts';
import { AttachmentStrip, useAttachedField } from './attachments.tsx';
import { fieldAfterRefusal, refusalNote, type InputRefusal } from './input-refusal.ts';
import { appendToMessage } from './session-files.ts';
import type { InputOptions } from './session-input.ts';
import { useLatest } from './use-latest.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function ImageIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  );
}

function RefusalNote({ refusal, dismissed }: { refusal: InputRefusal | null; dismissed: number }) {
  const text = refusalNote(refusal, dismissed);
  return text === null ? null : (
    <p className="form-error" role="alert">
      {text}
    </p>
  );
}

export function QuickReply({
  sessionId,
  disabled,
  refusal,
  send,
  insert,
  onInserted,
}: {
  sessionId: string;
  disabled: boolean;
  // [SPEC-UI-5] The server could not write what was typed: its cause is told under the field, the message comes back.
  refusal: InputRefusal | null;
  send: (data: string, options?: InputOptions) => boolean;
  // Text appended by the « Fichiers » panel, consumed at once: `onInserted` clears it.
  insert: string | null;
  onInserted: () => void;
}) {
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The last refusal the person has gone past by typing again, and the message sent last that a refusal gives back.
  const [dismissed, setDismissed] = useState(0);
  const lost = useRef<string | null>(null);
  const refusalRef = useLatest(refusal);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const disabledRef = useLatest(disabled);

  // [SPEC: Interface › Vue session desktop, panneau « Fichiers »] quote appended, caret at the end for the request.
  useEffect(() => {
    if (insert === null) return;
    setText((current) => appendToMessage(current, insert));
    setNote(null);
    onInserted();
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }, [insert, onInserted]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refusalCount = refusal?.count ?? 0;
  useEffect(() => {
    if (refusalCount === 0) return;
    const back = lost.current;
    lost.current = null;
    if (back !== null) setText((current) => fieldAfterRefusal(current, back));
  }, [refusalCount]);

  // « [Image #N] » est inséré au curseur ; le chemin réel est substitué à l'envoi.
  const { images, attach, fieldProps, stripProps } = useAttachedField({
    upload: (image) => uploadImage(sessionId, image),
    text,
    setText: (change) => {
      setText(change);
      setNote(null);
      setDismissed(refusalRef.current?.count ?? 0);
    },
    onError: (message) => {
      if (mounted.current) setNote(message);
    },
  });

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (disabled || sending || images.pending || text.trim().length === 0) return;
    const value = images.expand(text);
    setNote(null);
    setDismissed(refusalRef.current?.count ?? 0);
    // [SPEC-TP-2] The message is a prompt of the user, the Enter that follows is not.
    if (!send(value, { prompt: true })) {
      setNote('Terminal non connecté');
      return;
    }
    lost.current = value;
    setText('');
    images.reset();
    setSending(true);
    // Deux messages distincts : certaines TUI ignorent l'Entrée collée au texte.
    await delay(150);
    if (!mounted.current) return;
    if (!disabledRef.current && !send('\r')) setNote('Entrée non envoyée');
    setSending(false);
  };

  return (
    <div className="quick-bar">
      <form className="quick-send" onSubmit={(e) => void onSubmit(e)}>
        <input
          ref={inputRef}
          value={text}
          disabled={disabled || sending}
          autoComplete="off"
          placeholder="Envoyer un message (Ctrl+V pour joindre une capture d’écran)"
          aria-label="Envoyer un message"
          {...fieldProps}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) attach(file, inputRef.current);
          }}
        />
        <button
          type="button"
          className="btn icon"
          aria-label="Joindre une image"
          title="Joindre une image"
          disabled={disabled || sending}
          onClick={() => fileRef.current?.click()}
        >
          <ImageIcon />
        </button>
        <button
          type="submit"
          className="btn primary"
          disabled={disabled || sending || images.pending || text.trim().length === 0}
        >
          Envoyer
        </button>
      </form>
      <AttachmentStrip {...stripProps} />
      {note ? <p className="form-error">{note}</p> : null}
      {note ? null : <RefusalNote refusal={refusal} dismissed={dismissed} />}
      <p className="quick-keys-hint">
        <kbd>Échap</kbd> retour au projet · <kbd>Maj</kbd>+<kbd>Échap</kbd> envoie Échap à l’agent
      </p>
    </div>
  );
}
