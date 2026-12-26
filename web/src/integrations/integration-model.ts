import type {
  CopyTaskRun,
  FolderOperation,
  IntegrationBlock,
  PendingIntegration,
  WorktreeView,
} from '../../../shared/worktrees.ts';
import { plural, sessionTitle } from '../format.ts';
import { branchName } from '../worktrees/model.ts';

// [SPEC-PL-7] [SPEC-UI-8] What holds the integration of a copy now, and what lifts it: one line per reason, each with its
// button. The Git space, the Pipeline, the inspector of a task and « À traiter » all read it here. No state, no network.

export type HoldActionKind =
  | 'commit-project'
  | 'commit-copy'
  | 'remove-starting'
  | 'open-session'
  | 'resolve'
  | 'resolve-ai'
  | 'finish-update'
  | 'finish-operation'
  | 'cancel'
  | 'retry'
  | 'end-session'
  | 'refresh'
  | 'inspect';

export interface HoldAction {
  kind: HoldActionKind;
  label: string;
  title: string;
  sessionId?: string;
  operation?: FolderOperation['kind'];
}

export interface HoldLine {
  key: string;
  text: string;
  /** The files concerned, unfolded from the line. */
  files: string[];
  /** Files beyond those listed. */
  more: number;
  action: HoldAction | null;
  /** Gives up the Git operation the line is about, or the run of the task (`null`); it cannot be undone. */
  abandon: { label: string; title: string; operation: FolderOperation['kind'] | null } | null;
  /** Ends by itself, or can wait: nothing is expected from the owner. */
  passing: boolean;
}

export interface Hold {
  lines: HoldLine[];
  /** What happens next. */
  note: string | null;
  /** « Valider » is offered: it integrates the copy and ends the task. */
  validate: boolean;
}

/** An answer of the last attempt is worth showing once the server had the time to try again by itself. */
export const STUCK_AFTER_MS = 30_000;

const atWork = (status: string): boolean => status !== 'idle' && status !== 'exited';

export function holdLine(key: string, text: string, more: Partial<HoldLine> = {}): HoldLine {
  return { key, text, files: [], more: 0, action: null, abandon: null, passing: false, ...more };
}

function openSession(id: string, title: string): HoldAction {
  return {
    kind: 'open-session',
    label: 'Ouvrir la session',
    title: `Ouvrir « ${sessionTitle(title)} »`,
    sessionId: id,
  };
}

/** The update of the copy with its target: conflicts to resolve, being resolved, or resolved and to be read. */
function updateLine(copy: WorktreeView, files: Pick<HoldLine, 'files' | 'more'>, ofTask: boolean): HoldLine {
  const target = branchName(copy.targetBranch);
  const { resolver } = copy;
  const marked = copy.remainingMarkers.length;
  if (resolver !== null && atWork(resolver.status))
    return holdLine(
      'updating',
      resolver.status === 'waiting'
        ? `« ${sessionTitle(resolver.title)} » attend ta réponse pour résoudre les conflits.`
        : `« ${sessionTitle(resolver.title)} » résout les conflits avec ${target}.`,
      {
        ...files,
        action: openSession(resolver.sessionId, resolver.title),
        passing: resolver.status !== 'waiting',
      },
    );
  if (marked === 0 && (copy.conflicts.length === 0 || resolver !== null))
    return holdLine(
      'updating',
      ofTask
        ? `Conflits avec ${target} résolus : relis-les, puis valide.`
        : `Conflits avec ${target} résolus : relis-les, puis termine la mise à jour.`,
      {
        ...files,
        action: ofTask
          ? resolver === null
            ? null
            : openSession(resolver.sessionId, resolver.title)
          : {
              kind: 'finish-update',
              label: 'Terminer la mise à jour',
              title: 'Crée le commit de la mise à jour dans la copie',
            },
      },
    );
  return holdLine(
    'updating',
    `${plural(marked || copy.conflicts.length, 'fichier encore en conflit', 'fichiers encore en conflit')} avec ${target}.`,
    {
      ...files,
      action:
        resolver !== null && resolver.status !== 'exited'
          ? openSession(resolver.sessionId, resolver.title)
          : {
              kind: 'resolve-ai',
              label: 'Résoudre avec l’IA',
              title: 'Une session résout les conflits dans la copie, sans rien commiter',
            },
    },
  );
}

/** Files copied from the project when the copy was made are still there: the automatic commit always sets them aside. */
const holdsStarting = (copy: WorktreeView): boolean =>
  !!copy.dirty && !copy.mergeInProgress && (copy.startingContent ?? []).length > 0;

