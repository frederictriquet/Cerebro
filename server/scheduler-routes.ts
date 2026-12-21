import type { SchedulerSettings } from '../shared/scheduler.ts';
import type { RouteContext } from './route-context.ts';
import { error } from './routes-util.ts';
import type { SchedulerSettingsStore, SchedulerState } from './scheduler-settings.ts';

/** What `GET /api/scheduler` says: the settings of the machine, and why the file could not be read when it could not. */
export type SchedulerView = SchedulerSettings & { error: string | null };

const view = (state: SchedulerState): SchedulerView => ({ ...state.settings, error: state.error });

/**
 * [SPEC-PL-12] `GET` and `PATCH /api/scheduler`: the caps of the machine and « Suspendre », kept in `scheduler.json`.
 * `wake` asks the scheduler to look at its queue again, since a cap or a suspension may have changed what can start.
 */
export function registerSchedulerRoutes(context: RouteContext, store: SchedulerSettingsStore, wake: () => void): void {
  const { app, broadcast } = context;
  app.get('/api/scheduler', async () => view(store.read()));
  app.patch('/api/scheduler', async (request, reply) => {
    const updated = store.update(request.body);
    if ('error' in updated && !('settings' in updated)) return error(reply, 400, updated.error);
    broadcast({ type: 'pipeline' });
    wake();
    return view(updated as SchedulerState);
  });
}
