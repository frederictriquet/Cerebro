import { useEffect, useState } from 'react';
import { getAdvisor, setAdvisor } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { SaveError } from './settings/controls.tsx';
import { useDraft } from './settings/use-autosave.ts';
import { useStore } from './store.tsx';

// Réglage global `claude --advisor` : lu au chargement par la pastille, modifié dans le panneau.
export function useAdvisor() {
  const { connected } = useStore();
  const [model, setModel] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (model !== undefined) return;
    let cancelled = false;
    void getAdvisor()
      .then((value) => {
        if (!cancelled) setModel(value.model);
      })
      .catch(() => {
        /* réessayé à la reconnexion WS */
      });
    return () => {
      cancelled = true;
    };
  }, [connected, model]);
  return { model, setModel };
}

/**
 * The advisor model of `claude --advisor` [SPEC-UI-9], in the window of the status bar and in Settings › Machine: one
 * control for both. A click on a model saves it, the free field saves when it is left (Enter leaves it), no drop-down
 * list. A refused save is told under the control and the field takes the server's value back.
 */
export function AdvisorPanel({ model, onChange }: { model: string | null; onChange: (model: string | null) => void }) {
  const { agents } = useStore();
  const { run, busy, error } = useAsyncAction(
    async (value: string) => {
      const next = value.trim();
      onChange((await setAdvisor(next === '' ? null : next)).model);
    },
    { fallback: 'Enregistrement impossible' },
  );
  const stored = model ?? '';
  const { draft, setDraft, leave } = useDraft(stored);
  const models = agents.find((item) => item.agent === 'claude')?.models ?? [];
  return (
    <div className="setting">
      <span className="field-label">
        Modèle de l’advisor (<code>claude --advisor</code>)
      </span>
      <ChoiceGroup
        compact
        label="Modèle de l’advisor"
        value={stored}
        disabled={busy}
        options={[
          { value: '', label: 'Désactivé' },
          ...models.map((item) => ({ value: item.value, label: item.label, title: item.description || undefined })),
        ]}
        onChange={(next) => {
          if (next !== stored) void run(next);
        }}
      />
      <input
        type="text"
        aria-label="Autre modèle de l’advisor"
        value={draft}
        disabled={busy}
        placeholder="Autre modèle, ou vide pour désactiver"
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => leave(run)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
      <p className="hint">
        Vaut pour toutes les sessions Claude lancées ou reprises ensuite ; celles déjà en cours ne changent pas.
      </p>
      <SaveError message={error} />
    </div>
  );
}