/** The uncommitted files of a copy that still holds starting content: only what changed in the copy is listed. */
function startingLine(key: string, copy: WorktreeView): HoldLine {
  const { count, files, inheritedCount } = copy.changesSinceCreation ?? {
    count: 0,
    files: [],
    inheritedCount: copy.startingContent?.length ?? 0,
  };
  const own = plural(count, 'fichier modifié', 'fichiers modifiés');
  const copied = plural(inheritedCount, 'fichier recopié', 'fichiers recopiés');
  const text =
    count === 0
      ? `${copied} du projet à la création de la copie, sans changement depuis.`
      : inheritedCount === 0
        ? `${own} dans la copie, avec du contenu recopié du projet à sa création.`
        : `${own} dans la copie, et ${copied} du projet à sa création.`;
  return holdLine(key, text, {
    files,
    more: Math.max(0, count - files.length),
    action: {
      kind: 'remove-starting',
      label: 'Retirer le contenu de départ…',
      title:
        'À faire avant de commiter la copie : n’y laisse que ce qui a changé depuis sa création. Le dossier du projet n’est pas modifié.',
    },
  });
}

/** The copy has no usable target: its branch is missing, or open in no folder. */
export const needsTarget = (copy: WorktreeView): boolean =>
  copy.error === null &&
  (!copy.targetHead ||
    (copy.targetPath === null && !copy.integrationBlocks?.some((block) => block.kind === 'target-operation')));

const OPERATIONS: Record<Exclude<FolderOperation['kind'], 'lock'>, [name: string, withArticle: string]> = {
  merge: ['Fusion', 'la fusion'],
  rebase: ['Rebase', 'le rebase'],
  'cherry-pick': ['Cherry-pick', 'le cherry-pick'],
  revert: ['Revert', 'le revert'],
  am: ['Application de patchs', 'l’application des patchs'],
};

const atProject = (block: IntegrationBlock): boolean =>
  (block.kind === 'session' || block.kind === 'busy') && block.place === 'project';

/** The Git operation left in the project folder. Something at work there may be running it: it has no button then. */
function operationLine(
  key: string,
  operation: FolderOperation,
  place: string,
  files: Pick<HoldLine, 'files' | 'more'>,
  free: boolean,
): HoldLine {
  const { kind, ready } = operation;
  if (kind === 'lock') {
    if (!ready) return holdLine(key, `Git travaille dans ${place}.`, { passing: true });
    const title = 'Supprime index.lock, laissé par un Git interrompu ; aucun fichier de travail n’est touché';
    return holdLine(key, `Un verrou Git est resté dans ${place} depuis plus de 10 minutes.`, {
      abandon: free ? { label: 'Retirer le verrou', title, operation: kind } : null,
    });
  }
  const [name, article] = OPERATIONS[kind];
  const count = files.files.length + files.more;
  return holdLine(
    key,
    `${name} en cours dans ${place}, ${ready ? 'sans conflit restant' : plural(count, 'fichier encore en conflit', 'fichiers encore en conflit')}.`,
    {
      ...files,
      action:
        free && ready
          ? {
              kind: 'finish-operation',
              label: `Terminer ${article}`,
              title: 'Commite le résultat tel qu’il est dans le dossier',
              operation: kind,
            }
          : null,
      abandon: free
        ? {
            label: `Annuler ${article}`,
            title: 'Le dossier revient à son état d’avant ; les conflits déjà résolus sont perdus',
            operation: kind,
          }
        : null,
    },
  );
}

export function blockLine(
  block: IntegrationBlock,
  index: number,
  copy: WorktreeView,
  ofTask: boolean,
): HoldLine | null {
  const target = branchName(copy.targetBranch);
  const listed = block.files ?? [];
  const count = block.count ?? listed.length;
  const files = { files: listed, more: Math.max(0, count - listed.length) };
  const key = `${block.kind}-${index}`;
  const all = copy.integrationBlocks ?? [];
  switch (block.kind) {
    case 'target-operation':
      if (block.operation === undefined) return holdLine(key, block.text);
      return operationLine(
        key,
        block.operation,
        copy.targetPath === null || copy.targetPath === copy.source ? 'le dossier du projet' : copy.targetPath,
        files,
        !all.some(atProject),
      );
    case 'target-dirty':
      // The files of a merge or a rebase left there: they go with it, and cannot be committed before.
      if (all.some(({ operation }) => operation !== undefined && operation.kind !== 'lock')) return null;
      return holdLine(
        key,
        copy.targetPath === copy.source
          ? `${plural(count, 'fichier non commité', 'fichiers non commités')} dans le dossier du projet.`
          : `${plural(count, 'fichier non commité', 'fichiers non commités')} dans ${copy.targetPath}.`,
        {
          ...files,
          action:
            copy.targetPath === copy.source && copy.projectId !== null && copy.projectExists
              ? { kind: 'commit-project', label: 'Commiter…', title: 'Commiter les changements du dossier du projet' }
              : null,
        },
      );
    case 'copy-dirty':
      if (holdsStarting(copy)) return startingLine(key, copy);
      return holdLine(key, `${plural(count, 'fichier non commité', 'fichiers non commités')} dans la copie.`, {
        ...files,
        action: { kind: 'commit-copy', label: 'Commiter la copie…', title: 'Commiter les changements de la copie' },
      });
    case 'session': {
      const session = block.session;
      if (session === undefined) return holdLine(key, block.text, { passing: true });
      // The session resolving the conflicts has its own line.
      if (copy.mergeInProgress && copy.resolver?.sessionId === session.id) return null;
      const waiting = session.status === 'waiting';
      return holdLine(
        key,
        `« ${sessionTitle(session.title)} » ${waiting ? 'attend ta réponse' : 'travaille'} dans ${block.place === 'copy' ? 'la copie' : 'le dossier du projet'}.`,
        { action: openSession(session.id, session.title), passing: !waiting },
      );
    }
    case 'conflicts':
      return holdLine(key, `${plural(count, 'fichier en conflit', 'fichiers en conflit')} avec ${target}.`, {
        ...files,
        action: {
          kind: 'resolve',
          label: 'Résoudre les conflits',
          title: `Met la copie à jour avec ${target}, puis une session résout les conflits dans la copie. ${target} n’est pas modifiée.`,
        },
      });
    case 'updating':
      return updateLine(copy, files, ofTask);
    case 'computing':
      return holdLine(key, `Calcul des conflits avec ${target}…`, { passing: true });
    case 'busy':
      return holdLine(key, block.text, { passing: true });
    case 'nothing':
      return null;
    case 'other':
      return holdLine(key, block.text, {
        action: needsTarget(copy)
          ? {
              kind: 'inspect',
              label: 'Choisir la branche…',
              title: 'Choisir la branche cible dans le détail de la copie',
            }
          : { kind: 'inspect', label: 'Ouvrir la copie', title: 'Ouvrir le détail de la copie dans Git' },
      });
    default:
      return holdLine(key, block.text);
  }
}

