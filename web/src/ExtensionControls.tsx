import { extensionTargetSummary } from './ExtensionsDialog.tsx';
import { useStore } from './store.tsx';
import type { Extension } from '../../shared/types.ts';

function extensionHint(ext: Extension, isProjectDefault: boolean): string {
  const details = [
    ext.kind === 'skill' && ext.missing ? `Dossier introuvable (${ext.path})` : null,
    ext.description || extensionTargetSummary(ext),
    ext.kind === 'skill' && !ext.missing && ext.skills.length > 0
      ? `skills : ${ext.skills.map((s) => s.name).join(', ')}`
      : null,
    isProjectDefault ? 'activé par défaut sur ce projet' : null,
  ].filter(Boolean);
  return details.join(' · ');
}

/**
 * Compact session-launch picker: pre-filled from the project's defaults and adjustable per session without overwriting
 * the project's saved defaults. Hidden while the machine catalog is empty.
 */
export function ExtensionLaunchPicker({
  projectExtensionIds,
  value,
  disabled = false,
  onChange,
}: {
  projectExtensionIds: readonly string[];
  value: readonly string[];
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const { extensions } = useStore();
  if (extensions.length === 0) return null;

  const toggle = (extId: string): void => {
    const enabled = !value.includes(extId);
    const next = extensions.map((ext) => ext.id).filter((id) => (id === extId ? enabled : value.includes(id)));
    onChange(next);
  };

  return (
    <div className="tuning">
      <span className="field-label">Extensions</span>
      <div
        className="choice-group compact mcp-launch-group"
        role="group"
        aria-label="Fonctionnalités supplémentaires pour cette session"
      >
        <span className="mcp-group-tag" aria-hidden="true">
          Ext.
        </span>
        {extensions.map((ext) => {
          const checked = value.includes(ext.id);
          const isDefault = projectExtensionIds.includes(ext.id);
          const isMissing = ext.kind === 'skill' && ext.missing;
          return (
            <button
              key={ext.id}
              type="button"
              aria-pressed={checked}
              disabled={disabled}
              className={`choice${checked ? ' checked' : ''}${isMissing ? ' ext-choice-missing' : ''}`}
              title={extensionHint(ext, isDefault)}
              onClick={() => toggle(ext.id)}
            >
              {ext.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function sessionPillPrefix(resolved: readonly (Extension | undefined)[]): string {
  const known = resolved.filter((ext): ext is Extension => ext !== undefined);
  if (known.length === 0) return 'Ext.';
  if (known.every((ext) => ext.kind === 'mcp')) return 'MCP';
  if (known.every((ext) => ext.kind === 'skill')) return known.length > 1 ? 'Skills' : 'Skill';
  return 'Ext.';
}

/** Pill summarizing the extensions enabled on a session in session lists and headers. */
export function SessionExtensionsPill({ extensionIds }: { extensionIds: readonly string[] }) {
  const { extensions } = useStore();
  if (extensionIds.length === 0) return null;
  const byId = new Map(extensions.map((ext) => [ext.id, ext]));
  const resolved = extensionIds.map((id) => byId.get(id));
  const names = resolved.map((ext) => ext?.name ?? 'supprimé');
  const prefix = sessionPillPrefix(resolved);
  return (
    <span className="pill mcp-pill" title={`Fonctionnalités actives : ${names.join(', ')}`}>
      {prefix} · {names.join(', ')}
    </span>
  );
}
