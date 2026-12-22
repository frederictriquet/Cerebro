import { AgentLabel } from './AgentLabel.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, getUpdates, getUsage, setAutoUpdate, startUpdate } from './api.ts';
import { AGENT_LABEL, errorMessage, formatDateTime, formatDuration, relativeTime } from './format.ts';
import { ceilingMark, heldOut, heldOutTitle, NO_CEILING, type Ceiling } from './frame/quota-ceiling.ts';
import { hiddenWeight, rowItems } from './frame/row-overflow.ts';
import { summaryEntries } from './frame/usage-summary.ts';
import { useNow, usePolling } from './polling.tsx';
import { loadScheduler } from './settings/scheduler-api.ts';
import { useStore } from './store.tsx';
import type { AgentAuth, AgentUpdate, AgentUsage, UsageWindow } from '../../shared/machine.ts';
import type { ClaudeAccountInfo } from '../../shared/types.ts';

/** Why a team login has no gauge: /usage hits the same endpoint and gets no percent. */
const GROK_USAGE_HINT = [
  "Compte d'équipe : xAI ne publie pas de pourcentage de conso pour ce login.",
  '/usage lit GET /v1/billing?format=credits : la fenêtre hebdomadaire est renvoyée, sans creditUsagePercent ni répartition par produit. Le plafond mensuel est à 0.',
  "Les limites (débit de l'API, crédits) se règlent dans la console xAI par un admin. Le jeton OAuth d'un membre ne peut pas les lire.",
].join('\n');

const REFRESH_MS = 60_000;
// While a CLI updates, follow it closely.
const UPDATING_REFRESH_MS = 3_000;
const DAY_MS = 86_400_000;

