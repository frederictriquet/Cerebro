import { Fragment, type ReactNode } from 'react';
import { href } from '../route.ts';
import { runFacts, sessionFacts, todoFacts, type GridItem, type GridTone } from './grid-model.ts';
import { meetingFacts } from './model.ts';

// [SPEC-AG-6] The inspector of the Agenda screen: what the picked entry says. A meeting is read from the calendar of the
// machine, so it is read-only; a run says when it is due and how it went; a to-do item says where it was placed; a
// session that no item started says who it is and from when to when it was active.

const PILL: Record<GridTone, string> = {
  meeting: 'status idle',
  planned: 'status idle',
  running: 'status running',
  validate: 'status waiting',
  done: 'task-status done',
  missed: 'status exited',
  failed: 'status failed',
  muted: 'status exited',
  todo: 'status idle',
  session: 'status idle',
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

function TodoDetail({ item, now }: { item: GridItem; now: number }) {
  if (item.source.kind !== 'todo') return null;
  const facts = todoFacts(item.source.todo, now);
  return (
    <aside className="space-inspector" aria-label="Tâche à faire">
      <div className="space-inspector-head">
        <strong>{facts.text}</strong>
        <span className={`pill ${item.source.todo.done ? 'task-status done' : PILL.todo}`}>{facts.state}</span>
      </div>
      <Facts
        rows={[
          ['Jour', facts.day],
          ['Horaire', facts.hours],
          ['Durée', facts.duration],
        ]}
      />
      <p className="hint">Élément de la todo-list de cette machine, placé dans la grille.</p>
    </aside>
  );
}

function SessionDetail({ item, now }: { item: GridItem; now: number }) {
  if (item.source.kind !== 'session') return null;
  const facts = sessionFacts(item.source.session, item.source.project, now);
  return (
    <aside className="space-inspector" aria-label="Session">
      <div className="space-inspector-head">
        <strong>{facts.title}</strong>
        <span className={`pill ${PILL.session}`}>{facts.state}</span>
      </div>
      <Facts
        rows={[
          ['Projet', facts.project],
          ['Agent', facts.agent],
          ['Modèle', facts.model],
          ['Epic', facts.epic],
          ['Démarrée', facts.started],
          ['Dernière activité', facts.lastActivity],
          ['Durée', facts.duration],
          [
            'Session',
            <a key="open" href={href(`#/s/${facts.id}`)} title="Ouvrir cette session">
              Ouvrir la session
            </a>,
          ],
        ]}
      />
      <p className="hint">
        Session qu’aucun élément planifié n’a lancée (la file, un epic ou un lancement à la main) : elle est dessinée de
        son démarrage à sa dernière activité.
      </p>
    </aside>
  );
}

export function AgendaInspector({ item, now, leadMs }: { item: GridItem | null; now: number; leadMs: number }) {
  if (item === null)
    return (
      <aside className="space-inspector" aria-label="Détail">
        <p className="empty-hint">Choisir une entrée de l’agenda pour la détailler.</p>
      </aside>
    );
  switch (item.source.kind) {
    case 'meeting':
      return <MeetingDetail item={item} now={now} leadMs={leadMs} />;
    case 'run':
      return <RunDetail item={item} now={now} />;
    case 'todo':
      return <TodoDetail item={item} now={now} />;
    case 'session':
      return <SessionDetail item={item} now={now} />;
  }
}
