import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { AgentLabel } from '../AgentLabel.tsx';
import { PermissionKeys, QuestionsForm, ValidateStepButton } from '../AttentionDetail.tsx';
import { apiParsed, apiPath } from '../api.ts';
import {
  askedText,
  attentionQuote,
  attentionState,
  readTurn,
  turnMessage,
  type AttentionItem,
} from '../attention-items.ts';
import { errorMessage, plural, relativeTime, sessionTitle } from '../format.ts';
import { Markdown } from '../Markdown.tsx';
import { QuestionRow } from '../pipeline/QuestionRow.tsx';
import { QuotaProposalNotice } from '../QuotaProposalNotice.tsx';
import { href, scopeHash } from '../route.ts';
import { StatusDot } from '../StatusDot.tsx';
import { useStore } from '../store.tsx';
import { parseSavedReports } from '../../../shared/backlog.ts';
import type { PendingQuestion } from '../../../shared/analysis.ts';
import type { Project } from '../../../shared/types.ts';
import { DeleteTask } from './DeleteTask.tsx';
import '../pipeline/pipeline.css';

/** Same pause as the quick reply of the session view: some TUIs ignore an Enter pasted along with the text. */
const ENTER_DELAY_MS = 150;

/**
 * [SPEC-UI-3] One counted session of the « À traiter » panel: what is expected from the owner, for which session, the
 * request itself, and the direct answers of its kind. A question asked in words is shown whole with a field: the one of a
 * sub-task is answered through its task ([SPEC-PL-9]), any other is typed into its session. « Ouvrir la session » is on every row. Relancer, Annuler, Lancer and Sauter come with the lot that creates what they act on.
 */
