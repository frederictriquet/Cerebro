import type { Choice } from '../ChoiceGroup.tsx';
import type { CommitSettings, Project, TaskLaunch, WorkspaceMode } from '../../../shared/types.ts';
import type { ProjectPatch } from '../store.tsx';

// [SPEC-UI-9] Pure rules and shared options/help texts of the project and global settings cards.

export const PROJECT_COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#0090ff', '#6e56cf', '#d6409f'];

/** Colour the custom field shows while the project has none. */
export const NO_COLOR_FIELD = '#888888';

export const SESSIONS_MODE_LABEL = 'Mode des sessions';
export const SESSION_PROMPT_HINT = 'Texte proposé au départ dans « Nouvelle session ».';

export const WORKSPACE_MODE_HINT =
  'Dossier des nouveaux contextes de travail. Les epics déjà commencés conservent leur dossier d’origine, y compris pour les corrections de review.';

export function workspaceModeOptions(projectPath = 'le dossier du projet'): Choice<WorkspaceMode>[] {
  return [
    {
      value: 'isolated',
      label: 'Worktree Git par conversation',
      title:
        'Les nouvelles conversations indépendantes utilisent un worktree Git. Les étapes d’un epic commencé continuent dans son dossier d’origine.',
    },
    {
      value: 'shared',
      label: 'Dossier du projet',
      title: `Les nouvelles conversations indépendantes travaillent dans ${projectPath}. Les epics déjà commencés conservent leur dossier d’origine.`,
    },
  ];
}

export const COMMIT_STRATEGY_HINT = 'Appliqué par « Commit… » dans l’espace Git.';
export const COMMIT_STRATEGY_OPTIONS: Choice<CommitSettings['strategy']>[] = [
  { value: 'single', label: 'un seul commit', title: 'Créer un seul commit' },
  { value: 'atomic', label: 'un par intention', title: 'Créer un commit par intention' },
];
export const COMMIT_MESSAGE_HINT = 'L’agent, le modèle et l’effort qui préparent les messages des commits.';
export const AUTO_PUSH_LABEL = 'dès qu’un commit arrive sur la branche du dossier du projet';
export const AUTO_PUSH_TITLE =
  'Pousse la branche du dossier du projet dès qu’un nouveau commit y apparaît, qu’il vienne de Cerebro, d’un agent ou d’un merge';

export const RESOLUTION_MODE_LABEL = 'Mode de la session de résolution';
export const RESOLUTION_PLAN_WARNING =
  'En mode plan, la session ne peut pas modifier les fichiers : elle proposera seulement la résolution.';

export const AUTOMATION_ANALYSIS_HINT =
  'Quand une tâche est analysée et découpée en sous-tâches. Les tâches existantes ne sont analysées que sur votre demande, une à la fois : bouton « Analyser » de la colonne Analyse du Pipeline.';
export const AUTOMATION_ON_CREATE_LABEL = 'à la création';
export const AUTOMATION_ON_DEPENDENCY_DONE_LABEL = 'quand une dépendance se termine';
export const AUTOMATION_ON_DESCRIPTION_CHANGE_LABEL = 'quand sa description change';
export const AUTOMATION_SPLIT_HINT =
  'Sous-tâches et prérequis de chacune : l’agent, le modèle et l’effort qui analysent une tâche.';
export const AUTOMATION_THRESHOLD_UNIT = 'de 0 à 1';
export const AUTOMATION_THRESHOLD_HINT = 'En dessous : la question « lancer seul ? » est posée dès l’analyse.';
export const AUTOMATION_THRESHOLD_ARIA_LABEL = 'Seuil de confiance';
export const AUTOMATION_THRESHOLD_MESSAGE = 'Le seuil est un nombre de 0 à 1, par exemple 0,90';
export const AUTOMATION_LAUNCH_HINT =
  'Une session par sous-tâche, à la suite, dans une copie isolée propre à la tâche. Les questions sont toutes posées dès l’analyse.';
export const AUTOMATION_LAUNCH_OPTIONS: Choice<TaskLaunch>[] = [
  { value: 'auto', label: 'automatique', title: 'Une tâche sûre part sans vous' },
  {
    value: 'validated',
    label: 'après ma validation',
    title: 'Chaque tâche demande votre accord avant de partir',
  },
];

export type IdentityChange =
  { kind: 'unchanged' } | { kind: 'invalid'; message: string } | { kind: 'patch'; patch: ProjectPatch };

/** What the « Enregistrer » of the name and folder sends: only what changed, trimmed. */
export function identityChange(project: Pick<Project, 'name' | 'path'>, name: string, path: string): IdentityChange {
  const nextName = name.trim();
  const nextPath = path.trim();
  if (nextName === project.name && nextPath === project.path) return { kind: 'unchanged' };
  if (nextName === '' || nextPath === '') return { kind: 'invalid', message: 'Le nom et le dossier sont requis' };
  const patch: ProjectPatch = {};
  if (nextName !== project.name) patch.name = nextName;
  if (nextPath !== project.path) patch.path = nextPath;
  return { kind: 'patch', patch };
}

/** [SPEC-PL-11] The confidence threshold as the card writes it: two decimals, a comma. */
export const formatThreshold = (value: number): string => value.toFixed(2).replace('.', ',');

/** The threshold typed in the card (« 0,9 » or « 0.90 »), or null when it is not a number from 0 to 1. */
export function parseThreshold(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

export const regenerablePathsText = (paths: readonly string[]): string => paths.join('\n');

/** One path per line, blank lines dropped. */
export function parseRegenerablePaths(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}
