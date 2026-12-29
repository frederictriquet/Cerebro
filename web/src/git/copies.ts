import type { WorktreeView } from '../../../shared/worktrees.ts';
import { plural, sessionTitle } from '../format.ts';
import { taskHash } from '../route.ts';
import {
  branchName,
  finished,
  forecastPending,
  isConversationCopy,
  journey,
  removalBlockers,
  startingContentGroups,
  taskAtWork,
  type Journey,
  type MergeStepState,
  type WorktreeActions,
} from '../worktrees/model.ts';

// [SPEC-UI-8] What the table of the working copies and the inspector of one copy show, read from `WorktreeView` only.

/** Step 4 of the journey: the work is in its target and still has to reach the remote repository. */
export function publishState(view: WorktreeView): MergeStepState {
  return view.integration === 'integrated' && !view.ahead ? (view.published ? 'done' : 'todo') : 'waiting';
}

/** The state of a copy whose task or conversation is at work, and the session doing it. */
export interface CopyAtWork {
  text: string;
  tone: 'pending' | 'running';
  title: string;
  session: { id: string; title: string } | null;
}

/** [SPEC-PL-7] The same, while the update of the copy holds the next sub-task; its block says what lifts the hold. */
function updateAtWork(view: WorktreeView): CopyAtWork | null {
  const update = view.taskRun?.status === 'active' ? view.taskRun.update : undefined;
  // Something works in the copy: it is what the row names.
  if (update === undefined || update.kind === 'busy') return null;
  const session = view.resolver === null ? null : { id: view.resolver.sessionId, title: view.resolver.title };
  const [text, tone] = (
    {
      updating: ['Mise à jour en cours', 'running'],
      waiting: ['Suite en attente', 'running'],
      resolving: ['Conflits en cours de résolution', 'running'],
      owner: ['Attend ta réponse', 'pending'],
      blocked: ['Mise à jour bloquée', 'pending'],
    } as const
  )[update.state];
  return { text, tone, title: update.reason, session };
}

/**
 * [SPEC-UI-8] [SPEC-WS-2] Who works in the copy now; null when nobody does. Its uncommitted files are then work being
 * done, not work the owner has to save: Cerebro commits and integrates the copy of a task by itself at the end.
 */
export function copyAtWork(view: WorktreeView): CopyAtWork | null {
  if (view.error) return null;
  const ofTask = taskAtWork(view);
  // A finished or failed task, and an update in progress, have their own state and their own block.
  if (!ofTask && (view.taskRun || view.mergeInProgress)) return null;
  const held = updateAtWork(view);
  if (held !== null) return held;
  const waiting = view.activeSessions.find((session) => session.status === 'waiting');
  const session = waiting ?? view.activeSessions.find((candidate) => candidate.status !== 'idle');
  if (waiting)
    return {
      text: 'Attend ta réponse',
      tone: 'pending',
      title: `« ${sessionTitle(waiting.title)} » attend ta réponse pour continuer.`,
      session: waiting,
    };
  if (session)
    return {
      text: ofTask ? 'Tâche en cours' : 'Session au travail',
      tone: 'running',
      title: `« ${sessionTitle(session.title)} » travaille dans la copie. ${ofTask ? 'Rien à faire : Cerebro commite et intègre la copie à la fin de la tâche.' : 'Son travail s’enregistre une fois son tour terminé.'}`,
      session,
    };
  if (!ofTask) return null;
  const idle = view.activeSessions[0];
  if (idle)
    return {
      text: 'Tour terminé',
      tone: 'pending',
      title: `« ${sessionTitle(idle.title)} » a terminé son tour. Si la suite ne part pas dans quelques secondes, ouvre la session pour lui dire de continuer.`,
      session: idle,
    };
  return {
    text: 'Suite en attente',
    tone: 'running',
    title: 'La prochaine sous-tâche part dès que la file le permet ; la tâche dit ce qu’elle attend.',
    session: null,
  };
}

export type CycleKey = 'commit' | 'update' | 'integrate' | 'publish';
export interface CycleMark {
  key: CycleKey;
  label: string;
  state: MergeStepState;
  /** « Intégration : à faire », read by screen readers and shown on hover. */
  title: string;
}

const CYCLE: { key: CycleKey; label: string; feminine: boolean }[] = [
  { key: 'commit', label: 'Commit', feminine: false },
  { key: 'update', label: 'Mise à jour', feminine: true },
  { key: 'integrate', label: 'Intégration', feminine: true },
  { key: 'publish', label: 'Publication', feminine: true },
];

