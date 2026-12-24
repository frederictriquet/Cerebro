import { useAsyncAction } from './async-action.ts';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { WORKSPACE_MODE_HINT, workspaceModeOptions } from './settings/general.ts';
import { useStore } from './store.tsx';
import type { Project, WorkspaceMode } from '../../shared/types.ts';

// Choix du dossier de travail des nouvelles conversations : enregistré dès le clic, comme la case Slack.
export function WorkspaceModeControl({ project }: { project: Project }) {
  const { updateProject } = useStore();
  const {
    run: save,
    busy,
    error,
  } = useAsyncAction((workspaceMode: WorkspaceMode) => updateProject(project.id, { workspaceMode }), {
    fallback: 'Modification impossible',
  });

  const change = async (workspaceMode: WorkspaceMode): Promise<void> => {
    if (workspaceMode === project.workspaceMode) return;
    await save(workspaceMode);
  };

  return (
    <div className="workspace-mode" title={WORKSPACE_MODE_HINT}>
      <ChoiceGroup<WorkspaceMode>
        compact
        label="Travail des conversations"
        value={project.workspaceMode}
        disabled={busy}
        options={workspaceModeOptions(project.path)}
        onChange={(mode) => void change(mode)}
      />
      {error ? (
        <span className="form-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
