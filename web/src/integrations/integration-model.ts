import type {
  CopyRunWork,
  CopyTaskRun,
  CopyUpdateState,
  FolderOperation,
  IntegrationBlock,
  PendingIntegration,
  WorktreeView,
} from '../../../shared/worktrees.ts';
import { formatDuration, plural, sessionTitle } from '../format.ts';
import { branchName } from '../worktrees/model.ts';

// [SPEC-PL-7] [SPEC-UI-8] What holds the integration of a copy now, and what lifts it: one line per reason, each with its
// button; the same for the update of a copy between two sub-tasks. The Git space, the Pipeline, the inspector of a task
// and « À traiter » all read it here. No state, no network.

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
  | 'retry-update'
  | 'end-session'
  | 'refresh'
  | 'inspect';

export interface HoldAction {
  kind: HoldActionKind;
  label: string;
  title: string;
  sessionId?: string;
  operation?: FolderOperation['kind'];
  /** Where `operation` is: the project folder unless said otherwise. */
  place?: 'copy';
}

export interface HoldLine {
  key: string;
  text: string;
  /** The files concerned, unfolded from the line. */
  files: string[];
  /** Files beyond those listed. */
  more: number;
  action: HoldAction | null;
  /** The session to read before the action, beside it. */
  read: HoldAction | null;
  /** Gives up the Git operation the line is about, or the run of the task (`null`); it cannot be undone. */
  abandon: { label: string; title: string; operation: FolderOperation['kind'] | null; place?: 'copy' } | null;
  /** Ends by itself, or can wait: nothing is expected from the owner. */
  passing: boolean;
  /** Cerebro is doing it now: the line shows its activity, and « À traiter » keeps the row under these words. */
  work: string | null;
}

export interface Hold {
  lines: HoldLine[];
  /** What happens next. */
  note: string | null;
  /** « Valider » is offered: it integrates the copy and ends the task. */
  validate: boolean;
  /** « Réessayer » is offered: it makes the update of the copy again at once. */
  retry?: boolean;
}

/** An answer of the last attempt is worth showing once the server had the time to try again by itself. */
export const STUCK_AFTER_MS = 30_000;

const atWork = (status: string): boolean => status !== 'idle' && status !== 'exited';

export function holdLine(key: string, text: string, more: Partial<HoldLine> = {}): HoldLine {
  return {
    key,
    text,
    files: [],
    more: 0,
    action: null,
    read: null,
    abandon: null,
    passing: false,
    work: null,
    ...more,
  };
}

/** « en cours », « en cours depuis 2 min » from a minute on. */
function lasting(since: number | undefined, now: number | null): string {
  const spent = since === undefined || now === null ? 0 : now - since;
  return spent < 60_000 ? 'en cours' : `en cours depuis ${formatDuration(spent)}`;
}
const NOTHING_TO_DO = 'rien à faire pour l’instant';

/** [SPEC-PL-7] What Cerebro does now with the copy: it stands for everything the state of the files would ask. */
function workLine(work: CopyRunWork, run: CopyTaskRun, copy: WorktreeView | null, now: number | null): HoldLine {
  const target = copy === null ? 'la branche du projet' : branchName(copy.targetBranch);
  const updates = run.update !== undefined || work.step === 'update' || work.step === 'finish-update';
  const conflicts = work.step === 'resolve' || work.step === 'launch';
  const name = conflicts ? 'Résolution des conflits' : updates ? 'Mise à jour de la copie' : 'Intégration';
  const doing: Record<CopyRunWork['step'], string> = {
    start: 'Vérification de la copie',
    'finish-update': 'Commit de la fusion',
    commit: 'Commit du travail de la copie',
    merge: `Fusion dans ${target}`,
    update: `Fusion de ${target} dans la copie`,
    resolve: `Fusion de ${target} dans la copie`,
    launch: 'Lancement de la session qui résout les conflits',
  };
  // The name is the title of the row in « À traiter »: the line says the step.
  const text = `${doing[work.step]} ${lasting(work.since, now)}, ${NOTHING_TO_DO}.`;
  return holdLine('work', text, { passing: true, work: `${name} en cours` });
}

