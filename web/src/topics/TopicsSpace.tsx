import type { Project, Session } from '../../../shared/types.ts';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import '../git/git-space.css';
import './topics.css';
import { WatchedPipelines } from '../git/WatchedPipelines.tsx';
import { usePipelineWatchList } from '../PipelineWatches.tsx';
import { useNow } from '../polling.tsx';
import { slackSectionNote, slackWatchSummary } from '../slack-watches-model.ts';
import { SlackWatchesPanel, useSlackWatchList } from '../SlackWatches.tsx';
import { useStore } from '../store.tsx';

/** The Slack threads watched for `sessions`, or the reason why there is nothing to show. */
function SlackWatchesSection({ sessions }: { sessions: Session[] }) {
  const state = useSlackWatchList();
  const note = slackSectionNote(state, slackWatchSummary(state, sessions).visible);
  if (note === null) return <SlackWatchesPanel state={state} sessions={sessions} showSession />;
  return (
    <section className="git-section" aria-label="Fils Slack surveillés">
      <div className="git-section-head">
        <h2>Fils Slack surveillés</h2>
      </div>
      <p className="empty-hint" role={state.list === null ? 'status' : undefined}>
        {note}
      </p>
    </section>
  );
}

/**
 * [SPEC-UI-7] The Topics space of a scope before the lot of the topics: the Slack threads and the pipelines that the
 * sessions of the scope watch. `project`: the scope of one project, else « Tous ». The topics themselves arrive with
 * [SPEC-TP-7].
 */
export function TopicsSpace({ project }: { project?: Project }) {
  const { sessions } = useStore();
  const now = useNow();
  const watches = usePipelineWatchList();
  const scoped = project === undefined ? sessions : sessions.filter((session) => session.projectId === project.id);
  return (
    // `git-space`: the pipelines table takes its layout from the Git space.
    <section className="git-space topics-space" aria-label="Topics">
      <h1 className="sr-only">Topics</h1>
      <ErrorBoundary zone="Fils Slack surveillés" resetKey={project?.id}>
        <SlackWatchesSection sessions={scoped} />
      </ErrorBoundary>
      <ErrorBoundary zone="Pipelines surveillés" resetKey={project?.id}>
        <WatchedPipelines state={watches} sessions={sessions} projectId={project?.id ?? null} now={now} />
      </ErrorBoundary>
    </section>
  );
}
