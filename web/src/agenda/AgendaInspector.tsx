import { Fragment, type ReactNode } from 'react';
import { href } from '../route.ts';
import { runFacts, type GridItem, type GridTone } from './grid-model.ts';
import { meetingFacts } from './model.ts';

// [SPEC-AG-6] The inspector of the Agenda screen: what the picked meeting or run says. A meeting is read from the
// calendar of the machine, so it is read-only; a run says when it is due and how it went.

const PILL: Record<GridTone, string> = {
  meeting: 'status idle',
  planned: 'status idle',
  running: 'status running',
  validate: 'status waiting',
  done: 'task-status done',
  missed: 'status exited',
  failed: 'status failed',
  muted: 'status exited',
};

function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="space-facts">
      {rows.map(([name, value]) =>
        value === null ? null : (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </Fragment>
        ),
      )}
    </dl>
  );
}

function MeetingDetail({ item, now, leadMs }: { item: GridItem; now: number; leadMs: number }) {
  if (item.source.kind !== 'meeting') return null;
  const facts = meetingFacts(item.source.event, now, leadMs);
  return (
    <aside className="space-inspector" aria-label="Réunion">
      <div className="space-inspector-head">
        <strong>{facts.title}</strong>
        {facts.phase === null ? null : (
          <span className={`pill status ${facts.phase.tone === 'current' ? 'running' : 'waiting'}`}>
            {facts.phase.label}
          </span>
        )}
      </div>
      <Facts
        rows={[
          ['Jour', facts.day],
          ['Horaire', facts.hours],
          ['Durée', facts.duration],
          ['Lieu', facts.place],
          ['Rappel', facts.reminder],
        ]}
      />
      <p className="hint">Réunion lue dans l’agenda Outlook de la machine : lecture seule.</p>
    </aside>
  );
}

function RunDetail({ item, now }: { item: GridItem; now: number }) {
  if (item.source.kind !== 'run') return null;
  const { occurrence, item: scheduled, project } = item.source;
  const facts = runFacts(occurrence, scheduled, project, now);
  return (
    <aside className="space-inspector" aria-label="Exécution">
      <div className="space-inspector-head">
        <strong>{facts.title}</strong>
        <span className={`pill ${PILL[item.tone]}`}>{facts.status}</span>
      </div>
      {facts.problem === null ? null : (
        <p className="form-error" role="alert">
          Cet élément ne peut plus être planifié : {facts.problem}
        </p>
      )}
      <Facts
        rows={[
          ['Élément', facts.kind],
          ['Projet', facts.project],
          ['Prévue', facts.due],
          ['Déplacée de', facts.movedFrom],
          ['Début', facts.started],
          ['Fin', facts.finished],
          ['Durée', facts.duration],
          ['Motif', facts.reason],
          ['Résumé', facts.summary],
          [
            'Session',
            facts.sessionId === null ? null : (
              <a href={href(`#/s/${facts.sessionId}`)} title="Ouvrir la session de cette exécution">
                Ouvrir la session
              </a>
            ),
          ],
        ]}
      />
    </aside>
  );
}

export function AgendaInspector({ item, now, leadMs }: { item: GridItem | null; now: number; leadMs: number }) {
  if (item === null)
    return (
      <aside className="space-inspector" aria-label="Détail">
        <p className="empty-hint">Choisir une réunion ou une exécution dans la grille pour la détailler.</p>
      </aside>
    );
  return item.source.kind === 'meeting' ? (
    <MeetingDetail item={item} now={now} leadMs={leadMs} />
  ) : (
    <RunDetail item={item} now={now} />
  );
}