export function AttentionRow({
  item,
  project,
  now,
  active,
  question,
  answered = false,
  reading = false,
  onNavigate,
  onStepValidated,
}: {
  item: AttentionItem;
  project: Project | undefined;
  now: number;
  active: boolean;
  /** The question its sub-task keeps for the owner. */
  question?: PendingQuestion;
  /** Its question has an answer that waits to be typed. */
  answered?: boolean;
  /** The questions of the sub-tasks are not read yet. */
  reading?: boolean;
  onNavigate?: () => void;
  onStepValidated: () => Promise<void>;
}) {
  const { session, kind, run } = item;
  const { tasks } = useStore();
  // The task whose sub-task this session works on: a session opened by hand is not deleted from here.
  const task =
    session.subtaskId !== null && (kind === 'turn' || kind === 'question')
      ? tasks.find((entry) => entry.sessionId === session.id)
      : undefined;
  const quote = attentionQuote(item);
  const [expanded, setExpanded] = useState(false);
  const message = turnMessage(session);
  const turn = kind === 'turn' ? readTurn(message) : null;
  const color = project?.color ?? null;
  const tone = session.status === 'waiting' ? 'waiting' : 'idle';
  const title = sessionTitle(session.title);
  // A question whose detail is known is shown by its own form (the text, then one button per option).
  const questions = session.attentionDetail?.kind === 'questions' ? session.attentionDetail.questions : null;

  const asked = kind === 'question' ? askedText(session) : null;
  const kept = asked === null ? undefined : question;
  const typing = asked !== null && kept === undefined && answered;
  const free = asked !== null && kept === undefined && !answered && !(reading && session.subtaskId !== null);

  return (
    <li
      className={`at-row ${kind}${active ? ' active' : ''}${color ? ' colored' : ''}`}
      style={color ? ({ '--project-color': color } as CSSProperties) : undefined}
      data-kind={kind}
    >
      <div className="at-head">
        <StatusDot status={tone} />
        <span className={`at-kind ${kind}${turn === null ? '' : ` ${turn.expects}`}`}>
          {typing ? 'Réponse donnée : pas encore transmise' : attentionState(item)}
        </span>
        <time
          dateTime={Number.isFinite(item.since) ? new Date(item.since).toISOString() : undefined}
          title={new Date(item.since).toLocaleString('fr-FR')}
        >
          {relativeTime(item.since, now)}
        </time>
      </div>
      <div className="at-meta">
        {project ? <span className="at-project">{project.name}</span> : null}
        <AgentLabel agent={session.agent} />
        {session.epic !== null ? (
          <span className="pill at-epic" title={`Epic ${session.epic.title}`}>
            epic {session.epic.title}
          </span>
        ) : null}
        <a className="at-title" href={href(`#/s/${session.id}`)} title={`Session : ${title}`} onClick={onNavigate}>
          {title}
        </a>
      </div>
      {kind === 'question' && questions !== null ? (
        <QuestionsForm session={session} questions={questions} />
      ) : kept !== undefined ? (
        <ul className="at-asks" aria-label="Ce que la session demande">
          <QuestionRow item={kept} now={now} sessionLink={false} />
        </ul>
      ) : typing ? (
        <p className="at-quote plain" role="status">
          Ta réponse est enregistrée : elle sera tapée dans la session dès qu’une place est libre et que le lancement
          n’est pas suspendu.
        </p>
      ) : asked !== null ? (
        <Markdown className="at-quote message open" text={expanded && message !== null ? message : asked} />
      ) : quote !== null && (quote.tone === 'message' || quote.tone === 'accent') ? (
        <Markdown
          className={`at-quote ${quote.tone}${turn === null ? '' : ` ${turn.expects}`}${expanded ? ' open' : ''}`}
          text={expanded && message !== null ? message : quote.text}
        />
      ) : quote !== null ? (
        <p className={`at-quote ${quote.tone}`} title={quote.text}>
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
        {free && message !== null ? (
          <button
            type="button"
            className="btn"
            aria-expanded={expanded}
            title="Le dernier message de la session, avec ce qu’elle a fait"
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? 'Revenir à la question' : 'Tout lire'}
          </button>
        ) : null}
        {free ? <ReplyForm sessionId={session.id} /> : null}
        {kind === 'turn' ? (
          <TurnActions
            sessionId={session.id}
            more={turn?.more ?? false}
            expanded={expanded}
            onToggle={() => setExpanded((open) => !open)}
          />
        ) : null}
        {task === undefined ? null : <DeleteTask taskId={task.id} />}
        <a className="btn at-open" href={href(`#/s/${session.id}`)} onClick={onNavigate}>
          Ouvrir la session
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

/** « Répondre… » answers in place, « Tout lire » unfolds the message, « Marquer comme lu » clears the alert. */
function TurnActions({
  sessionId,
  more,
  expanded,
  onToggle,
}: {
  sessionId: string;
  /** The message says more than the excerpt of the row. */
  more: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { markSeen } = useStore();
  const [replying, setReplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const acknowledge = (): void => {
    setError(null);
    void markSeen(sessionId).catch((cause: unknown) => setError(errorMessage(cause, 'Impossible de marquer comme lu')));
  };

  return (
    <>
      <button type="button" className="btn" aria-expanded={replying} onClick={() => setReplying((open) => !open)}>
        Répondre…
      </button>
      {more ? (
        <button type="button" className="btn" aria-expanded={expanded} onClick={onToggle}>
          {expanded ? 'Réduire' : 'Tout lire'}
        </button>
      ) : null}
      <button
        type="button"
        className="btn"
        title="Retire la session de cette liste sans lui répondre"
        onClick={acknowledge}
      >
        Marquer comme lu
      </button>
      {replying ? <ReplyForm sessionId={sessionId} focus onSent={() => setReplying(false)} /> : null}
      {error ? <p className="form-error at-error">{error}</p> : null}
    </>
  );
}

/** A text typed into the session, as its composer would. `focus`: the field was asked for by a click. */
function ReplyForm({ sessionId, focus = false, onSent }: { sessionId: string; focus?: boolean; onSent?: () => void }) {
  const { sendSessionInput } = useStore();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);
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
      onSent?.();
    } catch (cause) {
      setError(errorMessage(cause, 'Envoi impossible'));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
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
      {error ? <p className="form-error at-error">{error}</p> : null}
    </>
  );
}
