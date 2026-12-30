import { useState } from 'react';
import { setBugReportShown, useBugReportShown } from '../bug-report/shown.ts';
import { useMachineSettings } from '../frame/MachineSettings.tsx';
import { readMeetingSilence, writeMeetingSilence } from '../meeting-state.ts';
import { SlackPanel } from '../frame/SlackPanel.tsx';
import { compatibilityText, useMachineInfo, versionLabel } from '../MachineSwitcher.tsx';
import { useStore } from '../store.tsx';
import { TrustFoldersPanel } from '../TrustFoldersSettings.tsx';
import { UsageTable } from '../UsageGauges.tsx';
import { Setting } from './controls.tsx';

// [SPEC-UI-9] The cards of the machine column. They show and change the settings the status bar reads (the frame holds
// them once, `useMachineSettings`), so a change made here shows in the status bar at once.

export function AccountsCard() {
  const { usage } = useMachineSettings();
  return <UsageTable state={usage} />;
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
  // [SPEC-AG-4] Read back from the browser after each write: a refused write puts the box back where it was.
  const [silence, setSilence] = useState(readMeetingSilence);
  const [silenceError, setSilenceError] = useState<string | null>(null);
  return (
    <>
      <Setting label="Navigateur" hint="Ces réglages valent pour ce navigateur." error={null}>
        <label
          className="slack-toggle"
          title={desktopNotif ? 'Couper les notifications système' : 'Activer les notifications système'}
        >
          <input type="checkbox" checked={desktopNotif} onChange={(event) => setDesktopNotif(event.target.checked)} />
          notifications
        </label>
        <label className="slack-toggle" title={muted ? 'Activer le son' : 'Couper le son'}>
          <input type="checkbox" checked={!muted} onChange={(event) => setMuted(!event.target.checked)} />
          son
        </label>
      </Setting>
      <Setting
        label="Silence"
        hint="Pendant une réunion Outlook en cours, ni bip ni toaster pour les sessions et les tâches ; les alertes restent comptées."
        error={silenceError}
      >
        <label className="slack-toggle">
          <input
            type="checkbox"
            checked={silence}
            onChange={(event) => {
              setSilenceError(writeMeetingSilence(event.target.checked));
              setSilence(readMeetingSilence());
            }}
          />
          pendant les réunions Outlook
        </label>
      </Setting>
    </>
  );
}

/** [SPEC-BR-2] The floating button of the bug reports, shown or not in this browser. */
export function BugReportCard() {
  const shown = useBugReportShown();
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <Setting
      label="Navigateur"
      hint="Ce réglage vaut pour ce navigateur."
      error={failure === null ? null : `Choix non mémorisé : ${failure}`}
    >
      <label className="slack-toggle">
        <input
          type="checkbox"
          checked={shown}
          onChange={(event) => setFailure(setBugReportShown(event.target.checked))}
        />
        afficher le bouton
      </label>
    </Setting>
  );
}

/** Trust: the same panel as the window of the status bar (`TrustFoldersPanel`), over the same state. */
export function TrustCard() {
  const { trustFolders } = useMachineSettings();
  return trustFolders.enabled === undefined ? (
    <p className="empty-hint">Chargement…</p>
  ) : (
    <TrustFoldersPanel enabled={trustFolders.enabled} onChange={trustFolders.setEnabled} />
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
      {info.remotes.length === 0 ? <p className="state-note">Aucune autre machine n’est reliée à celle-ci.</p> : null}
    </>
  );
}
