import { useEffect, useRef, useState } from 'react';
import { getAdvisor, setAdvisor } from './api.ts';
import { useAsyncAction } from './async-action.ts';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { useSettleBeforeClose } from './frame/close-guard.ts';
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
 * control for both, no drop-down list. A click on a model saves it. The free field saves when it is left: Enter, a click
 * outside the window, a click on its trigger. Escape drops what was typed. A click on a model after a text that was not
 * saved wins: the press does not take the focus from the field, so the text is not saved on the way, and one request
 * goes out, the model's. A refused save is told under the control and the field takes the server's value back; the
 * window stays open until the save is over, so that the error is seen.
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
  const { draft, setDraft, settle } = useDraft(stored);
  // The save under way: the field left by a click outside the window, then by the blur that follows, sends once.
  const saving = useRef<Promise<boolean> | null>(null);
  const save = (value: string): Promise<boolean> => {
    const attempt = run(value);
    saving.current = attempt;
    void attempt.then(() => {
      if (saving.current === attempt) saving.current = null;
    });
    return attempt;
  };
  const leaveField = (): Promise<boolean> => saving.current ?? settle(save);
  useSettleBeforeClose(leaveField);
  const models = agents.find((item) => item.agent === 'claude')?.models ?? [];
  return (
    <div className="setting">
      <span className="field-label">
        Modèle de l’advisor (<code>claude --advisor</code>)
      </span>
      <ChoiceGroup
        compact
        keepFocus
        label="Modèle de l’advisor"
        value={stored}
        disabled={busy}
        options={[
          { value: '', label: 'Désactivé' },
          ...models.map((item) => ({ value: item.value, label: item.label, title: item.description || undefined })),
        ]}
        onChange={(next) => {
          setDraft(stored);
          if (next !== stored) void save(next);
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
        onBlur={() => void leaveField()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          else if (event.key === 'Escape') setDraft(stored);
        }}
      />
      <p className="hint">
        Vaut pour toutes les sessions Claude lancées ou reprises ensuite ; celles déjà en cours ne changent pas.
      </p>
      <SaveError message={error} />
    </div>
  );
}
