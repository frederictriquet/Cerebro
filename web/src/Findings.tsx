import { useState } from 'react';
import { publishFindingsReport } from './api.ts';
import { ChoiceGroup } from './ChoiceGroup.tsx';
import { href } from './route.ts';
import { useStore } from './store.tsx';
import type { Epic, Session } from '../../shared/types.ts';
import { errorMessage, plural } from './format.ts';
import './findings.css';
import type { Finding, SavedReport } from '../../shared/backlog.ts';

const SEVERITY: Record<Finding['severity'], string> = {
  critical: 'Critique',
  high: 'Élevée',
  medium: 'Moyenne',
  low: 'Faible',
};

/**
 * Where the tasks of a report go: after the steps of the epic the session came from, or into a new epic. [SPEC-UI-15]
 * Two buttons, not a drop-down list; without a source epic there is nothing to choose and the line only says so.
 * `destination` is the id of the epic, null for a new one.
 */
export function DestinationChoice({
  sourceEpic,
  destination,
  disabled,
  onChange,
}: {
  sourceEpic: Pick<Epic, 'id' | 'title'> | undefined;
  destination: string | null;
  disabled: boolean;
  onChange: (destination: string | null) => void;
}) {
  if (sourceEpic === undefined) return <p>Destination des tâches : nouvel epic</p>;
  return (
    <div className="finding-destination">
      <span className="field-label">Destination des tâches</span>
      <ChoiceGroup
        label="Destination des tâches"
        value={destination ?? ''}
        disabled={disabled}
        options={[
          { value: sourceEpic.id, label: `À la suite de l’epic «\u00a0${sourceEpic.title}\u00a0»` },
          { value: '', label: 'Nouvel epic' },
        ]}
        onChange={(next) => {
          if (next !== (destination ?? '')) onChange(next === '' ? null : next);
        }}
      />
    </div>
  );
}

