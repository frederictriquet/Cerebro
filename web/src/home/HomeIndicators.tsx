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
 * « pipelines en échec » lead to the Git space and « à trancher » to the Tâches space; all three are drawn only when
 * something is counted; an indicator whose data
 * comes with a later lot is not drawn.
 */
export function HomeIndicators({
  projectId,
  indicators,
  copies = 0,
  failing = 0,
  toDecide = 0,
  queued = 0,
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
  onShowAttention: (filter: AttentionFilter) => void;
}) {
  const sessions = href(scopeHash(projectId, 'sessions'));
  const git = href(scopeHash(projectId, 'git'));
  const tasks = href(scopeHash(projectId, 'tasks'));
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
