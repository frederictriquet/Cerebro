import type { AttentionFilter } from '../attention-items.ts';
import { setTasksView } from '../backlog/tasks-view.ts';
import { plural, pluralize } from '../format.ts';
import { href, scopeHash } from '../route.ts';
import type { HomeIndicators as Indicators } from './model.ts';
import './home.css';

/**
 * [SPEC-UI-4] The strip of indicators. Each number counts the lines of the list it leads to: « en cours » and
 * « inactives » open the Sessions space of the scope, « à traiter » moves to the panel of the same screen, and its
 * « dont N questions » filters that panel on what waits for a permission or an answer. « copies à intégrer » and
 * « pipelines en échec » lead to the Git space, « à trancher » to the Tâches space and « exécutions restantes » (the runs
 * of today that still have to start, [SPEC-AG-6]) to the Agenda, « topics enrichis » (the followed topics with news
 * since they were last read, [SPEC-TP-7]) to the Topics space; all five are drawn only when something is counted.
 */
export function HomeIndicators({
  projectId,
  indicators,
  copies = 0,
  failing = 0,
  toDecide = 0,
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
  toDecide?: number;
  /** Tasks of the scope in the queue of the Pipeline, which start by themselves ([SPEC-PL-10]); drawn when not zero. */
  queued?: number;
  /** Runs of the Agenda for this scope that still have to start today ([SPEC-AG-6]); drawn when not zero. */
  remaining?: number;
  /** Followed topics of the scope with news since they were last read; drawn when not zero. */
  enriched?: number;
  onShowAttention: (filter: AttentionFilter) => void;
}) {
  const sessions = href(scopeHash(projectId, 'sessions'));
  const git = href(scopeHash(projectId, 'git'));
  const tasks = href(scopeHash(projectId, 'tasks'));
  const agenda = href(scopeHash(projectId, 'agenda'));
  const topics = href(scopeHash(projectId, 'topics'));
  return (
    <ul className="home-kpis" aria-label="Indicateurs">
      <li className="home-kpi running">
        <a href={sessions} title="Sessions en cours : ouvrir l’espace Sessions">
          <b>{indicators.running}</b>
          <span>en cours</span>
        </a>
      </li>
      <li className={`home-kpi attention${indicators.attention > 0 ? ' active' : ''}`}>
        <button type="button" title="Aller au panneau « À traiter »" onClick={() => onShowAttention('all')}>
          <b>{indicators.attention}</b>
          <span>à traiter</span>
        </button>
        {indicators.questions > 0 ? (
          <button
            type="button"
            className="home-kpi-sub"
            title="Autorisations et questions en attente : filtrer le panneau « À traiter »"
            onClick={() => onShowAttention('questions')}
          >
            dont {plural(indicators.questions, 'question')}
          </button>
        ) : null}
      </li>
      <li className="home-kpi inactive">
        <a href={sessions} title="Sessions inactives : ouvrir l’espace Sessions">
          <b>{indicators.inactive}</b>
          <span>{pluralize(indicators.inactive, 'inactive')}</span>
        </a>
      </li>
      {queued > 0 ? (
        <li className="home-kpi queued">
          <a
            href={tasks}
            title="Tâches en file, qui partent toutes seules : ouvrir le Pipeline"
            onClick={() => setTasksView('pipeline')}
          >
            <b>{queued}</b>
            <span>en file</span>
          </a>
        </li>
      ) : null}
      {toDecide > 0 ? (
        <li className="home-kpi decide active">
          <a href={tasks} title="Questions, actions et confirmations des analyses : ouvrir l’espace Tâches">
            <b>{toDecide}</b>
            <span>à trancher</span>
          </a>
        </li>
      ) : null}
      {remaining > 0 ? (
        <li className="home-kpi remaining">
          <a href={agenda} title="Exécutions de l’Agenda qui n’ont pas encore démarré aujourd’hui : ouvrir l’Agenda">
            <b>{remaining}</b>
            <span>{pluralize(remaining, 'exécution restante', 'exécutions restantes')}</span>
          </a>
        </li>
      ) : null}
      {enriched > 0 ? (
        <li className="home-kpi enriched">
          <a
            href={topics}
            title="Topics suivis qui ont reçu des contributions depuis leur dernière consultation : ouvrir l’espace Topics"
          >
            <b>{enriched}</b>
            <span>{pluralize(enriched, 'topic enrichi', 'topics enrichis')}</span>
          </a>
        </li>
      ) : null}
      {copies > 0 ? (
        <li className="home-kpi integrate">
          <a href={git} title="Copies de conversations prêtes à être intégrées : ouvrir l’espace Git">
            <b>{copies}</b>
            <span>{pluralize(copies, 'copie à intégrer', 'copies à intégrer')}</span>
          </a>
        </li>
      ) : null}
      {failing > 0 ? (
        <li className="home-kpi failing">
          <a
            href={git}
            title="Pipelines dont la dernière surveillance s’est terminée en échec depuis moins de 48 h : ouvrir l’espace Git"
          >
            <b>{failing}</b>
            <span>{pluralize(failing, 'pipeline en échec', 'pipelines en échec')}</span>
          </a>
        </li>
      ) : null}
    </ul>
  );
}
