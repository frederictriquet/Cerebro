import { apiParsed } from '../api.ts';
import { parseSchedulerView, type SchedulerSettings, type SchedulerView } from '../../../shared/scheduler.ts';

// [SPEC-PL-12] `GET` and `PATCH /api/scheduler`: the settings of the machine the interface looks at.

export function loadScheduler(): Promise<SchedulerView> {
  return apiParsed('/api/scheduler', parseSchedulerView);
}

export function saveScheduler(patch: Partial<SchedulerSettings>): Promise<SchedulerView> {
  return apiParsed('/api/scheduler', parseSchedulerView, { method: 'PATCH', body: JSON.stringify(patch) });
}
