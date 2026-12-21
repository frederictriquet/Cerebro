// [SPEC-PL-7] The message a session of a sub-task starts with: what to do, what came before, where to work and how to
// report. The scheduler sends it; the Carte shows the same text as « Message de lancement ».

export interface LaunchMessageInput {
  /** Text of the task, with the decisions its owner took ([SPEC-PL-3]). */
  taskText: string;
  subtask: { position: number; title: string; detail: string; doneCriterion: string };
  subtaskTotal: number;
  epic: { title: string; description: string } | null;
  /** Sub-tasks already finished, in order; the last one's summary is what the previous session left. */
  done: { position: number; title: string; summary: string | null }[];
  /** Folder and branch of the copy of the task, once it exists. */
  copy: { path: string; branch: string | null } | null;
  /** Summary of the topics linked to the task (lot 7). */
  topics: string | null;
}

const block = (title: string, body: string): string => `## ${title}\n${body.trim()}`;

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
  parts.push(
    block(
      'Copie de travail',
      input.copy === null
        ? 'Tu travailles dans une copie de travail propre à cette tâche : le dossier courant.'
        : `Dossier : ${input.copy.path}${input.copy.branch === null ? '' : `\nBranche : ${input.copy.branch}`}\nChaque sous-tâche reprend le code laissé par la précédente.`,
    ),
  );
  if (input.topics !== null && input.topics.trim() !== '') parts.push(block('Sujets liés', input.topics));
  parts.push(
    block(
      'Consignes',
      [
        '- Ne traite que cette sous-tâche.',
        '- Quand elle est finie, lance `cerebro-backlog --step-done "résumé de ce qui a été fait"`.',
        '- Une question dont la réponse conditionne la suite passe par `cerebro-notify --ask "question"` ; attends la réponse.',
        '- Si tu ne peux pas la terminer, lance `cerebro-backlog --step-fail "raison"`.',
        '- Ne fais ni merge, ni push, ni changement de branche : Cerebro commite et réintègre la copie à la fin de la tâche.',
        '- `cerebro-backlog --done` est refusé dans cette session : `--step-done` termine la sous-tâche.',
      ].join('\n'),
    ),
  );
  return parts.join('\n\n');
}
