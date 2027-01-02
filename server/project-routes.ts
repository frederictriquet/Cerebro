import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Catalog } from './catalog.ts';
import { validateCouncilSettings } from './council.ts';
import { assertNoGitOperation } from './git-plan.ts';
import { gitBehind, gitSummary } from './git-summary.ts';
import { reviewInstructions } from './review.ts';
import { projectSlackSettingsFrom } from './slack-state.ts';
import {
  AGENTS,
  isAgent,
  isMode,
  normalizeMode,
  type Agent,
  type AutomationSettings,
  type CouncilSettings,
  type Project,
} from '../shared/types.ts';
import { asRecord } from './util.ts';
import { error } from './routes-util.ts';
import { parseExtensionIds } from './extension-routes.ts';
import { orError, parseSessionDefaults, type RouteContext } from './route-context.ts';
import { normalizeRegenerablePath } from '../shared/worktrees.ts';
import { patchPlanningSettings, type PlanningSettings } from '../shared/scheduler.ts';
import { patchTopicProjectSettings, type TopicProjectSettings } from '../shared/topics.ts';
import { WorktreeError } from './worktrees.ts';

function expandProjectPath(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/')) return join(homedir(), value.slice(2));
  return resolve(value);
}

function validDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// Réglages LLM d'un projet (commits, résolution) : `keys` sont les champs admis, `valid` contrôle ceux propres
// au réglage. Changer d'agent réinitialise modèle et effort.
function patchLlmSettings<T extends { agent: Agent }>(
  catalog: Catalog,
  previous: T,
  raw: unknown,
  keys: readonly string[],
  valid: (patch: Record<string, unknown>) => boolean,
): T | 'invalid' | 'tuning' {
  const patch = asRecord(raw);
  if (
    !patch ||
    Object.keys(patch).some((key) => !keys.includes(key)) ||
    ('agent' in patch && !isAgent(patch.agent)) ||
    !valid(patch)
  )
    return 'invalid';
  const agent = (patch.agent ?? previous.agent) as Agent;
  const resolved = {
    ...previous,
    ...(agent !== previous.agent ? { model: null, effort: null } : {}),
    ...patch,
    agent,
  } as T;
  const tuning = catalog.parseTuning(agent, { ...resolved });
  return tuning ? { ...resolved, ...tuning } : 'tuning';
}

const TUNING_ERROR = 'Modèle ou effort invalide pour cet agent';

const ANALYSIS_FLAGS = ['onCreate', 'onDependencyDone', 'onDescriptionChange'] as const;

/**
 * [SPEC-PL-11] A patch of the automation settings of a project, merged into the settings it has: `analysis` flags,
 * `split` (agent, model, effort, checked like the other LLM settings), `threshold` between 0 and 1, `launch`. `null`
 * gives the project the defaults again. The error is the message of the 400.
 */
function patchAutomationSettings(
  catalog: Catalog,
  previous: AutomationSettings,
  raw: unknown,
): AutomationSettings | null | { error: string } {
  if (raw === null) return null;
  const patch = asRecord(raw);
  if (patch === null || Object.keys(patch).some((key) => !['analysis', 'split', 'threshold', 'launch'].includes(key)))
    return { error: 'Réglages d’automatisation invalides' };
  const merged: AutomationSettings = { ...previous, analysis: { ...previous.analysis }, split: { ...previous.split } };
  if ('analysis' in patch) {
    const flags = asRecord(patch.analysis);
    if (
      flags === null ||
      Object.keys(flags).some((key) => !(ANALYSIS_FLAGS as readonly string[]).includes(key)) ||
      Object.values(flags).some((value) => typeof value !== 'boolean')
    )
      return { error: 'Déclencheurs d’analyse invalides' };
    Object.assign(merged.analysis, flags);
  }
  if ('split' in patch) {
    const split = patchLlmSettings(catalog, previous.split, patch.split, ['agent', 'model', 'effort'], () => true);
    if (split === 'invalid') return { error: 'Réglages de découpage invalides' };
    if (split === 'tuning') return { error: TUNING_ERROR };
    merged.split = split;
  }
  if ('threshold' in patch) {
    if (typeof patch.threshold !== 'number' || !(patch.threshold >= 0 && patch.threshold <= 1))
      return { error: 'Le seuil de confiance est un nombre entre 0 et 1' };
    merged.threshold = patch.threshold;
  }
  if ('launch' in patch) {
    if (patch.launch !== 'auto' && patch.launch !== 'validated')
      return { error: 'Le lancement est « automatique » (auto) ou « après validation » (validated)' };
    merged.launch = patch.launch;
  }
  return merged;
}

