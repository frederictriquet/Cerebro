import { useMemo, useState, type Ref } from 'react';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useEpicRuns } from '../epic-runs.ts';
import { needsAttention } from '../format.ts';
import { useIntegrations } from '../integrations/context.ts';
import type { PipelineState } from '../pipeline/usePipeline.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import {
  ATTENTION_FILTERS,
  attentionFilterCounts,
  attentionItems,
  filterAttentionItems,
  isBlocking,
  type AttentionFilter,
  type AttentionItem,
} from '../attention-items.ts';
import { AttentionRow } from './AttentionRow.tsx';
import { IntegrationRow } from './IntegrationRow.tsx';
import { TaskRow } from './TaskRow.tsx';
import { useWaiting } from './useWaiting.ts';
import './attention.css';

const FILTER_LABEL: Record<AttentionFilter, string> = { all: 'Tout', questions: 'Bloquées', reviews: 'Terminées' };
const EMPTY_HINT: Record<AttentionFilter, string> = {
  all: 'Rien à traiter.',
  questions: 'Rien de bloqué.',
  reviews: 'Aucune session terminée à voir.',
};

/**
 * [SPEC-UI-3] « À traiter » panel, shared by the bell and the home, the one list of what waits for the owner: the held
 * integrations, every session the single count includes and what the tasks ask, blocking ones first then from the
 * oldest to the newest, with the direct answers of each kind and the filters Tout, Bloquées and Terminées.
 */
export function AttentionPanel({
  activeSessionId = null,
  onNavigate,
  projectId = null,
  pipeline,
  filter: controlledFilter,
  onFilterChange,
  variant = 'popover',
  panelRef,
}: {
  activeSessionId?: string | null;
  onNavigate?: () => void;
  /** The home of a project lists the items of that project only; the bell and the home of « Tous » list them all. */
  projectId?: string | null;
  /** The Pipeline of the same scope: what its tasks ask is answered here. */
  pipeline: PipelineState;
  /** The home drives the filter from its indicators; without them the panel keeps its own. */
  filter?: AttentionFilter;
  onFilterChange?: (filter: AttentionFilter) => void;
  /** `home`: the panel is a column of the home grid and can take the focus from the indicator strip. */
  variant?: 'popover' | 'home';
  panelRef?: Ref<HTMLElement>;
}) {
  const { sessions: allSessions, projects } = useStore();
  const now = useNow();
  const [ownFilter, setOwnFilter] = useState<AttentionFilter>('all');
  const filter = controlledFilter ?? ownFilter;
  const setFilter = onFilterChange ?? setOwnFilter;
  const sessions = useMemo(
    () => (projectId === null ? allSessions : allSessions.filter((session) => session.projectId === projectId)),
    [allSessions, projectId],
  );
  const epicIds = useMemo(
    () => sessions.filter(needsAttention).flatMap((session) => (session.epic === null ? [] : [session.epic.id])),
    [sessions],
  );
  const { runs, error, loaded, refresh } = useEpicRuns(epicIds);
  // The rows wait for the state of the epics' runs: an epic step is placed with the blocking items, so showing the
  // list before the answer would move it under the pointer a few milliseconds after the panel opens. Once the list
  // has been shown it stays (an epic that appears later does not blank the panel).
  const [ready, setReady] = useState(false);
  if (loaded && !ready) setReady(true);
  const items = useMemo(() => attentionItems(sessions, runs), [sessions, runs]);
  // [SPEC-PL-7] The held integrations stop a finished task, the held updates the next sub-task, and a task that asks goes
  // no further: all are among « Bloquées ». A session stopped while at work comes before what the tasks ask.
  const integrations = useIntegrations();
  const waiting = useWaiting(projectId, pipeline);
  const itemCounts = attentionFilterCounts(items);
  const counts = { ...itemCounts, questions: itemCounts.questions + waiting.count };
  const shown = filterAttentionItems(items, filter);
  const { rows: held, tasks } = filter === 'reviews' ? { rows: [], tasks: [] } : waiting;
  const total = items.length + waiting.count;
  const empty = shown.length + held.length + tasks.length === 0;
  // After a failed reading an empty list does not say that nothing waits: the error stands alone.
  const unknown = waiting.error !== null && filter !== 'reviews';
  const projectOf = (id: string) => projects.find((project) => project.id === id);
  const row = (item: AttentionItem) => (
    <AttentionRow
      key={item.session.id}
      item={item}
      project={projectOf(item.session.projectId)}
      now={now}
      active={item.session.id === activeSessionId}
      question={waiting.answers.questions.get(item.session.id)}
      answered={waiting.answers.answered.has(item.session.id)}
      reading={waiting.loading}
      onNavigate={onNavigate}
      onStepValidated={refresh}
    />
  );

  const filters = (
    <ChoiceGroup<AttentionFilter>
      label="Éléments à afficher"
      compact
      value={filter}
      onChange={setFilter}
      options={ATTENTION_FILTERS.map((value) => ({
        value,
        label: value === 'all' ? FILTER_LABEL[value] : `${FILTER_LABEL[value]} ${counts[value]}`,
      }))}
    />
  );

  return (
    <section
      className={`at-panel${variant === 'home' ? ' at-home' : ''}`}
      aria-label="À traiter"
      tabIndex={variant === 'home' ? -1 : undefined}
      ref={panelRef}
    >
      <div className="at-panel-head">
        <h2 title="Ce qui bloque un agent ou un epic d’abord, puis du plus ancien au plus récent">
          À traiter
          {total > 0 ? <span className="count">{total}</span> : null}
        </h2>
        {variant === 'home' ? <span className="at-tools">{filters}</span> : null}
      </div>
      {variant === 'home' ? null : filters}
      {error !== null ? (
        <p className="form-error at-error">
          État des étapes d’epic indisponible : {error}. Une étape à valider peut apparaître comme un tour terminé.
        </p>
      ) : null}
      {integrations.error !== null ? (
        <p className="form-error at-error">Intégrations en attente indisponibles : {integrations.error}</p>
      ) : null}
      {waiting.error !== null ? (
        <p className="form-error at-error" role="alert">
          Ce que demandent les tâches n’a pas pu être relu : {waiting.error}{' '}
          <button type="button" className="btn sm" onClick={pipeline.retry}>
            Réessayer
          </button>
        </p>
      ) : null}
      {empty && unknown ? null : empty && !(waiting.loading && filter !== 'reviews') ? (
        <p className="empty-hint at-empty">{EMPTY_HINT[filter]}</p>
      ) : empty || !ready ? (
        <p className="empty-hint at-empty" role="status">
          Chargement…
        </p>
      ) : (
        <ul className="at-list">
          {held.map((entry) => (
            <IntegrationRow
              key={entry.run.id}
              entry={entry}
              project={projectOf(entry.projectId)}
              now={now}
              onNavigate={onNavigate}
            />
          ))}
          {shown.filter((item) => isBlocking(item.kind)).map(row)}
          {tasks.map((task) => (
            <TaskRow key={task.key} task={task} project={projectOf(task.projectId)} now={now} onNavigate={onNavigate} />
          ))}
          {shown.filter((item) => !isBlocking(item.kind)).map(row)}
        </ul>
      )}
    </section>
  );
}
