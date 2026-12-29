import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import type { BugReportResult, BugReportTarget } from '../../../shared/bug-report.ts';
import { getBugReportTarget, sendBugReport, uploadLocalProjectImage } from '../api.ts';
import { AttachmentStrip, PICKABLE_IMAGES, useAttachedField, useImageAttachments } from '../attachments.tsx';
import { errorMessage } from '../format.ts';
import { isSubmitShortcut, SUBMIT_HINT } from '../keys.ts';
import { usePolling } from '../polling.tsx';
import { deliveryNote, localSessionHash, pageUrl, sentText, textError } from './model.ts';
import { captureFailure, captureScreen, captureUnavailable } from './screenshot.ts';
import { useBugReportShown } from './shown.ts';
import './bug-report.css';

const WAITING_REFRESH_MS = 5_000;

function BugIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="7" y="8" width="10" height="12" rx="5" />
      <path d="M9 8a3 3 0 0 1 6 0M12 12v8M3 14h4M17 14h4M4 8l3 2M20 8l-3 2M4 20l3-2M20 20l-3-2M8 3l1.5 2M16 3l-1.5 2" />
    </svg>
  );
}

/**
 * [SPEC-BR-1] [SPEC-BR-4] The floating button and its panel. It is mounted above the store of the displayed machine, and
 * stays mounted while hidden: neither closing the panel nor changing machine loses the draft. Every call goes to the
 * machine that serves the interface ([SPEC-BR-5]).
 */
