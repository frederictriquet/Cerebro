import { useMemo, useState } from 'react';
import type { Project } from '../../../shared/types.ts';
import { CodeEditor, projectEditor, type EditorTarget } from '../CodeEditor.tsx';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { usePipelineWatchList } from '../PipelineWatches.tsx';
import { useNow } from '../polling.tsx';
import { useStore } from '../store.tsx';
import { Worktrees } from '../worktrees/Worktrees.tsx';
import { latestTargets } from './ci.ts';
import './git-space.css';
import { RepositoriesTable } from './RepositoriesTable.tsx';
import { useProjectGits } from './useProjectGits.ts';
import { WatchedPipelines } from './WatchedPipelines.tsx';

/**
 * [SPEC-UI-8] The Git space of a scope: the repositories of its projects, the working copies of its conversations
 * with the inspector of one of them, and the pipelines watched for its sessions. `project`: the scope of one project,
 * else « Tous ». VS Code replaces the screen until it is closed, as the project page did.
 */
export function GitSpace({ project }: { project?: Project }) {
  const { projects, sessions } = useStore();
  const now = useNow();
  const scope = project === undefined ? projects : [project];
  const { states, refresh } = useProjectGits(scope);
  const watches = usePipelineWatchList();
  const targets = useMemo(() => latestTargets(watches.list, now), [watches.list, now]);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  if (editor !== null) return <CodeEditor target={editor} onClose={() => setEditor(null)} />;
  return (
    <div className="git-space">
      <h1 className="sr-only">Git</h1>
      <ErrorBoundary zone="Dépôts" resetKey={project?.id}>
        <RepositoriesTable
          projects={scope}
          states={states}
          sessions={sessions}
          targets={targets}
          now={now}
          refresh={refresh}
          onCode={(target) => setEditor(projectEditor(target))}
        />
      </ErrorBoundary>
      <ErrorBoundary zone="Copies de travail" resetKey={project?.id}>
        <Worktrees
          key={project?.id ?? 'all'}
          projectId={project?.id}
          workspaceMode={project?.workspaceMode}
          onEditor={setEditor}
        />
      </ErrorBoundary>
      <ErrorBoundary zone="Pipelines surveillés" resetKey={project?.id}>
        <WatchedPipelines state={watches} sessions={sessions} projectId={project?.id ?? null} now={now} />
      </ErrorBoundary>
    </div>
  );
}