/** An automatic commit at work in `place`: the files it takes are not the owner's to commit meanwhile. */
const committedNow = (copy: WorktreeView, place: 'copy' | 'project'): boolean =>
  (copy.integrationBlocks ?? []).some((block) => block.commit === true && block.place === place);
function commitLine(key: string, place: IntegrationBlock['place']): HoldLine {
  const where = place === 'copy' ? 'de la copie' : 'du dossier du projet';
  return holdLine(key, `Commit ${where} en cours, ${NOTHING_TO_DO}.`, { passing: true, work: 'Commit en cours' });
}

/** [SPEC-PL-7] The run of a task stopped on a failure: why, and what its owner can do, the same on every screen. */
export function failedLine(reason: string | null): HoldLine {
  return holdLine('failed', `La tâche s’est arrêtée. ${reason ?? 'Aucune raison n’a été donnée.'}`, {
    action: {
      kind: 'retry',
      label: 'Relancer',
      title: 'Une nouvelle session reprend la sous-tâche dans la même copie',
    },
    abandon: {
      label: 'Annuler l’exécution',
      title: 'Les sous-tâches restantes sont annulées ; la copie est gardée',
      operation: null,
    },
  });
}

function openSession(id: string, title: string): HoldAction {
  return {
    kind: 'open-session',
    label: 'Ouvrir la session',
    title: `Ouvrir « ${sessionTitle(title)} »`,
    sessionId: id,
  };
}

/**
 * What the session resolving the conflicts of a copy is doing: `resolving` asks nothing of the owner, `question` waits
 * for an answer. Null: no such session, or its turn is over.
 */
export function conflictWork(copy: WorktreeView | null | undefined): 'resolving' | 'question' | null {
  if (!copy?.mergeInProgress || copy.resolver === null || !atWork(copy.resolver.status)) return null;
  return copy.resolver.status === 'waiting' ? 'question' : 'resolving';
}

const FINISH_UPDATE: HoldAction = {
  kind: 'finish-update',
  label: 'Terminer la mise à jour',
  title: 'Crée le commit de la mise à jour dans la copie',
};
const RESOLVE_WITH_AI: HoldAction = {
  kind: 'resolve-ai',
  label: 'Résoudre avec l’IA',
  title: 'Une session résout les conflits dans la copie, sans rien commiter',
};

/**
 * The update of the copy with its target: conflicts to resolve, being resolved, or resolved and to be read. A line that
 * expects something of the owner begins with « À toi »; the one that expects nothing says so. `why`: what became of the
 * session that is no longer there.
 */
