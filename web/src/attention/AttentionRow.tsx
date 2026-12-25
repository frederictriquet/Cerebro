import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { AgentLabel } from '../AgentLabel.tsx';
import { PermissionKeys, QuestionsForm, ValidateStepButton } from '../AttentionDetail.tsx';
import { apiParsed, apiPath } from '../api.ts';
import { ATTENTION_KIND_LABEL, attentionQuote, type AttentionItem } from '../attention-items.ts';
import { errorMessage, plural, relativeTime, sessionTitle } from '../format.ts';
import { QuotaProposalNotice } from '../QuotaProposalNotice.tsx';
import { href, scopeHash } from '../route.ts';
import { StatusDot } from '../StatusDot.tsx';
import { useStore } from '../store.tsx';
import { parseSavedReports } from '../../../shared/backlog.ts';
import type { Project } from '../../../shared/types.ts';

/** Same pause as the quick reply of the session view: some TUIs ignore an Enter pasted along with the text. */
const ENTER_DELAY_MS = 150;

/**
 * [SPEC-UI-3] One counted session of the « À traiter » panel: what it is, what it asks, and the direct answers of its
 * kind. « Ouvrir » is on every row. Relancer, Annuler, Lancer and Sauter come with the lot that creates what they act on.
 */
export function AttentionRow({
  item,
  project,
  now,
  active,
  onNavigate,
  onStepValidated,
}: {
  item: AttentionItem;
  project: Project | undefined;
  now: number;
  active: boolean;
  onNavigate?: () => void;
  onStepValidated: () => Promise<void>;
}) {
  const { session, kind, run } = item;
  const quote = attentionQuote(item);
  const [expanded, setExpanded] = useState(false);
  const color = project?.color ?? null;
  const tone = session.status === 'waiting' ? 'waiting' : 'idle';
  const title = sessionTitle(session.title);
  // A question whose detail is known is shown by its own form (the text, then one button per option).
  const questions = session.attentionDetail?.kind === 'questions' ? session.attentionDetail.questions : null;

  return (
    <li
      className={`at-row ${kind}${active ? ' active' : ''}${color ? ' colored' : ''}`}
      style={color ? ({ '--project-color': color } as CSSProperties) : undefined}
      data-kind={kind}
    >
      <div className="at-head">
        <StatusDot status={tone} />
        <a className="at-title" href={href(`#/s/${session.id}`)} title={title} onClick={onNavigate}>
          {title}
        </a>
        <span className={`at-kind ${kind}`}>{ATTENTION_KIND_LABEL[kind]}</span>
      </div>
      <div className="at-meta">
        {project ? <span className="at-project">{project.name}</span> : null}
        <AgentLabel agent={session.agent} />
        {session.epic !== null ? (
          <span className="pill at-epic" title={`Epic ${session.epic.title}`}>
            epic {session.epic.title}
          </span>
        ) : null}
        <span aria-hidden="true">·</span>
        <time
          dateTime={Number.isFinite(item.since) ? new Date(item.since).toISOString() : undefined}
          title={new Date(item.since).toLocaleString('fr-FR')}
        >
          {relativeTime(item.since, now)}
        </time>
      </div>
      {kind === 'question' && questions !== null ? (
        <QuestionsForm session={session} questions={questions} />
      ) : quote !== null ? (
        <p className={`at-quote ${quote.tone}${expanded ? ' open' : ''}`} title={quote.text}>
          {quote.text}
        </p>
      ) : null}
      <QuotaProposalNotice subject={{ sessionId: session.id }} buttonClass="btn" onNavigate={onNavigate} />
      <div className="at-actions">
        {kind === 'permission' && session.status === 'waiting' ? <PermissionKeys sessionId={session.id} glyph /> : null}
        {kind === 'epic-step' && run?.currentTaskId ? (
          <ValidateStepButton taskId={run.currentTaskId} onValidated={onStepValidated} />
        ) : null}
        {kind === 'epic-step' ? (
          <a className="btn" href={href(scopeHash(session.projectId, 'git'))} onClick={onNavigate}>
            Voir le diff
          </a>
        ) : null}
        {kind === 'findings' ? (
          <>
            <a className="btn" href={href(`#/s/${session.id}/findings`)} onClick={onNavigate}>
              Voir les findings
            </a>
            <ImportFindingsButton
              sessionId={session.id}
              epicId={session.epic?.id ?? null}
              count={session.pendingFindings}
            />
          </>
        ) : null}
        {kind === 'turn' ? (
          <TurnActions sessionId={session.id} expanded={expanded} onToggle={() => setExpanded((open) => !open)} />
        ) : null}
        <a className="btn at-open" href={href(`#/s/${session.id}`)} onClick={onNavigate}>
          Ouvrir
        </a>
      </div>
    </li>
  );
}

/** « Importer dans le backlog » : every finding not imported yet, into the epic of the session when it has one. */
function ImportFindingsButton({
  sessionId,
  epicId,
  count,
}: {
  sessionId: string;
  epicId: string | null;
  count: number;
}) {
  const { importFindings } = useStore();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      const reports = await apiParsed(apiPath`/api/sessions/${sessionId}/findings`, parseSavedReports);
      for (const report of reports) {
        const left = report.findings.filter((finding) => !report.imported?.[finding.id]).map((finding) => finding.id);
        if (left.length > 0) await importFindings(sessionId, report.id, left, epicId);
      }
    } catch (cause) {
      setError(errorMessage(cause, 'Import impossible'));
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="btn"
        disabled={pending}
        title={`Importe ${plural(count, 'finding non importé', 'findings non importés')} dans le backlog${epicId === null ? '' : ', dans l’epic de la session'}`}
        onClick={() => void run()}
      >
        Importer dans le backlog
      </button>
      {error ? <p className="form-error at-error">{error}</p> : null}
    </>
  );
}

/** « Relire » shows the whole message, « Répondre… » answers in place, « Acquitter » marks the alert as read. */
function TurnActions({
  sessionId,
  expanded,
  onToggle,
}: {
  sessionId: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { markSeen, sendSessionInput } = useStore();
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (replying) field.current?.focus();
  }, [replying]);

  const acknowledge = (): void => {
    setError(null);
    void markSeen(sessionId).catch((cause: unknown) => setError(errorMessage(cause, 'Acquittement impossible')));
  };
  const reply = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const message = text.trim();
    if (message === '' || pending) return;
    setPending(true);
    setError(null);
    try {
      await sendSessionInput(sessionId, message);
      await new Promise((resolve) => window.setTimeout(resolve, ENTER_DELAY_MS));
      await sendSessionInput(sessionId, '\r');
      setText('');
      setReplying(false);
    } catch (cause) {
      setError(errorMessage(cause, 'Envoi impossible'));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <button type="button" className="btn" aria-expanded={expanded} onClick={onToggle}>
        Relire
      </button>
      <button type="button" className="btn" aria-expanded={replying} onClick={() => setReplying((open) => !open)}>
        Répondre…
      </button>
      <button type="button" className="btn" onClick={acknowledge}>
        Acquitter
      </button>
      {replying ? (
        <form className="at-reply" onSubmit={(event) => void reply(event)}>
          <input
            ref={field}
            value={text}
            autoComplete="off"
            disabled={pending}
            placeholder="Répondre à la session"
            aria-label="Répondre à la session"
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" className="btn primary" disabled={pending || text.trim() === ''}>
            Envoyer
          </button>
        </form>
      ) : null}
      {error ? <p className="form-error at-error">{error}</p> : null}
    </>
  );
}
