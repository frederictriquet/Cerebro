import type { ReactNode } from 'react';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { Session, Task } from '../../../shared/types.ts';
import { taskLabel } from '../backlog/tasks.ts';
import { plural, TASK_STATUS_LABEL } from '../format.ts';
import type { ProjectGit } from '../git/useProjectGits.ts';
import { href, topicHash } from '../route.ts';
import { lastContribution } from '../topics/topic-list-model.ts';
import type { InspectorTab } from './Inspector.tsx';
import { touchedFiles } from './overview-model.ts';
import type { ProvenanceState } from './SessionHeader.tsx';

function Section({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
  return (
    <section className="sv-sec">
      <h3 className="sv-sec-head">
        {title}
        {count === undefined ? null : <span className="sv-sec-count">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

/**
 * [SPEC-UI-5] Under the sub-tasks of the Suivi tab, as in the mockup: the backlog tasks entrusted to the session, the
 * files touched and the topics the session reads. Each part leads to the tab that manages it. The facts of the session
 * are in the menu « … » of the header.
 */
export function SessionOverview({
  session,
  provenance,
  folderGit,
  backlogTasks,
  subscribed,
  now,
  onOpenTab,
}: {
  session: Session;
  provenance: ProvenanceState;
  // Git state of the project's folder; null for a session in a copy of its own.
  folderGit: ProjectGit | null;
  backlogTasks: readonly Task[];
  subscribed: readonly TopicListEntry[];
  now: number;
  onOpenTab: (tab: InspectorTab) => void;
}) {
  const workspace = provenance.data?.workspace;
  const changes = provenance.data?.changes ?? [];
  const files = touchedFiles(workspace, changes, folderGit?.git ?? null);
  const problems = [
    provenance.error === null ? null : `Dossier : ${provenance.error}`,
    folderGit === null || folderGit.error === null ? null : `Branche : ${folderGit.error}`,
  ].filter((problem): problem is string => problem !== null);
  return (
    <div className="sv-overview">
      {backlogTasks.length > 0 ? (
        <Section title="Backlog rattaché" count={plural(backlogTasks.length, 'tâche', 'tâches')}>
          <ul className="sv-rows">
            {backlogTasks.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  className="sv-row"
                  title="Ouvrir l’onglet Backlog"
                  onClick={() => onOpenTab('backlog')}
                >
                  <span className="sv-row-title">{taskLabel(task, 80)}</span>
                  <span className={`pill task-status ${task.status}`}>{TASK_STATUS_LABEL[task.status]}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {problems.map((problem) => (
        <p key={problem} className="form-error" role="alert">
          {problem}
        </p>
      ))}
      {files !== null ? (
        <Section title={files.title} count={String(files.paths.length) + (files.truncated ? '+' : '')}>
          {files.paths.length === 0 ? (
            <p className="empty-hint">Aucun fichier modifié.</p>
          ) : (
            <ul className="sv-files">
              {files.paths.map(({ path, note }) => (
                <li key={path}>
                  <span className="sv-file-path" title={path}>
                    {path}
                  </span>
                  {note === null ? null : <span className="sv-file-note">{note}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}
      {subscribed.length > 0 ? (
        <Section title="Topic suivi" count={String(subscribed.length)}>
          <ul className="sv-topics">
            {subscribed.map((topic) => (
              <li key={topic.id}>
                <div className="sv-topic-line">
                  <a href={href(topicHash(session.projectId, topic.id))}>{topic.title}</a>
                  <span className="pill">{topic.status === 'archived' ? 'archivé' : 'abonnée'}</span>
                </div>
                <div className="meta">
                  {topic.synthesisVersion > 0 ? `synthèse n° ${topic.synthesisVersion}` : 'pas encore de synthèse'} ·{' '}
                  {lastContribution(topic, now)}
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="btn sv-topics-open" onClick={() => onOpenTab('topics')}>
            Gérer les topics
          </button>
        </Section>
      ) : null}
    </div>
  );
}
