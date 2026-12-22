import { useState, type ReactNode } from 'react';
import type { TopicListEntry } from '../../../shared/topic-api.ts';
import type { AgentUsage } from '../../../shared/machine.ts';
import type { Session, Task } from '../../../shared/types.ts';
import { getUsage } from '../api.ts';
import { taskLabel } from '../backlog/tasks.ts';
import { errorMessage, plural, TASK_STATUS_LABEL } from '../format.ts';
import type { ProjectGit } from '../git/useProjectGits.ts';
import { usePolling } from '../polling.tsx';
import { href, topicHash } from '../route.ts';
import { usePeerName } from '../SessionPeerName.tsx';
import { lastContribution } from '../topics/topic-list-model.ts';
import type { InspectorTab } from './Inspector.tsx';
import { contextRows, folderState, quotaText, touchedFiles, usageOf } from './overview-model.ts';
import type { ProvenanceState } from './SessionHeader.tsx';

const USAGE_REFRESH_MS = 30_000;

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
 * table « Contexte », the files touched and the topics the session reads. Each part leads to the tab that manages it.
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
  const [usage, setUsage] = useState<AgentUsage[] | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [peerError, setPeerError] = useState<string | null>(null);
  usePolling(getUsage, USAGE_REFRESH_MS, {
    onData: (next) => {
      setUsage(next);
      setUsageError(null);
    },
    onError: (cause) => setUsageError(errorMessage(cause)),
  });
  const peerName = usePeerName(session, setPeerError);
  const workspace = provenance.data?.workspace;
  const changes = provenance.data?.changes ?? [];
  const { branch, modified } = folderState(workspace, changes, folderGit?.git ?? null);
  const quota =
    usageError !== null ? `indisponible : ${usageError}` : usage === null ? null : quotaText(usageOf(usage, session));
  const rows = contextRows({ session, workspace, branch, modified, peerName, quota });
  const files = touchedFiles(workspace, changes, folderGit?.git ?? null);
  const problems = [
    provenance.error === null ? null : `Dossier : ${provenance.error}`,
    folderGit === null || folderGit.error === null ? null : `Branche : ${folderGit.error}`,
    peerError === null ? null : `Nom : ${peerError}`,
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
      <Section title="Contexte">
        <dl className="sv-kv">
          {rows.map(({ name, value, title }) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd title={title ?? value}>{value}</dd>
            </div>
          ))}
        </dl>
        {problems.map((problem) => (
          <p key={problem} className="form-error" role="alert">
            {problem}
          </p>
        ))}
      </Section>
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
