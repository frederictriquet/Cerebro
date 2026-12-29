import type { ReactNode } from 'react';
import type { AttentionFilter } from '../attention-items.ts';
import { awaitsAnswer } from '../backlog/decision-signal.ts';
import { setTasksView } from '../backlog/tasks-view.ts';
import { plural, pluralize } from '../format.ts';
import { href, scopeHash } from '../route.ts';
import type { HomeIndicators as Indicators } from './model.ts';
import './home.css';

/** The drawing of a tile: the strokes of the mockup, 24 × 24, in the color of the tile. */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const Dot = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="4.5" fill="currentColor" />
  </svg>
);

const GLYPHS = {
  bell: (
    <Glyph>
      <path d="M6 8.5a6 6 0 0 1 12 0c0 6.5 2.5 8 2.5 8h-17S6 15 6 8.5" />
      <path d="M10 20a2.2 2.2 0 0 0 4 0" />
    </Glyph>
  ),
  robot: (
    <Glyph>
      <rect x="4" y="8" width="16" height="12" rx="3" />
      <path d="M12 4v4" />
      <circle cx="12" cy="3.5" r="1" />
      <path d="M9 13.5v1M15 13.5v1" />
      <path d="M2 13v3M22 13v3" />
    </Glyph>
  ),
  person: (
    <Glyph>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c.6-4.2 3.8-7 8-7s7.4 2.8 8 7" />
    </Glyph>
  ),
  clock: (
    <Glyph>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Glyph>
  ),
  layers: (
    <Glyph>
      <path d="M12 2.8 21 7.5l-9 4.7-9-4.7z" />
      <path d="m3 12.2 9 4.7 9-4.7" />
      <path d="m3 16.8 9 4.7 9-4.7" />
    </Glyph>
  ),
  branch: (
    <Glyph>
      <circle cx="6" cy="5.5" r="2.2" />
      <circle cx="6" cy="18.5" r="2.2" />
      <circle cx="18" cy="18.5" r="2.2" />
      <path d="M6 7.7v8.6M6 7.7c0 5.8 5.5 10.8 9.8 10.8" />
    </Glyph>
  ),
  warning: (
    <Glyph>
      <path d="M12 3.5 21.5 20h-19z" />
      <path d="M12 10v4.5M12 17.2v.3" />
    </Glyph>
  ),
} as const;

/**
 * One tile: the drawing and the number on a line, the label under them. The number leads to what it counts and its link
 * covers the whole tile; the part of the label that is a second action (« · 2 questions ») is a button above that link.
 */
function Tile({
  tone,
  count,
  icon,
  title,
  label,
  to,
  onOpen,
  sub,
}: {
  tone: string;
  count: number;
  icon: ReactNode;
  title: string;
  label: string;
  to?: string;
  onOpen?: () => void;
  sub?: ReactNode;
}) {
  const body = (
    <>
      {icon}
      <b>{count}</b>
    </>
  );
  const name = `${count} ${label}`;
  return (
    <li className={`home-kpi ${tone}${count === 0 ? ' zero' : ''}`}>
      {to === undefined ? (
        <button type="button" className="v" title={title} aria-label={name} onClick={onOpen}>
          {body}
        </button>
      ) : (
        <a className="v" href={to} title={title} aria-label={name} onClick={onOpen}>
          {body}
        </a>
      )}
      <span className="l">
        {label}
        {sub}
      </span>
    </li>
  );
}

/**
 * [SPEC-UI-4] The nine tiles of the strip, always drawn (a zero is dimmed, so the strip never moves). Each number counts
 * the lines of the list it leads to: « en cours » and « inactives » open the Sessions space of the scope, « à traiter »
 * moves to the panel of the same screen, and its « · N questions » filters that panel on what waits for a permission or
 * an answer. « copies à intégrer » and « pipelines en échec » lead to the Git space, « attend ta réponse » to the Pipeline,
 * « en file » to the Pipeline, « exécutions restantes » (the runs of today that still have to start, [SPEC-AG-6]) to
 * the Agenda, « topics enrichis » (the followed topics with news since they were last read, [SPEC-TP-7]) to the Topics
 * space.
 */
