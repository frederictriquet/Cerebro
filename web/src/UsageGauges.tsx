import { AgentLabel, AgentLogo } from './AgentLabel.tsx';
import { Help } from './Help.tsx';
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

/** What failed, once: a sentence that another one contains (« Pas de connexion » in « Pas de connexion. Reconnexion : … ») is dropped. */
function distinctSentences(texts: readonly (string | null)[]): string[] {
  const unique = [...new Set(texts.filter((text) => text !== null))];
  return unique.filter((text) => !unique.some((other) => other !== text && other.includes(text)));
}

/** « claude », « claude 2 »: the name of the status bar (the second Claude account carries its rank). */
function accountRankName(usage: AgentUsage, all: readonly AgentUsage[]): string {
  const rank = usage.agent === 'claude' ? all.filter((entry) => entry.agent === 'claude').indexOf(usage) : 0;
  return rank > 0 ? `${AGENT_LABEL[usage.agent]} ${rank + 1}` : AGENT_LABEL[usage.agent];
}

function usageTitle(usage: AgentUsage): string {
  return usage.account === undefined
    ? AGENT_LABEL[usage.agent]
    : `${AGENT_LABEL[usage.agent]} · ${usage.account.label}`;
}

/** What the tooltip of a gauge says: the figure, how much of the period went by, the ceiling, the reset. */
function gaugeTitle(window: UsageWindow, now: number, ceiling: number | null): string {
  const elapsed = elapsedPercent(window, now);
  return [
    `${window.label} : ${Math.round(window.percent)} % utilisé`,
    elapsed === null ? null : `${Math.round(elapsed)} % de la période écoulée`,
    ceiling === null ? null : `plafond de lancement ${Math.round(ceiling)} %`,
    window.resetsAt === null ? null : `réinitialisation ${resetDate(window.resetsAt)}`,
  ]
    .filter(Boolean)
    .join('\n');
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
  const title = gaugeTitle(window, now, ceiling);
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

/** The call of an update action of a CLI, and what it answered when it failed. */
function useUpdateAction(onChange: (next: AgentUpdate) => void) {
  const [failed, setFailed] = useState<string | null>(null);
  const act = (call: () => Promise<AgentUpdate>): void => {
    setFailed(null);
    void call().then(onChange, (cause: unknown) => setFailed(errorMessage(cause)));
  };
  return { act, failed };
}

type UpdateAct = ReturnType<typeof useUpdateAction>['act'];

function UpdateVersion({ update }: { update: AgentUpdate }) {
  const checked = update.checkedAt === null ? null : `vérifié le ${formatDateTime(update.checkedAt)}`;
  return (
    <span className="update-version" title={[update.error, checked].filter(Boolean).join('\n')}>
      {update.installed === null ? 'version inconnue' : `v${update.installed}`}
    </span>
  );
}

/** « à jour », the button of the newer version, « Mise à jour… » or the mark of a failed check. */
function UpdateBadge({ update, act }: { update: AgentUpdate; act: UpdateAct }) {
  const checked = update.checkedAt === null ? null : `vérifié le ${formatDateTime(update.checkedAt)}`;
  if (update.updating) return <span className="update-badge busy">Mise à jour…</span>;
  if (update.available) {
    return (
      <button
        type="button"
        className="update-badge"
        title={`Installer ${update.latest ?? ''} (les sessions ouvertes gardent leur version jusqu'à relance)`}
        onClick={() => act(() => startUpdate(update.agent))}
      >
        ↑ {update.latest}
      </button>
    );
  }
  if (update.error === null) {
    return (
      <span className="update-ok" title={checked ?? undefined}>
        à jour
      </span>
    );
  }
  return (
    <span className="update-error" title={update.error}>
      ⚠
    </span>
  );
}

function AutoUpdate({ update, act, label = true }: { update: AgentUpdate; act: UpdateAct; label?: boolean }) {
  return (
    <label
      className="update-auto"
      title="Installer automatiquement les nouvelles versions (vérification toutes les heures)"
    >
      <input
        type="checkbox"
        checked={update.auto}
        aria-label={label ? undefined : `Mise à jour automatique : ${AGENT_LABEL[update.agent]}`}
        onChange={(event) => {
          const auto = event.target.checked;
          act(() => setAutoUpdate(update.agent, auto));
        }}
      />
      {label ? 'auto update' : null}
    </label>
  );
}

/** What went wrong with the last update of a CLI, or with the call that was just made. */
function UpdateFailures({ update, failed }: { update: AgentUpdate; failed: string | null }) {
  const lastFailure = update.lastRun !== null && !update.lastRun.ok ? update.lastRun : null;
  return (
    <>
      {lastFailure === null ? null : (
        <p className="usage-error" title={lastFailure.output}>
          Échec de la mise à jour ({formatDateTime(lastFailure.at)}) : {lastFailure.output.split('\n').at(-1)}
        </p>
      )}
      {failed === null ? null : <p className="usage-error">{failed}</p>}
    </>
  );
}

/** Installed version, update button when a newer one exists, and the auto-update switch. */
function UpdateLine({ update, onChange }: { update: AgentUpdate; onChange: (next: AgentUpdate) => void }) {
  const { act, failed } = useUpdateAction(onChange);
  return (
    <div className="update-line">
      <UpdateVersion update={update} />
      <UpdateBadge update={update} act={act} />
      <AutoUpdate update={update} act={act} />
      <UpdateFailures update={update} failed={failed} />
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

const FIVE_HOURS = 300;

/** The window of an account that fills a column of the table: « 5 h » or « Semaine » of its own, not a model's week. */
function windowOf(usage: AgentUsage, column: 'five' | 'week'): UsageWindow | undefined {
  const prefix = `${AGENT_LABEL[usage.agent]} `;
  return usage.windows.find((window) => {
    const label = window.label.toLowerCase().startsWith(prefix.toLowerCase())
      ? window.label.slice(prefix.length)
      : window.label;
    return column === 'five' ? window.minutes === FIVE_HOURS || label === '5 h' : label === 'Semaine';
  });
}

function PercentCell({
  window,
  now,
  ceiling,
}: {
  window: UsageWindow | undefined;
  now: number;
  ceiling: number | null;
}) {
  if (window === undefined) return <td className="usage-percent">—</td>;
  return (
    <td className="usage-percent">
      <span className={`gauge-value ${level(window.percent)}`} title={gaugeTitle(window, now, ceiling)}>
        {Math.round(window.percent)} %
      </span>
    </td>
  );
}

function UsageRow({
  usage,
  name,
  update,
  now,
  ceiling,
  onUpdate,
}: {
  usage: AgentUsage;
  /** « claude », « claude 2 »: the name the status bar gives the account (the stylesheet capitalizes it). */
  name: string;
  update: AgentUpdate | undefined;
  now: number;
  ceiling: number | null;
  onUpdate: (next: AgentUpdate) => void;
}) {
  const { act, failed } = useUpdateAction(onUpdate);
  const updated = usage.updatedAt === null ? null : Date.parse(usage.updatedAt);
  const five = windowOf(usage, 'five');
  const week = windowOf(usage, 'week');
  // The other windows (the week of a model, the groups of Gemini) have no column: they are read under the account.
  const others = usage.windows.filter((window) => window !== five && window !== week);
  // What failed is a sentence, not a cell: it takes a line of its own under the account, once when two say the same.
  const failures = distinctSentences([usage.auth?.error ?? null, usage.error]);
  const lastFailure = update?.lastRun != null && !update.lastRun.ok ? update.lastRun : null;
  const notes = failures.length > 0 || lastFailure !== null || failed !== null;
  // [SPEC-UI-9] The state cell is one line (the version and « à jour »); the rest of what the account says about itself
  // is small grey text under the row across the whole width, then its other gauges on a line of their own.
  const login = usage.auth === null || usage.auth.error !== null ? null : <AuthLine auth={usage.auth} now={now} />;
  const reset =
    week?.resetsAt == null ? null : (
      <span className="gauge-reset">réinit. dans {formatDuration(Date.parse(week.resetsAt) - now)}</span>
    );
  const reading =
    usage.agent === 'codex' && updated !== null ? (
      <span className="usage-updated" title="Codex ne publie ses quotas que pendant qu'il tourne">
        quotas relevés {relativeTime(updated, now)}
      </span>
    ) : null;
  const said = login !== null || reset !== null || reading !== null;
  return (
    <>
      <tr>
        <th scope="row" className="usage-name">
          <span className="agent-label" title={usageTitle(usage)}>
            <AgentLogo agent={usage.agent} />
            {name}
          </span>
          {usage.account === undefined ? null : (
            <span className="usage-account" title={usage.account.label}>
              {accountName(usage.account)}
            </span>
          )}
          {ceiling !== null && heldOut(usage.windows, ceiling) ? <HeldOut ceiling={ceiling} /> : null}
        </th>
        <td className="usage-state">
          {update === undefined ? null : (
            <span className="usage-state-line">
              <UpdateVersion update={update} />
              <UpdateBadge update={update} act={act} />
            </span>
          )}
        </td>
        <PercentCell window={five} now={now} ceiling={ceiling} />
        <PercentCell window={week} now={now} ceiling={ceiling} />
        <td className="usage-auto">
          {update === undefined ? '—' : <AutoUpdate update={update} act={act} label={false} />}
        </td>
      </tr>
      {said || others.length > 0 ? (
        <tr className="usage-detail">
          <td colSpan={5}>
            {said ? (
              <p className="usage-said">
                {login}
                {reset}
                {reading}
              </p>
            ) : null}
            {others.length === 0 ? null : (
              <p className="usage-extras">
                {others.map((window) => (
                  <span key={window.label} className="usage-other" title={gaugeTitle(window, now, ceiling)}>
                    {window.label}{' '}
                    <b className={`gauge-value ${level(window.percent)}`}>{Math.round(window.percent)} %</b>
                  </span>
                ))}
              </p>
            )}
          </td>
        </tr>
      ) : null}
      {notes ? (
        <tr className="usage-note">
          <td colSpan={5}>
            {failures.map((text) => (
              <p
                key={text}
                className={`usage-error${usage.auth?.error != null && text.includes(usage.auth.error) ? ' high' : ''}`}
                title={usage.agent === 'grok' && text === usage.error ? GROK_USAGE_HINT : undefined}
              >
                {text}
              </p>
            ))}
            {update === undefined ? null : <UpdateFailures update={update} failed={failed} />}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/**
 * [SPEC-UI-9] « Comptes LLM » as the mockup draws it: one row per account (the agent, the account when Claude has
 * several), its state (version and update, login, reset of the week, what failed), its 5 h and weekly figures, and the
 * automatic update of its CLI, shared by the accounts of an agent and shown on the main one.
 */
export function UsageTable({ state }: { state: UsageState }) {
  const now = useNow();
  const { usage, failed, ceiling, updates, replaceUpdate } = state;
  if (usage === null) return <p className="empty-hint">{failed ? 'Indisponible' : 'Chargement…'}</p>;
  return (
    <>
      {ceiling.error === null ? null : (
        <p className="usage-error" role="alert">
          Plafond de lancement illisible : {ceiling.error}
        </p>
      )}
      <table className="usage-table">
        <thead>
          <tr>
            <th scope="col">Compte</th>
            <th scope="col">État</th>
            <th scope="col">5 h</th>
            <th scope="col">Sem.</th>
            <th scope="col">
              <Help text="« Màj auto » installe les nouvelles versions du CLI (vérification toutes les heures) ; les sessions ouvertes gardent leur version jusqu’à relance.">
                Màj auto
              </Help>
            </th>
          </tr>
        </thead>
        <tbody>
          {usage.map((u) => (
            <UsageRow
              key={usageKey(u)}
              usage={u}
              name={accountRankName(u, usage)}
              update={u.account?.id ? undefined : updates.find((x) => x.agent === u.agent)}
              now={now}
              ceiling={ceiling.percent}
              onUpdate={replaceUpdate}
            />
          ))}
        </tbody>
      </table>
    </>
  );
}
