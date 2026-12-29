import { copyFileSync, linkSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { getAgentAvailability } from './agents.ts';
import type { Catalog } from './catalog.ts';
import { ATTACHMENTS_DIR } from './config.ts';
import {
  ANSWER_SCHEMA,
  REVIEW_SCHEMA,
  SYNTHESIS_SCHEMA,
  answerPrompt,
  assignLetters,
  defaultCouncilSettings,
  imagePaths,
  imageToken,
  parseAnswer,
  parseCouncilImages,
  parseReview,
  parseSynthesis,
  readsProject,
  resolveParticipants,
  reviewLetters,
  reviewPrompt,
  synthesisPrompt,
} from './council.ts';
import type { CerebroDatabase } from './db.ts';
import { imageMediaType, runHeadless, supportsImages, type HeadlessOptions, type JsonSchema } from './headless.ts';
import {
  COUNCIL_VERDICTS,
  MAX_COUNCIL_OUTCOME_LENGTH,
  MIN_ADVISORS,
  type Advisor,
  type Agent,
  type CouncilImage,
  type CouncilPhase,
  type CouncilRun,
  type CouncilSettings,
  type Project,
} from '../shared/types.ts';
import { errorMessage, isRecord } from './util.ts';

export const ANSWER_TIMEOUT_MS = 10 * 60_000;
export const REVIEW_TIMEOUT_MS = 5 * 60_000;
export const SYNTHESIS_TIMEOUT_MS = 10 * 60_000;
export const MAX_QUESTION_LENGTH = 10_000;
export const MAX_CONTEXT_LENGTH = 100_000;
// Délai de grâce d'une image déposée hors projet (brouillon rejoué, autre onglet) avant sa purge.
export const UPLOAD_RETENTION_MS = 24 * 60 * 60_000;
const UPLOAD_PURGE_INTERVAL_MS = 60 * 60_000;

export interface CouncilStart {
  projectId: string | null;
  origin: 'web' | 'slack';
  question: string;
  context?: string;
  // Ignoré hors projet ; absent : valeur par défaut des réglages effectifs.
  readProject?: boolean;
  // Absent : sans accès web.
  webAccess?: boolean;
  // Absent : participants par défaut des réglages effectifs.
  participants?: unknown;
  // Images jointes `[{n, path}]`, enregistrées au préalable sous le dossier des pièces jointes.
  images?: unknown;
}

// Erreur de lancement ou d'annulation, avec le code HTTP à renvoyer.
export class CouncilError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

// Un chemin d'image accepté est un fichier image existant sous le dossier des pièces jointes du serveur, ou sous `folder`.
export function attachedImage(path: string, folder = ATTACHMENTS_DIR): string | null {
  const absolute = resolve(path);
  if (!absolute.startsWith(resolve(folder) + sep)) return 'hors du dossier des pièces jointes';
  if (imageMediaType(absolute) === null) return 'format non pris en charge';
  try {
    if (!statSync(absolute).isFile()) return 'fichier introuvable';
  } catch {
    return 'fichier introuvable';
  }
  return null;
}

// Vérifie forme, emplacement et existence des images, puis la compatibilité de chaque agent sollicité.
export function checkImages(raw: unknown, llms: readonly { agent: Agent; label: string }[]): CouncilImage[] {
  const parsed = parseCouncilImages(raw);
  if ('error' in parsed) throw new CouncilError(parsed.error);
  for (const image of parsed.images) {
    const problem = attachedImage(image.path);
    if (problem !== null) throw new CouncilError(`${imageToken(image.n)} : ${problem}.`);
  }
  if (parsed.images.length > 0) {
    const unable = llms.filter((llm) => !supportsImages(llm.agent));
    if (unable.length > 0)
      throw new CouncilError(
        `Images jointes : ${unable.map((llm) => `${llm.label} (${llm.agent})`).join(', ')} ne ${unable.length > 1 ? 'prennent' : 'prend'} pas en charge les images. Choisissez claude ou codex.`,
      );
  }
  return parsed.images;
}

// Dossier propre au run, sous celui du projet pour disparaître avec lui.
function runImagesDir(projectId: string | null, runId: string): string {
  return join(ATTACHMENTS_DIR, projectId === null ? 'council' : `project-${projectId}`, `council-${runId}`);
}

// Le run reçoit ses propres fichiers (liens physiques, sinon copies) : un fichier déposé peut être
// repris par un autre council (brouillon rejoué, autre onglet) ou une session, et doit survivre au run.
function ownImages(images: readonly CouncilImage[], dir: string): CouncilImage[] {
  if (images.length === 0) return [];
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    return images.map((image) => {
      const path = join(dir, `${image.n}${extname(image.path).toLowerCase()}`);
      try {
        linkSync(image.path, path);
      } catch {
        copyFileSync(image.path, path);
      }
      return { n: image.n, path };
    });
  } catch (cause) {
    rmSync(dir, { recursive: true, force: true });
    throw new CouncilError(`Images jointes illisibles : ${errorMessage(cause)}`);
  }
}

