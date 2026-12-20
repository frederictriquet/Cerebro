import { useEffect, useState } from 'react';
import { ExtensionsDialog, extensionBadgeLabel, extensionTargetSummary } from '../ExtensionsDialog.tsx';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { SaveError } from './controls.tsx';
import { useProjectSave } from './use-autosave.ts';
import type { Project } from '../../../shared/types.ts';

/**
 * [SPEC-UI-9] Card « Extensions »: which extensions are enabled by default for the project, saved at each click, and
 * the way into the catalog of the machine.
 */
export function ProjectExtensions({ project }: { project: Project }) {
  const { extensions, refreshExtensions } = useStore();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const { run, busy, error } = useProjectSave(project.id);

  useEffect(() => {
    void refreshExtensions?.().then(
      () => setListError(null),
      (cause: unknown) => setListError(errorMessage(cause, 'Catalogue des extensions indisponible')),
    );
  }, [refreshExtensions]);

  const toggle = (extId: string, checked: boolean): void => {
    const extensionIds = extensions
      .map((ext) => ext.id)
      .filter((id) => (id === extId ? checked : project.extensionIds.includes(id)));
    void run({ extensionIds });
  };

  return (
    <div className="project-extensions">
      <p className="hint">
        Serveurs MCP et dossiers de skills activés par défaut dans ce projet ; modifiables ponctuellement au lancement
        d’une session.
      </p>
      {extensions.length === 0 ? (
        <p className="empty-hint">
          Aucune fonctionnalité supplémentaire (serveur MCP ou skills) n’est configurée sur cette machine.
        </p>
      ) : (
        <div className="project-extensions-list">
          {extensions.map((ext) => (
            <label key={ext.id} className="project-extension-toggle">
              <input
                type="checkbox"
                checked={project.extensionIds.includes(ext.id)}
                disabled={busy}
                onChange={(event) => toggle(ext.id, event.target.checked)}
              />
              <strong className="project-extension-name">{ext.name}</strong>
              <span className="pill">{extensionBadgeLabel(ext)}</span>
              {ext.kind === 'skill' && ext.missing ? (
                <span className="pill ext-missing-pill">Dossier introuvable</span>
              ) : null}
              {ext.description ? <span className="project-extension-desc">{ext.description}</span> : null}
              <code className="project-extension-target">{extensionTargetSummary(ext)}</code>
            </label>
          ))}
        </div>
      )}
      <SaveError message={error ?? listError} />
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => setCatalogOpen(true)}>
          {extensions.length === 0 ? 'Configurer le catalogue…' : 'Gérer le catalogue…'}
        </button>
      </div>
      {catalogOpen ? <ExtensionsDialog onClose={() => setCatalogOpen(false)} /> : null}
    </div>
  );
}