export function HomeIndicators({
  projectId,
  indicators,
  copies = 0,
  failing = 0,
  answers = 0,
  queued = 0,
  remaining = 0,
  enriched = 0,
  onShowAttention,
}: {
  projectId: string | null;
  indicators: Indicators;
  /** Copies of the scope ready to integrate. */
  copies?: number;
  /** Pipelines of the scope whose latest watch ended in failure less than 48 hours ago. */
  failing?: number;
  /** Decisions of the scope waiting for the owner: questions of the analyses, actions, confirmations. */
  answers?: number;
  /** Tasks of the scope in the queue of the Pipeline, which start by themselves ([SPEC-PL-10]). */
  queued?: number;
  /** Runs of the Agenda for this scope that still have to start today ([SPEC-AG-6]). */
  remaining?: number;
  /** Followed topics of the scope with news since they were last read. */
  enriched?: number;
  onShowAttention: (filter: AttentionFilter) => void;
}) {
  const sessions = href(scopeHash(projectId, 'sessions'));
  const git = href(scopeHash(projectId, 'git'));
  const tasks = href(scopeHash(projectId, 'tasks'));
  const agenda = href(scopeHash(projectId, 'agenda'));
  const topics = href(scopeHash(projectId, 'topics'));
  const openPipeline = (): void => setTasksView('pipeline');
  return (
    <ul className="home-kpis" aria-label="Indicateurs">
      <Tile
        tone="running"
        count={indicators.running}
        icon={<Dot />}
        title="Sessions en cours : ouvrir l’espace Sessions"
        to={sessions}
        label="en cours"
      />
      <Tile
        tone={`attention${indicators.attention > 0 ? ' active' : ''}`}
        count={indicators.attention}
        icon={GLYPHS.bell}
        title="Aller au panneau « À traiter »"
        onOpen={() => onShowAttention('all')}
        sub={
          indicators.questions > 0 ? (
            <button
              type="button"
              className="home-kpi-sub"
              title="Autorisations et questions en attente : filtrer le panneau « À traiter »"
              onClick={() => onShowAttention('questions')}
            >
              · {plural(indicators.questions, 'question')}
            </button>
          ) : null
        }
        label="à traiter"
      />
      <Tile
        tone="inactive"
        count={indicators.inactive}
        icon={<Dot />}
        title="Sessions inactives : ouvrir l’espace Sessions"
        to={sessions}
        label={pluralize(indicators.inactive, 'inactive')}
      />
      <Tile
        tone="queued"
        count={queued}
        icon={GLYPHS.robot}
        title="Tâches en file, qui partent toutes seules : ouvrir le Pipeline"
        to={tasks}
        onOpen={openPipeline}
        label="en file · départ auto"
      />
      <Tile
        tone={`decide${answers > 0 ? ' active' : ''}`}
        count={answers}
        icon={GLYPHS.person}
        title="Questions, actions et tâches bloquées que toi seul peux débloquer : ouvrir le Pipeline"
        to={tasks}
        onOpen={openPipeline}
        label={awaitsAnswer(answers)}
      />
      <Tile
        tone="remaining"
        count={remaining}
        icon={GLYPHS.clock}
        title="Exécutions de l’Agenda qui n’ont pas encore démarré aujourd’hui : ouvrir l’Agenda"
        to={agenda}
        label={pluralize(remaining, 'exécution restante', 'exécutions restantes')}
      />
      <Tile
        tone="enriched"
        count={enriched}
        icon={GLYPHS.layers}
        title="Topics suivis qui ont reçu des contributions depuis leur dernière consultation : ouvrir l’espace Topics"
        to={topics}
        label={pluralize(enriched, 'topic enrichi', 'topics enrichis')}
      />
      <Tile
        tone="integrate"
        count={copies}
        icon={GLYPHS.branch}
        title="Copies de conversations prêtes à être intégrées : ouvrir l’espace Git"
        to={git}
        label={pluralize(copies, 'copie à intégrer', 'copies à intégrer')}
      />
      <Tile
        tone="failing"
        count={failing}
        icon={GLYPHS.warning}
        title="Pipelines dont la dernière surveillance s’est terminée en échec depuis moins de 48 h : ouvrir l’espace Git"
        to={git}
        label={pluralize(failing, 'pipeline en échec', 'pipelines en échec')}
      />
    </ul>
  );
}