const stateWord = (state: MergeStepState, feminine: boolean): string =>
  state === 'done'
    ? feminine
      ? 'faite'
      : 'fait'
    : state === 'blocked'
      ? feminine
        ? 'bloquée'
        : 'bloqué'
      : state === 'todo'
        ? 'à faire'
        : 'en attente';

/** The four steps of the journey of a copy, in the order of the inspector: commit, update, integrate, publish. */
export function cycleMarks(view: WorktreeView, plan: Journey = journey(view)): CycleMark[] {
  // A copy the server could not read has no state to mark: the steps would read « done » from empty counters.
  if (view.error)
    return CYCLE.map(({ key, label }) => ({ key, label, state: 'waiting', title: `${label} : état indisponible` }));
  const states: Record<CycleKey, MergeStepState> = {
    // While the copy is at work its commit is not a step for the owner.
    commit: plan.save === 'todo' && copyAtWork(view) !== null ? 'waiting' : plan.save,
    update: plan.update,
    integrate: plan.integrate,
    publish: publishState(view),
  };
  return CYCLE.map(({ key, label, feminine }) => ({
    key,
    label,
    state: states[key],
    title: `${label} : ${stateWord(states[key], feminine)}`,
  }));
}

export interface Cell {
  text: string;
  title: string;
}

export interface DiffCell extends Cell {
  /** « 3 fichiers », « 2 commits »: what the cell draws, one part per line; none for the dash. */
  parts: string[];
}

/**
 * [SPEC-UI-8] What sets the copy apart from its target, from what the inventory already serves: the files modified and
 * not committed yet (`changesSinceCreation.count`) and the commits ahead of the target (`ahead`), « 3 fichiers ·
 * 2 commits ». One of the two when the other is zero or unknown, a dash when both are. The server counts files, not lines.
 */
export function copyDiff(view: WorktreeView): DiffCell {
  const target = branchName(view.targetBranch);
  // A copy the server could not read has no counter to trust.
  const files = view.error ? null : (view.changesSinceCreation?.count ?? null);
  const commits = view.error ? null : view.ahead;
  const fileTitle =
    files === null
      ? 'fichiers modifiés : non lus'
      : files === 0
        ? 'aucun fichier non commité'
        : `${plural(files, 'fichier modifié', 'fichiers modifiés')} depuis la création de la copie, pas encore commité${files > 1 ? 's' : ''}`;
  const commitTitle =
    commits === null
      ? 'commits d’avance : non lus'
      : commits === 0
        ? `aucun commit d’avance sur ${target}`
        : `${plural(commits, 'commit')} d’avance sur ${target}`;
  const parts: string[] = [];
  const titles: string[] = [];
  if (files !== null && files > 0) {
    parts.push(plural(files, 'fichier'));
    titles.push(fileTitle);
  }
  if (commits !== null && commits > 0) {
    parts.push(plural(commits, 'commit'));
    titles.push(commitTitle);
  }
  if (parts.length > 0) return { text: parts.join(' · '), title: titles.join(' ; '), parts };
  const sentence = `${fileTitle} ; ${commitTitle}`;
  return { text: '—', title: sentence.charAt(0).toUpperCase() + sentence.slice(1), parts };
}

export interface ConflictCell extends Cell {
  tone: 'conflict' | 'none' | 'unknown';
}

/** Files in conflict in the update in progress, else the files the integration would leave in conflict. */
export function copyConflicts(view: WorktreeView): ConflictCell {
  const target = branchName(view.targetBranch);
  if (view.error) return { text: '—', tone: 'unknown', title: 'État de la copie indisponible' };
  if (view.mergeInProgress) {
    // Files staged with markers left in them are no longer in conflict, but would be committed as they are.
    const files = [...new Set([...view.conflicts, ...view.remainingMarkers])];
    return files.length === 0
      ? {
          text: 'résolus',
          tone: 'none',
          title: `Mise à jour avec ${target} en cours : tous les conflits sont résolus, il reste à la terminer`,
        }
      : {
          text: plural(files.length, 'fichier'),
          tone: 'conflict',
          title: `Mise à jour avec ${target} en cours, à résoudre dans la copie : ${files.join(', ')}`,
        };
  }
  const forecast = view.integrationConflicts;
  if (forecast !== null && forecast.length > 0)
    return {
      text: plural(forecast.length, 'fichier'),
      tone: 'conflict',
      title: `Conflits prévus avec ${target} : ${forecast.join(', ')}`,
    };
  if (forecastPending(view))
    return { text: 'calcul…', tone: 'unknown', title: `Conflits avec ${target} en cours de calcul` };
  if (view.integrationBlocks?.some((block) => block.kind === 'unknown'))
    return { text: 'non calculés', tone: 'unknown', title: `Les conflits avec ${target} n’ont pas pu être calculés` };
  // Without commits to integrate the server forecasts nothing: only an unread integration leaves the cell unknown.
  if (view.ahead === null) return { text: '—', tone: 'unknown', title: 'Conflits avec la cible non calculés' };
  return { text: 'aucun', tone: 'none', title: `Aucun conflit prévu avec ${target}` };
}

