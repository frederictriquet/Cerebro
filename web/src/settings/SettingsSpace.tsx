import { useState, type ReactNode } from 'react';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { useMachineSettings } from '../frame/MachineSettings.tsx';
import { Help } from '../Help.tsx';
import { useMachineInfo } from '../MachineSwitcher.tsx';
import { href } from '../route.ts';
import { useStore } from '../store.tsx';
import {
  accountAlertsNote,
  cardDomId,
  GATHERED,
  GLOBAL_CARDS,
  MACHINE_CARDS,
  matchingCards,
  PROJECT_CARDS,
  SCOPE_LEVELS,
  type SettingsCard,
} from './catalog.ts';
import { AgendaCard } from './AgendaCard.tsx';
import {
  GlobalAutomationCard,
  GlobalCommitCard,
  GlobalExtensionsCard,
  GlobalPlanningCard,
  GlobalResolutionCard,
  GlobalSessionsCard,
} from './GlobalCards.tsx';
import {
  AccountsCard,
  BugReportCard,
  MachinesCard,
  NotificationsCard,
  SlackMachineCard,
  TrustCard,
} from './MachineCards.tsx';
import {
  AutomationCard,
  CommitCard,
  CopiesCard,
  CouncilCard,
  DeleteCard,
  GeneralCard,
  ResolutionCard,
  SessionsCard,
} from './ProjectCards.tsx';
import { PlanningCard } from './PlanningCard.tsx';
import { ProjectExtensions } from './ProjectExtensions.tsx';
import { ProjectSlackCard } from './ProjectSlackCard.tsx';
import { SchedulerCard } from './SchedulerCard.tsx';
import { TopicsMachineCard, TopicsProjectCard } from './TopicsCards.tsx';
import type { Project } from '../../../shared/types.ts';
import './settings.css';

function ProjectCardBody({ card, project }: { card: SettingsCard; project: Project }) {
  const { sessions } = useStore();
  switch (card.id) {
    case 'general':
      return <GeneralCard project={project} />;
    case 'sessions':
      return <SessionsCard project={project} />;
    case 'commit':
      return <CommitCard project={project} />;
    case 'resolution':
      return <ResolutionCard project={project} />;
    case 'copies':
      return <CopiesCard project={project} />;
    case 'automation':
      return <AutomationCard project={project} />;
    case 'planning':
      return <PlanningCard project={project} />;
    case 'topics':
      return <TopicsProjectCard project={project} />;
    case 'council':
      return <CouncilCard project={project} />;
    case 'slack':
      return <ProjectSlackCard project={project} />;
    case 'extensions':
      return <ProjectExtensions project={project} />;
    case 'delete':
      return (
        <DeleteCard
          project={project}
          hasProtectedSessions={sessions.some((session) => session.projectId === project.id && session.protected)}
        />
      );
    default:
      return null;
  }
}

function GlobalCardBody({ card }: { card: SettingsCard }) {
  switch (card.id) {
    case 'sessions':
      return <GlobalSessionsCard />;
    case 'commit':
      return <GlobalCommitCard />;
    case 'resolution':
      return <GlobalResolutionCard />;
    case 'planning':
      return <GlobalPlanningCard />;
    case 'automation':
      return <GlobalAutomationCard />;
    case 'extensions':
      return <GlobalExtensionsCard />;
    default:
      return null;
  }
}

function MachineCardBody({ card }: { card: SettingsCard }) {
  switch (card.id) {
    case 'accounts':
      return <AccountsCard />;
    case 'scheduler':
      return <SchedulerCard />;
    case 'topics':
      return <TopicsMachineCard />;
    case 'slack':
      return <SlackMachineCard />;
    case 'notifications':
      return <NotificationsCard />;
    case 'bugs':
      return <BugReportCard />;
    case 'agenda':
      return <AgendaCard />;
    case 'trust':
      return <TrustCard />;
    case 'machines':
      return <MachinesCard />;
    default:
      return null;
  }
}

