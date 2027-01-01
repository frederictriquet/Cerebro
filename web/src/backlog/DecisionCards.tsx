import { useState } from 'react';
import {
  analysisWaitingText,
  earlierAnswer,
  subtaskLabel,
  type TaskQuestion,
  type TaskSubtask,
} from '../../../shared/analysis.ts';
import type { AnalysisSummary } from '../../../shared/task-decision.ts';
import type { Task } from '../../../shared/types.ts';
import { useAsyncAction } from '../async-action.ts';
import { formatDateTime, plural } from '../format.ts';
import { Markdown } from '../Markdown.tsx';
import { answerQuestion } from './decision-api.ts';
import { answerField, blockedLabels, optionDetail, QUESTION_KIND_LABELS, waitsFor } from './decision-model.ts';
import { AlreadyAnswered } from './EarlierAnswer.tsx';
import { optionLetter } from './inspector-model.ts';
import { AnalysisReasons, AskDetails, QuestionExplanation } from './QuestionDetails.tsx';
import type { TriageCell } from './triage-cell.ts';
import { TriageMark } from './TriageMark.tsx';
import './inspector.css';

/** `13:47 · Sonnet 5.5 high`: when the analysis ended and which model read the task. */
function analysisStamp(analysis: AnalysisSummary): string {
  const model =
    analysis.model === null ? '' : ` · ${analysis.model}${analysis.effort === null ? '' : ` ${analysis.effort}`}`;
  return `${formatDateTime(analysis.finishedAt ?? analysis.createdAt)}${model}`;
}