/** What stops a copy from taking a Git action now, in words; null when nothing does. */
export function busyReason(view: WorktreeView, locked: boolean): string | null {
  if (locked) return 'Une autre action sur une copie est en cours.';
  if (view.operation?.status === 'running')
    return `${view.operation.kind === 'merge' ? 'Une intégration' : 'Un retrait'} est en cours sur cette copie.`;
  if (view.error) return `État de la copie indisponible : ${view.error}`;
  if (view.mergeInProgress) return 'Une mise à jour est en cours dans la copie : terminez-la ou annulez-la.';
  const working = view.activeSessions.find((session) => session.status !== 'idle');
  if (working) return `La session « ${sessionTitle(working.title)} » travaille dans la copie.`;
  return null;
}

/**
 * `disabled`: another action of the panel, or an operation of the server, holds the copy. `workBlocked`: the copy also
 * cannot take work now, because its update is in progress or a session is at work in it.
 */
export function copyLocks(view: WorktreeView, locked: boolean): { disabled: boolean; workBlocked: boolean } {
  const disabled = locked || view.operation?.status === 'running';
  const workBlocked =
    disabled ||
    !!view.error ||
    view.mergeInProgress ||
    view.activeSessions.some((session) => session.status !== 'idle');
  return { disabled, workBlocked };
}

/** The button removing the copy: its title lists what blocks the removal; ignored files only ask for a confirmation. */
export function removeButton(view: WorktreeView, locked: boolean): { disabled: boolean; title: string } {
  const blockers = removalBlockers(view);
  return {
    disabled: copyLocks(view, locked).disabled || blockers.length > 0,
    title:
      blockers.join('\n') ||
      (view.ignored ? `${view.ignored} fichier(s) ignoré(s) à confirmer avant suppression` : 'Retirer la copie'),
  };
}

export type CopyActionKind =
  'open' | 'resolve' | 'remove-starting' | 'commit' | 'examine' | 'update' | 'integrate' | 'remove';
export interface CopyAction {
  kind: CopyActionKind;
  label: string;
  title: string;
  disabled: boolean;
  primary: boolean;
  danger: boolean;
  /** Of `open`: the session or the task the button leads to. */
  hash?: string;
}

function openAction(
  view: WorktreeView,
  session: { id: string } | null,
  title: string,
  primary: boolean,
): CopyAction | null {
  const target =
    session !== null
      ? { label: 'Ouvrir la session', hash: `#/s/${session.id}` }
      : view.projectId !== null && view.taskId !== undefined
        ? { label: 'Voir la tâche', hash: taskHash(view.projectId, view.taskId) }
        : null;
  return target === null ? null : { kind: 'open', ...target, title, disabled: false, primary, danger: false };
}

/**
 * The next action of a copy, the one the usual path needs: resolve the update in progress, take the starting content
 * out, commit, read the changes, update, integrate, or remove a copy whose work is all in its target.
 * `locked`: another action of the panel is running.
 */
