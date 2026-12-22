import { useMemo, useState, type Ref } from 'react';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useEpicRuns } from '../epic-runs.ts';
import { needsAttention } from '../format.ts';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import {
  ATTENTION_FILTERS,
  attentionFilterCounts,
  attentionItems,
  filterAttentionItems,
  type AttentionFilter,
} from '../attention-items.ts';
import { AttentionRow } from './AttentionRow.tsx';
import './attention.css';

const FILTER_LABEL: Record<AttentionFilter, string> = { all: 'Tout', questions: 'Questions', reviews: 'Relectures' };
const EMPTY_HINT: Record<AttentionFilter, string> = {
  all: 'Rien à traiter.',
  questions: 'Aucune question en attente.',
  reviews: 'Aucune relecture en attente.',
};

/**
 * [SPEC-UI-3] « À traiter » panel, shared by the bell and the home: every session the single count includes, blocking
 * ones first then from the oldest to the newest, with the direct answers of each kind and the filters Tout, Questions
 * and Relectures.
 */
export function AttentionPanel({
  activeSessionId = null,
  onNavigate,
  projectId = null,
  filter: controlledFilter,
  onFilterChange,
  variant = 'popover',
  panelRef,
}: {
  activeSessionId?: string | null;
  onNavigate?: () => void;
  /** The home of a project lists the items of that project only; the bell and the home of « Tous » list them all. */
  projectId?: string | null;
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
  const counts = attentionFilterCounts(items);
  const shown = filterAttentionItems(items, filter);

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
        <h2>
          À traiter
          {items.length > 0 ? <span className="count">{items.length}</span> : null}
        </h2>
        <span className="at-order">bloquantes d’abord, puis la plus ancienne</span>
        {variant === 'home' ? <span className="at-tools">{filters}</span> : null}
      </div>
      {variant === 'home' ? null : filters}
      {error !== null ? (
        <p className="form-error at-error">
          État des étapes d’epic indisponible : {error}. Une étape à valider peut apparaître comme un tour terminé.
        </p>
      ) : null}
      {shown.length === 0 ? (
        <p className="empty-hint at-empty">{EMPTY_HINT[filter]}</p>
      ) : !ready ? (
        <p className="empty-hint at-empty" role="status">
          Chargement…
        </p>
      ) : (
        <ul className="at-list">
          {shown.map((item) => (
            <AttentionRow
              key={item.session.id}
              item={item}
              project={projects.find((project) => project.id === item.session.projectId)}
              now={now}
              active={item.session.id === activeSessionId}
              onNavigate={onNavigate}
              onStepValidated={refresh}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
