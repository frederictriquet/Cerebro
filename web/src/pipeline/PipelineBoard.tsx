import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import {
  PIPELINE_COLUMN_LABELS,
  type PipelineCard,
  type PipelineHistoryLine,
  type PipelineView,
} from '../../../shared/pipeline.ts';
import { analysisWaitingText, isLater, type PendingQuestion } from '../../../shared/analysis.ts';
import { TARGET_KEY } from '../backlog/target-project.ts';
import { taskTitle } from '../backlog/tasks.ts';
import { DelayedActionButton } from '../DelayedActionButton.tsx';
import { errorMessage } from '../format.ts';
import { Help } from '../Help.tsx';
import { IntegrationHold } from '../integrations/IntegrationHold.tsx';
import { useIntegrations } from '../integrations/context.ts';
import { QuotaProposalNotice } from '../QuotaProposalNotice.tsx';
import { formatPercent } from '../settings/planning.ts';
import { readStored } from '../storage.ts';
import { useStore } from '../store.tsx';
import {
  BOARD_COLUMNS,
  cardAsks,
  cardGestures,
  cardStep,
  cardWhy,
  COLUMN_RULES,
  columnCount,
  elapsed,
  heldEntry,
  historyTime,
  isBlank,
  isMovable,
  KIND_WORDS,
  stepOrders,
  type BoardColumn,
  type CardAction,
} from './pipeline-model.ts';
import { OtherMachines } from './OtherMachines.tsx';
import { UnanalyzedLine } from './UnanalyzedLine.tsx';

// [SPEC-PL-10] The columns of the Pipeline screen as the mockup draws them: a title and a count, the rule that brings a
// card in, compact cards (project, name, what the card waits for), and under the cards what the column explains.

type Colors = ReadonlyMap<string, string>;
const dot = (color: string | undefined): CSSProperties => ({ '--c': color ?? 'var(--faint)' }) as CSSProperties;

const REVIEW_GESTURES: ReadonlySet<CardAction> = new Set(['validate', 'session', 'dismiss']);

const NOTES: Partial<Record<BoardColumn, string>> = {
  analysis: 'Chaque tâche créée est analysée aussitôt : sous-tâches, prérequis de chacune, questions.',
  answer:
    'Choisis une tâche : ses questions et de quoi y répondre s’ouvrent sous les colonnes. « Plus tard » : les actions qu’une étape précédente doit d’abord rendre possibles, rien à faire d’ici là. Chaque réponse débloque aussitôt sa sous-tâche : elle part à la première place libre, ou à l’heure posée de sa tâche, à son tour si une session est imposée.',
  queue:
    'Une heure posée part à son heure si une place est libre, sinon en tête de file. Une session imposée prend les tâches de son epic dans l’ordre, sous-tâche par sous-tâche. Glisser une carte pour passer devant.',
  validate:
    'Une sous-tâche terminée libère aussitôt la suite ; la relecture ne bloque que si la tâche la demande, comme une étape d’epic. La session d’une sous-tâche se ferme à la fin de son travail : son résumé passe à la sous-tâche suivante, son journal reste dans l’historique de la tâche. Les sessions ouvertes à la main n’apparaissent pas ici.',
};

/** What a column explains, opened from its title: the rule that brings a card in, then what happens to it. */
function columnHelp(column: BoardColumn): string {
  const rule = COLUMN_RULES[column];
  const note = NOTES[column];
  const first = `${rule.charAt(0).toUpperCase()}${rule.slice(1)}.`;
  return note === undefined ? first : `${first} ${note}`;
}

