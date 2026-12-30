import { useState } from 'react';
import { ExtensionsDialog } from '../ExtensionsDialog.tsx';
import { AppVersion } from '../MachineSwitcher.tsx';
import { notificationPermission } from '../agenda/reminder-channels.ts';
import { useStore } from '../store.tsx';
import { TrustFoldersPanel } from '../TrustFoldersSettings.tsx';
import { UsageDetail, UsageSummary } from '../UsageGauges.tsx';
import { useMachineSettings } from './MachineSettings.tsx';
import { PlannerItem } from './PlannerItem.tsx';
import { Popover } from './Popover.tsx';
import { SlackPanel } from './SlackPanel.tsx';

/**
 * [SPEC-PL-3] « Notif », and in red what keeps the browser from showing any notification: a switch that is on while the
 * browser refuses would let the owner wait for a notice that never comes.
 */
function NotificationsButton({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [, setAsked] = useState<NotificationPermission | null>(null);
  // Read at each render: the browser changes it without telling the page.
  const permission = on ? notificationPermission() : 'granted';
  const [label, title] = {
    granted: [
      'Notif',
      on
        ? 'Couper les notifications système (toaster du bureau et son de l’OS)'
        : 'Réactiver les notifications système',
    ],
    default: ['Autoriser les notifications', 'Le navigateur n’a pas encore l’autorisation de les afficher'],
    denied: [
      'Notif bloquées',
      'Le navigateur refuse les notifications de Cerebro : autorise-les dans les réglages du site, à gauche de l’adresse. Un clic ici les coupe.',
    ],
    unsupported: [
      'Notif indisponibles',
      'Ce navigateur n’affiche pas de notifications système. Un clic ici les coupe.',
    ],
  }[permission];
  return (
    <button
      type="button"
      className={`status-item status-button${on ? '' : ' off'}${permission === 'granted' ? '' : ' failing'}`}
      aria-pressed={on}
      title={title}
      onClick={() => {
        if (permission === 'default') void Notification.requestPermission().then(setAsked);
        else onChange(!on);
      }}
    >
      {label}
    </button>
  );
}

/**
 * [SPEC-UI-1] Status bar: connection (and, in red, the reason why the server cannot read the processes while `ps`
 * fails), Slack, sound, notifications, Trust, extensions, the runs of the planner
 * that remain today ([SPEC-AG-6]), quota gauges and version. A panel opens above its item; the Settings space shows the
 * same panels, over the same state (`MachineSettingsProvider`) ([SPEC-UI-2], [SPEC-UI-9]).
 */
export function StatusBar() {
  const { extensions, connected, procFailure, muted, setMuted, desktopNotif, setDesktopNotif } = useStore();
  const { slack, setSlack, slackFailure, reloadSlack, trustFolders, usage } = useMachineSettings();
  const [showExtensions, setShowExtensions] = useState(false);
  const slackOn = slack?.enabled === true || slack?.watchEnabled === true;

  return (
    <footer className="statusbar" aria-label="État de cette machine">
      <span className={`status-item connection ${connected ? 'on' : 'off'}`} role="status">
        <span className="status-dot" aria-hidden="true" />
        {connected ? 'Connecté' : 'Reconnexion…'}
      </span>
      {procFailure ? (
        <span
          className="status-item failing"
          role="alert"
          title="Le serveur ne peut pas lire les processus de cette machine : une session dont le processus n’est pas retrouvé peut être close à tort. Ce message disparaît quand la lecture refonctionne."
        >
          {`Lecture des processus impossible : ${procFailure}`}
        </span>
      ) : null}
      <Popover
        label="Slack"
        placement="top"
        align="left"
        trigger={({ open, toggle, panelId }) => (
          <button
            type="button"
            className={`status-item status-button ${slackOn ? 'on' : 'off'}`}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            title={
              slack === null
                ? 'Statut Slack indisponible : cliquer pour voir le détail'
                : slackOn
                  ? 'Réglages des notifications et des fils surveillés Slack'
                  : 'Slack non configuré (voir README)'
            }
            onClick={toggle}
          >
            <span className="status-dot" aria-hidden="true" />
            Slack
          </button>
        )}
      >
        {(close) =>
          slack === null ? (
            <div className="popover-section">
              <p className="form-error" role="alert">
                {slackFailure ?? 'Chargement du statut Slack…'}
              </p>
              <button type="button" className="btn" onClick={reloadSlack}>
                Réessayer
              </button>
            </div>
          ) : (
            <SlackPanel status={slack} onChange={setSlack} onNavigate={close} />
          )
        }
      </Popover>
      <button
        type="button"
        className={`status-item status-button${muted ? ' off' : ''}`}
        aria-pressed={!muted}
        title={muted ? 'Activer le son' : 'Couper le son'}
        onClick={() => setMuted(!muted)}
      >
        Son
      </button>
      <NotificationsButton on={desktopNotif} onChange={setDesktopNotif} />
      <Popover
        label="Trust"
        placement="top"
        align="left"
        trigger={({ open, toggle, panelId }) => (
          <button
            type="button"
            className="status-item status-button"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            title="Approbation automatique du dossier de travail des sessions (Claude, Codex, Grok, Gemini)"
            onClick={toggle}
          >
            Trust {trustFolders.enabled === undefined ? '…' : trustFolders.enabled ? 'auto' : 'manuel'}
          </button>
        )}
      >
        {() =>
          trustFolders.enabled === undefined ? (
            <p className="empty-hint">Chargement…</p>
          ) : (
            <TrustFoldersPanel enabled={trustFolders.enabled} onChange={trustFolders.setEnabled} />
          )
        }
      </Popover>
      <button
        type="button"
        className="status-item status-button"
        title="Catalogue des fonctionnalités supplémentaires (serveurs MCP, skills) activables par projet ou au lancement"
        onClick={() => setShowExtensions(true)}
      >
        Extensions {extensions.length}
      </button>
      {showExtensions ? <ExtensionsDialog onClose={() => setShowExtensions(false)} /> : null}
      <PlannerItem />
      <div className="status-right">
        <Popover
          label="Consommation"
          placement="top"
          align="right"
          trigger={({ open, toggle, panelId }) => (
            <button
              type="button"
              className="status-item status-button usage-button"
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              title="Consommation des abonnements : détail, réinitialisations, mises à jour des CLI"
              onClick={toggle}
            >
              <UsageSummary state={usage} />
            </button>
          )}
        >
          {() => (
            <section className="popover-section">
              <h2>Consommation</h2>
              <UsageDetail state={usage} />
            </section>
          )}
        </Popover>
        <AppVersion />
      </div>
    </footer>
  );
}
