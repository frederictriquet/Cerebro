// [SPEC-TP-3] [SPEC-TP-6] [SPEC-TP-8] What the machine asks for: Réglages › Machine › Topics de la machine
// (`<DATA_DIR>/topics.json`). Reading is forgiving, field by field; a patch is strict and says what is wrong.
import { AUTO_CREATE_SCORE } from './topics.ts';
import { isAgent, type Agent, type Effort } from './types.ts';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const EFFORTS: readonly Effort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export interface TopicMachineSettings {
  /** A reply in a thread that a topic follows joins the topic without a batch ([SPEC-TP-3]). */
  ruleThread: boolean;
  /** The end of a pipeline on a branch a topic follows joins the topic without a batch. */
  ruleBranch: boolean;
  /** Minutes between two batches ([SPEC-TP-3]). */
  batchMinutes: number;
  /** The agent and model of a batch and of a synthesis; null: the agent's own default. */
  agent: Agent;
  model: string | null;
  effort: Effort | null;
  /** A topic is created without waiting for the owner when the score reaches `createScore`. */
  createAlone: boolean;
  createScore: number;
  /** A topic is proposed from this many items coming from at least `proposeSources` threads or sources. */
  proposeItems: number;
  proposeSources: number;
  /** Days without a contribution after which a topic is archived ([SPEC-TP-6]). */
  archiveDays: number;
  /**
   * The batches and the syntheses are held: nothing is sent to an agent, whatever is waiting. Written by
   * `scripts/hold-launches.mjs` and by hand in the file, never through a request; kept when the settings are saved.
   */
  held: boolean;
}

export const DEFAULT_TOPIC_MACHINE_SETTINGS: Readonly<TopicMachineSettings> = {
  ruleThread: true,
  ruleBranch: true,
  batchMinutes: 2,
  agent: 'claude',
  model: 'haiku',
  effort: 'low',
  createAlone: false,
  createScore: AUTO_CREATE_SCORE,
  proposeItems: 3,
  proposeSources: 2,
  archiveDays: 30,
  held: false,
};

const KEYS = Object.keys(DEFAULT_TOPIC_MACHINE_SETTINGS);
const isInteger = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;
const isModel = (v: unknown): v is string | null =>
  v === null || (typeof v === 'string' && v.trim() !== '' && v.length <= 80);
const isEffort = (v: unknown): v is Effort | null => v === null || EFFORTS.includes(v as Effort);

/** Reads the file or a body: a missing or invalid field takes its default. */
export function parseTopicMachineSettings(v: unknown): TopicMachineSettings {
  const d = DEFAULT_TOPIC_MACHINE_SETTINGS;
  if (!isRecord(v)) return { ...d };
  return {
    ruleThread: typeof v.ruleThread === 'boolean' ? v.ruleThread : d.ruleThread,
    ruleBranch: typeof v.ruleBranch === 'boolean' ? v.ruleBranch : d.ruleBranch,
    batchMinutes: isInteger(v.batchMinutes, 1, 60) ? v.batchMinutes : d.batchMinutes,
    agent: isAgent(v.agent) ? v.agent : d.agent,
    model: isModel(v.model) ? v.model : d.model,
    effort: isEffort(v.effort) ? v.effort : d.effort,
    createAlone: typeof v.createAlone === 'boolean' ? v.createAlone : d.createAlone,
    createScore: isScore(v.createScore) ? v.createScore : d.createScore,
    proposeItems: isInteger(v.proposeItems, 1, 20) ? v.proposeItems : d.proposeItems,
    proposeSources: isInteger(v.proposeSources, 1, 10) ? v.proposeSources : d.proposeSources,
    archiveDays: isInteger(v.archiveDays, 1, 365) ? v.archiveDays : d.archiveDays,
    held: typeof v.held === 'boolean' ? v.held : d.held,
  };
}

/** A patch of the machine settings merged into what it has. The error is the message of the 400. */
export function patchTopicMachineSettings(
  previous: TopicMachineSettings,
  raw: unknown,
): TopicMachineSettings | { error: string } {
  // The hold is what the file says; a request does not change it.
  if (isRecord(raw) && 'held' in raw)
    return {
      error: 'Les lots ne se retiennent pas par une requête : scripts/hold-launches.mjs, ou la clé held du fichier',
    };
  if (!isRecord(raw) || Object.keys(raw).some((key) => !KEYS.includes(key)))
    return { error: 'Réglages des topics de la machine invalides' };
  const merged = { ...previous };
  for (const key of ['ruleThread', 'ruleBranch', 'createAlone'] as const) {
    if (!(key in raw)) continue;
    if (typeof raw[key] !== 'boolean') return { error: `${key} attend vrai ou faux` };
    merged[key] = raw[key];
  }
  const integers = [
    ['batchMinutes', 1, 60, 'Les lots sont espacés d’un nombre entier de minutes, de 1 à 60'],
    ['proposeItems', 1, 20, 'Une proposition demande de 1 à 20 éléments'],
    ['proposeSources', 1, 10, 'Une proposition demande de 1 à 10 fils ou sources'],
    ['archiveDays', 1, 365, 'L’archivage est un nombre entier de jours, de 1 à 365'],
  ] as const;
  for (const [key, min, max, message] of integers) {
    if (!(key in raw)) continue;
    if (!isInteger(raw[key], min, max)) return { error: message };
    merged[key] = raw[key];
  }
  if ('createScore' in raw) {
    if (!isScore(raw.createScore)) return { error: 'Le score de création est un nombre supérieur à 0 et au plus 1' };
    merged.createScore = raw.createScore;
  }
  if ('agent' in raw) {
    if (!isAgent(raw.agent)) return { error: 'Agent inconnu' };
    merged.agent = raw.agent;
  }
  if ('model' in raw) {
    if (!isModel(raw.model)) return { error: 'Le modèle est un nom de 80 caractères au plus, ou vide' };
    merged.model = raw.model;
  }
  if ('effort' in raw) {
    if (!isEffort(raw.effort)) return { error: `L’effort est à choisir parmi ${EFFORTS.join(', ')}` };
    merged.effort = raw.effort;
  }
  return merged;
}