function Card({
  card,
  queue,
  picked,
  color,
  now,
  decisions,
  onPick,
  onAct,
  onDropOn,
}: {
  card: PipelineCard;
  queue: readonly PipelineCard[];
  picked: boolean;
  color: string | undefined;
  now: number;
  decisions: readonly PendingQuestion[];
  onPick: (taskId: string) => void;
  onAct: (card: PipelineCard, action: CardAction) => void;
  /** A card dragged from `dragged` and dropped on this one: it goes in front of it. */
  onDropOn: (dragged: string, target: string) => void;
}) {
  // [SPEC-PL-7] What holds the integration or the update of the copy now, instead of the reason of the last attempt.
  // A task that waits for an answer has it in its panel, with its gestures.
  const pending = useIntegrations().pending;
  const waiting = card.column === 'answer' ? undefined : heldEntry(card, pending);
  const updating = card.copyUpdate !== undefined;
  const movable = isMovable(card);
  const steps = movable && card.taskId !== null ? stepOrders(queue, card.taskId) : { up: null, down: null };
  const why = cardWhy(card, now);
  const asks = card.column === 'answer' ? cardAsks(card, decisions) : [];
  const step = cardStep(card);
  const working = card.column === 'running' && !card.byHand && !updating;
  // The buttons of the column « À valider » are always there; a card elsewhere shows its gestures once it is picked.
  // The block already has « Valider », and the session that resolves the conflicts.
  const gestures = cardGestures(card).filter(
    (gesture) => waiting === undefined || gesture.action !== (updating ? 'session' : 'validate'),
  );
  const always = card.column === 'validate' ? gestures.filter((gesture) => REVIEW_GESTURES.has(gesture.action)) : [];
  const shown = card.column === 'answer' ? [] : picked ? gestures : always;
  return (
    <li
      className={`pl-card${picked ? ' selected' : ''}${card.column === 'running' || card.byHand ? ' run' : ''}${movable ? ' movable' : ''}${card.optional ? ' optional' : ''}`}
      data-wait={card.waits}
      title={`${card.label === '' ? '' : `${card.label} · `}${card.title}`}
      draggable={movable}
      onDragStart={(event) => {
        if (card.taskId === null) return;
        event.dataTransfer.setData('text/plain', card.taskId);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={movable ? (event) => event.preventDefault() : undefined}
      onDrop={
        movable
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (card.taskId !== null) onDropOn(event.dataTransfer.getData('text/plain'), card.taskId);
            }
          : undefined
      }
    >
      <div className="pl-r1">
        <span className="pl-dot" style={dot(color)} aria-hidden="true" />
        {card.byHand ? <span className="pl-hand">à la main</span> : <span className="pl-id">{card.label}</span>}
        {card.taskId === null ? (
          <span className="pl-trunc">{card.title}</span>
        ) : (
          <button type="button" className="pl-name pl-trunc" onClick={() => onPick(card.taskId as string)}>
            {card.title}
          </button>
        )}
        {card.byHand && card.progress != null ? (
          <span className="pl-faint pl-end">
            {card.progress.done}/{card.progress.total}
          </span>
        ) : null}
        {movable && (steps.up !== null || steps.down !== null) ? (
          <span className="pl-steps">
            {steps.up === null ? null : (
              <button type="button" title="Passer devant la carte précédente" onClick={() => onAct(card, 'up')}>
                ▲<span className="sr-only"> Monter</span>
              </button>
            )}
            {steps.down === null ? null : (
              <button type="button" title="Passer derrière la carte suivante" onClick={() => onAct(card, 'down')}>
                ▼<span className="sr-only"> Descendre</span>
              </button>
            )}
          </span>
        ) : null}
      </div>
      {/* The title is the one the task has in the Liste and the Carte; the sub-task comes under it. */}
      {step === null ? null : (
        <div className="pl-r2">
          <span className="pl-trunc" title={card.subtask?.title}>
            {step}
          </span>
        </div>
      )}
      {/* An optional review says no more: the heading over the group already says what it is. */}
      {card.byHand ? null : working ? (
        <div className="pl-r2">
          {card.agent == null ? null : <span className={`pl-agent ${card.agent}`}>{card.agent}</span>}
          {card.model == null || card.model === '' ? null : <span className="pl-faint">{card.model}</span>}
          {card.progress == null ? null : (
            <>
              <span className="pl-bar" aria-hidden="true">
                <i style={{ width: `${Math.round((card.progress.done / card.progress.total) * 100)}%` }} />
              </span>
              <span className="pl-faint">
                {card.progress.done}/{card.progress.total}
              </span>
            </>
          )}
          <span className="pl-faint pl-end">{elapsed(now - card.at)}</span>
        </div>
      ) : waiting !== undefined ? (
        <IntegrationHold copy={waiting.copy} run={waiting.run} since={waiting.since} />
      ) : asks.length > 0 ? (
        asks.map(({ question }) => (
          <div key={question.id} className="pl-r2" title={question.text}>
            <span className="pl-why w">{KIND_WORDS[question.kind]}</span>
            <span className="pl-trunc">{taskTitle(question.text)}</span>
          </div>
        ))
      ) : card.optional ? null : (
        <div className="pl-r2">
          <span className={`pl-why${updating ? '' : ' pl-trunc'} ${why.tone}`} title={why.text}>
            {why.text}
          </span>
        </div>
      )}
      {card.column === 'queue' && card.taskId !== null ? (
        <QuotaProposalNotice subject={{ taskId: card.taskId }} className="in-card" reasonShown />
      ) : null}
      {shown.length === 0 ? null : (
        <div className="pl-r3">
          {shown.map((gesture) => (
            <button
              key={gesture.action}
              type="button"
              className={gesture.primary ? 'btn sm primary' : 'btn sm'}
              onClick={() => onAct(card, gesture.action)}
            >
              {card.column === 'validate' && gesture.action === 'session' ? 'Relire' : gesture.label}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

/** « Nouvelle tâche… ⏎ »: the line of the column Analyse. A task created here is analysed at once. */
function NewTaskLine({ projectId }: { projectId: string | null }) {
  const { projects, createTask } = useStore();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stored = projectId === null ? readStored(TARGET_KEY) : projectId;
  const target = projects.find((project) => project.id === stored) ?? null;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (text.trim() === '' || busy) return;
    if (target === null) {
      setError('Choisis un projet (un onglet de projet, ou « Projet cible » de la liste) pour créer une tâche.');
      return;
    }
    setBusy(true);
    setError(null);
    createTask(target.id, text.trim())
      .then(() => setText(''))
      .catch((cause: unknown) => setError(errorMessage(cause, 'Ajout impossible')))
      .finally(() => setBusy(false));
  };
  return (
    <form className="pl-new" onSubmit={submit}>
      <input
        aria-label="Nouvelle tâche"
        placeholder="Nouvelle tâche…"
        title={target === null ? 'Aucun projet cible' : `Dans ${target.name}`}
        value={text}
        disabled={busy}
        onChange={(event) => setText(event.target.value)}
      />
      <span className="pl-faint" aria-hidden="true">
        ⏎
      </span>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function History({
  title,
  lines,
  now,
  aside,
}: {
  title: string;
  lines: readonly PipelineHistoryLine[];
  now: number;
  aside?: ReactNode;
}) {
  if (lines.length === 0) return null;
  return (
    <>
      <div className="pl-sec">
        {title}
        {aside}
      </div>
      {lines.map((line, index) => (
        <div key={`${line.at}-${line.label}-${index}`} className="pl-hist" title={line.text}>
          <span>{historyTime(line.at, now)}</span>
          <span className="pl-trunc">
            <span className="pl-id">{line.label}</span> {line.text}
          </span>
        </div>
      ))}
    </>
  );
}

/** « Plus tard »: the actions other steps have to make possible first, in no count; one opens its task below. */
function Later({ items, onPick }: { items: readonly PendingQuestion[]; onPick: (taskId: string) => void }) {
  if (items.length === 0) return null;
  return (
    <>
      <div className="pl-sec">
        Plus tard<span className="pl-end">{items.length}</span>
      </div>
      {items.map(({ question }) => (
        <div key={question.id} className="pl-hist" title={question.text}>
          <span>{question.taskId.slice(0, 4)}</span>
          <button type="button" className="pl-name pl-trunc" onClick={() => onPick(question.taskId)}>
            {taskTitle(question.text)}
          </button>
        </div>
      ))}
    </>
  );
}

function Places({ view, colors }: { view: PipelineView; colors: Colors }) {
  const rows = [
    { key: 'machine', name: 'machine', used: view.places.machine.used, max: view.places.machine.max, color: undefined },
    ...view.places.projects.map((project) => ({
      key: project.projectId,
      name: project.name,
      used: project.used,
      max: project.max,
      color: colors.get(project.projectId),
    })),
  ];
  return (
    <>
      <div className="pl-sec">Places occupées</div>
      {rows.map((row) => (
        <div key={row.key} className="pl-place">
          <span
            className={row.color === undefined ? undefined : 'pl-proj'}
            style={row.color === undefined ? undefined : dot(row.color)}
          >
            {row.name}
          </span>
          <span className="pl-bar" aria-hidden="true">
            <i
              className={row.max > 0 && row.used >= row.max ? 'full' : undefined}
              style={{ width: `${row.max === 0 ? 0 : Math.min(100, Math.round((row.used / row.max) * 100))}%` }}
            />
          </span>
          <span className="pl-faint pl-num">
            {row.used}/{row.max}
          </span>
        </div>
      ))}
      {view.nextPlace === null ? null : <p className="pl-note">Prochaine place : {view.nextPlace}.</p>}
    </>
  );
}

function Ceilings({ view }: { view: PipelineView }) {
  const { machine, projects, quotaPercent } = view.places;
  const caps = [`machine ${machine.max}`, ...projects.map((p) => `${p.name} ${p.max}`)];
  if (quotaPercent !== undefined) caps.push(`quota ${formatPercent(quotaPercent)} %`);
  return (
    <>
      <div className="pl-sec">
        <Help text="Sessions ouvertes à la main comprises (Réglages : Planificateur, Planification).">Plafonds</Help>
      </div>
      <p className="pl-note">{caps.join(' · ')}</p>
    </>
  );
}

export function Column({
  column,
  view,
  now,
  colors,
  projectId,
  pickedTask,
  onPick,
  onAct,
  onDismissAll,
  onDropOn,
  onDropEnd,
}: {
  column: BoardColumn;
  view: PipelineView;
  now: number;
  colors: Colors;
  projectId: string | null;
  pickedTask: string | null;
  onPick: (taskId: string) => void;
  onAct: (card: PipelineCard, action: CardAction) => void;
  /** « Tout classer »: the optional reviews shown, by the id of their sub-task. */
  onDismissAll: (subtaskIds: string[]) => void;
  onDropOn: (dragged: string, target: string) => void;
  onDropEnd: (dragged: string) => void;
}) {
  const cards = view.columns[column];
  const queue = view.columns.queue;
  const label = PIPELINE_COLUMN_LABELS[column];
  const waiting = columnCount(view, column);
  const count = column === 'running' ? `${waiting}/${view.places.machine.max}` : String(waiting);
  const done = column === 'validate' ? view.columns.done : [];
  const optional = cards.filter((card) => card.optional);
  const blank = isBlank(view, column);
  const list = (shown: readonly PipelineCard[]): ReactNode =>
    shown.length === 0 ? null : (
      <ul className="pl-cards">
        {shown.map((card) => (
          <Card
            key={card.key}
            card={card}
            queue={queue}
            picked={card.taskId !== null && card.taskId === pickedTask}
            color={colors.get(card.projectId)}
            now={now}
            decisions={view.decisions}
            onPick={onPick}
            onAct={onAct}
            onDropOn={onDropOn}
          />
        ))}
      </ul>
    );
  return (
    <section
      className={blank ? 'pl-col blank' : 'pl-col'}
      data-column={column}
      aria-label={label}
      onDragOver={column === 'queue' ? (event) => event.preventDefault() : undefined}
      onDrop={
        column === 'queue'
          ? (event) => {
              event.preventDefault();
              onDropEnd(event.dataTransfer.getData('text/plain'));
            }
          : undefined
      }
    >
      <header className="pl-ph">
        <h3>
          <Help text={columnHelp(column)}>{label}</Help>
        </h3>
        <span className={(column === 'answer' || column === 'validate') && waiting > 0 ? 'pl-cnt w' : 'pl-cnt'}>
          {count}
        </span>
      </header>
      <div className="pl-pb">
        {column === 'analysis' && view.analysisWaiting != null ? (
          <p className="pl-note pl-hold" role="status">
            Analyses en attente : {analysisWaitingText(view.analysisWaiting)}
          </p>
        ) : null}
        {column === 'analysis' ? <UnanalyzedLine projectId={projectId} /> : null}
        {list(cards.filter((card) => !card.optional))}
        {optional.length === 0 ? null : (
          <div className="pl-sec">
            Relectures facultatives<span className="pl-end">{optional.length}</span>
            {/* Nothing brings a review back: the click can be undone for five seconds, as for a deletion. */}
            {optional.length < 2 ? null : (
              <DelayedActionButton
                className="btn sm"
                title="Retire ces relectures facultatives de la colonne ; ce qui attend ta validation reste"
                onAction={() =>
                  onDismissAll(optional.flatMap((card) => (card.subtask === null ? [] : [card.subtask.id])))
                }
              >
                Tout classer
              </DelayedActionButton>
            )}
          </div>
        )}
        {list(optional)}
        {column === 'analysis' ? <NewTaskLine projectId={projectId} /> : null}
        {column === 'analysis' ? (
          <History title="Dernières analyses" lines={view.recentAnalyses ?? []} now={now} />
        ) : null}
        {column === 'answer' ? <Later items={view.decisions.filter(isLater)} onPick={onPick} /> : null}
        {column === 'answer' ? (
          <History title="Répondues aujourd’hui" lines={view.answeredToday ?? []} now={now} />
        ) : null}
        {column === 'running' ? (
          <>
            <Places view={view} colors={colors} />
            <OtherMachines />
            <Ceilings view={view} />
          </>
        ) : null}
        {column === 'validate' ? (
          <>
            <History
              title="Terminées 48 h"
              lines={done.map((card) => ({
                at: card.at,
                label: card.label,
                text: card.title,
              }))}
              now={now}
              aside={<span className="pl-end">{done.length}</span>}
            />
          </>
        ) : null}
      </div>
    </section>
  );
}

export { BOARD_COLUMNS };
