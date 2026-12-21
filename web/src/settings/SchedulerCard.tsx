import { useEffect, useState } from 'react';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { errorMessage } from '../format.ts';
import { useStore } from '../store.tsx';
import { MAX_SESSION_CAP, type SchedulerSettings, type SchedulerView } from '../../../shared/scheduler.ts';
import { Setting } from './controls.tsx';
import { formatPercent, parsePercentText, parseWhole, SESSION_CAP_MESSAGE, WHOLE_NUMBER_MESSAGE } from './planning.ts';
import { loadScheduler, saveScheduler } from './scheduler-api.ts';
import { useDraft } from './use-autosave.ts';

// [SPEC-PL-11] Machine › Planificateur: what the machine allows. Kept in `scheduler.json`, read and written through
// `/api/scheduler`; « Suspendre » of the Pipeline is the same setting.

function useScheduler(): {
  view: SchedulerView | null;
  failure: string | null;
  reload: () => void;
  save: (patch: Partial<SchedulerSettings>) => Promise<SchedulerView>;
} {
  const { pipelineVersion, connected } = useStore();
  const [view, setView] = useState<SchedulerView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    loadScheduler().then(
      (loaded) => {
        if (!live) return;
        setView(loaded);
        setFailure(null);
      },
      (cause: unknown) => {
        if (live) setFailure(errorMessage(cause, 'Lecture du planificateur impossible'));
      },
    );
    return () => {
      live = false;
    };
  }, [connected, pipelineVersion, attempt]);
  return {
    view,
    failure,
    reload: () => setAttempt((n) => n + 1),
    save: async (patch) => {
      const saved = await saveScheduler(patch);
      setView(saved);
      return saved;
    },
  };
}

/** A number typed in a field, saved when the field is left; `parse` says null for what it refuses. */
function NumberSetting({
  label,
  field,
  hint,
  stored,
  parse,
  message,
  save,
}: {
  label: string;
  field: string;
  hint: string;
  stored: string;
  parse: (text: string) => number | null;
  message: string;
  save: (value: number) => Promise<unknown>;
}) {
  const { run, busy, error, setError } = useAsyncAction(save, { fallback: 'Enregistrement impossible' });
  const { draft, setDraft, leave } = useDraft(stored);
  return (
    <Setting label={label} hint={hint} error={error}>
      <input
        className="threshold-field"
        aria-label={label}
        data-field={field}
        inputMode="decimal"
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          leave(async (text) => {
            const value = parse(text);
            if (value === null) {
              setError(message);
              return false;
            }
            return run(value);
          })
        }
      />
    </Setting>
  );
}

export function SchedulerCard() {
  const { view, failure, reload, save } = useScheduler();
  const suspend = useAsyncAction((suspended: boolean) => save({ suspended }), {
    fallback: 'Enregistrement impossible',
  });
  const oneRun = useAsyncAction((value: boolean) => save({ oneEntrustedRunAtATime: value }), {
    fallback: 'Enregistrement impossible',
  });
  if (view === null)
    return (
      <>
        <p className={failure === null ? 'hint' : 'form-error'} role={failure === null ? undefined : 'alert'}>
          {failure ?? 'Lecture du planificateur…'}
        </p>
        {failure === null ? null : (
          <div className="row-actions">
            <button type="button" className="btn" onClick={reload}>
              Réessayer
            </button>
          </div>
        )}
      </>
    );
  return (
    <>
      {view.error === null ? null : (
        <p className="form-error" role="alert">
          scheduler.json est illisible, rien ne part tout seul : {view.error}
        </p>
      )}
      <Setting
        label="Lancement automatique"
        hint="Suspendu : plus rien ne part tout seul ; les sessions au travail et les analyses continuent."
        error={suspend.error}
      >
        <ChoiceGroup
          compact
          label="Lancement automatique"
          value={view.suspended ? 'suspended' : 'on'}
          disabled={suspend.busy}
          options={[
            { value: 'on', label: 'actif' },
            { value: 'suspended', label: 'suspendu' },
          ]}
          onChange={(next) => {
            if ((next === 'suspended') !== view.suspended) void suspend.run(next === 'suspended');
          }}
        />
      </Setting>
      <NumberSetting
        label="Global"
        field="maxSessions"
        hint="Sessions au travail en même temps sur la machine, ouvertes à la main ou par la file. 0 : rien ne part tout seul, « Lancer » reste possible."
        stored={String(view.maxSessions)}
        parse={(text) => parseWhole(text, MAX_SESSION_CAP)}
        message={SESSION_CAP_MESSAGE}
        save={(maxSessions) => save({ maxSessions })}
      />
      <NumberSetting
        label="Quota"
        field="quotaPercent"
        hint="Au-delà de ce taux d’utilisation du compte choisi, plus rien ne part tout seul. En pourcentage."
        stored={formatPercent(view.quotaPercent)}
        parse={parsePercentText}
        message="Un pourcentage de 0 à 100, par exemple 90"
        save={(quotaPercent) => save({ quotaPercent })}
      />
      <NumberSetting
        label="Rattrapage"
        field="catchUpHours"
        hint="Heures de retard au-delà desquelles une exécution planifiée manquée ne part plus au réveil de la machine."
        stored={String(view.catchUpHours)}
        parse={(text) => parseWhole(text, 72)}
        message={WHOLE_NUMBER_MESSAGE(72)}
        save={(catchUpHours) => save({ catchUpHours })}
      />
      <Setting
        label="Session imposée"
        hint="Un epic confié à une session ne démarre qu’après la fin du précédent."
        error={oneRun.error}
      >
        <ChoiceGroup
          compact
          label="Session imposée"
          value={view.oneEntrustedRunAtATime ? 'one' : 'several'}
          disabled={oneRun.busy}
          options={[
            { value: 'one', label: 'une exécution à la fois' },
            { value: 'several', label: 'plusieurs en même temps' },
          ]}
          onChange={(next) => {
            if ((next === 'one') !== view.oneEntrustedRunAtATime) void oneRun.run(next === 'one');
          }}
        />
      </Setting>
    </>
  );
}
