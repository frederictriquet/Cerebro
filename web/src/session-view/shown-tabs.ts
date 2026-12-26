import type { InspectorTab, InspectorTabInfo } from './Inspector.tsx';

// [SPEC-UI-5] The panel at the right of the terminal shows only the tabs that hold something.

export interface TabCandidate extends InspectorTabInfo {
  /** The tab has something to show, or a reading that failed to tell. */
  filled: boolean;
}

/** The tabs drawn: « Suivi » always, the others once filled or when the menu « … » or the address asked for them. */
export const shownTabs = (candidates: readonly TabCandidate[], asked: InspectorTab | null): InspectorTabInfo[] =>
  candidates
    .filter((tab) => tab.id === 'tasks' || tab.filled || tab.id === asked)
    .map(({ filled: _filled, ...tab }) => tab);

/** The tab chosen, or « Suivi » when the session opened since then does not have it. */
export const activeTab = (shown: readonly InspectorTabInfo[], chosen: InspectorTab): InspectorTab =>
  shown.some((tab) => tab.id === chosen) ? chosen : 'tasks';

/** The tabs, « Suivi » aside, where something needs the user: the button of the panel names them while it is closed. */
export const alertTabs = (shown: readonly InspectorTabInfo[]): InspectorTabInfo[] =>
  shown.filter((tab) => tab.id !== 'tasks' && tab.tone === 'alert');
