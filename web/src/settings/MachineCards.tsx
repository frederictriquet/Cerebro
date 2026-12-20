import { setAdvisor } from '../api.ts';
import { useAsyncAction } from '../async-action.ts';
import { ChoiceGroup } from '../ChoiceGroup.tsx';
import { useMachineSettings } from '../frame/MachineSettings.tsx';
import { SlackPanel } from '../frame/SlackPanel.tsx';
import { compatibilityText, useMachineInfo, versionLabel } from '../MachineSwitcher.tsx';
import { useStore } from '../store.tsx';
import { TrustFoldersPanel } from '../TrustFoldersSettings.tsx';
import { UsageDetail } from '../UsageGauges.tsx';
import { SaveError } from './controls.tsx';
import { useDraft } from './use-autosave.ts';

// [SPEC-UI-9] The cards of the machine column. They show and change the settings the status bar reads (the frame holds
// them once, `useMachineSettings`), so a change made here shows in the status bar at once.

export function AccountsCard() {
  const { usage } = useMachineSettings();
  return <UsageDetail state={usage} />;
}

export function SlackMachineCard() {
  const { slack, setSlack, slackFailure, reloadSlack } = useMachineSettings();
  if (slack === null) {
    return (
      <>
        <p className="form-error" role="alert">
          {slackFailure ?? 'Chargement du statut Slack…'}
        </p>
        <div className="row-actions">
          <button type="button" className="btn" onClick={reloadSlack}>
            Réessayer
          </button>
        </div>
      </>
    );
  }
  return <SlackPanel status={slack} onChange={setSlack} />;
}

export function NotificationsCard() {
  const { muted, setMuted, desktopNotif, setDesktopNotif } = useStore();
  return (
    <>
      <label className="slack-toggle" title={muted ? 'Activer le son' : 'Couper le son'}>
        <input type="checkbox" checked={!muted} onChange={(event) => setMuted(!event.target.checked)} />
        Son des alertes
      </label>
      <label
        className="slack-toggle"
        title="Toaster du bureau et son de l’OS quand une session demande votre attention"
      >
        <input type="checkbox" checked={desktopNotif} onChange={(event) => setDesktopNotif(event.target.checked)} />
        Notifications système
      </label>
      <p className="hint">Ces deux réglages valent pour ce navigateur.</p>
    </>
  );
}

/**
 * The advisor model of `claude --advisor`, saved at the click on a model, or when the free field is left for a model
 * outside the catalog. A refused save puts the server's value back and says why.
 */
function AdvisorSetting() {
  const { agents } = useStore();
  const { advisor } = useMachineSettings();
  const { run, busy, error } = useAsyncAction(
    async (value: string) => {
      const model = value.trim();
      advisor.setModel((await setAdvisor(model === '' ? null : model)).model);
    },
    { fallback: 'Enregistrement impossible' },
  );
  const stored = advisor.model ?? '';
  const { draft, setDraft, leave } = useDraft(stored);
  if (advisor.model === undefined) return <p className="empty-hint">Chargement…</p>;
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
          ...models.map((model) => ({ value: model.value, label: model.label, title: model.description || undefined })),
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

export function AdvisorTrustCard() {
  const { trustFolders } = useMachineSettings();
  return (
    <>
      <AdvisorSetting />
      {trustFolders.enabled === undefined ? (
        <p className="empty-hint">Chargement…</p>
      ) : (
        <TrustFoldersPanel enabled={trustFolders.enabled} onChange={trustFolders.setEnabled} />
      )}
    </>
  );
}

export function MachinesCard() {
  const info = useMachineInfo();
  if (info === null) return <p className="empty-hint">Chargement…</p>;
  return (
    <>
      <ul className="settings-machines">
        <li>
          <strong>{info.local.name}</strong> <span className="pill">cette machine</span>{' '}
          <span className="meta">
            {info.local.version === null ? 'version inconnue' : `Cerebro ${versionLabel(info.local.version)}`}
          </span>
        </li>
        {info.remotes.map((remote) => (
          <li key={remote.id}>
            <strong>{remote.name}</strong> <span className="meta">{compatibilityText(remote.status)}</span>
          </li>
        ))}
      </ul>
      {info.remotes.length === 0 ? <p className="hint">Aucune autre machine n’est reliée à celle-ci.</p> : null}
    </>
  );
}