export function BugReportWidget() {
  const shown = useBugReportShown();
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<BugReportResult | null>(null);
  const [target, setTarget] = useState<BugReportTarget | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [shotError, setShotError] = useState<string | null>(null);

  const waiting = target?.waiting ?? 0;
  const refresh = usePolling(getBugReportTarget, WAITING_REFRESH_MS, {
    enabled: shown && waiting > 0,
    immediate: false,
    onData: (value) => {
      setTarget(value);
      setReadError(null);
    },
    onError: (cause) => setReadError(`Lecture du projet Cerebro impossible : ${errorMessage(cause)}`),
  });
  // Read once without waiting for the panel: the dot tells a report left waiting before the page was loaded.
  useEffect(() => {
    if (shown) void refresh();
    else setOpen(false);
  }, [shown, refresh]);

  const upload = async (image: Blob): Promise<string> => {
    const { project, error: reason } = target?.project ? target : await getBugReportTarget();
    if (project === null) throw new Error(reason ?? 'aucun projet Cerebro sur cette machine');
    return uploadLocalProjectImage(project.id, image);
  };
  const { images, attach, fieldProps, stripProps } = useAttachedField({
    upload,
    text,
    setText,
    onError: (message) => setError(`Image non envoyée : ${message}. Colle-la ou choisis-la de nouveau.`),
    disabled: sending,
  });
  // [SPEC-BR-3] One at most, apart from the images: it has no token in the text.
  const shots = useImageAttachments(upload);
  const shot = shots.items.at(0);

  if (!shown) return null;

  const unavailable = captureUnavailable();
  const removeShot = (): void => {
    for (const item of shots.items) shots.remove(item.n);
    setShotError(null);
  };
  const openPanel = (): void => {
    flushSync(() => {
      setCapturing(false);
      setOpen(true);
    });
    textRef.current?.focus();
    void refresh();
  };
  /** Hides the widget, takes the picture, then opens the panel, which says what went wrong if anything did. */
  const capture = async (): Promise<void> => {
    // On screen before the capture starts, without waiting: the browser wants the call within the click.
    flushSync(() => setCapturing(true));
    try {
      const image = await captureScreen();
      removeShot();
      shots.add(image, (_token, message) => setShotError(captureFailure(new Error(message), false)));
    } catch (cause) {
      setShotError(captureFailure(cause, shot !== undefined));
    }
    openPanel();
  };
  const show = (): void => {
    // A draft keeps the address it was started on, and its capture.
    if (text.trim() !== '' || images.items.length > 0 || shot !== undefined) return openPanel();
    setUrl(pageUrl(window.location));
    setError(null);
    setShotError(null);
    // No permission asked for a report that has nowhere to go.
    if (unavailable !== null || target?.project === null) openPanel();
    else void capture();
  };
  const close = (): void => {
    setOpen(false);
    setSent(null);
  };
  const cancel = (): void => {
    setText('');
    images.reset();
    removeShot();
    setError(null);
    close();
  };

  const attachAll = (files: File[]): void => {
    // Several at once go to the end of the text, in their order; a single one goes to the caret.
    for (const file of files) attach(file, files.length === 1 ? textRef.current : null);
  };
  const pick = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    attachAll(files);
  };
  // The whole panel takes a drop, before the field does: next to the field, the browser would open the file in place of
  // the page and the draft would be lost.
  const allowDrop = (event: DragEvent): void => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  };
  const drop = (event: DragEvent): void => {
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (sent !== null) return;
    const pictures = files.filter((file) => file.type.startsWith('image/'));
    if (pictures.length < files.length) setError('Seules les images peuvent être jointes au rapport.');
    attachAll(pictures);
  };

  const tooLong = textError(text);
  const ready =
    target?.project != null && text.trim() !== '' && tooLong === null && !images.pending && !shots.pending && !sending;
  const send = async (): Promise<void> => {
    if (!ready) return;
    setSending(true);
    setError(null);
    try {
      const result = await sendBugReport({
        url,
        text,
        screenshot: shot?.path ?? null,
        images: images.items.flatMap(({ n, path }) => (path === null ? [] : [{ n, path }])),
      });
      setText('');
      images.reset();
      removeShot();
      setSent(result);
      // Until the next reading: a report that waits is counted at once.
      setTarget({
        ...target,
        sessionId: result.sessionId,
        waiting: result.delivered ? target.waiting : Math.max(1, target.waiting),
      });
    } catch (cause) {
      setError(`Rapport non envoyé : ${errorMessage(cause)}`);
    }
    setSending(false);
    // Closed meanwhile, the panel comes back to say how it went.
    setOpen(true);
    void refresh();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !open || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    close();
    buttonRef.current?.focus();
  };

  // [SPEC-BR-6] Said once, by the error of the project: a capture has nowhere to go.
  const noProject = target?.project === null;
  const captureNote = unavailable ?? (noProject ? null : shotError);
  const note = deliveryNote(target);
  const label = note === null ? 'Signaler un bug' : `Signaler un bug · ${note.text}`;
  const sessionLink = (sessionId: string) => (
    <a href={localSessionHash(sessionId)} onClick={close}>
      Voir la session
    </a>
  );
  const reading =
    readError === null ? null : (
      <div className="bug-report-line">
        <p className="form-error" role="alert">
          {readError}
        </p>
        <button type="button" className="btn" onClick={() => void refresh()}>
          Réessayer
        </button>
      </div>
    );

  return (
    <div className="bug-report" hidden={capturing} onKeyDown={onKeyDown}>
      {open ? (
        <section
          id={panelId}
          className="bug-report-panel"
          role="dialog"
          aria-label="Signaler un bug"
          onDragOver={allowDrop}
          onDropCapture={drop}
        >
          <h2>Signaler un bug</h2>
          {sent === null ? (
            <>
              <p className="bug-report-url" title={url}>
                {url}
              </p>
              {target?.error == null ? null : (
                <p className="form-error" role="alert">
                  {target.error}
                </p>
              )}
              {reading}
              {note === null ? null : (
                <p className={note.failed ? 'form-error' : 'state-note'} role={note.failed ? 'alert' : 'status'}>
                  {note.text} {target?.sessionId == null ? null : sessionLink(target.sessionId)}
                </p>
              )}
              {shot === undefined ? null : (
                <figure className={`bug-report-shot${shot.path === null ? ' pending' : ''}`}>
                  <img src={shot.previewUrl} alt="Capture d’écran jointe au rapport" />
                  {shot.path === null ? <figcaption>Envoi…</figcaption> : null}
                </figure>
              )}
              {captureNote === null ? null : (
                <p className="form-error" role="alert">
                  {captureNote}
                </p>
              )}
              {unavailable !== null || noProject ? null : (
                <div className="bug-report-line">
                  <button type="button" className="btn" disabled={sending} onClick={() => void capture()}>
                    Reprendre la capture
                  </button>
                  {shot === undefined ? null : (
                    <button
                      type="button"
                      className="btn"
                      title="Retirer la capture du rapport"
                      disabled={sending}
                      onClick={removeShot}
                    >
                      Retirer
                    </button>
                  )}
                </div>
              )}
              <label className="bug-report-field">
                Que se passe-t-il ?
                <textarea
                  ref={textRef}
                  rows={6}
                  value={text}
                  readOnly={sending}
                  aria-invalid={tooLong !== null}
                  onKeyDown={(event) => {
                    if (!isSubmitShortcut(event)) return;
                    event.preventDefault();
                    void send();
                  }}
                  {...fieldProps}
                />
              </label>
              <AttachmentStrip {...stripProps} />
              {tooLong === null ? null : (
                <p className="form-error" role="alert">
                  {tooLong}
                </p>
              )}
              {error === null ? null : (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <div className="bug-report-actions">
                <input ref={fileRef} type="file" accept={PICKABLE_IMAGES} multiple hidden onChange={pick} />
                <button
                  type="button"
                  className="btn"
                  title="Une image peut aussi être collée ou déposée dans le panneau"
                  disabled={sending}
                  onClick={() => fileRef.current?.click()}
                >
                  Choisir des images
                </button>
                <span className="bug-report-spacer" />
                <button type="button" className="btn" disabled={sending} onClick={cancel}>
                  Annuler
                </button>
                <button
                  type="button"
                  className="btn primary"
                  title={SUBMIT_HINT}
                  disabled={!ready}
                  onClick={() => void send()}
                >
                  {sending ? 'Envoi…' : 'Envoyer'}
                </button>
              </div>
            </>
          ) : (
            <>
              <p role="status">
                {sentText(sent, waiting)} {sessionLink(sent.sessionId)}
              </p>
              {sent.resumeError === null ? null : (
                <p className="form-error" role="alert">
                  La session précédente n’a pas pu être reprise : {sent.resumeError}
                </p>
              )}
              {note?.failed ? (
                <p className="form-error" role="alert">
                  {note.text}
                </p>
              ) : null}
              {reading}
              <div className="bug-report-actions">
                <span className="bug-report-spacer" />
                <button type="button" className="btn" onClick={close}>
                  Fermer
                </button>
              </div>
            </>
          )}
        </section>
      ) : null}
      <button
        ref={buttonRef}
        type="button"
        className="bug-report-button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={label}
        onClick={open ? close : show}
      >
        <BugIcon />
        {note === null ? null : <span className={`bug-report-dot${note.failed ? ' failed' : ''}`} aria-hidden="true" />}
      </button>
    </div>
  );
}
