import { Fragment, type ReactNode } from 'react';
import { MOVABLE_STATUSES, type LabelledItem, type ScheduledRunStatus } from '../../../shared/scheduled.ts';
import { DEFAULT_PLANNED_MINUTES } from '../../../shared/todos.ts';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { href } from '../route.ts';
import { runFacts, sessionFacts, todoFacts, type FoldedGroup, type GridItem, type GridTone } from './grid-model.ts';
import { meetingFacts } from './model.ts';
import { Help } from '../Help.tsx';

// [SPEC-AG-6] The inspector of the Agenda screen: what the picked entry says. A meeting is read from the calendar of the
// machine, so it is read-only; a run says when it is due and how it went, and offers to change its item, to start it
// now, to confirm or to skip it; a to-do item says where it was placed and offers to take it off the grid; a session
// that no item started says who it is and from when to when it was active.

/** What the inspector asks of the screen; each rejects with the message to show beside the button. */
export interface InspectorActions {
  edit: (item: LabelledItem) => void;
  runNow: (itemId: string) => Promise<void>;
  skip: (runId: string) => Promise<void>;
  confirm: (runId: string) => Promise<void>;
  /** Takes a to-do item off the grid. */
  unplace: (todoId: string) => Promise<void>;
  /** Gives a placed to-do item another length, in minutes. */
  resize: (todoId: string, minutes: number) => Promise<void>;
}

/** The lengths a placed to-do item is offered, in minutes. */
export const TODO_LENGTHS = [15, 30, 45, 60, 90, 120] as const;

const PILL: Record<GridTone, string> = {
  meeting: 'status idle',
  planned: 'status idle',
  running: 'status running',
  validate: 'status waiting',
  done: 'task-status done',
  missed: 'status exited',
  failed: 'status failed',
  muted: 'status exited',
  todo: 'status idle',
  session: 'status idle',
};

function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="space-facts">
      {rows.map(([name, value]) =>
        value === null ? null : (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </Fragment>
        ),
      )}
    </dl>
  );
}

function MeetingDetail({ item, now, leadMs }: { item: GridItem; now: number; leadMs: number }) {
  if (item.source.kind !== 'meeting') return null;
  const facts = meetingFacts(item.source.event, now, leadMs);
  return (
    <aside className="space-inspector" aria-label="Réunion">
      <div className="space-inspector-head">
        <strong>{facts.title}</strong>
        {facts.phase === null ? null : (
          <span className={`pill status ${facts.phase.tone === 'current' ? 'running' : 'waiting'}`}>
            {facts.phase.label}
          </span>
        )}
      </div>
      <Facts
        rows={[
          ['Jour', facts.day],
          ['Horaire', facts.hours],
          ['Durée', facts.duration],
          ['Lieu', facts.place],
          ['Rappel', facts.reminder],
        ]}
      />
      <p className="state-note">Réunion lue dans l’agenda Outlook de la machine : lecture seule.</p>
    </aside>
  );
}

function RunActions({
  runId,
  status,
  scheduled,
  actions,
}: {
  runId: string;
  status: ScheduledRunStatus;
  scheduled: LabelledItem | null;
  actions: InspectorActions;
}) {
  const act = useAsyncAction((fn: () => Promise<void>) => fn(), { fallback: 'Action impossible' });
  const readable = scheduled !== null && scheduled.problem === null;
  return (
    <>
      <div className="ae-actions">
        {readable ? (
          <button type="button" className="btn" disabled={act.busy} onClick={() => actions.edit(scheduled)}>
            Modifier l’élément
          </button>
        ) : null}
        {readable ? (
          <button
            type="button"
            className="btn"
            disabled={act.busy || !scheduled.enabled}
            title="Démarre une exécution de cet élément tout de suite, hors de sa récurrence"
            onClick={() => void act.run(() => actions.runNow(scheduled.id))}
          >
            Lancer maintenant
          </button>
        ) : null}
        {status === 'waiting-confirm' ? (
          <button
            type="button"
            className="btn primary"
            disabled={act.busy}
            onClick={() => void act.run(() => actions.confirm(runId))}
          >
            Confirmer le lancement
          </button>
        ) : null}
        {MOVABLE_STATUSES.includes(status) ? (
          <button
            type="button"
            className="btn danger-ghost"
            disabled={act.busy}
            title="Cette occurrence ne part pas ; les suivantes restent"
            onClick={() => void act.run(() => actions.skip(runId))}
          >
            Sauter cette exécution
          </button>
        ) : null}
      </div>
      {act.error === null ? null : (
        <p className="form-error" role="alert">
          {act.error}
        </p>
      )}
    </>
  );
}

