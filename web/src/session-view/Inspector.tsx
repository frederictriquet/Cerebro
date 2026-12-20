import type { ReactNode } from 'react';
import './session-view.css';

/** [SPEC-UI-5] Tabs of the inspector at the right of the terminal. Topics comes with its lot and is not listed. */
export type InspectorTab = 'tasks' | 'backlog' | 'slack' | 'ci' | 'findings';

export interface InspectorTabInfo {
  id: InspectorTab;
  label: string;
  // Count or ratio shown after the label; undefined shows none.
  badge?: string;
  // `alert`: something needs the user (failing pipeline, findings to import, blocked subtask).
  tone?: 'alert';
  title?: string;
}

/**
 * The inspector is a column of its own: choosing a tab changes what it holds, never the width of the terminal. Only
 * the tab chosen is mounted.
 */
export function Inspector({
  tabs,
  active,
  onSelect,
  children,
}: {
  tabs: readonly InspectorTabInfo[];
  active: InspectorTab;
  onSelect: (tab: InspectorTab) => void;
  children: ReactNode;
}) {
  return (
    <aside className="inspector" aria-label="Inspecteur de la session">
      <div className="inspector-tabs" role="tablist" aria-label="Inspecteur">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`inspector-tab-${tab.id}`}
            aria-selected={tab.id === active}
            aria-controls="inspector-panel"
            className={`inspector-tab${tab.id === active ? ' active' : ''}${tab.tone === 'alert' ? ' alert' : ''}`}
            title={tab.title}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
            {tab.badge !== undefined ? <span className="inspector-badge">{tab.badge}</span> : null}
          </button>
        ))}
      </div>
      <div className="inspector-body" id="inspector-panel" role="tabpanel" aria-labelledby={`inspector-tab-${active}`}>
        {children}
      </div>
    </aside>
  );
}