export class CouncilRuns {
  private db: CerebroDatabase;
  private catalog: Catalog;
  private active = new Map<string, { run: CouncilRun; abort: AbortController; done: Promise<void> }>();
  private deletingProjects = new Set<string>();
  private closed = false;
  private purgeTimer: NodeJS.Timeout | null = null;
  onComplete: (run: CouncilRun) => void = () => {};

  constructor(db: CerebroDatabase, catalog: Catalog) {
    this.db = db;
    this.catalog = catalog;
    for (const run of this.list())
      if (run.status === 'running') {
        const now = Date.now();
        for (const step of [...run.answers, ...run.reviews])
          if (step.finishedAt === null) {
            step.error ??= 'Interrompu par le redémarrage du serveur.';
            step.finishedAt = now;
          }
        run.status = 'interrupted';
        run.phase = 'finished';
        run.finishedAt = now;
        run.error = 'Serveur redémarré pendant le council : les avis obtenus sont conservés, relancez-le si besoin.';
        this.save(run);
      }
  }

  // undefined : tous les runs ; null : ceux lancés hors projet.
  list(projectId?: string | null): CouncilRun[] {
    return this.db.listCouncilRuns(projectId);
  }

  get(id: string): CouncilRun | null {
    return this.db.getCouncilRun(id);
  }

  // Lanceur headless ; remplacé dans les tests.
  async invoke(options: HeadlessOptions): Promise<unknown> {
    return runHeadless(options);
  }

  async availableAgents(): Promise<Agent[]> {
    return (await getAgentAvailability()).filter((entry) => entry.available).map((entry) => entry.agent);
  }

  // Réglages effectifs : surcharge du projet, sinon réglages globaux, sinon défauts calculés.
  async settingsFor(project: Project | null): Promise<CouncilSettings> {
    return (
      project?.councilSettings ??
      this.db.getSetting<CouncilSettings>('council') ??
      defaultCouncilSettings(this.catalog, this.db.listPersonas(), await this.availableAgents())
    );
  }

  private save(run: CouncilRun): boolean {
    return this.db.saveCouncilRun(run);
  }

  // Enregistrement en cours d'exécution : personne n'attend `done`, une erreur SQLite passagère est journalisée sans interrompre le council.
  private persist(run: CouncilRun): boolean {
    try {
      return this.save(run);
    } catch (cause) {
      console.error(`Council ${run.id} non enregistré :`, errorMessage(cause));
      return false;
    }
  }

  private projectForStart(id: string | null): Project | null {
    if (id === null) return null;
    if (this.deletingProjects.has(id)) throw new CouncilError('Suppression du projet en cours.', 409);
    const project = this.db.getProject(id);
    if (project === null) throw new CouncilError('Projet introuvable.', 404);
    return project;
  }

  // Le verrou couvre aussi l'arrêt des sessions et l'effacement des données du projet.
  async withProjectDeletion(projectId: string, remove: () => Promise<void>): Promise<void> {
    if (this.deletingProjects.has(projectId)) throw new CouncilError('Suppression du projet déjà en cours.', 409);
    this.deletingProjects.add(projectId);
    try {
      const active = [...this.active.values()].filter((item) => item.run.projectId === projectId);
      for (const item of active) item.abort.abort();
      await Promise.allSettled(active.map((item) => item.done));
      await remove();
    } finally {
      this.deletingProjects.delete(projectId);
    }
  }

