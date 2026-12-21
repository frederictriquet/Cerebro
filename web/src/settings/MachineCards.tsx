import { AdvisorPanel } from '../AdvisorSettings.tsx';
import { useMachineSettings } from '../frame/MachineSettings.tsx';
import { SlackPanel } from '../frame/SlackPanel.tsx';
import { compatibilityText, useMachineInfo, versionLabel } from '../MachineSwitcher.tsx';
import { useStore } from '../store.tsx';
import { TrustFoldersPanel } from '../TrustFoldersSettings.tsx';
import { UsageDetail } from '../UsageGauges.tsx';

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

/** The advisor model, shared with the window of the status bar (`AdvisorPanel`). */
function AdvisorSetting() {
  const { advisor } = useMachineSettings();
  if (advisor.model === undefined) return <p className="empty-hint">Chargement…</p>;
  return <AdvisorPanel model={advisor.model} onChange={advisor.setModel} />;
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
