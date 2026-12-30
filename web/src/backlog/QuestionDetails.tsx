import { useState } from 'react';
import type { TaskQuestion } from '../../../shared/analysis.ts';
import type { AnalysisSummary } from '../../../shared/task-decision.ts';
import { ActivityStatus } from '../ActivityStatus.tsx';
import { useAsyncAction } from '../async-action.ts';
import { Markdown } from '../Markdown.tsx';
import { askDetails } from './decision-api.ts';

// [SPEC-PL-3] « Demander des détails »: a question that is not clear enough to be answered is explained on its own card.

/**
 * [SPEC-PL-4] What a confirmation asks to judge: the reasons the analysis gave for its confidence. Details that were asked
 * for say it better, and take their place.
 */
export function AnalysisReasons({ question, analysis }: { question: TaskQuestion; analysis: AnalysisSummary | null }) {
  const reasons = analysis?.result?.reasons ?? [];
  if (question.kind !== 'confirm' || reasons.length === 0 || (question.details?.text ?? '') !== '') return null;
  return (
    <div className="insp-why">
      <p className="meta">Ce que dit l’analyse</p>
      <ul className="insp-reasons">
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}

/** What was explained about the question, under its text. */
export function QuestionExplanation({ question }: { question: TaskQuestion }) {
  const text = question.details?.text ?? '';
  return text === '' ? null : <Markdown className="insp-explained" text={text} />;
}

/** The gesture that asks for details, with what the owner does not understand when they want to say it. */
export function AskDetails({ question }: { question: TaskQuestion }) {
  const [writing, setWriting] = useState(false);
  const [asked, setAsked] = useState('');
  const { run, busy, error } = useAsyncAction(() => askDetails(question.id, asked.trim()), {
    fallback: 'Demande de détails impossible',
  });
  const details = question.details ?? null;
  // A question a session asked is answered to that session, which can be asked for more there.
  if (question.kind === 'session') return null;
  if (details?.status === 'running')
    return (
      <p className="meta insp-ask">
        <ActivityStatus>
          Recherche de détails en cours{details.asked === '' ? '' : ` : « ${details.asked} »`}
        </ActivityStatus>
      </p>
    );
  const send = (): void => {
    void run().then((sent) => {
      if (!sent) return;
      setWriting(false);
      setAsked('');
    });
  };
  const failure = error ?? (details?.status === 'failed' ? `Détails non obtenus : ${details.error ?? ''}` : null);
  const older = question.details === undefined;
  return (
    <div className="insp-ask">
      {writing ? (
        <>
          <textarea
            rows={2}
            aria-label="Ce qui n’est pas clair"
            placeholder="Ce qui n’est pas clair (facultatif)…"
            value={asked}
            disabled={busy}
            onChange={(event) => setAsked(event.target.value)}
            autoFocus
          />
          <div className="insp-gestures">
            <button type="button" className="btn sm" disabled={busy} onClick={send}>
              Demander
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => setWriting(false)}>
              Annuler
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          className="btn sm"
          disabled={older}
          title={
            older
              ? 'Le Cerebro de cette machine est trop ancien : mets-le à jour pour demander des détails'
              : 'Un agent lit le projet et explique la question et chaque option ; elle reste ouverte'
          }
          onClick={() => setWriting(true)}
        >
          {details !== null && details.text !== '' ? 'Demander d’autres détails…' : 'Demander des détails…'}
        </button>
      )}
      {failure === null ? null : (
        <p className="form-error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