  // Idempotent sur `requestId`, qui devient l'identifiant du run.
  async start(input: CouncilStart, requestId: unknown): Promise<CouncilRun> {
    // Modèles validés contre le catalogue réel, pas contre le repli du démarrage.
    await this.catalog.ready();
    if (this.closed) throw new CouncilError('Serveur en cours d’arrêt.', 409);
    if (typeof requestId !== 'string' || !/^[\da-f-]{36}$/i.test(requestId))
      throw new CouncilError('Identifiant de lancement invalide.');
    const question = typeof input.question === 'string' ? input.question.trim() : '';
    const context = typeof input.context === 'string' ? input.context.trim() : input.context === undefined ? '' : null;
    if (question === '' || question.length > MAX_QUESTION_LENGTH)
      throw new CouncilError(`Question requise (1 à ${MAX_QUESTION_LENGTH} caractères).`);
    if (context === null || context.length > MAX_CONTEXT_LENGTH)
      throw new CouncilError(`Contexte invalide (${MAX_CONTEXT_LENGTH} caractères au plus).`);
    if (input.readProject !== undefined && typeof input.readProject !== 'boolean')
      throw new CouncilError('Option de lecture du projet invalide.');
    if (input.webAccess !== undefined && typeof input.webAccess !== 'boolean')
      throw new CouncilError('Option d’accès web invalide.');
    const previous = this.reuse(requestId, input.projectId, question);
    if (previous !== null) return previous;
    let project = this.projectForStart(input.projectId);
    const settings = structuredClone(await this.settingsFor(project));
    const resolved = resolveParticipants(this.catalog, settings, this.db.listPersonas(), input.participants);
    if ('error' in resolved) throw new CouncilError(resolved.error);
    const llms = [
      ...resolved.advisors.map((advisor) => ({ agent: advisor.agent, label: advisor.name })),
      { agent: settings.chairman.agent, label: 'chairman' },
    ];
    // Les réglages acceptent une CLI absente : refusé ici plutôt qu'après les réponses et relectures.
    const installed = await this.availableAgents();
    const missing = llms.filter((llm) => !installed.includes(llm.agent));
    if (missing.length > 0)
      throw new CouncilError(`Agent non installé : ${missing.map((llm) => `${llm.label} (${llm.agent})`).join(', ')}.`);
    // Relectures et synthèse reçoivent aussi les images : le chairman doit les accepter comme les conseillers.
    const images = checkImages(input.images, llms);
    if (this.closed) throw new CouncilError('Serveur en cours d’arrêt.', 409);
    // La suppression a pu commencer ou se terminer pendant la résolution des réglages.
    project = this.projectForStart(input.projectId);
    // Un lancement identique a pu aboutir pendant la lecture des agents disponibles.
    const raced = this.reuse(requestId, input.projectId, question);
    if (raced !== null) return raced;
    const now = Date.now();
    const advisors = resolved.advisors;
    const imagesDir = runImagesDir(input.projectId, requestId);
    const run: CouncilRun = {
      id: requestId,
      projectId: input.projectId,
      origin: input.origin,
      question,
      context,
      images: ownImages(images, imagesDir),
      readProject: project !== null && (input.readProject ?? settings.readProject),
      webAccess: input.webAccess ?? false,
      settings,
      advisors,
      status: 'running',
      phase: 'answering',
      letters: assignLetters(advisors),
      answers: advisors.map((advisor) => ({
        advisorId: advisor.personaId,
        text: null,
        error: null,
        startedAt: now,
        finishedAt: null,
      })),
      reviews: [],
      synthesis: null,
      error: null,
      startedAt: now,
      finishedAt: null,
      outcome: null,
    };
    if (!this.save(run)) {
      rmSync(imagesDir, { recursive: true, force: true });
      throw new CouncilError('Projet introuvable.', 404);
    }
    const abort = new AbortController();
    const done = Promise.resolve()
      .then(() => this.execute(run, project, abort.signal))
      .finally(() => this.active.delete(run.id));
    this.active.set(run.id, { run, abort, done });
    return run;
  }

  // Run déjà créé sous cet identifiant, refusé s'il porte sur une autre question ou un autre projet.
  private reuse(requestId: string, projectId: string | null, question: string): CouncilRun | null {
    const existing = this.get(requestId);
    if (existing !== null && (existing.projectId !== projectId || existing.question !== question))
      throw new CouncilError('Ce lancement correspond à un autre council.', 409);
    return existing;
  }

  cancel(id: string): CouncilRun {
    const active = this.active.get(id);
    if (active === undefined) {
      if (this.get(id) === null) throw new CouncilError('Council introuvable.', 404);
      throw new CouncilError('Ce council est déjà terminé.', 409);
    }
    active.abort.abort();
    return active.run;
  }