export function copyAction(view: WorktreeView, locked: boolean): CopyAction | null {
  if (view.error) return null;
  const working = copyAtWork(view);
  if (working !== null) return openAction(view, working.session, working.title, working.tone === 'pending');
  // Its block says why it stopped and relaunches it.
  if (view.taskRun?.status === 'failed')
    return openAction(view, view.activeSessions[0] ?? null, 'Voir où la tâche s’est arrêtée', false);
  const plan = journey(view);
  const target = branchName(view.targetBranch);
  const { disabled, workBlocked } = copyLocks(view, locked);
  const reason = busyReason(view, locked);
  const changes = view.changesSinceCreation;
  const work = (kind: 'remove-starting' | 'commit' | 'update', label: string, title: string): CopyAction => ({
    kind,
    label,
    title: workBlocked && reason !== null ? reason : title,
    disabled: workBlocked,
    primary: true,
    danger: false,
  });
  if (view.mergeInProgress)
    return {
      kind: 'resolve',
      label: 'Résoudre…',
      title: 'Ouvrir la copie : les conflits de la mise à jour sont à résoudre',
      disabled: false,
      primary: true,
      danger: false,
    };
  if (view.dirty && startingContentGroups(plan).removable)
    return work(
      'remove-starting',
      'Retirer les changements recopiés',
      'Retirer les changements recopiés du projet à la création de la copie, en gardant le travail fait depuis',
    );
  if (view.dirty && plan.ownWork)
    return work('commit', 'Créer le commit', 'Créer le commit du travail de la conversation');
  if (view.dirty && changes?.count !== 0)
    return {
      kind: 'examine',
      label: 'Diff',
      title: 'Examiner les changements de la copie',
      disabled: false,
      primary: true,
      danger: false,
    };
  if (view.ahead && view.integrationConflicts?.length)
    return work(
      'update',
      'Résoudre les conflits',
      `Met la copie à jour avec ${target}, puis une session résout les conflits dans la copie`,
    );
  if (view.ahead) {
    const blockers = view.mergeBlockers.join('\n');
    const ofTask = view.taskRun?.status === 'to-validate';
    return {
      kind: 'integrate',
      label: ofTask ? 'Valider' : 'Intégrer',
      title: blockers || (ofTask ? `Intégrer dans ${target} et terminer la tâche` : `Intégrer dans ${target}`),
      disabled: disabled || view.mergeBlockers.length > 0,
      primary: view.mergeBlockers.length === 0,
      danger: false,
    };
  }
  if (finished(view)) {
    const { title, disabled } = removeButton(view, locked);
    return { kind: 'remove', label: 'Retirer la copie', title, disabled, primary: false, danger: true };
  }
  return null;
}

/** What a click on the action of a row does: the handler of the panel that owns the dialogs and the refresh. */
export function runCopyAction(view: WorktreeView, action: CopyAction, actions: WorktreeActions): void {
  switch (action.kind) {
    // Drawn as a link.
    case 'open':
      return;
    // Both lead to the inspector, where the update in progress and the diffs are.
    case 'resolve':
    case 'examine':
      actions.open(view.id);
      return;
    case 'remove-starting':
      actions.discard(view);
      return;
    case 'commit':
      actions.commit(view);
      return;
    case 'update':
      void actions.resolve(view);
      return;
    case 'integrate':
      void actions.prepare(view, 'merge');
      return;
    case 'remove':
      void actions.prepare(view, 'remove', !!view.ignored);
      return;
  }
}

/** Why « Intégrer dans <branche> » is unavailable; null when the integration can start. */
export function integrateReason(view: WorktreeView, locked: boolean): string | null {
  const busy = busyReason(view, locked);
  if (busy !== null) return busy;
  if (taskAtWork(view)) return 'La tâche travaille encore dans cette copie : elle s’intègre à la fin.';
  if (view.ahead === null) return 'Les commits à intégrer ne peuvent pas être comptés.';
  if (view.ahead === 0) return 'Aucun commit à intégrer.';
  return view.mergeBlockers.length > 0 ? view.mergeBlockers.join('\n') : null;
}

/** Why « Mettre à jour avec <branche> » is unavailable; null when the target can be merged into the copy. */
export function updateReason(view: WorktreeView, locked: boolean): string | null {
  const busy = busyReason(view, locked);
  if (busy !== null) return busy;
  if (taskAtWork(view)) return 'La tâche travaille encore dans cette copie.';
  const target = branchName(view.targetBranch);
  if (view.dirty)
    return `La copie contient ${plural(view.dirty, 'fichier modifié', 'fichiers modifiés')} : commitez-les d’abord.`;
  if (!view.targetHead || !view.behind) return `La copie contient déjà tous les commits de ${target}.`;
  return null;
}

export interface CopyState {
  text: string;
  tone: 'pending' | 'done' | 'running' | 'error';
  /** The sentence behind the label: what to do next, or what went wrong. */
  title: string;
}

// The state agrees with its noun: « intégration terminée », « retrait terminé ».
const MERGE_STATE = { running: 'en cours…', succeeded: 'terminée', failed: 'échouée', interrupted: 'interrompue' };
const REMOVE_STATE = { running: 'en cours…', succeeded: 'terminé', failed: 'échoué', interrupted: 'interrompu' };