export function registerProjectRoutes(ctx: RouteContext): void {
  const {
    app,
    db,
    sessions,
    peers,
    vscode,
    catalog,
    git,
    pushes,
    pulls,
    autoFetch,
    reviews,
    broadcast,
    broadcastTasks,
    requireProject,
    launchReview,
    recordCommit,
    worktrees,
  } = ctx;

  const broadcastProjects = (): void => broadcast({ type: 'projects', projects: db.listProjects() });

  app.get('/api/projects', async () => db.listProjects());

  app.get('/api/projects/git', async () => {
    const projects = db.listProjects().filter((project) => !project.paused);
    const out: Record<string, { behind: number }> = {};
    const concurrency = 8;
    for (let i = 0; i < projects.length; i += concurrency) {
      const batch = projects.slice(i, i + concurrency);
      const counts = await Promise.all(batch.map((project) => gitBehind(project.path)));
      for (let j = 0; j < batch.length; j++) {
        out[batch[j].id] = { behind: counts[j] };
      }
    }
    return out;
  });

  app.put('/api/projects/order', async (request, reply) => {
    const ids = asRecord(request.body)?.ids;
    if (
      !Array.isArray(ids) ||
      !ids.every((id): id is string => typeof id === 'string') ||
      new Set(ids).size !== ids.length
    ) {
      return error(reply, 400, 'Une liste d’identifiants de projets sans doublons est requise');
    }
    const projects = db.reorderProjects(ids);
    if (projects === null) return error(reply, 409, 'La liste des projets a changé. Rechargez la page puis réessayez.');
    broadcast({ type: 'projects', projects });
    return projects;
  });

  app.get<{ Querystring: { path?: string } }>('/api/fs/dirs', async (request, reply) => {
    const raw = request.query.path?.trim();
    const dirPath = raw === undefined || raw === '' ? homedir() : expandProjectPath(raw);
    if (!validDirectory(dirPath)) return error(reply, 400, "Le répertoire n'existe pas ou n'est pas un répertoire");
    let dirs: string[];
    try {
      dirs = readdirSync(dirPath, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() || (entry.isSymbolicLink() && validDirectory(join(dirPath, entry.name))))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return error(reply, 403, 'Lecture du répertoire impossible');
    }
    const parent = dirname(dirPath);
    return { path: dirPath, parent: parent === dirPath ? null : parent, home: homedir(), dirs };
  });

  app.post('/api/projects', async (request, reply) => {
    const body = asRecord(request.body);
    if (
      body === null ||
      typeof body.name !== 'string' ||
      body.name.trim() === '' ||
      typeof body.path !== 'string' ||
      body.path.trim() === ''
    ) {
      return error(reply, 400, 'Les champs name et path sont requis');
    }
    const projectPath = expandProjectPath(body.path.trim());
    if (!validDirectory(projectPath)) return error(reply, 400, "Le répertoire n'existe pas ou n'est pas un répertoire");
    if ('workspaceMode' in body && body.workspaceMode !== 'isolated' && body.workspaceMode !== 'shared')
      return error(reply, 400, 'Mode de travail invalide');
    // [SPEC-WS-1] Without a mode the project starts in the project folder; an unknown value was refused above.
    const project = db.createProject(
      body.name.trim(),
      projectPath,
      body.workspaceMode === 'isolated' ? 'isolated' : 'shared',
    );
    broadcastProjects();
    autoFetch.poke();
    broadcast({ type: 'git-sync' });
    void peers.sync();
    return reply.code(201).send(project);
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    const body = asRecord(request.body);
    // Réglages LLM : validés contre le catalogue réel, pas contre le repli du démarrage.
    if (
      body !== null &&
      ['sessionDefaults', 'commitSettings', 'resolutionSettings', 'councilSettings', 'automationSettings'].some(
        (key) => key in body,
      )
    )
      await catalog.ready();
    const project = requireProject(request, reply);
    if (project === null) return reply;
    if (body === null) return error(reply, 400, 'Corps de requête invalide');

    const changes: Partial<
      Pick<
        Project,
        | 'name'
        | 'path'
        | 'color'
        | 'sessionDefaults'
        | 'commitSettings'
        | 'resolutionSettings'
        | 'councilSettings'
        | 'slackSettings'
        | 'workspaceMode'
        | 'autoPush'
        | 'regenerablePaths'
        | 'extensionIds'
      >
    > = {};
    if ('workspaceMode' in body) {
      if (body.workspaceMode !== 'isolated' && body.workspaceMode !== 'shared')
        return error(reply, 400, 'Mode de travail invalide');
      changes.workspaceMode = body.workspaceMode;
    }
    if ('autoPush' in body) {
      if (typeof body.autoPush !== 'boolean') return error(reply, 400, 'Option autoPush invalide');
      changes.autoPush = body.autoPush;
    }
    if ('regenerablePaths' in body) {
      const raw = body.regenerablePaths;
      if (!Array.isArray(raw) || raw.length > 50 || raw.some((item) => typeof item !== 'string'))
        return error(reply, 400, 'Chemins régénérables invalides (50 au plus)');
      const paths = (raw as string[]).map(normalizeRegenerablePath);
      const invalid = (raw as string[]).find((_, index) => paths[index] === null);
      if (invalid !== undefined)
        return error(reply, 400, `Chemin régénérable invalide : « ${invalid} » (chemin relatif à la copie attendu)`);
      changes.regenerablePaths = [...new Set(paths as string[])];
    }
    if ('extensionIds' in body) {
      const parsed = parseExtensionIds(db, body.extensionIds);
      if (!parsed.ok) return error(reply, 400, parsed.message);
      changes.extensionIds = parsed.ids;
    }
    if ('name' in body) {
      if (typeof body.name !== 'string' || body.name.trim() === '')
        return error(reply, 400, 'Le nom ne peut pas être vide');
      changes.name = body.name.trim();
    }
    if ('path' in body) {
      if (typeof body.path !== 'string' || body.path.trim() === '')
        return error(reply, 400, 'Le chemin ne peut pas être vide');
      const projectPath = expandProjectPath(body.path.trim());
      if (!validDirectory(projectPath))
        return error(reply, 400, "Le répertoire n'existe pas ou n'est pas un répertoire");
      changes.path = projectPath;
    }
    if ('color' in body) {
      if (body.color !== null && (typeof body.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(body.color))) {
        return error(reply, 400, 'Couleur invalide (format #rrggbb attendu)');
      }
      changes.color = body.color === null ? null : body.color.toLowerCase();
    }
    if ('sessionDefaults' in body) {
      const defaults = parseSessionDefaults(catalog, project.sessionDefaults, body.sessionDefaults);
      if (defaults === null) return error(reply, 400, 'Paramètres de session invalides pour cet agent');
      changes.sessionDefaults = defaults;
    }
    if ('commitSettings' in body) {
      const settings = patchLlmSettings(
        catalog,
        project.commitSettings,
        body.commitSettings,
        ['agent', 'model', 'effort', 'strategy'],
        (patch) => !('strategy' in patch) || patch.strategy === 'single' || patch.strategy === 'atomic',
      );
      if (settings === 'invalid') return error(reply, 400, 'Paramètres de commits invalides');
      if (settings === 'tuning') return error(reply, 400, TUNING_ERROR);
      changes.commitSettings = settings;
    }
    if ('councilSettings' in body) {
      // null : le projet revient aux réglages globaux.
      if (body.councilSettings === null) changes.councilSettings = null;
      else {
        // Compositions gardées si absentes : celles de la surcharge, à défaut celles des réglages globaux.
        const stored = project.councilSettings ?? db.getSetting<CouncilSettings>('council');
        const result = validateCouncilSettings(catalog, body.councilSettings, db.listPersonas(), AGENTS, stored);
        if ('error' in result) return error(reply, 400, result.error);
        changes.councilSettings = result.settings;
      }
    }
    if ('slackSettings' in body) {
      // null : le projet revient aux réglages Slack de la machine.
      const settings = body.slackSettings === null ? null : projectSlackSettingsFrom(body.slackSettings);
      if (body.slackSettings !== null && settings === null)
        return error(reply, 400, 'Réglages Slack du projet invalides');
      changes.slackSettings = settings;
    }
    let automation: AutomationSettings | null | undefined;
    if ('automationSettings' in body) {
      const patched = patchAutomationSettings(catalog, project.automationSettings, body.automationSettings);
      if (patched !== null && 'error' in patched) return error(reply, 400, patched.error);
      automation = patched;
    }
    let planning: PlanningSettings | null | undefined;
    if ('planningSettings' in body) {
      const patched = patchPlanningSettings(project.planningSettings, body.planningSettings);
      if (patched !== null && 'error' in patched) return error(reply, 400, patched.error);
      planning = patched;
    }
    // [SPEC-TP-8] Projet › Topics du projet; null: the defaults again.
    let topics: TopicProjectSettings | null | undefined;
    if ('topicSettings' in body) {
      const patched = patchTopicProjectSettings(project.topicSettings, body.topicSettings);
      if (patched !== null && 'error' in patched) return error(reply, 400, patched.error);
      topics = patched;
    }
    if ('resolutionSettings' in body) {
      const settings = patchLlmSettings(
        catalog,
        project.resolutionSettings,
        body.resolutionSettings,
        ['agent', 'mode', 'model', 'effort'],
        (patch) => !('mode' in patch) || isMode(patch.mode),
      );
      if (settings === 'invalid') return error(reply, 400, 'Paramètres de résolution invalides');
      if (settings === 'tuning') return error(reply, 400, TUNING_ERROR);
      changes.resolutionSettings = { ...settings, mode: normalizeMode(settings.mode) };
    }
    let updated = db.updateProject(project.id, changes);
    if (updated === null) return error(reply, 404, 'Projet introuvable');
    if (automation !== undefined) updated = db.setProjectAutomationSettings(project.id, automation) ?? updated;
    if (planning !== undefined) updated = db.setProjectPlanningSettings(project.id, planning) ?? updated;
    if (topics !== undefined) updated = db.setProjectTopicSettings(project.id, topics) ?? updated;
    if (updated.path !== project.path) sessions.forgetInputContexts();
    // Copies kept only because of a newly declared path can now go.
    if (JSON.stringify(updated.regenerablePaths) !== JSON.stringify(project.regenerablePaths))
      void worktrees.resumeAutomaticCleanup(project.id);
    // Un renommage compte comme une apparition : la machine qui renomme prend la main sur Slack.
    if (updated.name !== project.name) peers.renamed(project.id);
    else if (updated.path !== project.path) void peers.sync();
    if (updated.path !== project.path) {
      autoFetch.poke();
      broadcast({ type: 'git-sync' });
    }
    broadcastProjects();
    return reply.send(updated);
  });

  // L'épingle reste propre à cette machine : rien à synchroniser avec les pairs.
  app.patch<{ Params: { id: string } }>('/api/projects/:id/pin', async (request, reply) => {
    const body = asRecord(request.body);
    if (body === null || typeof body.pinned !== 'boolean')
      return error(reply, 400, 'Le champ pinned doit être un booléen');
    const previous = db.getProject(request.params.id);
    if (previous === null) return error(reply, 404, 'Projet introuvable');
    const projects = db.setProjectPinned(request.params.id, body.pinned);
    if (projects === null) return error(reply, 404, 'Projet introuvable');
    broadcast({ type: 'projects', projects });
    if (previous.paused && body.pinned) {
      autoFetch.poke();
      broadcast({ type: 'git-sync' });
    }
    return reply.send(projects);
  });

  // La pause reste propre à cette machine : rien à synchroniser avec les pairs.
  app.patch<{ Params: { id: string } }>('/api/projects/:id/pause', async (request, reply) => {
    const body = asRecord(request.body);
    if (body === null || typeof body.paused !== 'boolean')
      return error(reply, 400, 'Le champ paused doit être un booléen');
    const previous = db.getProject(request.params.id);
    if (previous === null) return error(reply, 404, 'Projet introuvable');
    const projects = db.setProjectPaused(request.params.id, body.paused);
    if (projects === null) return error(reply, 404, 'Projet introuvable');
    broadcast({ type: 'projects', projects });
    if (previous.paused !== body.paused) {
      if (!body.paused) autoFetch.poke();
      broadcast({ type: 'git-sync' });
    }
    return reply.send(projects);
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/git/prepare-review', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const result = await orError(reply, () => reviews.prepare(project.path));
    return result.ok ? reply.send(result.value) : result.reply;
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/git/review', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const body = asRecord(request.body);
    if (typeof body?.reviewId !== 'string') return error(reply, 400, 'reviewId requis');
    const id = body.reviewId;
    const result = await orError(reply, () => reviews.verify(project.path, id));
    if (!result.ok) return result.reply;
    const prepared = result.value;
    return launchReview(
      reply,
      project,
      body.launch,
      reviewInstructions(prepared.root, { ...prepared, context: undefined }, prepared.context),
      async () => {
        await reviews.verify(project.path, id);
      },
    );
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/git/prepare-commit', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    // Early refusal: a plan prepared during a merge or rebase could not be executed anyway.
    const result = await orError(reply, async () => {
      await assertNoGitOperation(project.path);
      return git.prepareCommit(project.path);
    });
    return result.ok ? reply.send(result.value) : result.reply;
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/git/commit', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const startedAt = Date.now();
    const result = await orError(reply, () => git.executeCommitPlan(project.path, request.body));
    if (result.ok) recordCommit(result.value, request.body, project.id, null, startedAt);
    return result.ok ? reply.send(result.value) : result.reply;
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/git/push', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const result = await orError(reply, () => pushes.current(project.path));
    return result.ok ? reply.send(result.value) : result.reply;
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/git/push', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    // Pushing only sends existing commits: uncommitted files may stay when the caller says so.
    const result = await orError(reply, () =>
      pushes.start(project.path, { allowDirty: asRecord(request.body)?.allowDirty === true }),
    );
    return result.ok ? reply.code(202).send(result.value) : result.reply;
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/git/pull', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const result = await orError(reply, () => pulls.current(project.path));
    return result.ok ? reply.send(result.value) : result.reply;
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/git/pull', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const result = await orError(reply, () => pulls.start(project.path));
    return result.ok ? reply.code(202).send(result.value) : result.reply;
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/git', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const query = asRecord(request.query);
    return reply.send(await gitSummary(project.path, query?.commits === 'true', query?.incoming === 'true'));
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/vscode', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    try {
      const opened = await vscode.open(project.path);
      return reply.code(opened.ready ? 200 : 202).send(opened);
    } catch (caught) {
      return error(reply, 502, caught instanceof Error ? caught.message : 'VS Code indisponible');
    }
  });

  // [SPEC-UI-8] The same editor on the folder of a copy of the inventory: the id names the copy, never a path.
  app.post<{ Params: { id: string } }>('/api/worktrees/:id/vscode', async (request, reply) => {
    try {
      const view = await worktrees.get(request.params.id);
      if (!validDirectory(view.path)) return error(reply, 409, 'Le dossier de la copie n’existe plus');
      const opened = await vscode.open(view.path);
      return reply.code(opened.ready ? 200 : 202).send(opened);
    } catch (caught) {
      if (caught instanceof WorktreeError) return error(reply, caught.statusCode, caught.message);
      return error(reply, 502, caught instanceof Error ? caught.message : 'VS Code indisponible');
    }
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/slack', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    return reply.send(peers.projectStatus(project));
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/slack/acquire', async (request, reply) => {
    const project = requireProject(request, reply);
    if (project === null) return reply;
    const status = peers.acquire(project);
    if (status === null) return error(reply, 409, "Ce projet n'est pas partagé avec une autre machine");
    return reply.send(status);
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    // La base supprime aussi le backlog du projet (ON DELETE CASCADE) : le relever avant.
    const taskIds = db
      .listTasks()
      .filter((task) => task.projectId === request.params.id)
      .map((task) => task.id);
    const epicIds = db
      .listEpics()
      .filter((epic) => epic.projectId === request.params.id)
      .map((epic) => epic.id);
    // [SPEC-DP-2] Tasks of other projects that waited for one of these lose that link with the cascade.
    const dependentIds = [...new Set(taskIds.flatMap((id) => db.listDependents(id)))];
    const result = await orError(reply, () => sessions.deleteProject(request.params.id));
    if (!result.ok) return result.reply;
    if (!result.value) return error(reply, 404, 'Projet introuvable');
    for (const id of taskIds) broadcast({ type: 'task-deleted', id });
    for (const id of epicIds) broadcast({ type: 'epic-deleted', id });
    broadcastTasks(dependentIds);
    broadcast({ type: 'pipeline' });
    broadcastProjects();
    void peers.sync();
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/purge', async (request, reply) => {
    const result = await orError(reply, () => sessions.purgeProject(request.params.id));
    if (!result.ok) return result.reply;
    const deleted = result.value;
    if (deleted === null) return error(reply, 404, 'Projet introuvable');
    return reply.send({ deleted });
  });
}
