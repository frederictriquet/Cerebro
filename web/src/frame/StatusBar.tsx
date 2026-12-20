import { useCallback, useEffect, useRef, useState } from 'react';
import { AdvisorPanel, useAdvisor } from '../AdvisorSettings.tsx';
import { getSlackStatus } from '../api.ts';
import { ExtensionsDialog } from '../ExtensionsDialog.tsx';
import { errorMessage, plural } from '../format.ts';
import { AppVersion } from '../MachineSwitcher.tsx';
import { useStore } from '../store.tsx';
import { TrustFoldersPanel, useTrustFolders } from '../TrustFoldersSettings.tsx';
import { UsageDetail, UsageSummary, useUsage } from '../UsageGauges.tsx';
import { Popover } from './Popover.tsx';
import { SlackPanel } from './SlackPanel.tsx';
import type { SlackStatus } from '../../../shared/machine.ts';

// Slack status of the machine, loaded at mount and again at each reconnection while it is missing.
function useSlackStatus(connected: boolean) {
  const [slack, setSlack] = useState<SlackStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(() => {
    void getSlackStatus().then(
      (status) => {
        if (!mounted.current) return;
        setSlack(status);
        setFailure(null);
      },
      (cause: unknown) => {
        if (mounted.current) setFailure(errorMessage(cause, 'Statut Slack indisponible'));
      },
    );
  }, []);
  const loaded = slack !== null;
  useEffect(() => {
    if (!loaded) load();
  }, [connected, loaded, load]);
  return { slack, setSlack, failure, reload: load };
}

/**
 * [SPEC-UI-1] Status bar: connection, Slack, sound, notifications, Advisor, Trust, extensions, quota gauges and
 * version. A panel opens above its item; the settings screens take over the same panels ([SPEC-UI-2]).
 */
export function StatusBar() {
  const { extensions, connected, muted, setMuted, desktopNotif, setDesktopNotif } = useStore();
  const { slack, setSlack, failure, reload } = useSlackStatus(connected);
  const advisor = useAdvisor();
  const trustFolders = useTrustFolders();
  const usage = useUsage();
  const [showExtensions, setShowExtensions] = useState(false);
  const slackOn = slack?.enabled === true || slack?.watchEnabled === true;

  return (
    <footer className="statusbar" aria-label="État de cette machine">
      <span className={`status-item connection ${connected ? 'on' : 'off'}`} role="status">
        <span className="status-dot" aria-hidden="true" />
        {connected ? 'connecté' : 'reconnexion…'}
      </span>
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
                {failure ?? 'Chargement du statut Slack…'}
              </p>
              <button type="button" className="btn" onClick={reload}>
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