  // Issue observée d'un run terminé, renseignée ou modifiée après coup : `{text, verdict?}`, texte vide et verdict
  // null l'effacent. Une saisie identique garde sa date.
  recordOutcome(id: string, raw: unknown): CouncilRun {
    const run = this.get(id);
    if (run === null) throw new CouncilError('Council introuvable.', 404);
    if (this.active.has(id))
      throw new CouncilError('Ce council est en cours : son issue se renseigne une fois terminé.', 409);
    const body = isRecord(raw) ? raw : {};
    const text = typeof body.text === 'string' ? body.text.trim() : null;
    if (text === null || text.length > MAX_COUNCIL_OUTCOME_LENGTH)
      throw new CouncilError(`Texte de l’issue invalide (${MAX_COUNCIL_OUTCOME_LENGTH} caractères au plus).`);
    const verdict =
      body.verdict === undefined || body.verdict === null
        ? null
        : COUNCIL_VERDICTS.find((value) => value === body.verdict);
    if (verdict === undefined) throw new CouncilError(`Verdict invalide (${COUNCIL_VERDICTS.join(', ')} ou null).`);
    const previous = run.outcome;
    if (text === '' && verdict === null) {
      if (previous === null) return run;
      run.outcome = null;
    } else {
      if (previous?.text === text && previous.verdict === verdict) return run;
      run.outcome = { text, verdict, recordedAt: Date.now() };
    }
    if (!this.save(run)) throw new CouncilError('Council introuvable.', 404);
    return run;
  }

  // Les images du run disparaissent avec lui ; celles d'un run antérieur à leur dossier propre
  // pointent vers les fichiers déposés et sont conservées tant qu'un autre council les référence.
  delete(id: string): void {
    if (this.active.has(id)) throw new CouncilError('Ce council est en cours : annulez-le avant de le supprimer.', 409);
    const run = this.get(id);
    if (run === null || !this.db.deleteCouncilRun(id)) throw new CouncilError('Council introuvable.', 404);
    const dir = resolve(runImagesDir(run.projectId, run.id));
    const shared = imagePaths(run).filter((path) => !resolve(path).startsWith(dir + sep));
    if (shared.length < imagePaths(run).length) rmSync(dir, { recursive: true, force: true });
    const referenced =
      shared.length === 0
        ? new Set<string>()
        : new Set(
            this.list()
              .flatMap(imagePaths)
              .map((path) => resolve(path)),
          );
    for (const path of shared) {
      if (attachedImage(path) !== null || referenced.has(resolve(path))) continue;
      try {
        unlinkSync(path);
      } catch (cause) {
        console.warn(`Image du council ${id} non supprimée (${path}) :`, errorMessage(cause));
      }
    }
  }