function Card({ card, resetKey, children }: { card: SettingsCard; resetKey?: string; children: ReactNode }) {
  const domId = cardDomId(card);
  return (
    <section
      id={domId}
      className={`card settings-card${card.id === 'accounts' ? ' settings-card-wide' : ''}`}
      aria-labelledby={`${domId}-title`}
      tabIndex={-1}
    >
      <h3 id={`${domId}-title`}>{card.help === undefined ? card.title : <Help text={card.help}>{card.title}</Help>}</h3>
      <ErrorBoundary zone={card.title} resetKey={resetKey}>
        {children}
      </ErrorBoundary>
    </section>
  );
}

function reveal(card: SettingsCard): void {
  const element = document.getElementById(cardDomId(card));
  if (element === null) return;
  element.scrollIntoView({ block: 'start' });
  element.focus({ preventScroll: true });
}

/** A heading of the menu, then one row per card: the one last opened is marked, and a card may carry a note. */
function MenuSection({
  title,
  cards,
  empty,
  current,
  notes,
  onOpen,
}: {
  title: string;
  cards: readonly SettingsCard[];
  empty?: string;
  current: string | null;
  notes?: Readonly<Record<string, string>>;
  onOpen: (card: SettingsCard) => void;
}) {
  return (
    <div className="settings-menu-section">
      <h3 title={title}>{title}</h3>
      {cards.length === 0 && empty !== undefined ? <p className="meta">{empty}</p> : null}
      <ul>
        {cards.map((card) => {
          const id = cardDomId(card);
          const note = notes?.[id];
          return (
            <li key={id}>
              <button
                type="button"
                className={`settings-menu-item${id === current ? ' current' : ''}`}
                aria-current={id === current ? 'location' : undefined}
                onClick={() => onOpen(card)}
              >
                {card.title}
                {note === undefined ? null : <span className="settings-menu-note">{note}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * [SPEC-UI-9] Settings space: a menu with a search, the settings of the project of the tab (or of all projects when
 * scope « Tous » has at least one project) and those of the machine side by side, and the two boxes that say who sets
 * what and where the old screens went. Everything saves by itself, except the name and the folder of a project.
 */
export function SettingsSpace({ project }: { project: Project | null }) {
  const { projects } = useStore();
  const { usage } = useMachineSettings();
  const machine = useMachineInfo()?.local.name ?? 'cette machine';
  const [query, setQuery] = useState('');
  // The card the menu opened last; the first one shown until then, and again once the search leaves it out.
  const [opened, setOpened] = useState<string | null>(null);
  const hasGlobal = project === null && projects.length > 0;
  const activeProjectCards = project !== null ? PROJECT_CARDS : hasGlobal ? GLOBAL_CARDS : [];
  const projectCards = matchingCards(activeProjectCards, query);
  const machineCards = matchingCards(MACHINE_CARDS, query);

  const shown = [...projectCards, ...machineCards].map(cardDomId);
  const current = opened !== null && shown.includes(opened) ? opened : (shown[0] ?? null);
  const open = (card: SettingsCard): void => {
    setOpened(cardDomId(card));
    reveal(card);
  };
  const alerts = accountAlertsNote(usage.usage);
  const notes = alerts === null ? undefined : { [cardDomId({ column: 'machine', id: 'accounts' })]: alerts };
  const projectTitle = project !== null ? `Projet · ${project.name}` : hasGlobal ? 'Tous les projets' : 'Projet';
  return (
    <div className="settings-space">
      <h1 className="sr-only">Réglages</h1>
      <div className="settings-grid">
        <div className="settings-side">
          <div className="settings-search-row">
            <input
              type="search"
              className="settings-search"
              aria-label="Chercher un réglage"
              placeholder="Chercher un réglage…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuery('');
              }}
            />
          </div>
          <div className="settings-side-body">
            <nav className="settings-menu" aria-label="Menu des réglages">
              <MenuSection
                title={projectTitle}
                cards={projectCards}
                empty={activeProjectCards.length === 0 ? 'Choisissez un projet dans la barre du haut.' : undefined}
                current={current}
                onOpen={open}
              />
              <MenuSection
                title={`Machine · ${machine}`}
                cards={machineCards}
                current={current}
                notes={notes}
                onOpen={open}
              />
            </nav>
            <div className="settings-boxes">
              <section className="settings-box" aria-label="Portée">
                <h3>
                  <Help
                    text={
                      <dl className="help-list">
                        {SCOPE_LEVELS.map(({ level, rule }) => (
                          <div key={level}>
                            <dt>{level}</dt>
                            <dd>{rule}</dd>
                          </div>
                        ))}
                      </dl>
                    }
                  >
                    Portée
                  </Help>
                </h3>
              </section>
              <section className="settings-box" aria-label="Rassemble ici">
                <h3>
                  <Help
                    text={
                      <ul className="help-list">
                        {GATHERED.map(({ was, now }) => (
                          <li key={was}>
                            {was} <span aria-hidden="true">→</span> {now.join(' · ')}
                          </li>
                        ))}
                      </ul>
                    }
                  >
                    Rassemble ici
                  </Help>
                </h3>
              </section>
            </div>
          </div>
        </div>

        <section
          className="settings-column"
          aria-label={hasGlobal ? 'Réglages de tous les projets' : 'Réglages du projet'}
        >
          <header className="settings-column-head">
            <h2>
              {project === null && !hasGlobal ? (
                projectTitle
              ) : (
                <Help
                  text={
                    <>
                      <strong>{projectTitle}</strong>
                      {hasGlobal
                        ? 'S’applique à tous les projets, y compris ceux en pause'
                        : 'S’applique aux sessions de ce projet ; change avec l’onglet de projet.'}
                    </>
                  }
                >
                  {projectTitle}
                </Help>
              )}
            </h2>
            {project === null && !hasGlobal ? null : (
              <AutosavePill
                title={
                  hasGlobal
                    ? 'Un choix s’enregistre au clic dans tous les projets, un texte à la sortie du champ.'
                    : 'Un choix s’enregistre au clic, un texte à la sortie du champ. Le nom et le dossier ont leur bouton « Enregistrer ».'
                }
              />
            )}
          </header>
          <div className="settings-column-body">
            {project !== null ? (
              <div className="settings-masonry">
                {projectCards.map((card) => (
                  <Card key={`${project.id}-${card.id}`} card={card} resetKey={project.id}>
                    <ProjectCardBody card={card} project={project} />
                  </Card>
                ))}
              </div>
            ) : hasGlobal ? (
              <div className="settings-masonry">
                {projectCards.map((card) => (
                  <Card key={card.id} card={card}>
                    <GlobalCardBody card={card} />
                  </Card>
                ))}
              </div>
            ) : (
              <div className="card settings-invite">
                <p>
                  Aucun projet pour le moment : créez-en un depuis <a href={href('#/')}>l’accueil</a>.
                </p>
              </div>
            )}
          </div>
        </section>

        <section className="settings-column" aria-label="Réglages de la machine">
          <header className="settings-column-head">
            <h2>
              <Help
                text={
                  <>
                    <strong>{`Machine · ${machine}`}</strong>
                    S’applique à toutes les sessions de cette machine, quel que soit le projet.
                  </>
                }
              >
                {`Machine · ${machine}`}
              </Help>
            </h2>
            <AutosavePill title="Un choix s’enregistre au clic, un texte à la sortie du champ." />
          </header>
          <div className="settings-column-body">
            <div className="settings-masonry">
              {machineCards.map((card) => (
                <Card key={card.id} card={card}>
                  <MachineCardBody card={card} />
                </Card>
              ))}
            </div>
          </div>
        </section>

        {projectCards.length === 0 && machineCards.length === 0 ? (
          <p className="empty-hint settings-none">Aucun réglage ne correspond à « {query} ».</p>
        ) : null}
      </div>
    </div>
  );
}

/** « ✓ enregistré automatiquement », at the right of the head of a column. */
function AutosavePill({ title }: { title: string }) {
  return (
    <span className="pill ok settings-autosave" title={title}>
      <svg
        width="11"
        height="11"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m5 12.5 4.5 4.5L19 7" />
      </svg>
      enregistré automatiquement
    </span>
  );
}
