import { api, apiParsed, apiPath } from '../api.ts';
import {
  parseLabelledItem,
  parseScheduledRun,
  type LabelledItem,
  type ScheduledItemInput,
  type ScheduledItemPatch,
  type ScheduledRun,
} from '../../../shared/scheduled.ts';

// [SPEC-AG-7] What the Agenda screen writes: the items, and their runs. The machine tells the screen that the agenda
// changed (`agenda` event), which reads it again; an answer here is only the proof that the write was accepted.

const JSON_BODY = { 'Content-Type': 'application/json' };

export const createItem = (input: ScheduledItemInput): Promise<LabelledItem> =>
  apiParsed('/api/scheduled-items', parseLabelledItem, {
    method: 'POST',
    headers: JSON_BODY,
    body: JSON.stringify(input),
  });

export const updateItem = (id: string, patch: ScheduledItemPatch): Promise<LabelledItem> =>
  apiParsed(apiPath`/api/scheduled-items/${id}`, parseLabelledItem, {
    method: 'PATCH',
    headers: JSON_BODY,
    body: JSON.stringify(patch),
  });

export const deleteItem = async (id: string): Promise<void> => {
  await api(apiPath`/api/scheduled-items/${id}`, { method: 'DELETE' });
};

/** « Lancer maintenant »: writes a run due now; the planner of the machine starts it. */
export const runItemNow = (id: string): Promise<ScheduledRun> =>
  apiParsed(apiPath`/api/scheduled-items/${id}/run-now`, parseScheduledRun, { method: 'POST' });

/** Moves one occurrence to another hour; the model and its other occurrences stay. */
export const moveRun = (id: string, dueAt: number): Promise<ScheduledRun> =>
  apiParsed(apiPath`/api/scheduled-runs/${id}`, parseScheduledRun, {
    method: 'PATCH',
    headers: JSON_BODY,
    body: JSON.stringify({ dueAt }),
  });

export const skipRun = (id: string): Promise<ScheduledRun> =>
  apiParsed(apiPath`/api/scheduled-runs/${id}`, parseScheduledRun, {
    method: 'PATCH',
    headers: JSON_BODY,
    body: JSON.stringify({ status: 'skipped' }),
  });

/** [SPEC-AG-3] « Demander confirmation avant de lancer »: the owner says yes, the run starts. */
export const confirmRun = (id: string): Promise<ScheduledRun> =>
  apiParsed(apiPath`/api/scheduled-runs/${id}/confirm`, parseScheduledRun, { method: 'POST' });