  // Les images déposées hors projet ne disparaissent avec aucun dossier : chaque run en possède sa
  // copie, on efface donc celles qui ont dépassé le délai de grâce et qu'aucun run antérieur ne référence.
  purgeUploads(now = Date.now()): number {
    const dir = join(ATTACHMENTS_DIR, 'council');
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return 0;
    }
    const stale = entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(dir, entry.name))
      .filter((path) => {
        try {
          return now - statSync(path).mtimeMs >= UPLOAD_RETENTION_MS;
        } catch {
          return false;
        }
      });
    if (stale.length === 0) return 0;
    const referenced = new Set(
      this.list()
        .flatMap(imagePaths)
        .map((path) => resolve(path)),
    );
    let removed = 0;
    for (const path of stale) {
      if (referenced.has(resolve(path))) continue;
      try {
        unlinkSync(path);
        removed++;
      } catch (cause) {
        console.warn(`Image déposée non supprimée (${path}) :`, errorMessage(cause));
      }
    }
    return removed;
  }

  startUploadPurge(): void {
    if (this.purgeTimer !== null) return;
    const purge = (): void => {
      try {
        this.purgeUploads();
      } catch (cause) {
        console.warn('Purge des images déposées impossible :', errorMessage(cause));
      }
    };
    purge();
    this.purgeTimer = setInterval(purge, UPLOAD_PURGE_INTERVAL_MS);
    this.purgeTimer.unref();
  }

  // Run tel qu'enregistré à la fin de son exécution (immédiatement s'il n'est plus en cours).
  async finished(id: string): Promise<CouncilRun | null> {
    await this.active.get(id)?.done;
    return this.get(id);
  }

  private async execute(run: CouncilRun, project: Project | null, signal: AbortSignal): Promise<void> {
    const phase = (value: CouncilPhase): void => {
      signal.throwIfAborted();
      run.phase = value;
      this.persist(run);
    };
    // Seuls les conseillers lisent le dépôt et le web ; relectures et synthèse portent sur les réponses.
    const reading = readsProject(run);
    const cwd = reading ? project?.path : undefined;
    const images = imagePaths(run);
    const call = (
      advisor: Advisor | CouncilSettings['chairman'],
      prompt: string,
      schema: JsonSchema,
      timeoutMs: number,
      access: HeadlessOptions['access'] = 'none',
      web = false,
    ): Promise<unknown> =>
      this.invoke({
        agent: advisor.agent,
        model: advisor.model,
        effort: advisor.effort,
        prompt,
        schema,
        ...(access === 'none' ? {} : { cwd }),
        access,
        ...(web ? { web } : {}),
        timeoutMs,
        signal,
        ...(images.length === 0 ? {} : { images }),
      });
    try {
      signal.throwIfAborted();
      if (reading && cwd === undefined) throw new Error('Projet introuvable.');
      await Promise.allSettled(
        run.advisors.map(async (advisor) => {
          const answer = run.answers.find((entry) => entry.advisorId === advisor.personaId)!;
          try {
            answer.text = parseAnswer(
              await call(
                advisor,
                answerPrompt(run, advisor, cwd ?? null),
                ANSWER_SCHEMA,
                ANSWER_TIMEOUT_MS,
                reading ? 'read-only' : 'none',
                run.webAccess,
              ),
            );
          } catch (cause) {
            answer.error = errorMessage(cause);
          } finally {
            answer.finishedAt = Date.now();
            this.persist(run);
          }
        }),
      );
      signal.throwIfAborted();
      const answered = run.advisors.filter((advisor) =>
        run.answers.some((answer) => answer.advisorId === advisor.personaId && answer.text !== null),
      );
      if (answered.length < MIN_ADVISORS)
        throw new Error(
          `${answered.length} réponse${answered.length > 1 ? 's' : ''} obtenue${answered.length > 1 ? 's' : ''} : il en faut au moins ${MIN_ADVISORS} pour la relecture croisée.`,
        );
      const startedAt = Date.now();
      run.reviews = answered.map((advisor) => ({
        advisorId: advisor.personaId,
        ranking: [],
        blindSpot: null,
        missed: null,
        error: null,
        startedAt,
        finishedAt: null,
      }));
      phase('reviewing');
      await Promise.allSettled(
        answered.map(async (advisor) => {
          const review = run.reviews.find((entry) => entry.advisorId === advisor.personaId)!;
          try {
            Object.assign(
              review,
              parseReview(
                await call(advisor, reviewPrompt(run, advisor), REVIEW_SCHEMA, REVIEW_TIMEOUT_MS),
                reviewLetters(run, advisor),
              ),
            );
          } catch (cause) {
            review.error = errorMessage(cause);
          } finally {
            review.finishedAt = Date.now();
            this.persist(run);
          }
        }),
      );
      phase('synthesizing');
      const synthesis = parseSynthesis(
        await call(run.settings.chairman, synthesisPrompt(run), SYNTHESIS_SCHEMA, SYNTHESIS_TIMEOUT_MS),
      );
      signal.throwIfAborted();
      run.synthesis = synthesis;
      run.status = 'succeeded';
    } catch (cause) {
      run.status = signal.aborted ? (this.closed ? 'interrupted' : 'cancelled') : 'failed';
      run.error = signal.aborted
        ? this.closed
          ? 'Serveur arrêté pendant le council : les avis obtenus sont conservés.'
          : 'Council annulé.'
        : run.phase === 'synthesizing'
          ? `Synthèse impossible : ${errorMessage(cause)}`
          : errorMessage(cause);
    } finally {
      run.phase = 'finished';
      run.finishedAt = Date.now();
      if (this.persist(run)) {
        try {
          this.onComplete(run);
        } catch (cause) {
          console.error(`Council ${run.id} : notification de fin en échec :`, errorMessage(cause));
        }
      }
    }
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    if (this.purgeTimer !== null) clearInterval(this.purgeTimer);
    this.purgeTimer = null;
    for (const item of this.active.values()) item.abort.abort();
    await Promise.allSettled([...this.active.values()].map((item) => item.done));
  }
}
