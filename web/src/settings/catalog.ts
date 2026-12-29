import type { AgentUsage } from '../../../shared/machine.ts';
import { plural } from '../format.ts';
import { filterPickerItems } from '../picker.ts';

/**
 * [SPEC-UI-9] The cards of the Settings space, in the order of their column. A card whose data arrives with a later
 * lot is not here until that lot adds it ([SPEC-UI-1]).
 */
export interface SettingsCard {
  id: string;
  column: 'project' | 'global' | 'machine';
  title: string;
  /** Words of the controls inside the card: « modèle » or « couleur » find it too. */
  keywords: string;
  /** What the card does as a whole, opened from its title ([SPEC-UI-1]); what concerns one setting is its own help. */
  help?: string;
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
    help: 'Le formulaire « Nouvelle session » enregistre ses choix ici à chaque clic : les deux écrans partagent ces valeurs.',
  },
  {
    id: 'commit',
    column: 'project',
    title: 'Commit et push',
    keywords: 'découpage un seul commit par intention message agent modèle effort push auto',
    help: 'Ces réglages sont propres à ce projet et indépendants de ceux des sessions.',
  },
  {
    id: 'resolution',
    column: 'project',
    title: 'Résolution des conflits',
    keywords: 'fichiers à examiner agent modèle effort mode résoudre avec l’ia',
    help: 'Utilisé pour résoudre automatiquement les conflits lors d’un pull ou d’un push rebasé, ainsi que par « Résoudre avec l’IA » dans les copies de travail (tri des changements recopiés du projet et conflits de copie).',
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
    help: 'Les plafonds de la machine s’appliquent en plus : voir la carte Planificateur.',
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
    help: 'Réglages généraux : le projet suit les réglages Slack de la machine (carte « Slack », colonne Machine). Aucun envoi : ni alerte, ni message d’agent (cerebro-notify est refusé), ni résultat d’opération ; les messages des fils surveillés sont seulement tapés dans la session, et ignorés une fois celle-ci terminée ; la fin de tour qui suit une réponse tapée dans le fil d’une session y revient toujours. Personnalisé : le délai avant alerte et la lecture des fils (intervalle, durée de vie, mes messages, surveillance après un post) restent ceux de la carte « Slack » de la machine.',
  },
  {
    id: 'extensions',
    column: 'project',
    title: 'Extensions',
    keywords: 'mcp skills catalogue fonctionnalités',
    help: 'Serveurs MCP et dossiers de skills activés par défaut dans ce projet ; modifiables ponctuellement au lancement d’une session.',
  },
  {
    id: 'delete',
    column: 'project',
    title: 'Supprimer le projet',
    keywords: 'suppression supprimer',
    help: 'Supprime le projet et ses conversations ; les worktrees restent dans l’inventaire global.',
  },
];

export const GLOBAL_CARDS: readonly SettingsCard[] = [
  {
    id: 'sessions',
    column: 'global',
    title: 'Sessions par défaut',
    keywords: 'agent modèle effort mode prompt dossier worktree travail des conversations',
    help: 'Écrit ces valeurs par défaut dans chaque projet ; le formulaire « Nouvelle session » met ensuite à jour celles du projet choisi à chaque clic.',
  },
  {
    id: 'commit',
    column: 'global',
    title: 'Commit et push',
    keywords: 'découpage un seul commit par intention message agent modèle effort push auto',
    help: 'Ces réglages sont propres à chaque projet et indépendants de ceux des sessions.',
  },
  {
    id: 'resolution',
    column: 'global',
    title: 'Résolution des conflits',
    keywords: 'fichiers à examiner agent modèle effort mode résoudre avec l’ia',
    help: 'Utilisé pour résoudre automatiquement les conflits lors d’un pull ou d’un push rebasé, ainsi que par « Résoudre avec l’IA » dans les copies de travail (tri des changements recopiés du projet et conflits de copie).',
  },
  {
    id: 'planning',
    column: 'global',
    title: 'Planification',
    keywords:
      'fenêtre horaire heures parallèle sessions en même temps échec notifier quota nouvelle session planificateur',
    help: 'Les plafonds de la machine s’appliquent en plus : voir la carte Planificateur.',
  },
  {
    id: 'automation',
    column: 'global',
    title: 'Automatisation',
    keywords:
      'analyse découpage sous-tâches seuil confiance lancement automatique validation agent modèle effort création dépendance description',
  },
  {
    id: 'extensions',
    column: 'global',
    title: 'Extensions',
    keywords: 'mcp skills catalogue fonctionnalités',
    help: 'Serveurs MCP et dossiers de skills activés par défaut dans chaque projet ; modifiables ponctuellement au lancement d’une session.',
  },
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
    id: 'bugs',
    column: 'machine',
    title: 'Signalement de bug',
    keywords: 'bug signaler rapport widget capture',
  },
  {
    id: 'agenda',
    column: 'machine',
    title: 'Agenda Outlook',
    keywords: 'rappel réunion minutes avant bip notification message direct slack calendrier rendez-vous',
  },
  { id: 'trust', column: 'machine', title: 'Trust', keywords: 'trust dossier confiance approbation' },
  {
    id: 'scheduler',
    column: 'machine',
    title: 'Planificateur',
    keywords: 'global plafond sessions simultanées quota rattrapage suspendre lancement automatique pipeline',
  },
  {
    id: 'topics',
    column: 'machine',
    title: 'Topics de la machine',
    keywords:
      'lots retenus classement collecte règles rattachement fil branche minutes agent modèle haiku création proposer créer seule score éléments sources archivage jours topics.json',
    help: 'Collecte : Slack au rythme de la carte Slack, pipelines suivis toutes les 30 s, prompts et fins de tour dès qu’ils arrivent.',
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
  { level: 'Tous les projets', rule: 'écrit dans chaque projet, y compris ceux en pause' },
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
  { was: 'Dossiers de confiance', now: ['Trust'] },
  { was: 'Jauges de quota et mises à jour', now: ['Comptes LLM'] },
];
