import { useState } from 'react';
import { AdvisorPanel } from '../AdvisorSettings.tsx';
import { ExtensionsDialog } from '../ExtensionsDialog.tsx';
import { plural } from '../format.ts';
import { AppVersion } from '../MachineSwitcher.tsx';
import { useStore } from '../store.tsx';
import { TrustFoldersPanel } from '../TrustFoldersSettings.tsx';
import { UsageDetail, UsageSummary } from '../UsageGauges.tsx';
import { useMachineSettings } from './MachineSettings.tsx';
import { PlannerItem } from './PlannerItem.tsx';
import { Popover } from './Popover.tsx';
import { SlackPanel } from './SlackPanel.tsx';

/**
 * [SPEC-UI-1] Status bar: connection (and, in red, the reason why the server cannot read the processes while `ps`
 * fails), Slack, sound, notifications, Advisor, Trust, extensions, the runs of the planner
 * that remain today ([SPEC-AG-6]), quota gauges and version. A panel opens above its item; the Settings space shows the
 * same panels, over the same state (`MachineSettingsProvider`) ([SPEC-UI-2], [SPEC-UI-9]).
 */
export function StatusBar() {
  const { extensions, connected, procFailure, muted, setMuted, desktopNotif, setDesktopNotif } = useStore();
  const { slack, setSlack, slackFailure, reloadSlack, advisor, trustFolders, usage } = useMachineSettings();
  const [showExtensions, setShowExtensions] = useState(false);
  const slackOn = slack?.enabled === true || slack?.watchEnabled === true;

  return (
    <footer className="statusbar" aria-label="État de cette machine">
      <span className={`status-item connection ${connected ? 'on' : 'off'}`} role="status">
        <span className="status-dot" aria-hidden="true" />
        {connected ? 'connecté' : 'reconnexion…'}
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
      <button
        type="button"
        className={`status-item status-button${desktopNotif ? '' : ' off'}`}
        aria-pressed={desktopNotif}
        title={
          desktopNotif
            ? 'Couper les notifications système (toaster du bureau et son de l’OS)'
            : 'Réactiver les notifications système'
        }
        onClick={() => setDesktopNotif(!desktopNotif)}
      >
        Notif
      </button>
      <Popover
        label="Advisor"
        placement="top"
        align="left"
        trigger={({ open, toggle, panelId }) => (
          <button
            type="button"
            className="status-item status-button"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            title="Advisor Claude (expérimental) : modèle conseiller passé à claude --advisor, pour toutes les sessions"
            onClick={toggle}
          >
            Advisor <b>{advisor.model === undefined ? '…' : (advisor.model ?? 'désactivé')}</b>
          </button>
        )}
      >
        {() =>
          advisor.model === undefined ? (
            <p className="empty-hint">Chargement…</p>
          ) : (
            <AdvisorPanel model={advisor.model} onChange={advisor.setModel} />
          )
        }
      </Popover>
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
            Trust <b>{trustFolders.enabled === undefined ? '…' : trustFolders.enabled ? 'automatique' : 'manuel'}</b>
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
        Extensions <b>{extensions.length === 0 ? 'aucune' : plural(extensions.length, 'configurée')}</b>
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