// [SPEC-PL-10] The verdict of the analysis in a card, as the mockup draws it: the verdict with its confidence, when and by
// which model, then the reasons; or why the analysis failed, or that it is still being read.
export function AnalysisCard({
  task,
  cell,
  explained,
  loading,
}: {
  task: Task;
  cell: TriageCell;
  /** The analysis the reasons come from: the latest one that has a result. */
  explained: AnalysisSummary | null;
  loading: boolean;
}) {
  const tone = cell.tone === 'autonomous' || cell.tone === 'human' || cell.tone === 'prerequisite' ? cell.tone : 'none';
  const failed =
    task.triage?.analysis?.status === 'failed' && task.triage.verdict === null && task.triage.analysis.error !== null;
  // [SPEC-PL-2] A queued analysis that cannot start says why, in full: the inspector has the room the list has not.
  const held = task.triage?.analysis?.status === 'queued' ? (task.triage.analysis.waiting ?? null) : null;
  return (
    <section className={`insp-verdict ${tone}`} aria-label="Analyse">
      <div className="insp-vh" title={cell.title}>
        <TriageMark tone={cell.tone} />
        <span>
          {held !== null
            ? `En attente : ${analysisWaitingText(held)}`
            : cell.tone === 'none'
              ? 'Pas encore analysée'
              : cell.text}
        </span>
        {explained === null ? null : <span className="insp-conf">{analysisStamp(explained)}</span>}
      </div>
      {loading ? <p className="meta">Lecture de l’analyse…</p> : null}
      {failed ? (
        <p className="form-error" role="alert">
          L’analyse a échoué : {task.triage?.analysis?.error}
        </p>
      ) : null}
      {explained?.result == null || explained.result.reasons.length === 0 ? null : (
        <ul className="insp-reasons">
          {explained.result.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** [SPEC-PL-3] An action whose turn has not come: what it will be and after what, with nothing to answer yet. */
export function LaterCard({ question, after }: { question: TaskQuestion; after: readonly string[] }) {
  return (
    <section className="insp-verdict none" aria-label="Plus tard" data-kind={question.kind}>
      <div className="insp-vh">
        <span>Plus tard : ton action</span>
        <span className="insp-conf">rien à faire maintenant</span>
      </div>
      <Markdown className="insp-question" text={question.text} />
      <p className="meta">Possible après {after.join(', ')}</p>
    </section>
  );
}

const OTHER = 'other';

/** What becomes of the answer, by the kind of the question. */
const WHERE: Record<TaskQuestion['kind'], string> = {
  question: 'ajouté à la description de la tâche',
  confirm: 'décide du lancement de la tâche',
  action: 'lève le prérequis sans nouvelle analyse',
  session: 'tapée dans la session',
};

// [SPEC-PL-3] [SPEC-PL-10] An open question as the mockup draws it, in three parts: the card with the question and its
// options (A, B, C; the proposed one stands out), « Où répondre » (the letter, the precision and the button that sends
// the answer), and « Ce que la réponse relance ».
export function QuestionBlock({
  question,
  questions,
  subtasks,
  index,
  total,
  anchor,
  stamp,
  reanalyzes,
}: {
  question: TaskQuestion;
  /** Every question of the task: what a sub-task waits for besides this one is read from them. */
  questions: readonly TaskQuestion[];
  subtasks: readonly TaskSubtask[];
  index: number;
  total: number;
  /** The id the « Répondre » gesture leads to. */
  anchor: string | undefined;
  stamp: AnalysisSummary | null;
  /** The project reads a task again when its description changes, which an answer does. */
  reanalyzes: boolean;
}) {
  const options = question.options;
  const free = question.kind === 'question' || question.kind === 'session';
  const proposed = options.findIndex((option) => option.proposed);
  const [chosen, setChosen] = useState<string>(
    options.length === 0 ? OTHER : (options[proposed >= 0 ? proposed : 0]?.label ?? OTHER),
  );
  const [note, setNote] = useState('');
  const [other, setOther] = useState('');
  const answer = chosen === OTHER ? other.trim() : chosen;
  const { run, busy, error } = useAsyncAction((said: string) => answerQuestion(question.id, said, note.trim()), {
    fallback: 'Réponse impossible',
  });
  const holds = blockedLabels(question, subtasks);
  const order = subtasks.map((subtask) => subtask.id);
  const held = subtasks.filter((subtask) =>
    subtask.prerequisites.some((prerequisite) => prerequisite.kind === 'question' && prerequisite.ref === question.id),
  );
  const relaunched = held.filter((subtask) => subtask.status === 'todo' || subtask.status === 'blocked');
  const send = question.kind === 'question' && reanalyzes ? 'Envoyer et relancer l’analyse' : 'Envoyer la réponse';
  return (
    <>
      <section className="insp-verdict human" aria-label="Attend ta réponse" data-kind={question.kind}>
        {index === 0 ? (
          <div className="insp-vh">
            <TriageMark tone="human" />
            <span>Attend ta réponse{total > 1 ? ` : ${total} demandes` : ''}</span>
            {stamp === null ? null : <span className="insp-conf">{analysisStamp(stamp)}</span>}
          </div>
        ) : null}
        <p className="insp-asks">
          <span className="pill task-status triage-human">{QUESTION_KIND_LABELS[question.kind]}</span>
          {holds.length > 0 ? <span className="fnt">pour {holds.join(', ')}</span> : null}
        </p>
        <Markdown className="insp-question" text={question.text} />
        <AnalysisReasons question={question} analysis={stamp} />
        <QuestionExplanation question={question} />
        {options.map((option, optionIndex) => (
          <button
            key={option.label}
            type="button"
            className={`insp-opt${chosen === option.label ? ' on' : ''}`}
            aria-pressed={chosen === option.label}
            disabled={busy}
            onClick={() => setChosen(option.label)}
          >
            <b>{optionLetter(optionIndex)}</b>
            <span>
              <span className="insp-opt-label">
                {option.label}
                {option.proposed ? ' · proposé' : ''}
              </span>
              {optionDetail(question, optionIndex) === '' ? null : (
                <span className="insp-opt-detail">{optionDetail(question, optionIndex)}</span>
              )}
            </span>
          </button>
        ))}
        <AlreadyAnswered
          earlier={earlierAnswer(question, questions, subtasks)}
          busy={busy}
          onAnswer={(said) => void run(said)}
        />
        <AskDetails question={question} />
      </section>
      <section className="insp-sec" id={anchor} aria-label="Où répondre">
        <h3 className="sec">Où répondre</h3>
        <div className="insp-answer">
          <div className="insp-fchips" role="group" aria-label="Réponse">
            {options.map((option, optionIndex) => (
              <button
                key={option.label}
                type="button"
                className={`fchip${chosen === option.label ? ' on' : ''}`}
                aria-pressed={chosen === option.label}
                title={option.label}
                disabled={busy}
                onClick={() => setChosen(option.label)}
              >
                {optionLetter(optionIndex)}
              </button>
            ))}
            {free && options.length > 0 ? (
              <button
                type="button"
                className={`fchip${chosen === OTHER ? ' on' : ''}`}
                aria-pressed={chosen === OTHER}
                disabled={busy}
                onClick={() => setChosen(OTHER)}
              >
                Autre
              </button>
            ) : null}
            <span className="fnt insp-where">{WHERE[question.kind]}</span>
          </div>
          {chosen === OTHER ? (
            <input
              aria-label={answerField(question)}
              placeholder={`${answerField(question)}…`}
              value={other}
              disabled={busy}
              onChange={(event) => setOther(event.target.value)}
            />
          ) : null}
          <textarea
            rows={2}
            aria-label="Précision"
            placeholder="Précision facultative…"
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="insp-gestures">
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || answer === ''}
              onClick={() => void run(answer)}
            >
              {send}
            </button>
          </div>
          {error === null ? null : (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </section>
      {held.length === 0 ? null : (
        <section className="insp-sec" aria-label="Ce que la réponse relance">
          <h3 className="sec">
            Ce que la réponse relance{' '}
            <span className="r">{plural(relaunched.length || held.length, 'sous-tâche')}</span>
          </h3>
          {held.map((subtask) => {
            // What it waits for besides this question (the question is left out, so that waitsFor skips it).
            const also = waitsFor(
              subtask,
              subtasks,
              questions.filter((other) => other.id !== question.id),
            );
            return (
              <div key={subtask.id} className="insp-dep">
                <span className="idc">{subtaskLabel(question.taskId, order, subtask.id)}</span>
                <span className="trunc" title={subtask.title}>
                  {subtask.title}
                </span>
                <span className="fnt">
                  {also.length > 0 ? `attend aussi ${also.join(', ')}` : 'repart avec ta réponse'}
                </span>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