export function FindingsPanel({
  sessionId,
  epic,
  reports,
  refresh,
}: {
  sessionId: string;
  epic: Session['epic'];
  reports: SavedReport[];
  refresh: () => Promise<void>;
}) {
  const { epics, importFindings } = useStore();
  const sourceEpic = epics.find((item) => item.id === epic?.id);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [destinations, setDestinations] = useState<Record<string, string | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [raw, setRaw] = useState('');
  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="findings-panel">
      <div className="findings-panel-heading">
        <h2>Résultats de la review</h2>
        <p>Examinez les constats, puis sélectionnez ceux à transformer en tâches dans le backlog.</p>
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {reports.map((report) => {
        const available = report.findings.filter((f) => !report.imported?.[f.id]);
        const selected = available.filter((f) => chosen.has(`${report.id}:${f.id}`));
        const allSelected = available.length > 0 && selected.length === available.length;
        const destination =
          report.epicId ??
          (Object.hasOwn(destinations, report.id) ? destinations[report.id] : (sourceEpic?.id ?? null));
        const targetEpic = epics.find((item) => item.id === destination);
        return (
          <section className="finding-report" key={report.id} aria-labelledby={`report-${report.id}`}>
            <header className="finding-report-header">
              <div>
                <h3 id={`report-${report.id}`}>{report.title}</h3>
                <p className="meta">
                  {plural(report.findings.length, 'finding')} ·{' '}
                  <time dateTime={new Date(report.createdAt).toISOString()}>
                    {new Date(report.createdAt).toLocaleString('fr-FR')}
                  </time>
                </p>
              </div>
              {available.length ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    setChosen((previous) => {
                      const next = new Set(previous);
                      available.forEach((f) => {
                        const key = `${report.id}:${f.id}`;
                        if (allSelected) next.delete(key);
                        else next.add(key);
                      });
                      return next;
                    })
                  }
                >
                  {allSelected ? 'Tout désélectionner' : 'Tout sélectionner'}
                </button>
              ) : null}
            </header>
            <div className="finding-cards">
              {report.findings.map((f) => {
                const key = `${report.id}:${f.id}`;
                const imported = !!report.imported?.[f.id];
                const checked = !imported && chosen.has(key);
                return (
                  <article
                    key={f.id}
                    className={`finding-card${checked ? ' selected' : ''}${imported ? ' imported' : ''}`}
                  >
                    <div className="finding-card-meta">
                      <span className="finding-severity" data-severity={f.severity}>
                        Gravité {SEVERITY[f.severity].toLowerCase()}
                      </span>
                      <code>
                        {f.file}:{f.line}
                      </code>
                      {imported ? <span className="finding-imported">✓ Dans le backlog</span> : null}
                    </div>
                    <h4>
                      <label className="finding-choice">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={imported || busy}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setChosen((previous) => {
                              const next = new Set(previous);
                              if (checked) next.add(key);
                              else next.delete(key);
                              return next;
                            });
                          }}
                        />
                        <span>{f.title}</span>
                      </label>
                    </h4>
                    <dl className="finding-details">
                      <div className="finding-problem">
                        <dt>Problème</dt>
                        <dd>{f.problem}</dd>
                      </div>
                      <div>
                        <dt>Scénario concret</dt>
                        <dd>{f.scenario}</dd>
                      </div>
                      <div>
                        <dt>Correctif attendu</dt>
                        <dd>{f.expectedFix}</dd>
                      </div>
                    </dl>
                    {f.dependsOn.length || f.taskDependencies.length ? (
                      <div className="finding-dependencies">
                        <strong>Prérequis</strong>
                        {f.dependsOn.length ? (
                          <p>
                            À sélectionner aussi, sauf si déjà enregistrés :{' '}
                            {f.dependsOn
                              .map((id) => report.findings.find((item) => item.id === id)?.title ?? id)
                              .join(' ; ')}
                            .
                          </p>
                        ) : null}
                        {f.taskDependencies.length ? <p>Tâches du backlog : {f.taskDependencies.join(', ')}</p> : null}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
            <footer className="finding-report-footer">
              <span role="status">
                {available.length
                  ? `${plural(selected.length, 'finding sélectionné', 'findings sélectionnés')} sur ${available.length}`
                  : 'Tous les findings de ce rapport sont dans le backlog.'}
              </span>
              <div className="finding-import-actions">
                <div className="finding-report-routing">
                  {report.epicId ? (
                    <p>
                      Destination :{' '}
                      {targetEpic ? (
                        <a href={href(`#/p/${targetEpic.projectId}`)}>Epic « {targetEpic.title} »</a>
                      ) : (
                        'epic supprimé'
                      )}
                    </p>
                  ) : (
                    <DestinationChoice
                      sourceEpic={sourceEpic}
                      destination={destination}
                      disabled={busy}
                      onChange={(next) => setDestinations((previous) => ({ ...previous, [report.id]: next }))}
                    />
                  )}
                </div>
                {available.length ? (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || !selected.length}
                    onClick={() =>
                      void run(async () => {
                        await importFindings(
                          sessionId,
                          report.id,
                          selected.map((f) => f.id),
                          destination,
                        );
                      })
                    }
                  >
                    {busy
                      ? 'Enregistrement…'
                      : destination
                        ? 'Ajouter la sélection à cet epic'
                        : 'Enregistrer la sélection dans un nouvel epic'}
                  </button>
                ) : null}
              </div>
              {sourceEpic && targetEpic?.id === sourceEpic.id ? (
                <p className="state-note">
                  Les nouvelles tâches attendront les étapes déjà présentes. Traitez ensuite l’epic pour poursuivre dans
                  son worktree ; une exécution en cours les intègre automatiquement.
                </p>
              ) : null}
            </footer>
          </section>
        );
      })}
      <details className="findings-json">
        <summary>Importer un rapport JSON structuré</summary>
        <label>
          Rapport JSON
          <textarea rows={8} value={raw} disabled={busy} onChange={(event) => setRaw(event.target.value)} />
        </label>
        <button
          type="button"
          className="btn"
          disabled={busy || !raw.trim()}
          onClick={() =>
            void run(async () => {
              await publishFindingsReport(sessionId, JSON.parse(raw));
              setRaw('');
            })
          }
        >
          Enregistrer le rapport
        </button>
      </details>
    </div>
  );
}
