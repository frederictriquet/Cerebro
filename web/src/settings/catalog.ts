import type { AgentUsage } from '../../../shared/machine.ts';
import { plural } from '../format.ts';
import { filterPickerItems } from '../picker.ts';

/**
 * [SPEC-UI-9] The cards of the Settings space, in the order of their column. A card whose data arrives with a later
 * lot is not here until that lot adds it ([SPEC-UI-1]).
 */
export interface SettingsCard {
  id: string;
  column: 'project' | 'machine';
  title: string;
  /** Words of the controls inside the card: « modèle » or « couleur » find it too. */
  keywords: string;
}

export const PROJECT_CARDS: readonly SettingsCard[] = [
  {
    id: 'general',
    column: 'project',
    title: 'Général',
    keywords: 'nom dossier chemin couleur onglet épinglé pause vs code',
  },
  {
    id: 'sessions',
    column: 'project',
    title: 'Sessions par défaut',
    keywords: 'agent modèle effort mode prompt dossier worktree travail des conversations',
  },
  {
    id: 'commit',
    column: 'project',
    title: 'Commit et push',
    keywords: 'découpage un seul commit par intention message agent modèle effort push auto',
  },
  {
    id: 'resolution',
    column: 'project',
    title: 'Résolution des conflits',
    keywords: 'fichiers à examiner agent modèle effort mode résoudre avec l’ia',
  },
  {
    id: 'copies',
    column: 'project',
    title: 'Copies de travail',
    keywords: 'chemins régénérables web/dist node_modules nettoyage',
  },
  {
    id: 'planning',
    column: 'project',
    title: 'Planification',
    keywords:
      'fenêtre horaire heures parallèle sessions en même temps échec notifier quota nouvelle session planificateur',
  },
  {
    id: 'topics',
    column: 'project',
    title: 'Topics du projet',
    keywords:
      'sources nouveau topic seuil score conservation à classer jours nouveautés injecter sessions abonnées slack pipelines prompts fins de tour notes de réunion',
  },
  {
    id: 'automation',
    column: 'project',
    title: 'Automatisation',
    keywords:
      'analyse découpage sous-tâches seuil confiance lancement automatique validation agent modèle effort création dépendance description',
  },
  {
    id: 'council',
    column: 'project',
    title: 'Council',
    keywords: 'conseillers personas compositions chairman réglages globaux',
  },
  {
    id: 'slack',
    column: 'project',
    title: 'Slack du projet',
    keywords: 'envoi alertes fils surveillés injecter message direct prise de main',
  },
  { id: 'extensions', column: 'project', title: 'Extensions', keywords: 'mcp skills catalogue fonctionnalités' },
  { id: 'delete', column: 'project', title: 'Supprimer le projet', keywords: 'suppression supprimer' },
];

export const MACHINE_CARDS: readonly SettingsCard[] = [
  {
    id: 'accounts',
    column: 'machine',
    title: 'Comptes LLM',
    keywords: 'quota jauges consommation réinitialisation reconnexion mise à jour cli claude codex grok gemini',
  },
  {
    id: 'slack',
    column: 'machine',
    title: 'Slack',
    keywords: 'alertes confirmations fins de tour messages des agents délai fils surveillés relecture',
  },
  {
    id: 'notifications',
    column: 'machine',
    title: 'Notifications et son',
    keywords: 'son notifications système navigateur muet silence réunions',
  },
  {
    id: 'agenda',
    column: 'machine',
    title: 'Agenda Outlook',
    keywords: 'rappel réunion minutes avant bip notification message direct slack calendrier rendez-vous',
  },
  { id: 'advisor', column: 'machine', title: 'Advisor et Trust', keywords: 'advisor trust dossier approbation modèle' },
  {
    id: 'scheduler',
    column: 'machine',
    title: 'Planificateur',
    keywords:
      'global plafond sessions simultanées quota rattrapage session imposée suspendre lancement automatique pipeline',
  },
  {
    id: 'topics',
    column: 'machine',
    title: 'Topics de la machine',
    keywords:
      'lots retenus classement collecte règles rattachement fil branche minutes agent modèle haiku création proposer créer seule score éléments sources archivage jours topics.json',
  },
  { id: 'machines', column: 'machine', title: 'Machines', keywords: 'version cerebro compatibilité pairs' },
];

/**
 * The note at the right of « Comptes LLM » in the menu, in red: how many accounts the card shows with an error, a
 * login that failed or figures that could not be read; null when none does, or before the first read.
 */
export function accountAlertsNote(usage: readonly AgentUsage[] | null): string | null {
  const count = usage?.filter((entry) => entry.error !== null || (entry.auth?.error ?? null) !== null).length ?? 0;
  return count === 0 ? null : plural(count, 'alerte', 'alertes');
}

/** The cards whose title or keywords contain every word typed in the search field, in their order. */
export function matchingCards(cards: readonly SettingsCard[], query: string): SettingsCard[] {
  const items = cards.map((card) => ({ id: card.id, label: card.title, detail: card.keywords, card }));
  return filterPickerItems(items, query).map((item) => item.card);
}

/** Id of a card in the page: the menu scrolls to it. */
export function cardDomId(card: Pick<SettingsCard, 'column' | 'id'>): string {
  return `settings-${card.column}-${card.id}`;
}

/** Box « Portée » ([SPEC-UI-9]): who sets what. */
export const SCOPE_LEVELS: readonly { level: string; rule: string }[] = [
  { level: 'Machine', rule: 'fixe les plafonds' },
  { level: 'Projet', rule: 'valeurs par défaut des sessions et des tâches' },
  { level: 'Tâche', rule: 'ses valeurs, sous les plafonds de la machine' },
  { level: 'Lancement', rule: 'compte et options Claude, jamais mémorisés' },
];

/**
 * Box « Rassemble ici » ([SPEC-UI-9]): where each setting of the old screens lives now (`now`: titles of cards). The
 * « Réglages LLM » of the project header held both the commit and the conflict settings.
 */
export const GATHERED: readonly { was: string; now: readonly string[] }[] = [
  { was: 'Réglages LLM', now: ['Commit et push', 'Résolution des conflits'] },
  { was: 'Réglages Slack du projet', now: ['Slack du projet'] },
  { was: 'Réglages et personas du council', now: ['Council'] },
  { was: 'Catalogue des extensions', now: ['Extensions'] },
  { was: 'Slack de la barre latérale', now: ['Slack'] },
  { was: 'Advisor et dossiers de confiance', now: ['Advisor et Trust'] },
  { was: 'Jauges de quota et mises à jour', now: ['Comptes LLM'] },
];