function updateLine(
  copy: WorktreeView,
  files: Pick<HoldLine, 'files' | 'more'>,
  ofTask: boolean,
  now: number | null,
  why: string | null = null,
): HoldLine {
  const target = branchName(copy.targetBranch);
  const { resolver } = copy;
  const marked = copy.remainingMarkers.length;
  if (resolver !== null && atWork(resolver.status))
    return holdLine(
      'updating',
      resolver.status === 'waiting'
        ? `À toi : « ${sessionTitle(resolver.title)} » attend ta réponse pour résoudre les conflits.`
        : `Résolution des conflits avec ${target} ${lasting(copy.conflictResolution?.startedAt, now)}, ${NOTHING_TO_DO}.`,
      {
        ...files,
        action: openSession(resolver.sessionId, resolver.title),
        passing: resolver.status !== 'waiting',
      },
    );
  const last = ofTask ? 'valide' : 'termine la mise à jour';
  const opened = resolver === null ? null : openSession(resolver.sessionId, resolver.title);
  if (marked === 0 && (copy.conflicts.length === 0 || resolver !== null))
    return holdLine(
      'updating',
      // Without markers left, a session that did not report its end of turn may still have work to do.
      resolver?.interrupted
        ? `À toi : la session qui résout les conflits s’est arrêtée (${resolver.interrupted}). Vérifie son travail, puis ${last}.`
        : resolver?.status === 'exited' && copy.conflicts.length > 0
          ? `À toi : la session qui résolvait les conflits est fermée. Vérifie son travail, puis ${last}.`
          : `Conflits avec ${target} résolus. À toi : relis, puis ${last}.`,
      {
        ...files,
        action: ofTask ? opened : FINISH_UPDATE,
        read: ofTask ? null : opened,
      },
    );
  const left = `${plural(marked || copy.conflicts.length, 'fichier encore en conflit', 'fichiers encore en conflit')} avec ${target}.`;
  return holdLine(
    'updating',
    resolver?.interrupted
      ? `À toi : la session qui résout les conflits s’est arrêtée (${resolver.interrupted}). ${left}`
      : resolver?.status === 'exited'
        ? `À toi : la session qui résolvait les conflits est fermée. ${left}`
        : resolver === null && why !== null
          ? `${/[.!?…]$/.test(why) ? why : `${why}.`} ${left}`
          : `À toi : ${left}`,
    { ...files, action: opened !== null && resolver?.status !== 'exited' ? opened : RESOLVE_WITH_AI },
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
  const own = plural(count, 'fichier');
  const copied = plural(inheritedCount, 'fichier');
  const text =
    count === 0
      ? `À toi : retire les changements recopiés du projet (${copied}). Rien d’autre n’attend de commit.`
      : inheritedCount === 0
        ? `À toi : retire les changements recopiés du projet, mêlés au travail fait dans la copie (${own}), puis commite ce travail.`
        : `À toi : retire les changements recopiés du projet (${copied}), puis commite le travail fait dans la copie (${own}).`;
  return holdLine(key, text, {
    files,
    more: Math.max(0, count - files.length),
    action: {
      kind: 'remove-starting',
      label: 'Retirer les changements recopiés…',
      title:
        'À sa création, la copie a reçu les changements non commités du dossier du projet. Les retirer garde le travail fait dans la copie et ne modifie pas le dossier du projet.',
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

const OPEN_COPY: HoldAction = {
  kind: 'inspect',
  label: 'Ouvrir la copie',
  title: 'Ouvrir le détail de la copie dans Git',
};
const CHOOSE_TARGET: HoldAction = {
  kind: 'inspect',
  label: 'Choisir la branche…',
  title: 'Choisir la branche cible dans le détail de la copie',
};
const COMMIT_COPY: HoldAction = {
  kind: 'commit-copy',
  label: 'Commiter la copie…',
  title: 'Commiter les changements de la copie',
};
const CANCEL_RUN: HoldAction = {
  kind: 'cancel',
  label: 'Annuler l’exécution',
  title: 'La tâche revient dans la liste, à lancer ou à marquer terminée',
};

const atProject = (block: IntegrationBlock): boolean =>
  (block.kind === 'session' || block.kind === 'busy') && block.place === 'project';

/**
 * The Git operation left in the project folder, or in the copy (`inCopy`). Something at work there may be running it: it
 * has no button then.
 */
function operationLine(
  key: string,
  operation: FolderOperation,
  place: string,
  files: Pick<HoldLine, 'files' | 'more'>,
  free: boolean,
  inCopy = false,
): HoldLine {
  const { kind, ready } = operation;
  const where = inCopy ? ({ place: 'copy' } as const) : {};
  if (kind === 'lock') {
    if (!ready) return holdLine(key, `Git travaille dans ${place}.`, { passing: true });
    const title = 'Supprime index.lock, laissé par un Git interrompu ; aucun fichier de travail n’est touché';
    return holdLine(key, `Un verrou Git est resté dans ${place} depuis plus de 10 minutes.`, {
      abandon: free ? { label: 'Retirer le verrou', title, operation: kind, ...where } : null,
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
              ...where,
            }
          : inCopy && !ready
            ? OPEN_COPY
            : null,
      abandon: free
        ? {
            label: `Annuler ${article}`,
            title: 'Le dossier revient à son état d’avant ; les conflits déjà résolus sont perdus',
            operation: kind,
            ...where,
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
  now: number | null = null,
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
      if (committedNow(copy, 'project') && copy.targetPath === copy.source) return null;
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
      if (committedNow(copy, 'copy')) return null;
      if (holdsStarting(copy)) return startingLine(key, copy);
      return holdLine(key, `${plural(count, 'fichier non commité', 'fichiers non commités')} dans la copie.`, {
        ...files,
        action: COMMIT_COPY,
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
      return updateLine(copy, files, ofTask, now);
    case 'computing':
      return holdLine(key, `Calcul des conflits avec ${target}…`, { passing: true });
    case 'busy':
      return block.commit === true ? commitLine(key, block.place) : holdLine(key, block.text, { passing: true });
    case 'nothing':
      return null;
    case 'other':
      return holdLine(key, block.text, {
        action: needsTarget(copy) ? CHOOSE_TARGET : OPEN_COPY,
      });
    default:
      return holdLine(key, block.text);
  }
}

/** The files of a block of the copy, unfolded from the line that stands for it. */
function filesOf(copy: WorktreeView, kind: IntegrationBlock['kind']): Pick<HoldLine, 'files' | 'more'> {
  const block = copy.integrationBlocks?.find((candidate) => candidate.kind === kind);
  const files = block?.files ?? [];
  return { files, more: Math.max(0, (block?.count ?? files.length) - files.length) };
}

/** [SPEC-PL-7] The line of an update that could not be made, with the button that lifts its `kind`. */
function blockedLine(copy: WorktreeView, update: CopyUpdateState, free: boolean): HoldLine {
  const line = (more: Partial<HoldLine> = {}): HoldLine => holdLine(`update-${update.kind}`, update.reason, more);
  switch (update.kind) {
    case 'starting-content':
    case 'copy-dirty':
      // The commit is refused as long as starting content is left: its removal comes first, whatever was refused.
      if (holdsStarting(copy)) return startingLine(`update-${update.kind}`, copy);
      return copy.dirty ? line({ ...filesOf(copy, 'copy-dirty'), action: COMMIT_COPY }) : line();
    case 'target':
      return line({ action: CHOOSE_TARGET });
    case 'operation':
      // An older machine does not say which one it is.
      if (copy.gitOperation == null) return line({ action: OPEN_COPY });
      return operationLine('update-operation', copy.gitOperation, 'la copie', filesOf(copy, 'updating'), free, true);
    case 'unfinished':
      return line(copy.mergeInProgress ? { action: FINISH_UPDATE } : {});
    case 'missing':
      return line({ action: CANCEL_RUN });
    default:
      return line();
  }
}

/**
 * [SPEC-PL-7] What holds the next sub-task while its copy receives the commits of its target. The task is not finished:
 * « Valider » is never offered here.
 */
function updateHold(copy: WorktreeView | null, update: CopyUpdateState, now: number | null): Hold {
  const held = (lines: HoldLine[], more: Partial<Hold> = {}): Hold => ({
    lines,
    note: 'La sous-tâche suivante part une fois la copie à jour.',
    validate: false,
    ...more,
  });
  const passing = (text: string): HoldLine => holdLine('update', text, { passing: true });
  if (copy === null)
    return held(
      [
        holdLine(
          'missing',
          update.kind === 'missing' ? update.reason : 'La copie de travail de la tâche est introuvable.',
          { action: CANCEL_RUN },
        ),
      ],
      { note: null },
    );
  if (update.state === 'updating') return held([passing(update.reason)], { note: null });
  if ((update.kind === 'copy-dirty' || update.kind === 'starting-content') && committedNow(copy, 'copy'))
    return held([commitLine('commit', 'copy')]);
  const working = (copy.integrationBlocks ?? []).filter(
    (block) => (block.kind === 'session' || block.kind === 'busy') && block.place !== 'project',
  );
  if (update.state === 'blocked')
    return held([blockedLine(copy, update, working.length === 0)], {
      retry: update.kind !== 'missing',
      ...(update.kind === 'abandoned' ? { note: null } : {}),
    });
  if (update.kind === 'busy') {
    const lines = working.flatMap((block, index) => blockLine(block, index, copy, false, now) ?? []);
    return held(lines.length > 0 ? lines : [passing(update.reason)]);
  }
  // Finished or given up a moment ago: the server looks at the copy again within a few seconds.
  if (!copy.mergeInProgress)
    return held([passing('La mise à jour n’est plus en cours dans la copie : vérification dans quelques secondes.')]);
  const files = filesOf(copy, 'updating');
  if (update.state === 'waiting')
    return held([
      {
        ...updateLine(copy, files, false, now),
        text: `${plural(files.files.length + files.more, 'fichier en conflit', 'fichiers en conflit')} avec ${branchName(copy.targetBranch)} : la session qui les résout n’est pas encore lancée.`,
        passing: true,
      },
    ]);
  if (update.state === 'resolving' && copy.resolver === null) return held([passing(`${update.reason}.`)]);
  return held([updateLine(copy, files, false, now, update.reason)]);
}

/**
 * The lines of a copy, or null when nothing has to be said: its task is at work and no update of its copy holds it, or, for the copy of a plain
 * conversation, only its own work or its own session keeps it from being integrated.
 * `since`: when the run last changed; `now`: the shared clock.
 */
export function holdOf(
  copy: WorktreeView | null,
  run: CopyTaskRun | null,
  clock: { since: number; now: number } | null = null,
): Hold | null {
  if (run?.work !== undefined && (run.status === 'to-validate' || run.update !== undefined))
    return { lines: [workLine(run.work, run, copy, clock?.now ?? null)], note: null, validate: false };
  if (run?.status === 'active' && run.update !== undefined) return updateHold(copy, run.update, clock?.now ?? null);
  if (run !== null && run.status !== 'to-validate') return null;
  if (copy === null) {
    if (run === null) return null;
    return {
      lines: [holdLine('missing', 'La copie de travail de la tâche est introuvable.', { action: CANCEL_RUN })],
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
  const lines = blocks.flatMap((block, index) => blockLine(block, index, copy, run !== null, clock?.now ?? null) ?? []);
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

/**
 * [SPEC-PL-7] What the status of a task says of its copy: the session that resolves its conflicts (`conflictWork`), or
 * `held` when the update between two sub-tasks waits for the owner. Null: nothing, or something that ends by itself.
 */
export type CopyWork = 'resolving' | 'question' | 'held' | null;
export function copyWork(entry: PendingIntegration | undefined): CopyWork {
  const update = entry?.run.update;
  const step = entry?.run.work?.step;
  if (step === 'resolve' || step === 'launch') return 'resolving';
  if (entry === undefined || update === undefined) return conflictWork(entry?.copy);
  // The session is being launched: the copy does not name it yet.
  if (update.state === 'resolving') return 'resolving';
  if (update.state === 'owner' && conflictWork(entry.copy) === 'question') return 'question';
  return holdOf(entry.copy, entry.run)?.lines.some((line) => !line.passing) ? 'held' : null;
}

/**
 * [SPEC-UI-3] What Cerebro is doing with a held copy, for the title of its row in « À traiter »; null when it does nothing,
 * or when something else still needs the owner.
 */
export function workTitle(entry: PendingIntegration): string | null {
  const lines = holdOf(entry.copy, entry.run)?.lines ?? [];
  return lines.every((line) => line.passing) ? (lines.find((line) => line.work !== null)?.work ?? null) : null;
}

/** [SPEC-UI-3] The integrations « À traiter » counts and the bell too: held by something only the owner can lift. */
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
