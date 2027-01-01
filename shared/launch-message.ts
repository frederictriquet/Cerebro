// [SPEC-PL-7] The message a session of a sub-task starts with: what to do, what came before, where to work and how to
// report. The scheduler sends it; the Carte shows the same text as « Message de lancement ».

import type { SettledAction } from './analysis.ts';
import { nullable, number, object, parser, string, type Parser } from './parse.ts';

/** `GET /api/tasks/:id/launch-message`: the sub-task that would start next and its message; both null when none is left. */
export interface LaunchPreview {
  subtask: { position: number; title: string } | null;
  message: string | null;
}

export const parseLaunchPreview: Parser<LaunchPreview> = parser(
  object<LaunchPreview>({
    subtask: nullable(object<NonNullable<LaunchPreview['subtask']>>({ position: number, title: string })),
    message: nullable(string),
  }),
);

/** [SPEC-PL-3] An action the analysis planned for later, and whether the end of this sub-task brings its turn. */
export interface PlannedRequest {
  id: string;
  text: string;
  due: boolean;
}

/** How a planned request is named to an agent. */
export const requestName = (id: string): string => id.slice(0, 8);

export interface LaunchMessageInput {
  /** Text of the task, with the decisions its owner took ([SPEC-PL-3]). */
  taskText: string;
  /** What the owner did or reported when an action was asked of them ([SPEC-PL-3]): it is not in the text. */
  actions: readonly SettledAction[];
  /** What the owner will be asked once other sub-tasks are done: the session that leads there settles or rewrites it. */
  requests?: readonly PlannedRequest[];
  subtask: { position: number; title: string; detail: string; doneCriterion: string };
  subtaskTotal: number;
  epic: { title: string; description: string } | null;
  /** Sub-tasks already finished, in order; the last one's summary is what the previous session left. */
  done: { position: number; title: string; summary: string | null }[];
  /** Folder and branch of the copy of the task, once it exists. */
  copy: { path: string; branch: string | null } | null;
  /** Summary of the topics linked to the task (lot 7). */
  topics: string | null;
  /**
   * Where the session works: `copy` (default) is the isolated copy of the task; `epic-folder` is the folder of an epic
   * entrusted to a session ([SPEC-PL-8]), shared with the other tasks, where Cerebro commits and merges nothing.
   */
  workspace?: 'copy' | 'epic-folder';
}

const block = (title: string, body: string): string => `## ${title}\n${body.trim()}`;

/** [SPEC-TP-5] The block of the synthesis of the topics a task is linked to, as the launch message and the epic steps carry it. */
export const topicsBlock = (text: string): string => block('Sujets liés', text);

export function launchMessage(input: LaunchMessageInput): string {
  const { subtask } = input;
  const parts = [
    block(
      `Sous-tâche ${subtask.position} sur ${input.subtaskTotal} : ${subtask.title}`,
      [subtask.detail, subtask.doneCriterion ? `Critère de fin : ${subtask.doneCriterion}` : '']
        .filter((line) => line.trim() !== '')
        .join('\n'),
    ),
    ...(input.epic === null
      ? []
      : [block(`Epic : ${input.epic.title}`, input.epic.description || 'Sans description.')]),
    block('Tâche', input.taskText),
  ];
  if (input.actions.length > 0)
    parts.push(
      block(
        'Réponses de l’utilisateur aux actions demandées',
        [
          'Ne redemande pas ce qui est fait. Tiens compte d’un problème signalé ici.',
          ...input.actions.map(
            ({ day, request, answer, note }) =>
              `- ${day}. Demandé : ${request}\n  Réponse : ${answer}${note === null || note.trim() === '' ? '' : `\n  Précision : ${note.trim()}`}`,
          ),
        ].join('\n'),
      ),
    );
  const requests = input.requests ?? [];
  if (requests.length > 0)
    parts.push(
      block(
        'Demandes prévues pour l’utilisateur',
        [
          'L’analyse les a écrites avant le travail ; Cerebro les lui présente quand leur tour vient. Ne lui pose pas la même question de ton côté, même si le détail de la sous-tâche le demande : la demande s’en charge.',
          'Avec `step_done`, dis dans `requests` ce que devient chaque demande « à la fin de cette sous-tâche » : `{ id, text }` la réécrit pour être lue maintenant (la demande sur la première ligne, puis où regarder, les choix possibles et ton avis) ; `{ id, answer }` la clôt avec sa réponse s’il te l’a déjà donnée.',
          ...requests.map(
            ({ id, text, due }) =>
              `- ${requestName(id)} (${due ? 'à la fin de cette sous-tâche' : 'plus tard'}) : ${text.trim().replace(/\s*\n+\s*/g, ' ')}`,
          ),
        ].join('\n'),
      ),
    );
  if (input.done.length > 0) {
    const last = input.done.at(-1)!;
    parts.push(
      block(
        'Déjà fait',
        [
          ...input.done.map((step) => `- ${step.position}. ${step.title}`),
          ...(last.summary === null ? [] : ['', `Résumé de la sous-tâche précédente : ${last.summary}`]),
        ].join('\n'),
      ),
    );
  }
  const inEpicFolder = input.workspace === 'epic-folder';
  parts.push(
    block(
      inEpicFolder ? 'Dossier de travail' : 'Copie de travail',
      inEpicFolder
        ? `${input.copy === null ? 'Tu travailles dans le dossier de l’epic : le dossier courant.' : `Dossier : ${input.copy.path}`}\nC’est le dossier de l’epic, partagé avec ses autres tâches : elles passent dans cette même session, l’une après l’autre.`
        : input.copy === null
          ? 'Tu travailles dans une copie de travail propre à cette tâche : le dossier courant.'
          : `Dossier : ${input.copy.path}${input.copy.branch === null ? '' : `\nBranche : ${input.copy.branch}`}\nChaque sous-tâche reprend le code laissé par la précédente.`,
    ),
  );
  if (input.topics !== null && input.topics.trim() !== '') parts.push(topicsBlock(input.topics));
  parts.push(
    block(
      'Consignes',
      [
        '- Ne traite que cette sous-tâche.',
        '- Quand elle est finie, appelle l’outil MCP `cerebro_backlog` avec `action: "step_done"` et le résumé de ce qui a été fait dans `text`.',
        '- Une question dont la réponse conditionne la suite passe par `cerebro_notify` avec `ask: true` ; termine ton tour et attends la réponse.',
        '- Si tu ne peux pas la terminer, appelle `cerebro_backlog` avec `action: "step_fail"` et la raison dans `text`.',
        ...(inEpicFolder
          ? [
              '- Ne fais ni merge, ni push, ni changement de branche.',
              '- Cerebro t’enverra la sous-tâche suivante dans cette conversation : n’en commence aucune avant.',
            ]
          : [
              '- Ne fais ni merge, ni push, ni changement de branche : Cerebro commite et réintègre la copie à la fin de la tâche.',
              '- L’action `done` est refusée dans cette session : `step_done` termine la sous-tâche.',
            ]),
        // [SPEC-MCP-1] A session started without the MCP server of Cerebro still gets this message.
        '- Sans ces outils MCP, dans un terminal : `cerebro-backlog --step-done "résumé"`, `cerebro-backlog --step-fail "raison"`, `cerebro-notify --ask "question"`.',
        ...(requests.some((request) => request.due)
          ? [
              '- Dans un terminal, `requests` s’écrit après le résumé : `--request <id> "demande réécrite"` ou `--answered <id> "sa réponse"`, une fois par demande.',
            ]
          : []),
      ].join('\n'),
    ),
  );
  return parts.join('\n\n');
}