function RunDetail({ item, now, actions }: { item: GridItem; now: number; actions: InspectorActions }) {
  if (item.source.kind !== 'run') return null;
  const { occurrence, item: scheduled, project } = item.source;
  const facts = runFacts(occurrence, scheduled, project, now);
  return (
    <aside className="space-inspector" aria-label="Exécution">
      <div className="space-inspector-head">
        <strong>{facts.title}</strong>
        <span className={`pill ${PILL[item.tone]}`}>{facts.status}</span>
      </div>
      {facts.problem === null ? null : (
        <p className="form-error" role="alert">
          Cet élément ne peut plus être planifié : {facts.problem}
        </p>
      )}
      <Facts
        rows={[
          ['Élément', facts.kind],
          ['Projet', facts.project],
          ['Prévue', facts.due],
          ['Déplacée de', facts.movedFrom],
          ['Début', facts.started],
          ['Fin', facts.finished],
          ['Durée', facts.duration],
          ['Motif', facts.reason],
          ['Résumé', facts.summary],
          [
            'Session',
            facts.sessionId === null ? null : (
              <a href={href(`#/s/${facts.sessionId}`)} title="Ouvrir la session de cette exécution">
                Ouvrir la session
              </a>
            ),
          ],
        ]}
      />
      <RunActions runId={occurrence.id} status={occurrence.status} scheduled={scheduled} actions={actions} />
    </aside>
  );
}

function TodoActions({
  todoId,
  minutes,
  actions,
}: {
  todoId: string;
  minutes: number | null | undefined;
  actions: InspectorActions;
}) {
  const act = useAsyncAction((fn: () => Promise<void>) => fn(), { fallback: 'Action impossible' });
  return (
    <>
      <div className="ae-field">
        <span className="field-label">Changer la durée</span>
        <div className="ae-control">
          <ChoiceGroup
            compact
            label="Durée de la tâche"
            value={String(minutes ?? DEFAULT_PLANNED_MINUTES)}
            disabled={act.busy}
            options={TODO_LENGTHS.map((length) => ({ value: String(length), label: `${length} min` }))}
            onChange={(value) => void act.run(() => actions.resize(todoId, Number(value)))}
          />
        </div>
      </div>
      <div className="ae-actions">
        <button
          type="button"
          className="btn"
          disabled={act.busy}
          title="La tâche reste dans la todo-list, sans heure"
          onClick={() => void act.run(() => actions.unplace(todoId))}
        >
          Retirer de la grille
        </button>
      </div>
      {act.error === null ? null : (
        <p className="form-error" role="alert">
          {act.error}
        </p>
      )}
    </>
  );
}

function TodoDetail({ item, now, actions }: { item: GridItem; now: number; actions: InspectorActions }) {
  if (item.source.kind !== 'todo') return null;
  const facts = todoFacts(item.source.todo, now);
  return (
    <aside className="space-inspector" aria-label="Tâche à faire">
      <div className="space-inspector-head">
        <strong>
          <Help text="Élément de la todo-list de cette machine, placé dans la grille.">{facts.text}</Help>
        </strong>
        <span className={`pill ${item.source.todo.done ? 'task-status done' : PILL.todo}`}>{facts.state}</span>
      </div>
      <Facts
        rows={[
          ['Jour', facts.day],
          ['Horaire', facts.hours],
          ['Durée', facts.duration],
        ]}
      />
      <TodoActions todoId={item.source.todo.id} minutes={item.source.todo.plannedMinutes} actions={actions} />
    </aside>
  );
}

function SessionDetail({ item, now }: { item: GridItem; now: number }) {
  if (item.source.kind !== 'session') return null;
  const facts = sessionFacts(item.source.session, item.source.project, now);
  return (
    <aside className="space-inspector" aria-label="Session">
      <div className="space-inspector-head">
        <strong>
          <Help text="Session qu’aucun élément planifié n’a lancée (la file, un epic ou un lancement à la main) : elle est dessinée de son démarrage à sa dernière activité.">
            {facts.title}
          </Help>
        </strong>
        <span className={`pill ${PILL.session}`}>{facts.state}</span>
      </div>
      <Facts
        rows={[
          ['Projet', facts.project],
          ['Agent', facts.agent],
          ['Modèle', facts.model],
          ['Epic', facts.epic],
          ['Démarrée', facts.started],
          ['Dernière activité', facts.lastActivity],
          ['Durée', facts.duration],
          [
            'Session',
            <a key="open" href={href(`#/s/${facts.id}`)} title="Ouvrir cette session">
              Ouvrir la session
            </a>,
          ],
        ]}
      />
    </aside>
  );
}

/** [SPEC-AG-6] The entries that a « +N » of the grid folds: each opens in the inspector. */
export function FoldedList({ group, onPick }: { group: FoldedGroup; onPick: (key: string) => void }) {
  return (
    <aside className="space-inspector" aria-label="Entrées regroupées">
      <h3>{group.title}</h3>
      <ul className="ag-folded">
        {group.items.map((item) => (
          <li key={item.key}>
            <button type="button" aria-label={item.label} title={item.label} onClick={() => onPick(item.key)}>
              <span className="ag-folded-hour">{item.at}</span>
              <span>{item.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

export function AgendaInspector({
  item,
  now,
  leadMs,
  actions,
}: {
  item: GridItem | null;
  now: number;
  leadMs: number;
  actions: InspectorActions;
}) {
  if (item === null)
    return (
      <aside className="space-inspector" aria-label="Détail">
        <p className="empty-hint">Choisir une entrée de l’agenda pour la détailler.</p>
      </aside>
    );
  switch (item.source.kind) {
    case 'meeting':
      return <MeetingDetail item={item} now={now} leadMs={leadMs} />;
    case 'run':
      return <RunDetail item={item} now={now} actions={actions} />;
    case 'todo':
      return <TodoDetail item={item} now={now} actions={actions} />;
    case 'session':
      return <SessionDetail item={item} now={now} />;
  }
}
