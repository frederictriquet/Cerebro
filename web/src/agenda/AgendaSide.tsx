import { useState, type ReactNode } from 'react';
import type { AgendaCalendar } from '../../../shared/agenda.ts';
import { useAsyncAction } from '../async-action.ts';
import { dragAttributes, type DragHandlers, type PlannableRow } from './drop-model.ts';
import { dayTitle, todoKey } from './grid-model.ts';
import { addMonths, startOfMonth, type Period } from './period.ts';
import { feedState, miniMonth, type EntryRow, type TemplateRow, type TodoRow } from './side-model.ts';

// [SPEC-AG-6] The left column of the Agenda screen: the mini-calendar, the agendas (the Outlook feed of the machine), the
// tasks that can be put on the grid, the to-do list, the recurring models, what comes next and what was not launched.
// It reads the week that is gone and the days to come whatever period the screen shows. A task to plan and a to-do item
// can be dragged to the grid.

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="as-section" aria-label={title}>
      <h3 className="as-title">
        {title}
        {count === undefined ? null : <span className="as-count">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

function MiniCalendar({
  period,
  now,
  onPickDay,
}: {
  period: Pick<Period, 'anchor' | 'from' | 'to'>;
  now: number;
  onPickDay: (day: number) => void;
}) {
  // The month of the day the screen is on; the arrows browse from there, and the screen resets them (its `key`).
  const [shift, setShift] = useState(0);
  const month = miniMonth(addMonths(period.anchor, shift), period, now);
  return (
    <div className="as-mini" role="group" aria-label="Mini-calendrier">
      <div className="as-mini-head">
        <button
          type="button"
          className="icon-btn"
          aria-label="Mois affiché précédent"
          title="Mois affiché précédent"
          onClick={() => setShift(shift - 1)}
        >
          ‹
        </button>
        <strong className="as-mini-title">{month.title}</strong>
        <button
          type="button"
          className="icon-btn"
          aria-label="Mois affiché suivant"
          title="Mois affiché suivant"
          onClick={() => setShift(shift + 1)}
        >
          ›
        </button>
      </div>
      <div className="as-mini-days">
        {month.weekdays.map((initial, index) => (
          <span key={index} className="as-mini-weekday" aria-hidden="true">
            {initial}
          </span>
        ))}
        {month.days.map((day) => (
          <button
            key={day.day}
            type="button"
            className={`as-mini-day${day.inMonth ? '' : ' outside'}${day.today ? ' today' : ''}${day.inPeriod ? ' in-period' : ''}`}
            aria-label={dayTitle(day.day)}
            aria-current={day.today ? 'date' : undefined}
            onClick={() => onPickDay(day.day)}
          >
            {day.date}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The entries of a section: a click goes to the entry. With `onRunNow`, a row that belongs to an item also has
 * « Lancer maintenant » ([SPEC-AG-3]: an occurrence that was not launched is started by the owner); a refusal is
 * written under the rows.
 */
function Rows({
  rows,
  empty,
  onGoTo,
  onRunNow,
}: {
  rows: EntryRow[];
  empty: string;
  onGoTo: (key: string, at: number) => void;
  onRunNow?: (itemId: string) => Promise<void>;
}) {
  const launch = useAsyncAction((itemId: string) => onRunNow?.(itemId) ?? Promise.resolve(), {
    fallback: 'Lancement impossible',
  });
  if (rows.length === 0) return <p className="empty-hint as-empty">{empty}</p>;
  return (
    <>
      <ul className="as-rows">
        {rows.map((row) => (
          <li key={row.key} className={onRunNow !== undefined && row.itemId !== null ? 'as-acting' : undefined}>
            <button
              type="button"
              className={`as-row ${row.tone}`}
              title={row.meta === '' ? row.title : `${row.title} · ${row.meta}`}
              onClick={() => onGoTo(row.key, row.at)}
            >
              <span className="as-when">{row.when}</span>
              <span className="as-name">{row.title}</span>
              {row.meta === '' ? null : <span className="as-meta">{row.meta}</span>}
            </button>
            {onRunNow === undefined || row.itemId === null ? null : (
              <button
                type="button"
                className="btn as-act"
                disabled={launch.busy}
                title={`Démarre « ${row.title} » tout de suite`}
                onClick={() => void launch.run(row.itemId!)}
              >
                Lancer maintenant
              </button>
            )}
          </li>
        ))}
      </ul>
      {launch.error === null ? null : (
        <p className="form-error as-failure" role="alert">
          {launch.error}
        </p>
      )}
    </>
  );
}

export function AgendaSide({
  period,
  now,
  calendar,
  ready,
  failure,
  templates,
  upcoming,
  missed,
  plannable,
  todos,
  todosFailure,
  drag,
  onPickDay,
  onGoTo,
  onEdit,
  onRunNow,
  onPlanTask,
}: {
  period: Pick<Period, 'anchor' | 'from' | 'to'>;
  now: number;
  /** What the last reading says of the Outlook feed; null before the first. */
  calendar: AgendaCalendar | null;
  /** The reading that holds the models, what comes next and what was missed has been read. */
  ready: boolean;
  /** That reading failed (the sections that hang on it say so). */
  failure: string | null;
  templates: TemplateRow[];
  upcoming: EntryRow[];
  missed: EntryRow[];
  /** The tasks of the backlog that can be put on the grid: dragged there, or opened in the editor by a click. */
  plannable: PlannableRow[];
  /** The to-do list of the machine; null before it is read. */
  todos: TodoRow[] | null;
  todosFailure: string | null;
  /** What a row carries when it is dragged to the grid; without it nothing can be dragged. */
  drag?: DragHandlers;
  onPickDay: (day: number) => void;
  onGoTo: (key: string, at: number) => void;
  /** A model of the list opens in the editor. */
  onEdit: (itemId: string) => void;
  /** « Lancer maintenant » of a row of « Non lancées »; rejects with the message to show. */
  onRunNow: (itemId: string) => Promise<void>;
  /** A task of « Planifiables » is clicked: the editor opens on it, at the next hour. */
  onPlanTask: (taskId: string) => void;
}) {
  const feed = feedState(calendar);
  // Never read, and refused: the message stands where the three sections that hang on that reading would be.
  const hung = !ready && failure !== null;
  const wait = (children: ReactNode): ReactNode =>
    ready ? children : <p className="empty-hint as-empty">Chargement…</p>;
  return (
    <aside className="agenda-side" aria-label="Colonne de gauche de l’agenda">
      <MiniCalendar key={startOfMonth(period.anchor)} period={period} now={now} onPickDay={onPickDay} />
      <Section title="Agendas">
        <div className="as-feed">
          <span className="as-swatch" aria-hidden="true" />
          <span className="as-name">Outlook</span>
          <span className={`as-note${feed.problem ? ' form-error' : ''}`} title={feed.title ?? undefined}>
            {feed.text}
          </span>
        </div>
      </Section>
      {failure === null ? null : (
        <p className="form-error as-failure" role="alert">
          Lecture de la colonne impossible : {failure}
        </p>
      )}
      {hung ? null : (
        <Section title="Planifiables" count={ready ? plannable.length : undefined}>
          {wait(
            plannable.length === 0 ? (
              <p className="empty-hint as-empty">Aucune tâche autonome à planifier.</p>
            ) : (
              <ul className="as-rows">
                {plannable.map((row) => (
                  <li key={row.id} {...dragAttributes({ kind: 'task', id: row.id }, drag)}>
                    <button
                      type="button"
                      className="as-row plannable"
                      title={`${row.title}${row.meta === '' ? '' : ` · ${row.meta}`} : glisser dans la grille, ou cliquer pour choisir l’heure`}
                      onClick={() => onPlanTask(row.id)}
                    >
                      <span className="as-name">{row.title}</span>
                      {row.meta === '' ? null : <span className="as-meta">{row.meta}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            ),
          )}
        </Section>
      )}
      <Section title="Ma todo-list" count={todos?.filter((todo) => !todo.done).length}>
        {todosFailure === null ? null : (
          <p className="form-error as-failure" role="alert">
            Lecture de la todo-list impossible : {todosFailure}
          </p>
        )}
        {todos === null ? (
          todosFailure === null ? (
            <p className="empty-hint as-empty">Chargement…</p>
          ) : null
        ) : todos.length === 0 ? (
          <p className="empty-hint as-empty">Aucune tâche.</p>
        ) : (
          <ul className="as-rows">
            {todos.map((todo) => (
              <li key={todo.id} {...dragAttributes(todo.done ? null : { kind: 'todo', id: todo.id }, drag)}>
                {todo.at === null ? (
                  <div className={`as-row todo${todo.done ? ' past' : ''}`}>
                    <span className="as-name">{todo.text}</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`as-row todo${todo.done ? ' past' : ''}`}
                    title={`${todo.text} · ${todo.placed}`}
                    onClick={() => onGoTo(todoKey(todo), todo.at!)}
                  >
                    <span className="as-name">{todo.text}</span>
                    <span className="as-meta">{todo.placed}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {hung ? null : (
        <Section title="Modèles récurrents" count={ready ? templates.length : undefined}>
          {wait(
            templates.length === 0 ? (
              <p className="empty-hint as-empty">Aucun modèle récurrent.</p>
            ) : (
              <ul className="as-rows">
                {templates.map((template) => (
                  <li key={template.id}>
                    {template.problem === null ? (
                      <button
                        type="button"
                        className={`as-row template${template.enabled ? '' : ' past'}`}
                        title={`Modifier « ${template.title} »`}
                        onClick={() => onEdit(template.id)}
                      >
                        <span className="as-name">{template.title}</span>
                        <span className="as-meta">
                          {template.when}
                          {template.enabled ? '' : ' · désactivé'}
                        </span>
                      </button>
                    ) : (
                      <div className="as-row template past" title={template.title}>
                        <span className="as-name">{template.title}</span>
                        <span className="as-meta">
                          Illisible : {template.problem}
                          {template.enabled ? '' : ' · désactivé'}
                        </span>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ),
          )}
        </Section>
      )}
      {hung ? null : (
        <Section title="À venir" count={ready ? upcoming.length : undefined}>
          {wait(<Rows rows={upcoming} empty="Rien dans les trois jours à venir." onGoTo={onGoTo} />)}
        </Section>
      )}
      {hung ? null : (
        <Section title="Non lancées" count={ready ? missed.length : undefined}>
          {wait(
            <Rows rows={missed} empty="Aucune exécution manquée cette semaine." onGoTo={onGoTo} onRunNow={onRunNow} />,
          )}
        </Section>
      )}
    </aside>
  );
}
