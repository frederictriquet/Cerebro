import type { AttentionFilter } from '../attention-items.ts';
import { plural, pluralize } from '../format.ts';
import { href, scopeHash } from '../route.ts';
import type { HomeIndicators as Indicators } from './model.ts';
import './home.css';

/**
 * [SPEC-UI-4] The strip of indicators. Each number counts the lines of the list it leads to: « en cours » and
 * « inactives » open the Sessions space of the scope, « à traiter » moves to the panel of the same screen, and its
 * « dont N questions » filters that panel on what waits for a permission or an answer. An indicator whose data comes
 * with a later lot is not drawn.
 */
export function HomeIndicators({
  projectId,
  indicators,
  onShowAttention,
}: {
  projectId: string | null;
  indicators: Indicators;
  onShowAttention: (filter: AttentionFilter) => void;
}) {
  const sessions = href(scopeHash(projectId, 'sessions'));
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
    </ul>
  );
}
