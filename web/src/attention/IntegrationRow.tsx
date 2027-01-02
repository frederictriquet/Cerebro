import type { CSSProperties } from 'react';
import type { Project } from '../../../shared/types.ts';
import type { PendingIntegration } from '../../../shared/worktrees.ts';
import { relativeTime } from '../format.ts';
import { workTitle } from '../integrations/integration-model.ts';
import { IntegrationHold } from '../integrations/IntegrationHold.tsx';
import { href, taskHash } from '../route.ts';
import { StatusDot } from '../StatusDot.tsx';

/**
 * [SPEC-UI-3] [SPEC-PL-7] A finished task whose integration is held, or a task whose next sub-task is held by the update of
 * its copy, with what holds it and what lifts it. While Cerebro works on it, the row says so and asks nothing.
 */
export function IntegrationRow({
  entry,
  project,
  now,
  onNavigate,
}: {
  entry: PendingIntegration;
  project: Project | undefined;
  now: number;
  onNavigate?: () => void;
}) {
  const color = project?.color ?? null;
  const work = workTitle(entry);
  return (
    <li
      className={`at-row integration${color ? ' colored' : ''}`}
      style={color ? ({ '--project-color': color } as CSSProperties) : undefined}
      data-kind="integration"
    >
      <div className="at-head">
        <StatusDot status={work === null ? 'waiting' : 'running'} {...(work === null ? {} : { title: work })} />
        <span className={`at-kind ${work === null ? 'question' : 'working'}`}>
          {work ?? (entry.run.update === undefined ? 'Intégration bloquée' : 'Mise à jour de copie bloquée')}
        </span>
        <time dateTime={new Date(entry.since).toISOString()} title={new Date(entry.since).toLocaleString('fr-FR')}>
          {relativeTime(entry.since, now)}
        </time>
      </div>
      <div className="at-meta">
        {project ? <span className="at-project">{project.name}</span> : null}
        <a
          className="at-title"
          href={href(taskHash(entry.projectId, entry.taskId))}
          title={`Tâche : ${entry.title}`}
          onClick={onNavigate}
        >
          {entry.title}
        </a>
      </div>
      <IntegrationHold copy={entry.copy} run={entry.run} since={entry.since} onNavigate={onNavigate} />
    </li>
  );
}