/** The operation (integration or removal) running or failed on the copy, in a sentence; null when nothing to say. */
export function operationNotice(view: WorktreeView): { text: string; tone: 'running' | 'done' | 'error' } | null {
  const operation = view.operation;
  if (!operation) return null;
  // A failed merge finished by hand (conflict resolved in the project) no longer needs attention.
  if (
    operation.kind === 'merge' &&
    operation.status !== 'running' &&
    view.integration === 'integrated' &&
    operation.sourceHead === view.head
  )
    return null;
  const merge = operation.kind === 'merge';
  const state = (merge ? MERGE_STATE : REMOVE_STATE)[operation.status];
  return {
    text: `${merge ? 'Intégration' : 'Retrait de la copie'} ${state}${operation.error ? ` · ${operation.error}` : ''}`,
    tone: operation.status === 'running' ? 'running' : operation.status === 'succeeded' ? 'done' : 'error',
  };
}

const SETTLED = new Set(['Intégré au projet', 'Publié', 'Copie de départ']);

export type IntegrationPhase = 'ready' | 'blocked' | 'running' | 'failed' | 'interrupted';

// The phases that count as « to integrate »: nothing stops the integration, or it failed or was interrupted and is
// to be taken up again. A blocked integration (a session at work in the copy, the target folder not clean...) is not
// ready yet, and a running one is being done.
const COUNTED_PHASES: ReadonlySet<IntegrationPhase> = new Set(['ready', 'failed', 'interrupted']);

/**
 * [SPEC-UI-1] [SPEC-UI-4] The copies to integrate of a scope (a project, or every project for `null`): the copies of
 * conversations whose row in the table of the Git space offers « Intégrer » as its action, and whose integration is
 * ready, failed or interrupted. A copy with work to save, conflicts forecast (the action is then « Mettre à jour »),
 * changes to examine or nothing left to integrate is not there, nor one whose integration is blocked or running.
 * The kind of the action and the phase decide, never the label of the État column: rewording a label cannot change a
 * number. The badge of the rail, the indicator of the home and the rows of its panel « Git et pipelines » count this
 * list.
 */
export function copiesToIntegrate(views: readonly WorktreeView[], projectId: string | null): WorktreeView[] {
  return views.filter(
    (view) =>
      isConversationCopy(view) &&
      (projectId === null || view.projectId === projectId) &&
      copyAction(view, false)?.kind === 'integrate' &&
      COUNTED_PHASES.has(integrationPhase(view)),
  );
}

/**
 * [SPEC-UI-4] Where the integration of a copy stands, read from the operation of the server and the blockers it names:
 * what the pill of the panel « Git et pipelines » says instead of « à intégrer » when the integration failed or was
 * interrupted.
 */
export function integrationPhase(view: WorktreeView): IntegrationPhase {
  const operation = view.operation;
  // A failed merge finished by hand no longer needs attention: `operationNotice` drops it, so does this.
  if (operation?.kind === 'merge' && operationNotice(view) !== null) {
    if (operation.status === 'running') return 'running';
    if (operation.status === 'failed') return 'failed';
    if (operation.status === 'interrupted') return 'interrupted';
  }
  return view.mergeBlockers.length > 0 ? 'blocked' : 'ready';
}

/** The label of the État column: a running or failed operation first, then where the copy stands on its journey. */
export function copyState(view: WorktreeView, plan: Journey = journey(view)): CopyState {
  const notice = operationNotice(view);
  if (notice !== null && notice.tone !== 'done') {
    const kind = view.operation!.kind;
    const status = view.operation!.status;
    const text =
      status === 'running'
        ? kind === 'merge'
          ? 'Intégration en cours…'
          : 'Retrait en cours…'
        : kind === 'merge'
          ? status === 'failed'
            ? 'Intégration échouée'
            : 'Intégration interrompue'
          : status === 'failed'
            ? 'Retrait échoué'
            : 'Retrait interrompu';
    return { text, tone: notice.tone, title: notice.text };
  }
  if (view.error) return { text: plan.status, tone: 'error', title: view.error };
  const working = copyAtWork(view);
  if (working !== null) return { text: working.text, tone: working.tone, title: working.title };
  if (view.taskRun?.status === 'failed')
    return { text: 'Tâche arrêtée', tone: 'error', title: view.taskRun.reason ?? 'La tâche s’est arrêtée.' };
  return { text: plan.status, tone: SETTLED.has(plan.status) ? 'done' : 'pending', title: plan.next ?? plan.status };
}