/**
 * The lines of a copy, or null when nothing has to be said: its task is still at work, or, for the copy of a plain
 * conversation, only its own work or its own session keeps it from being integrated.
 * `since`: when the run last changed; `now`: the shared clock.
 */
export function holdOf(
  copy: WorktreeView | null,
  run: CopyTaskRun | null,
  clock: { since: number; now: number } | null = null,
): Hold | null {
  if (run !== null && run.status !== 'to-validate') return null;
  if (copy === null) {
    if (run === null) return null;
    const cancel: HoldAction = {
      kind: 'cancel',
      label: 'Annuler l’exécution',
      title: 'La tâche revient dans la liste, à lancer ou à marquer terminée',
    };
    return {
      lines: [holdLine('missing', 'La copie de travail de la tâche est introuvable.', { action: cancel })],
      note: null,
      validate: false,
    };
  }
  const blocks = copy.integrationBlocks ?? [];
  if (run === null) {
    const own = (block: IntegrationBlock): boolean =>
      ['nothing', 'computing', 'unknown', 'copy-dirty'].includes(block.kind) ||
      ((block.kind === 'session' || block.kind === 'busy') && block.place !== 'project');
    if (copy.error !== null || blocks.every(own)) return null;
    if (!copy.mergeInProgress && (!copy.ahead || copy.dirty)) return null;
  }
  const lines = blocks.flatMap((block, index) => blockLine(block, index, copy, run !== null) ?? []);
  if (run === null) return { lines, note: null, validate: false };
  const conflicts = blocks.some((block) => block.kind === 'conflicts');
  const resolved = blocks.some((block) => block.kind === 'updating') && copy.remainingMarkers.length === 0;
  const working = copy.resolver !== null && atWork(copy.resolver.status);
  const unresolved = copy.mergeInProgress && (!resolved || working);
  // « Valider » commits what the copy still holds and tries without a forecast that cannot be made. Its commit is refused
  // as long as starting content is left.
  const starting = holdsStarting(copy);
  const held = blocks.some((block) => !['nothing', 'unknown', 'copy-dirty'].includes(block.kind));
  const validate = !conflicts && !unresolved && !starting && (run.review || resolved || !held);
  let note: string | null = null;
  if (conflicts || unresolved || starting) note = null;
  else if (run.review)
    note = held ? 'Relecture demandée. Une fois validée, l’intégration part dès que possible.' : 'Relecture demandée.';
  else if (resolved) note = null;
  else if (held)
    note = lines.every((entry) => entry.passing || entry.key.startsWith('target-'))
      ? 'L’intégration part toute seule dès que c’est levé.'
      : null;
  else if (lines.length === 0)
    note =
      run.reason !== null && clock !== null && clock.now - clock.since > STUCK_AFTER_MS
        ? `Dernier essai : ${run.reason}`
        : 'Plus rien ne bloque : l’intégration part dans quelques secondes.';
  return { lines, note, validate };
}

/** [SPEC-UI-3] The integrations « À traiter » lists and the bell counts: held by something only the owner can lift. */
export function integrationsToSettle(
  pending: readonly PendingIntegration[],
  projectId: string | null,
  now: number,
): PendingIntegration[] {
  return pending.filter((entry) => {
    if (projectId !== null && entry.projectId !== projectId) return false;
    const hold = holdOf(entry.copy, entry.run, { since: entry.since, now });
    if (hold === null) return false;
    if (hold.lines.length > 0) return hold.lines.some((entry) => !entry.passing);
    return !entry.run.review && entry.run.reason !== null && now - entry.since > STUCK_AFTER_MS;
  });
}
