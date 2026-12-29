import { BugReportError, BugReports, type BugReportOptions } from './bug-reports.ts';
import type { RouteContext } from './route-context.ts';
import { routeErrors, statusCodeOf } from './routes-util.ts';

const bugReportErrors = routeErrors(statusCodeOf(BugReportError, 500));

/** [SPEC-BR-10] Not relayed: a report goes to the machine that serves the interface ([SPEC-BR-5]). */
export function registerBugReportRoutes(
  { app, db, sessions, catalog }: RouteContext,
  options?: BugReportOptions,
): void {
  const reports = new BugReports(db, sessions, catalog, options);
  // Not at once: a report that waits may launch an agent, whose hooks call the routes of this server.
  app.addHook('onReady', async () => reports.start());
  app.addHook('onClose', () => reports.stop());
  app.get('/api/bug-reports', async () => reports.target());
  app.post('/api/bug-reports', async (request, reply) =>
    bugReportErrors.attempt(reply, () => reports.submit(request.body), 201),
  );
}