export interface CopyCheck {
  id: string;
  state: 'ok' | 'blocked' | 'info';
  label: string;
  detail: string;
  /** The few words of its pill in the inspector; `detail` is the tooltip of the pill. */
  pill: string;
}

/**
 * [SPEC-UI-8] « Vérifications »: what the server already checks before an integration, as it reads it: the merge in
 * progress, the sessions at work, the integration, the blockers it names, the publication. No test, type or lint line:
 * nothing runs those commands in a copy.
 */
export function copyChecks(view: WorktreeView): CopyCheck[] {
  if (view.error)
    return [{ id: 'state', state: 'blocked', label: 'État de la copie', detail: view.error, pill: 'État illisible' }];
  const target = branchName(view.targetBranch);
  const checks: CopyCheck[] = [];
  // When one of these two is not satisfied, the server says so among the blockers listed below.
  if (!view.mergeInProgress)
    checks.push({
      id: 'merge',
      state: 'ok',
      label: 'Fusion en cours',
      detail: 'Aucune mise à jour en cours dans la copie.',
      pill: 'Sans fusion',
    });
  if (!view.activeSessions.some((session) => session.status !== 'idle'))
    checks.push({
      id: 'sessions',
      state: 'ok',
      label: 'Sessions actives',
      detail: 'Aucune session au travail dans la copie.',
      pill: 'Sans session',
    });
  checks.push(
    view.integration === 'integrated'
      ? {
          id: 'integration',
          state: 'ok',
          label: 'Intégration',
          detail: `Le travail de la copie est dans ${target}.`,
          pill: 'Intégrée',
        }
      : view.integration === 'unknown'
        ? {
            id: 'integration',
            state: 'blocked',
            label: 'Intégration',
            detail: 'L’intégration ne peut pas être vérifiée.',
            pill: 'Illisible',
          }
        : {
            id: 'integration',
            state: 'info',
            label: 'Intégration',
            detail: view.ahead
              ? `${plural(view.ahead, 'commit')} à intégrer dans ${target}.`
              : `Rien à intégrer dans ${target} pour l’instant.`,
            pill: view.ahead ? `${view.ahead} à intégrer` : 'Rien à intégrer',
          },
  );
  if (view.integration !== 'integrated') {
    if (view.mergeBlockers.length === 0)
      checks.push({
        id: 'blockers',
        state: 'ok',
        label: 'Blocages',
        detail: 'Le serveur ne signale aucun blocage.',
        pill: 'Sans blocage',
      });
    view.mergeBlockers.forEach((reason, index) =>
      checks.push({ id: `blocker-${index}`, state: 'blocked', label: 'Blocage', detail: reason, pill: 'Bloqué' }),
    );
  }
  checks.push(
    view.integration !== 'integrated'
      ? {
          id: 'publication',
          state: 'info',
          label: 'Publication',
          detail: 'Rien à publier avant l’intégration.',
          pill: 'À publier',
        }
      : view.published
        ? {
            id: 'publication',
            state: 'ok',
            label: 'Publication',
            detail: `Tout le travail de la copie est sur le dépôt distant de ${target}.`,
            pill: 'Publiée',
          }
        : view.published === false
          ? {
              id: 'publication',
              state: 'info',
              label: 'Publication',
              detail: `L’intégration reste locale à cette machine : « Push » du projet, dans Git › Dépôts, publie ${target}.`,
              pill: 'Non publiée',
            }
          : {
              id: 'publication',
              state: 'info',
              label: 'Publication',
              detail: `${target} n’a pas de branche distante : rien à publier.`,
              pill: 'Sans distant',
            },
  );
  return checks;
}

/** Where the content of a file with uncommitted changes comes from, for the files the copy got from the project. */
export function startingOrigins(view: WorktreeView): Map<string, 'départ' | 'mêlé'> {
  const origins = new Map<string, 'départ' | 'mêlé'>();
  for (const file of view.startingContent ?? []) {
    // « départ »: copied from the project at the creation of the copy; « mêlé »: copied, then mixed with later work.
    if (file.state === 'inherited') origins.set(file.path, 'départ');
    else if (file.state === 'mixed') origins.set(file.path, 'mêlé');
  }
  return origins;
}
