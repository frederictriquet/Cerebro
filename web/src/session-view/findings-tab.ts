import type { InspectorTab, InspectorTabInfo } from './Inspector.tsx';

// [SPEC-UI-5] The tab « Findings » of the inspector of a session: the result of its code review.

/**
 * The tab shows only when there is a review to read: findings waiting to be imported, a report already read, or the
 * route `#/s/<id>/findings` that asked for it. A session without review keeps the five other tabs on one row.
 */
export const findingsTabShown = (pending: number, reports: number, current: InspectorTab): boolean =>
  pending > 0 || reports > 0 || current === 'findings';

/** The tab, once it is shown: the findings still to import on its label, in the colour of what waits for the user. */
export const findingsTabs = (pending: number, reports: number, current: InspectorTab): InspectorTabInfo[] =>
  findingsTabShown(pending, reports, current)
    ? [
        {
          id: 'findings',
          label: 'Findings',
          badge: pending > 0 ? String(pending) : undefined,
          tone: pending > 0 ? 'alert' : undefined,
          title: 'Résultats de la review de cette session',
        },
      ]
    : [];