function resetDate(resetsAt: string): string {
  return new Date(resetsAt).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

function level(percent: number): 'ok' | 'warn' | 'high' {
  if (percent >= 90) return 'high';
  if (percent >= 70) return 'warn';
  return 'ok';
}

/** Share of the window already elapsed: consumption ahead of it means the limit will be hit early. */
function elapsedPercent(window: UsageWindow, now: number): number | null {
  if (window.resetsAt === null || window.minutes === null) return null;
  const remaining = (Date.parse(window.resetsAt) - now) / 60_000;
  return Math.min(100, Math.max(0, 100 - (remaining / window.minutes) * 100));
}

// [SPEC Comptes Claude › Jauges] One Claude entry per account when there are several.
function usageKey(usage: AgentUsage): string {
  return usage.account === undefined ? usage.agent : `${usage.agent}:${usage.account.id ?? ''}`;
}

function accountName(account: ClaudeAccountInfo): string {
  return account.label.split('@')[0] ?? account.label;
}

function usageTitle(usage: AgentUsage): string {
  return usage.account === undefined
    ? AGENT_LABEL[usage.agent]
    : `${AGENT_LABEL[usage.agent]} · ${usage.account.label}`;
}

function Gauge({
  window,
  now,
  ceiling = null,
  compact = false,
  shortLabel,
}: {
  window: UsageWindow;
  now: number;
  /** The ceiling of the scheduler, marked on the gauge ([SPEC-PL-5]). */
  ceiling?: number | null;
  compact?: boolean;
  /** The name of the window in the status bar; the full name stays in the tooltip and the accessible name. */
  shortLabel?: string;
}) {
  const percent = Math.round(window.percent);
  const elapsed = elapsedPercent(window, now);
  const mark = ceilingMark(ceiling);
  const title = [
    `${window.label} : ${percent} % utilisé`,
    elapsed === null ? null : `${Math.round(elapsed)} % de la période écoulée`,
    ceiling === null ? null : `plafond de lancement ${Math.round(ceiling)} %`,
    window.resetsAt === null ? null : `réinitialisation ${resetDate(window.resetsAt)}`,
  ]
    .filter(Boolean)
    .join('\n');
  if (compact) {
    return (
      <span
        className={`gauge-bar ${level(window.percent)}`}
        title={title}
        role="meter"
        aria-label={window.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        data-weight={1}
      >
        <span className="gauge-bar-label">{shortLabel ?? window.label}</span>
        {/* A gauge at 0 % draws no track, as in the mockup: the figure says it all, and the bar keeps its room. */}
        {percent === 0 ? null : (
          <span className="gauge-bar-track">
            <span className="gauge-bar-fill" style={{ width: `${Math.min(100, Math.max(0, window.percent))}%` }} />
            {elapsed === null ? null : <span className="gauge-bar-pace" style={{ left: `${elapsed}%` }} />}
            {mark === null ? null : <span className="gauge-bar-ceiling" style={{ left: `${mark}%` }} />}
          </span>
        )}
        <span className="gauge-bar-value">{percent} %</span>
      </span>
    );
  }
  // Fragment: label, track and value are cells of the section's grid, so columns line up across agents.
  return (
    <>
      <span className="gauge-label" title={title}>
        {window.label}
      </span>
      <div
        className="gauge-track"
        title={title}
        role="meter"
        aria-label={`${window.label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className={`gauge-fill ${level(window.percent)}`} style={{ width: `${window.percent}%` }} />
        {elapsed === null ? null : <div className="gauge-pace" style={{ left: `${elapsed}%` }} />}
        {mark === null ? null : <div className="gauge-ceiling" style={{ left: `${mark}%` }} />}
      </div>
      <span className={`gauge-value ${level(window.percent)}`} title={title}>
        {percent} %
      </span>
      {window.resetsAt === null ? null : (
        <span className="gauge-reset">réinit. dans {formatDuration(Date.parse(window.resetsAt) - now)}</span>
      )}
    </>
  );
}

/** Login status: a firm deadline when the CLI records one (Claude), otherwise the last renewal. */
function AuthLine({ auth, now }: { auth: AgentAuth; now: number }) {
  if (auth.error !== null) return <span className="auth-line high">{auth.error}</span>;
  if (auth.loginExpiresAt !== null) {
    const left = Date.parse(auth.loginExpiresAt) - now;
    const tone = left <= DAY_MS ? ' high' : left <= 3 * DAY_MS ? ' warn' : '';
    return (
      <span
        className={`auth-line${tone}`}
        title={`Le jeton de renouvellement expire le ${formatDateTime(auth.loginExpiresAt)}`}
      >
        {left <= 0 ? 'Reconnexion requise' : `Reconnexion dans ${formatDuration(left)}`}
      </span>
    );
  }
  const expired = auth.accessExpiresAt !== null && Date.parse(auth.accessExpiresAt) <= now;
  const title = [
    "Renouvelée automatiquement : la date de reconnexion n'est pas publiée par le CLI",
    auth.accessExpiresAt === null ? null : `jeton d'accès valable jusqu'au ${formatDateTime(auth.accessExpiresAt)}`,
    expired ? 'il sera renouvelé au prochain lancement' : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <span className="auth-line" title={title}>
      {auth.renewedAt === null
        ? 'Connexion renouvelée auto.'
        : `Connexion renouvelée ${relativeTime(Date.parse(auth.renewedAt), now)}`}
    </span>
  );
}

/** Installed version, update button when a newer one exists, and the auto-update switch. */
function UpdateLine({ update, onChange }: { update: AgentUpdate; onChange: (next: AgentUpdate) => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  const act = (call: () => Promise<AgentUpdate>): void => {
    setFailed(null);
    void call().then(onChange, (cause: unknown) => setFailed(errorMessage(cause)));
  };
  const lastFailure = update.lastRun !== null && !update.lastRun.ok ? update.lastRun : null;
  const checked = update.checkedAt === null ? null : `vérifié le ${formatDateTime(update.checkedAt)}`;
  return (
    <div className="update-line">
      <span className="update-version" title={[update.error, checked].filter(Boolean).join('\n')}>
        {update.installed === null ? 'version inconnue' : `v${update.installed}`}
      </span>
      {update.updating ? (
        <span className="update-badge busy">Mise à jour…</span>
      ) : update.available ? (
        <button
          type="button"
          className="update-badge"
          title={`Installer ${update.latest ?? ''} (les sessions ouvertes gardent leur version jusqu'à relance)`}
          onClick={() => act(() => startUpdate(update.agent))}
        >
          ↑ {update.latest}
        </button>
      ) : update.error === null ? (
        <span className="update-ok" title={checked ?? undefined}>
          à jour
        </span>
      ) : (
        <span className="update-error" title={update.error}>
          ⚠
        </span>
      )}
      <label
        className="update-auto"
        title="Installer automatiquement les nouvelles versions (vérification toutes les heures)"
      >
        <input
          type="checkbox"
          checked={update.auto}
          onChange={(event) => {
            const auto = event.target.checked;
            act(() => setAutoUpdate(update.agent, auto));
          }}
        />
        auto update
      </label>
      {lastFailure === null ? null : (
        <p className="usage-error" title={lastFailure.output}>
          Échec de la mise à jour ({formatDateTime(lastFailure.at)}) : {lastFailure.output.split('\n').at(-1)}
        </p>
      )}
      {failed === null ? null : <p className="usage-error">{failed}</p>}
    </div>
  );
}

/** « hors lancements »: the account reached the ceiling of the scheduler, nothing starts by itself on it ([SPEC-PL-5]). */
function HeldOut({ ceiling }: { ceiling: number }) {
  return (
    <span className="usage-held" title={heldOutTitle(ceiling)}>
      hors lancements
    </span>
  );
}

function AgentGauges({
  usage,
  update,
  now,
  ceiling,
  onUpdate,
}: {
  usage: AgentUsage;
  update: AgentUpdate | undefined;
  now: number;
  ceiling: number | null;
  onUpdate: (next: AgentUpdate) => void;
}) {
  const updated = usage.updatedAt === null ? null : Date.parse(usage.updatedAt);
  return (
    <div className="usage-agent">
      <div className="usage-agent-head">
        <span className="usage-agent-name">
          <AgentLabel agent={usage.agent} />
          {usage.account === undefined ? null : (
            <span className="usage-account" title={usage.account.label}>
              {accountName(usage.account)}
            </span>
          )}
          {ceiling !== null && heldOut(usage.windows, ceiling) ? <HeldOut ceiling={ceiling} /> : null}
        </span>
        {usage.auth === null ? null : <AuthLine auth={usage.auth} now={now} />}
      </div>
      {update === undefined ? null : <UpdateLine update={update} onChange={onUpdate} />}
      {usage.windows.map((w) => (
        <Gauge key={w.label} window={w} now={now} ceiling={ceiling} />
      ))}
      {usage.agent === 'codex' && updated !== null ? (
        <span className="usage-updated" title="Codex ne publie ses quotas que pendant qu'il tourne">
          quotas relevés {relativeTime(updated, now)}
        </span>
      ) : null}
      {usage.error === null ? null : (
        <p className="usage-error" title={usage.agent === 'grok' ? GROK_USAGE_HINT : undefined}>
          {usage.error}
        </p>
      )}
    </div>
  );
}

/** Quotas and CLI versions, polled once: the status bar summary and the detail panel read the same state. */
export function useUsage() {
  const [usage, setUsage] = useState<AgentUsage[] | null>(null);
  const [failed, setFailed] = useState(false);

  usePolling(getUsage, REFRESH_MS, {
    onData: (result) => {
      setUsage(result);
      setFailed(false);
    },
    onError: () => setFailed(true),
  });

  // [SPEC-PL-5] The ceiling of the scheduler, read again when the Pipeline changes (a new value saved in the settings).
  const { pipelineVersion, connected } = useStore();
  const [ceiling, setCeiling] = useState<Ceiling>(NO_CEILING);
  useEffect(() => {
    if (!connected) return undefined;
    let live = true;
    loadScheduler().then(
      (view) => {
        if (live) setCeiling({ percent: view.quotaPercent, error: null });
      },
      (cause: unknown) => {
        // A machine without the planner has no ceiling to show ([SPEC-PL-15]): that is not a failure.
        if (live)
          setCeiling({
            percent: null,
            error: cause instanceof ApiError && cause.status === 404 ? null : errorMessage(cause),
          });
      },
    );
    return () => {
      live = false;
    };
  }, [pipelineVersion, connected]);

  const [updates, setUpdates] = useState<AgentUpdate[]>([]);
  const updating = updates.some((u) => u.updating);
  usePolling(getUpdates, updating ? UPDATING_REFRESH_MS : REFRESH_MS, { onData: setUpdates, onError: () => {} });
  const replaceUpdate = (next: AgentUpdate): void => {
    setUpdates((current) => current.map((u) => (u.agent === next.agent ? next : u)));
  };
  return { usage, failed, ceiling, updates, replaceUpdate };
}

export type UsageState = ReturnType<typeof useUsage>;

/**
 * [SPEC-UI-1] The status bar: the agent named in its color (« Claude », « Claude 2 »; the account is in the tooltip),
 * then its gauges (`summaryEntries`: the main Claude account shows all of them, the others their week). The row is one
 * line high: the accounts that do not fit wrap out of sight, and `+N` counts the gauges left out (all of them are in
 * the panel the button opens).
 * The first account, when it does not fit whole, keeps its name and the gauges that fit whole: no gauge is cut.
 */
export function UsageSummary({ state }: { state: UsageState }) {
  const now = useNow();
  const { usage, failed } = state;
  const ceiling = state.ceiling.percent;
  const row = useRef<HTMLSpanElement>(null);
  const [hidden, setHidden] = useState(0);
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return undefined;
    const measure = (): void => setHidden(hiddenWeight(rowItems(element), element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [usage]);
  if (usage === null) {
    return (
      <span className={`usage-summary-empty${failed ? ' failed' : ''}`}>
        {failed ? 'Consommation indisponible' : 'Consommation…'}
      </span>
    );
  }
  return (
    <>
      <span ref={row} className="usage-summary" role="group" aria-label="Résumé des consommations">
        {summaryEntries(usage, ceiling).map(({ usage: u, name, windows }) => (
          <span
            key={usageKey(u)}
            className="usage-summary-agent"
            role="group"
            aria-label={usageTitle(u)}
            data-weight={Math.max(1, windows.length)}
          >
            <span className={`usage-agent usage-agent-${u.agent}`} title={usageTitle(u)}>
              {name}
            </span>
            {windows.map(({ window: w, label }) => (
              <Gauge key={w.label} window={w} now={now} ceiling={ceiling} compact shortLabel={label} />
            ))}
            {ceiling !== null && heldOut(u.windows, ceiling) ? <HeldOut ceiling={ceiling} /> : null}
            {u.windows.length === 0 ? (
              <span
                className="usage-summary-empty"
                title={u.error ?? 'Consommation indisponible'}
                aria-label="Consommation indisponible"
              >
                —
              </span>
            ) : null}
          </span>
        ))}
      </span>
      {hidden === 0 ? null : (
        <span className="usage-more" title={`${hidden} jauge${hidden > 1 ? 's' : ''} de plus dans le panneau`}>
          +{hidden}
        </span>
      )}
    </>
  );
}

/** Gauges with their resets, login deadline and CLI versions, account by account. */
export function UsageDetail({ state }: { state: UsageState }) {
  const now = useNow();
  const { usage, failed, ceiling, updates, replaceUpdate } = state;
  if (usage === null) return <p className="empty-hint">{failed ? 'Indisponible' : 'Chargement…'}</p>;
  return (
    <div className="usage-grid">
      {ceiling.error === null ? null : (
        <p className="usage-error" role="alert">
          Plafond de lancement illisible : {ceiling.error}
        </p>
      )}
      {usage.map((u) => (
        <AgentGauges
          key={usageKey(u)}
          usage={u}
          ceiling={ceiling.percent}
          // The CLI is shared by every account: its version line shows under the main one only.
          update={u.account?.id ? undefined : updates.find((x) => x.agent === u.agent)}
          now={now}
          onUpdate={replaceUpdate}
        />
      ))}
    </div>
  );
}
