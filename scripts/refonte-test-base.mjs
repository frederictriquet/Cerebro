#!/usr/bin/env node
// Rebuilds the data of the refonte test instance from nothing, never in place. [SPEC-DEV-5]
//   node scripts/refonte-test-base.mjs [--yes] [--data-dir <directory>] [--port <n>]
//   node scripts/refonte-test-base.mjs --add-sessions [--data-dir <directory>]
//   node scripts/refonte-test-base.mjs --add-analyses [--data-dir <directory>]
//   node scripts/refonte-test-base.mjs --add-caps [--data-dir <directory>]
// It deletes ~/.cerebro-refonte (after a confirmation, or with --yes), creates a fresh database with the code of this
// worktree, then fills it with test projects that point at throwaway Git repositories under <data>/repos/, and with
// the epics, tasks and dependencies of SCENARIO below, which follow the structure of the mockups under invented names.
// It also writes <data>/env: no Slack token (two instances on one bot would each post the alerts and read the same
// threads), only CEREBRO_CALENDAR_ICS_URL, copied from ~/.cerebro/env, which is only read. The URL is never printed.
// The test instance holds no project that points at a real folder: its background tasks (automatic push, copy
// cleaning, scheduler) would act on it. Run it again after each change of server/db.ts.
// --add-sessions does not rebuild: it adds invented sessions to the existing base (see SESSION_SCENARIO), and invented
// finished pipeline watches to <data>/pipeline-watches.json (see PIPELINE_SCENARIO). The instance reads that file only
// when it starts: restart it, then run --add-sessions again for the sessions, which the server closes at start.
// --add-analyses does not rebuild either: it sets « Découpage » of the sample projects to the cheapest model and the
// lowest effort, and adds invented analyses, sub-tasks, questions and decisions to the tasks of SCENARIO (see
// ANALYSIS_SCENARIO), replacing what an earlier call added and the decisions taken on those tasks since. It writes only
// finished analyses: none is ever queued or running, so the instance calls no agent for them (checked before the write
// is committed). Run it right after the first start of an instance that has the analyzer, before creating a task.
// The low caps (one simultaneous session) are written by the rebuild and by --add-caps, which sets them on an existing
// base: maxSessions 1 in scheduler.json (the other keys of the file are kept, an unreadable file is refused) and
// `parallel` 1 in the planning settings of every project (the other settings are kept). scripts/hold-launches.mjs takes
// the machine cap back to 0 when the instance must start nothing.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { connect } from 'node:net';
import { parseEnv } from 'node:util';
import {
  assertRefonteDataDirectory,
  canonicalPath,
  parsePortFlag,
  Refusal,
  REFONTE_PORT,
  refonteDataDirectory,
} from './refonte-guard.mjs';

/** Written in a data directory by this script: another directory is only deleted when it carries it. */
export const MARKER = '.refonte-test-base';
const USAGE =
  'Usage : node scripts/refonte-test-base.mjs [--yes] [--data-dir <dossier>] [--port <n>]\n' +
  '        node scripts/refonte-test-base.mjs --add-sessions [--data-dir <dossier>]\n' +
  '        node scripts/refonte-test-base.mjs --add-analyses [--data-dir <dossier>]\n' +
  '        node scripts/refonte-test-base.mjs --add-caps [--data-dir <dossier>]';

// Invented names only: no real project, person or channel. `after` lists the tasks to finish first (same project);
// `afterOther` lists tasks of another project of the machine, as { project, key } ([SPEC-DP-2]).
export const SCENARIO = {
  projects: [
    {
      name: 'Fournil',
      slug: 'fournil',
      mode: 'isolated',
      epics: [
        {
          key: 'commandes',
          title: 'Commandes en ligne',
          description: 'Un client commande du pain en ligne et choisit son créneau de retrait.',
          dueDate: '2027-01-15',
        },
        {
          key: 'tournees',
          title: 'Tournées de livraison',
          description: 'Regrouper les commandes du jour en tournées et les afficher sur une carte.',
          dueDate: '2027-01-22',
        },
        {
          key: 'fiches',
          title: 'Fiches produits',
          description: 'Une fiche par produit : composition, allergènes, photos.',
          dueDate: '2027-02-05',
        },
      ],
      tasks: [
        {
          key: 'cmd-modele',
          epic: 'commandes',
          text: 'Modèle de commande : produits, quantités, retrait',
          status: 'done',
        },
        { key: 'cmd-panier', epic: 'commandes', text: 'Panier : ajout, retrait et total', after: ['cmd-modele'] },
        {
          key: 'cmd-paiement',
          epic: 'commandes',
          text: 'Page de paiement',
          after: ['cmd-panier'],
          dueDate: '2027-01-09',
        },
        {
          key: 'cmd-courriel',
          epic: 'commandes',
          text: 'Confirmation de commande par courriel',
          after: ['cmd-paiement'],
        },
        {
          key: 'cmd-historique',
          epic: 'commandes',
          text: 'Historique des commandes d’un client',
          after: ['cmd-modele'],
        },
        { key: 'tour-distance', epic: 'tournees', text: 'Calcul de la distance entre deux adresses' },
        {
          key: 'tour-quartiers',
          epic: 'tournees',
          text: 'Regroupement des commandes par quartier',
          after: ['tour-distance'],
        },
        { key: 'tour-carte', epic: 'tournees', text: 'Carte des tournées du jour', after: ['tour-distance'] },
        {
          key: 'tour-pdf',
          epic: 'tournees',
          text: 'Export d’une tournée en PDF',
          after: ['tour-quartiers', 'tour-carte'],
          dueDate: '2027-01-20',
        },
        { key: 'fiche-gabarit', epic: 'fiches', text: 'Gabarit d’une fiche produit', status: 'done' },
        {
          key: 'fiche-allergenes',
          epic: 'fiches',
          text: 'Liste des allergènes par produit',
          after: ['fiche-gabarit'],
        },
        { key: 'fiche-photos', epic: 'fiches', text: 'Photos : import et recadrage', after: ['fiche-gabarit'] },
        { key: 'libre-bandeau', text: 'Corriger la faute dans le bandeau d’accueil' },
        { key: 'libre-vitrine', text: 'Remplacer la photo de la vitrine', dueDate: '2027-01-12' },
        { key: 'libre-cache', text: 'Mettre en cache la liste des produits' },
      ],
    },
    {
      name: 'Potager',
      slug: 'potager',
      mode: 'shared',
      epics: [
        {
          key: 'semis',
          title: 'Calendrier des semis',
          description: 'Dire quoi semer chaque semaine selon la région et l’exposition.',
          dueDate: '2027-02-12',
        },
      ],
      tasks: [
        {
          key: 'semis-regions',
          epic: 'semis',
          text: 'Zones climatiques : table et choix de la région',
          status: 'done',
        },
        { key: 'semis-liste', epic: 'semis', text: 'Liste des semis par mois', after: ['semis-regions'] },
        { key: 'semis-rappels', epic: 'semis', text: 'Rappel hebdomadaire des semis', after: ['semis-liste'] },
        {
          key: 'libre-arrosage',
          text: 'Rappel d’arrosage les jours de canicule',
          afterOther: [{ project: 'Cadran', key: 'cadran-alarme' }],
        },
        { key: 'libre-icones', text: 'Icônes des légumes en SVG' },
      ],
    },
    {
      name: 'Cadran',
      slug: 'cadran',
      mode: 'isolated',
      paused: true,
      epics: [],
      tasks: [
        { key: 'cadran-alarme', text: 'Alarme qui sonne après une veille de l’ordinateur' },
        { key: 'cadran-fuseau', text: 'Changement de fuseau horaire pendant un voyage' },
      ],
    },
  ],
  todos: [
    'Renouveler le nom de domaine du fournil',
    'Appeler le fournisseur de farine',
    'Relire le contrat de maintenance',
  ],
};

/**
 * Invented sessions for the screens that list them, added by --add-sessions. They are rows only: no agent process
 * stands behind them, and the server closes every session that is not `exited` and has no process when it starts
 * (SessionManager.initialize). They are therefore added once the instance is up, and added again after a restart.
 * Ages are minutes before the moment the script runs; a session idle or exited for an hour or more is dormant.
 * Subtasks are [title, status]. `task` attaches a backlog task of SCENARIO (same project) to the session.
 * Every id starts with SESSION_PREFIX: that is what a new run replaces.
 */
export const SESSION_PREFIX = 'demo-';
export const SESSION_SCENARIO = {
  sessions: [
    {
      key: 'hydratation',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      prompt: 'Ajuster l’hydratation de la pâte',
      status: 'waiting',
      attention: {
        reason: 'Autorisation demandée',
        detail: { kind: 'permission', tool: 'Bash', summary: 'npm run build' },
      },
      created: 50,
      updated: 4,
      subtasks: [
        ['Mesurer la farine', 'done'],
        ['Fixer le taux d’eau', 'done'],
        ['Tester trois pâtons', 'in_progress'],
        ['Noter les résultats', 'todo'],
      ],
    },
    {
      key: 'levain',
      project: 'Fournil',
      agent: 'codex',
      mode: 'auto',
      prompt: 'Rédiger la fiche du levain',
      status: 'idle',
      attention: {
        reason: 'Tour terminé',
        detail: { kind: 'turn', message: 'La fiche est prête : trois sections et deux tableaux.' },
      },
      created: 90,
      updated: 12,
      subtasks: [
        ['Lister les sources', 'done'],
        ['Rédiger les trois sections', 'done'],
        ['Ajouter les deux tableaux', 'done'],
      ],
    },
    {
      key: 'farines',
      project: 'Fournil',
      agent: 'claude',
      mode: 'plan',
      prompt: 'Comparer les farines locales',
      status: 'running',
      created: 20,
      updated: 1,
    },
    {
      key: 'revue-panier',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Relire le code du panier',
      status: 'idle',
      created: 150,
      updated: 35,
      findings: [
        {
          id: 'f1',
          title: 'Le total ignore la remise',
          severity: 'high',
          file: 'src/panier.js',
          line: 42,
          problem: 'Le total du panier additionne les prix sans appliquer la remise du jour.',
          scenario: 'Un client ajoute deux baguettes un jour de promotion : le total affiché reste au plein tarif.',
          expectedFix: 'Appliquer la remise avant de calculer le total et ajouter un test.',
        },
        {
          id: 'f2',
          title: 'Quantité négative acceptée',
          severity: 'medium',
          file: 'src/panier.js',
          line: 17,
          problem: 'Retirer plus d’articles que le panier n’en contient donne une quantité négative.',
          scenario: 'Un clic de trop sur « Retirer » fait passer une ligne à -1 et diminue le total.',
          expectedFix: 'Borner la quantité à zéro et supprimer la ligne vide.',
        },
        {
          id: 'f3',
          title: 'Nom du produit non échappé',
          severity: 'low',
          file: 'src/index.js',
          line: 3,
          problem: 'Le nom du produit est inséré tel quel dans la page.',
          scenario: 'Un produit nommé avec une balise casse l’affichage de la liste.',
          expectedFix: 'Échapper le nom avant de l’insérer.',
        },
      ],
    },
    {
      key: 'brouillons',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Nettoyer les brouillons',
      status: 'exited',
      exitCode: 0,
      created: 300,
      updated: 240,
    },
    {
      key: 'semis',
      project: 'Potager',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Planifier les semis',
      status: 'waiting',
      attention: {
        reason: 'Question posée',
        detail: {
          kind: 'questions',
          questions: [
            {
              question: 'Quelle exposition pour les tomates ?',
              header: 'Exposition',
              multiSelect: false,
              options: [
                { label: 'Plein soleil', description: 'Six heures de soleil direct ou plus.', preview: null },
                { label: 'Mi-ombre', description: 'Entre trois et six heures.', preview: null },
                { label: 'Ombre claire', description: 'Moins de trois heures.', preview: null },
              ],
            },
          ],
        },
      },
      created: 35,
      updated: 3,
    },
    {
      key: 'planches',
      project: 'Potager',
      agent: 'claude',
      mode: 'acceptEdits',
      prompt: 'Cartographier les planches',
      status: 'idle',
      created: 180,
      updated: 40,
    },
    {
      key: 'style',
      project: 'Cadran',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Calculer l’inclinaison du style',
      status: 'exited',
      exitCode: 0,
      created: 2000,
      updated: 1900,
    },
    // Two epics with a run each: « Commandes en ligne » works on its third step, « Tournées de livraison » stopped at its
    // last step, whose session ended its turn and waits for the validation. `step` marks the session of the run's current
    // step; the tasks before it are done. The waiting run bears on the last open task of its epic, so that « Valider
    // l’étape et poursuivre » finishes the run and launches nothing: the instance of the person testing may click it.
    {
      key: 'cmd-modele',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Modèle de commande : produits, quantités, retrait',
      status: 'exited',
      exitCode: 0,
      epic: 'commandes',
      task: 'cmd-modele',
      created: 400,
      updated: 330,
      subtasks: [
        ['Définir les champs', 'done'],
        ['Écrire les tests du modèle', 'done'],
      ],
    },
    {
      key: 'cmd-panier',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Panier : ajout, retrait et total',
      status: 'exited',
      exitCode: 0,
      epic: 'commandes',
      task: 'cmd-panier',
      taskStatus: 'done',
      created: 320,
      updated: 200,
      subtasks: [
        ['Calculer le total', 'done'],
        ['Gérer le retrait', 'done'],
        ['Tester le panier vide', 'cancelled'],
      ],
    },
    {
      key: 'cmd-paiement',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Page de paiement',
      status: 'running',
      epic: 'commandes',
      task: 'cmd-paiement',
      taskStatus: 'started',
      step: 'running',
      created: 25,
      updated: 2,
      subtasks: [
        ['Formulaire de carte', 'done'],
        ['Page de confirmation', 'in_progress'],
        ['Gestion des erreurs', 'todo'],
      ],
    },
    {
      key: 'tour-distance',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Calcul de la distance entre deux adresses',
      status: 'exited',
      exitCode: 0,
      epic: 'tournees',
      task: 'tour-distance',
      taskStatus: 'done',
      created: 380,
      updated: 350,
      subtasks: [
        ['Formule de la distance', 'done'],
        ['Tests aux limites', 'done'],
      ],
    },
    {
      key: 'tour-quartiers',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Regroupement des commandes par quartier',
      status: 'exited',
      exitCode: 0,
      epic: 'tournees',
      task: 'tour-quartiers',
      taskStatus: 'done',
      created: 340,
      updated: 300,
      subtasks: [
        ['Découper les quartiers', 'done'],
        ['Gérer les adresses incomplètes', 'done'],
        ['Écrire les tests', 'done'],
      ],
    },
    {
      key: 'tour-carte',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Carte des tournées du jour',
      status: 'exited',
      exitCode: 0,
      epic: 'tournees',
      task: 'tour-carte',
      taskStatus: 'done',
      created: 290,
      updated: 240,
      subtasks: [
        ['Fond de carte', 'done'],
        ['Arrêts de la tournée', 'done'],
      ],
    },
    {
      key: 'tour-pdf',
      project: 'Fournil',
      agent: 'claude',
      mode: 'auto',
      prompt: 'Export d’une tournée en PDF',
      status: 'idle',
      attention: {
        reason: 'Tour terminé',
        detail: {
          kind: 'turn',
          message: 'Le PDF d’une tournée est produit ; il reste la mise en page des adresses trop longues.',
        },
      },
      epic: 'tournees',
      task: 'tour-pdf',
      taskStatus: 'started',
      step: 'waiting-validation',
      created: 70,
      updated: 14,
      subtasks: [
        ['Mise en page de la tournée', 'done'],
        ['Adresses trop longues', 'in_progress'],
        ['Écrire les tests', 'todo'],
      ],
    },
  ],
};

/** The flags: --yes skips the confirmation, --data-dir and --port exist for the tests. */
export function parseArguments(argv, home = homedir()) {
  const options = {
    dataDir: refonteDataDirectory(home),
    port: REFONTE_PORT,
    yes: false,
    addSessions: false,
    addAnalyses: false,
    addCaps: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--yes') {
      options.yes = true;
      continue;
    }
    if (flag === '--add-sessions') {
      options.addSessions = true;
      continue;
    }
    if (flag === '--add-analyses') {
      options.addAnalyses = true;
      continue;
    }
    if (flag === '--add-caps') {
      options.addCaps = true;
      continue;
    }
    if (flag !== '--data-dir' && flag !== '--port') throw new Refusal(`argument inconnu : ${flag}\n${USAGE}`);
    const value = argv[(index += 1)];
    if (value === undefined) throw new Refusal(`${flag} attend une valeur\n${USAGE}`);
    if (flag === '--data-dir') options.dataDir = value;
    else options.port = parsePortFlag('--port', value);
  }
  return options;
}

/**
 * Whether `dataDir` may be deleted: it does not exist, is empty, is the test instance's own directory, or carries the
 * marker of a previous run. Anything else (a custom --data-dir full of other files) is refused.
 */
export function deletableState(dataDir, home = homedir()) {
  if (!existsSync(dataDir)) return 'absent';
  if (readdirSync(dataDir).length === 0) return 'empty';
  if (canonicalPath(dataDir) === canonicalPath(refonteDataDirectory(home))) return 'default';
  if (existsSync(join(dataDir, MARKER))) return 'marked';
  throw new Refusal(
    `${dataDir} n'est pas vide et n'a pas été créé par ce script (pas de ${MARKER}) : refus de le supprimer`,
  );
}

function isListening(host, port) {
  return new Promise((done) => {
    const socket = connect({ host, port });
    let settled = false;
    const finish = (listening) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      done(listening);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function askConfirmation(question) {
  if (!process.stdin.isTTY) {
    throw new Refusal('confirmation impossible sans terminal : relancez avec --yes pour supprimer et recréer la base');
  }
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(o|oui|y|yes)$/i.test((await readline.question(`${question} [o/N] `)).trim());
  } finally {
    readline.close();
  }
}

// Git with nothing from the personal configuration, so a repository does not depend on who runs the script.
function git(cwd, ...args) {
  const identity = [
    '-c',
    'user.name=Cerebro Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
  ];
  return execFileSync('git', [...identity, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
}

function createRepository(path, name) {
  mkdirSync(join(path, 'src'), { recursive: true });
  git(path, 'init', '-q', '-b', 'master');
  writeFileSync(
    join(path, 'README.md'),
    `# ${name}\n\nDépôt jetable de l'instance de test de la refonte de Cerebro.\n`,
  );
  writeFileSync(join(path, 'src', 'index.js'), `console.log(${JSON.stringify(name)});\n`);
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'chore: initial commit');
}

function lookup(map, key, owner) {
  const found = map.get(key);
  if (found === undefined) throw new Error(`SCENARIO : « ${key} » inconnu dans ${owner}`);
  return found;
}

/** Fills an open database with SCENARIO; returns what it created. */
export function seed(db, reposDir) {
  const counts = { projects: 0, epics: 0, tasks: 0, dependencies: 0, todos: 0 };
  const tasksByProject = new Map();
  for (const spec of SCENARIO.projects) {
    const path = join(reposDir, spec.slug);
    createRepository(path, spec.name);
    const project = db.createProject(spec.name, path, spec.mode);
    counts.projects += 1;
    const epics = new Map();
    for (const epic of spec.epics) {
      epics.set(epic.key, db.createEpic(project.id, epic.title, epic.description, null, null, epic.dueDate ?? null));
      counts.epics += 1;
    }
    const tasks = new Map();
    for (const spec_ of spec.tasks) {
      const epicId = spec_.epic === undefined ? null : lookup(epics, spec_.epic, spec.name).id;
      const task = db.createTask(project.id, spec_.text, null, epicId, { type: 'llm' }, null, spec_.dueDate ?? null);
      tasks.set(spec_.key, task);
      counts.tasks += 1;
      if (spec_.status !== undefined) db.updateTask(task.id, { status: spec_.status });
    }
    tasksByProject.set(spec.name, tasks);
    if (spec.paused) db.setProjectPaused(project.id, true);
  }
  // Dependencies come last: one of them may point at a task of a project created after its own.
  for (const spec of SCENARIO.projects) {
    const tasks = tasksByProject.get(spec.name);
    for (const spec_ of spec.tasks) {
      const ids = [
        ...(spec_.after ?? []).map((key) => lookup(tasks, key, spec.name).id),
        ...(spec_.afterOther ?? []).map(
          (other) => lookup(lookup(tasksByProject, other.project, spec.name), other.key, other.project).id,
        ),
      ];
      if (ids.length === 0) continue;
      db.setTaskDependencies(tasks.get(spec_.key).id, ids);
      counts.dependencies += ids.length;
    }
  }
  for (const text of SCENARIO.todos) {
    db.createTodo(text);
    counts.todos += 1;
  }
  return counts;
}

/**
 * <data>/env of the test instance: the calendar URL of ~/.cerebro/env and nothing else. Returns whether one was
 * written. The URL is a secret: it is neither printed nor put in an error message.
 */
export function writeTestEnvironment(dataDir, home = homedir()) {
  let url;
  try {
    url = parseEnv(readFileSync(join(home, '.cerebro', 'env'), 'utf8')).CEREBRO_CALENDAR_ICS_URL;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (url === undefined || url === '') return false;
  const file = join(dataDir, 'env');
  writeFileSync(file, `CEREBRO_CALENDAR_ICS_URL="${url}"\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  if (parseEnv(readFileSync(file, 'utf8')).CEREBRO_CALENDAR_ICS_URL !== url) {
    throw new Error(`${file} : l'URL d'agenda écrite diffère de celle de ~/.cerebro/env (caractère à échapper ?)`);
  }
  return true;
}

// The database is opened with the code of this worktree, which is the point: its migrations and seeds build the
// schema the lots will change. config.ts reads CEREBRO_* at import, so they are set first.
async function openDatabase(dataDir) {
  for (const name of Object.keys(process.env)) if (name.startsWith('CEREBRO_')) delete process.env[name];
  process.env.CEREBRO_DATA_DIR = dataDir;
  const { CerebroDatabase } = await import(new URL('../server/db.ts', import.meta.url).href);
  return new CerebroDatabase(join(dataDir, 'cerebro.db'));
}

/** [SPEC-PL-5] [SPEC-PL-11] [SPEC-DEV-5] One session at a time on the machine and in each project. */
export const LOW_CAPS = { maxSessions: 1, parallel: 1 };

/**
 * Writes LOW_CAPS: `maxSessions` into <data>/scheduler.json, merged into what the file says and written whole (a
 * temporary file, then a rename), and `parallel` into the planning settings of every project. Nothing is written when
 * the file cannot be read: a Refusal says why, so that a cap the owner set is never replaced by a guess.
 */
function applyLowCaps(db, target) {
  const file = join(target, 'scheduler.json');
  let settings = {};
  if (existsSync(file)) {
    try {
      settings = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Refusal(`scheduler.json est illisible (${error.message}) : corrigez-le ou supprimez-le`);
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Refusal('scheduler.json est illisible (un objet est attendu) : corrigez-le ou supprimez-le');
    }
  }
  const projects = db.listProjects();
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ ...settings, maxSessions: LOW_CAPS.maxSessions }, null, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(temporary, file);
  for (const project of projects) {
    db.setProjectPlanningSettings(project.id, { ...project.planningSettings, parallel: LOW_CAPS.parallel });
  }
  return { projects: projects.length };
}

/** Sets the low caps on an existing test base. The instance may be running: it reads scheduler.json at each turn. */
export async function addCaps({ dataDir }, home = homedir()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  if (!existsSync(join(target, MARKER)) || !existsSync(join(target, 'cerebro.db'))) {
    throw new Refusal(`${target} n'est pas une base de test (pas de ${MARKER}) : reconstruisez-la d'abord`);
  }
  const db = await openDatabase(target);
  try {
    return { dataDir: target, ...applyLowCaps(db, target) };
  } finally {
    db.close();
  }
}

/** Deletes then rebuilds the data directory. Throws a Refusal, before deleting anything, when it must not. */
export async function rebuild({ dataDir, port, yes }, home = homedir(), ask = askConfirmation) {
  const target = assertRefonteDataDirectory(dataDir, home);
  const state = deletableState(target, home);
  if ((await isListening('127.0.0.1', port)) || (await isListening('::1', port))) {
    throw new Refusal(
      `quelque chose écoute sur le port ${port} : arrêtez l'instance de test avant de reconstruire ${target}`,
    );
  }
  if ((state === 'default' || state === 'marked') && !yes && !(await ask(`Supprimer ${target} et le recréer ?`))) {
    throw new Refusal('abandon : rien n’a été supprimé');
  }
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true, mode: 0o700 });
  writeFileSync(join(target, MARKER), `Created by scripts/refonte-test-base.mjs on ${new Date().toISOString()}\n`);
  const db = await openDatabase(target);
  let counts;
  try {
    counts = seed(db, join(target, 'repos'));
    applyLowCaps(db, target);
  } finally {
    db.close();
  }
  return { dataDir: target, calendar: writeTestEnvironment(target, home), ...counts };
}

/**
 * The tasks of an epic in an order where each follows what it waits for. The ones in `first` (the steps already done,
 * then the current one) come as early as their dependencies allow, so that a run stopped at a step has every step
 * before it done.
 */
function planOrder(tasks, first) {
  const ordered = [];
  const remaining = [...tasks];
  const ready = (task) => (task.after ?? []).every((key) => ordered.some((placed) => placed.key === key));
  while (remaining.length > 0) {
    const next = remaining.findIndex((task) => first.has(task.key) && ready(task));
    const any = next === -1 ? remaining.findIndex(ready) : next;
    if (any === -1) throw new Error('SCENARIO : dépendances circulaires dans un epic');
    ordered.push(...remaining.splice(any, 1));
  }
  return ordered;
}

// The signature the epic runner compares to notice that a task changed (server/epic-runner.ts, `version`).
const taskVersion = (task) =>
  createHash('sha256')
    .update(JSON.stringify([task.text, task.dependsOn.slice().sort(), task.execution, task.epicId]))
    .digest('hex');

/** Replaces the invented sessions of a previous run, with what hangs on them: subtasks, reports, run, task links. */
function removeInventedSessions(db) {
  const like = `${SESSION_PREFIX}%`;
  for (const task of db.listTasks()) {
    if (!task.sessionId?.startsWith(SESSION_PREFIX)) continue;
    const project = db.listProjects().find((candidate) => candidate.id === task.projectId);
    const spec = SCENARIO.projects
      .find((candidate) => candidate.name === project?.name)
      ?.tasks.find((candidate) => candidate.text === task.text);
    db.updateTask(task.id, { sessionId: null, status: spec?.status ?? 'todo' });
  }
  const sql = db.connection;
  sql
    .prepare('DELETE FROM finding_imports WHERE report_id IN (SELECT id FROM review_reports WHERE session_id LIKE ?)')
    .run(like);
  sql.prepare('DELETE FROM review_reports WHERE session_id LIKE ?').run(like);
  sql.prepare('DELETE FROM epic_runs WHERE id LIKE ?').run(like);
  sql.prepare('DELETE FROM sessions WHERE id LIKE ?').run(like);
}

/** Writes SESSION_SCENARIO into an open database; the modules are loaded by the caller, once the environment is set. */
function insertInventedSessions(db, { insertSessionTask, saveReport }, now) {
  const counts = { sessions: 0, subtasks: 0, reports: 0, findings: 0, runs: 0 };
  const projects = new Map(db.listProjects().map((project) => [project.name, project]));
  removeInventedSessions(db);
  for (const spec of SESSION_SCENARIO.sessions) {
    const project = lookup(projects, spec.project, `SESSION_SCENARIO (${spec.key})`);
    const projectSpec = SCENARIO.projects.find((candidate) => candidate.name === spec.project);
    const epicSpec = spec.epic === undefined ? undefined : projectSpec.epics.find((epic) => epic.key === spec.epic);
    const epic =
      epicSpec === undefined
        ? null
        : db.listEpics().find((candidate) => candidate.projectId === project.id && candidate.title === epicSpec.title);
    const id = `${SESSION_PREFIX}${spec.key}`;
    db.createSession(
      {
        id,
        projectId: project.id,
        agent: spec.agent,
        mode: spec.mode,
        model: spec.model ?? null,
        effort: spec.effort ?? null,
        prompt: spec.prompt,
        title: spec.prompt,
        status: spec.status,
        agentSessionId: null,
      },
      'demo-token',
      epic?.id ?? null,
    );
    db.connection
      .prepare(
        `UPDATE sessions SET created_at = ?, updated_at = ?, attention = ?, attention_reason = ?, attention_detail = ?,
          exit_code = ? WHERE id = ?`,
      )
      .run(
        now - spec.created * 60_000,
        now - spec.updated * 60_000,
        spec.attention === undefined ? 0 : 1,
        spec.attention?.reason ?? null,
        spec.attention === undefined ? null : JSON.stringify(spec.attention.detail),
        spec.exitCode ?? null,
        id,
      );
    counts.sessions += 1;
    for (const [title, status] of spec.subtasks ?? []) {
      insertSessionTask(db, id, { title, status });
      counts.subtasks += 1;
    }
    if (spec.findings !== undefined) {
      const findings = spec.findings.map((finding) => ({ ...finding, dependsOn: [], taskDependencies: [] }));
      saveReport(db, id, { title: `Relecture : ${spec.prompt}`, findings });
      counts.reports += 1;
      counts.findings += findings.length;
    }
    if (spec.task !== undefined) {
      const taskSpec = lookup(new Map(projectSpec.tasks.map((task) => [task.key, task])), spec.task, spec.key);
      const task = db
        .listTasks()
        .find((candidate) => candidate.projectId === project.id && candidate.text === taskSpec.text);
      db.updateTask(task.id, { sessionId: id, status: spec.taskStatus ?? task.status });
    }
    if (spec.step !== undefined) {
      // The step the epic's run is at. Nothing validates it by itself, and the session has no process to answer.
      const epicTasks = projectSpec.tasks.filter((task) => task.epic === spec.epic);
      const sessionsOfEpic = SESSION_SCENARIO.sessions.filter((other) => other.epic === spec.epic);
      const isDone = (task) =>
        task.status === 'done' ||
        sessionsOfEpic.some((other) => other.task === task.key && other.taskStatus === 'done');
      const first = new Set([...epicTasks.filter(isDone).map((task) => task.key), spec.task]);
      const members = planOrder(epicTasks, first);
      const tasks = members.map((member) =>
        db.listTasks().find((candidate) => candidate.projectId === project.id && candidate.text === member.text),
      );
      const currentIndex = members.findIndex((member) => member.key === spec.task);
      if (!members.slice(0, currentIndex).every(isDone))
        throw new Error(`SCENARIO : ${spec.key} suit une étape non terminée`);
      const record = {
        id: `${SESSION_PREFIX}run-${spec.epic}`,
        epicId: epic.id,
        projectId: project.id,
        status: spec.step,
        order: tasks.map((task) => task.id),
        members: tasks.map((task) => task.id),
        versions: Object.fromEntries(tasks.map((task) => [task.id, taskVersion(db.getTask(task.id))])),
        results: Object.fromEntries(tasks.slice(0, currentIndex).map((task) => [task.id, 'validated'])),
        currentTaskId: tasks[currentIndex].id,
        sessionId: id,
        commandRunId: null,
        stepStartedAt: now - spec.created * 60_000,
        contextRoot: project.path,
        // What a next step would launch: the cheapest model, read-only. Only the run in progress has steps left, and
        // nothing closes its current step by itself: a second safety, the first being the last step of the waiting run.
        options: { agent: 'claude', mode: 'plan', model: 'haiku', effort: 'low', prompt: 'Réponds en un mot.' },
        error: null,
        startedAt: now - 400 * 60_000,
        updatedAt: now - spec.updated * 60_000,
        waitingSince: null,
        validationReason:
          spec.step === 'waiting-validation' ? 'Tour terminé sans clôture explicite de la tâche.' : null,
        autoValidate: false,
        singleSession: false,
        epicSessionId: null,
        blockReason: null,
        baseHead: null,
      };
      db.connection
        .prepare('INSERT INTO epic_runs (id, epic_id, data) VALUES (?, ?, ?)')
        .run(record.id, record.epicId, JSON.stringify(record));
      counts.runs += 1;
    }
  }
  return counts;
}

/**
 * [SPEC-UI-8] Invented watches that came to their end, for the « Terminées · dernières 48 h » block of the Git space and
 * the CI column: one failed with a job (its result typed into the session), one successful, one failed whose result
 * was never delivered (no mode applied). `session` is a key of SESSION_SCENARIO: the server drops an entry whose session
 * does not exist. Minutes are before the moment the script runs. Hosts end in .test, which never resolves.
 * No watch is running: the server would read it with glab or gh, which know none of these hosts.
 */
export const PIPELINE_SCENARIO = {
  finished: [
    {
      key: 'panier',
      session: 'revue-panier',
      target: {
        provider: 'gitlab',
        webHost: 'gitlab.example.test',
        apiHost: 'gitlab.example.test',
        project: 'atelier/fournil',
        kind: 'merge_request',
        number: 12,
      },
      url: 'https://gitlab.example.test/atelier/fournil/-/merge_requests/12',
      link: 'https://gitlab.example.test/atelier/fournil/-/pipelines/4817',
      label: 'Remise sur le panier',
      state: 'pipeline #4817 : échec',
      outcome: 'failure',
      created: 95,
      ended: 42,
      durationMs: 432_000,
      failedJobs: [
        { name: 'tests-unitaires', stage: 'test', url: 'https://gitlab.example.test/atelier/fournil/-/jobs/9001' },
      ],
      delivery: { status: 'done', delivered: 42 },
    },
    {
      key: 'levain',
      session: 'levain',
      target: {
        provider: 'gitlab',
        webHost: 'gitlab.example.test',
        apiHost: 'gitlab.example.test',
        project: 'atelier/fournil',
        kind: 'pipeline',
        number: 4790,
      },
      url: 'https://gitlab.example.test/atelier/fournil/-/pipelines/4790',
      link: 'https://gitlab.example.test/atelier/fournil/-/pipelines/4790',
      state: 'pipeline #4790 : réussi',
      outcome: 'success',
      created: 230,
      ended: 180,
      durationMs: 301_000,
      failedJobs: [],
      delivery: { status: 'done', delivered: 180 },
    },
    {
      key: 'semis',
      session: 'semis',
      target: {
        provider: 'github',
        webHost: 'github.example.test',
        apiHost: 'github.example.test',
        project: 'atelier/potager-web',
        kind: 'run',
        number: 3301,
      },
      url: 'https://github.example.test/atelier/potager-web/actions/runs/3301',
      link: 'https://github.example.test/atelier/potager-web/actions/runs/3301',
      label: 'Calendrier des semis',
      state: 'run #3301 : échec',
      outcome: 'failure',
      created: 1_260,
      ended: 1_200,
      durationMs: 184_000,
      failedJobs: [
        {
          name: 'build',
          stage: null,
          url: 'https://github.example.test/atelier/potager-web/actions/runs/3301/job/77',
        },
      ],
      delivery: { status: 'lost' },
    },
  ],
};

/**
 * Writes PIPELINE_SCENARIO into <data>/pipeline-watches.json, replacing the entries an earlier call wrote and keeping
 * everything else of the file. The file belongs to the server while it runs, and it reads it only at start.
 */
function writePipelineWatches(dataDir, now) {
  const file = join(dataDir, 'pipeline-watches.json');
  let stored = { watches: [], pending: [], finished: [] };
  if (existsSync(file)) {
    try {
      stored = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      // Never overwritten blindly: it may hold the watches of a person using the instance.
      throw new Error(`${file} illisible, laissé tel quel : ${error.message}`, { cause: error });
    }
  }
  const sessionKeys = new Set(SESSION_SCENARIO.sessions.map((session) => session.key));
  const invented = PIPELINE_SCENARIO.finished.map((spec) => {
    if (!sessionKeys.has(spec.session)) throw new Error(`PIPELINE_SCENARIO : session ${spec.session} inconnue`);
    const { key, session, created, ended, delivery, ...entry } = spec;
    return {
      id: `${SESSION_PREFIX}ci-${key}`,
      sessionId: `${SESSION_PREFIX}${session}`,
      ...entry,
      createdAt: now - created * 60_000,
      endedAt: now - ended * 60_000,
      delivery: delivery.status === 'done' ? { status: 'done', at: now - delivery.delivered * 60_000 } : delivery,
    };
  });
  const others = (Array.isArray(stored.finished) ? stored.finished : []).filter(
    (entry) => !String(entry?.id).startsWith(SESSION_PREFIX),
  );
  const next = { ...stored, finished: [...others, ...invented] };
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(temporary, file);
  return invented.length;
}

const isLocked = (error) => /database is locked|SQLITE_BUSY/i.test(String(error?.message));

/**
 * Adds SESSION_SCENARIO to the existing test base, replacing what an earlier call added, then PIPELINE_SCENARIO to its
 * pipeline-watches.json. The instance may be running: the write is one transaction that takes the lock first, tried
 * again a few times when the instance holds it. The file is read by the instance at start only.
 */
export async function addSessions({ dataDir }, home = homedir(), now = Date.now()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  if (!existsSync(join(target, MARKER)) || !existsSync(join(target, 'cerebro.db'))) {
    throw new Refusal(`${target} n'est pas une base de test (pas de ${MARKER}) : reconstruisez-la d'abord`);
  }
  for (let attempt = 1; ; attempt += 1) {
    let db;
    try {
      db = await openDatabase(target);
      const modules = {
        ...(await import(new URL('../server/session-tasks.ts', import.meta.url).href)),
        ...(await import(new URL('../server/findings.ts', import.meta.url).href)),
      };
      const counts = db.transaction(() => insertInventedSessions(db, modules, now), 'IMMEDIATE');
      return { dataDir: target, ...counts, pipelines: writePipelineWatches(target, now) };
    } catch (error) {
      if (!isLocked(error) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      db?.close();
    }
  }
}

/**
 * Invented analyses for the screens of the task analysis, added by --add-analyses. Every row is written finished
 * (`done` or `failed`) through the same store as the analyzer: none is ever `queued` or `running`, so the instance
 * calls no agent for them. `task` is a key of SCENARIO; the questions and sub-tasks name each other by key.
 */
export const ANALYSIS_SCENARIO = {
  /** « Découpage » of the sample projects: the cheapest model and the lowest effort, so a real analysis costs little. */
  split: { agent: 'claude', model: 'haiku', effort: 'low' },
  analyses: [
    {
      project: 'Fournil',
      task: 'cmd-panier',
      trigger: 'created',
      verdict: 'autonomous',
      confidence: 0.94,
      reasons: ['Le périmètre tient dans un module et ses tests.', 'Aucune décision de produit n’est en suspens.'],
      files: ['src/panier.js', 'tests/panier.test.js'],
      subtasks: [
        {
          key: 'a',
          title: 'Ajouter et retirer une ligne',
          detail: 'Fonctions pures sur la liste des lignes, quantités entières positives.',
          doneCriterion: 'Les tests d’ajout, de retrait et de quantité nulle passent.',
          confidence: 0.97,
        },
        {
          key: 'b',
          title: 'Calculer le total',
          detail: 'Somme des prix par quantité, arrondie au centime.',
          doneCriterion: 'Le total d’un panier vide est zéro, celui d’un panier de trois lignes est exact.',
          confidence: 0.95,
          after: ['a'],
        },
        {
          key: 'c',
          title: 'Afficher le panier dans la page',
          detail: 'Liste des lignes avec un bouton de retrait et le total en pied.',
          doneCriterion: 'Un clic sur « Retirer » met la page à jour sans la recharger.',
          confidence: 0.94,
          after: ['b'],
        },
      ],
    },
    {
      project: 'Fournil',
      task: 'cmd-paiement',
      trigger: 'created',
      verdict: 'human',
      confidence: 0.61,
      reasons: ['Le prestataire de paiement n’est pas choisi.', 'Le retrait en boutique change le parcours.'],
      files: ['src/paiement.js'],
      subtasks: [
        {
          key: 'a',
          title: 'Choisir le prestataire',
          detail: 'Comparer les frais et le mode de paiement à la livraison.',
          doneCriterion: 'Un prestataire est retenu et son compte de test existe.',
          confidence: 0.42,
          questions: ['q1'],
        },
        {
          key: 'b',
          title: 'Page de paiement',
          detail: 'Formulaire, confirmation et message d’échec.',
          doneCriterion: 'Un paiement de test aboutit et un refus affiche son motif.',
          confidence: 0.71,
          after: ['a'],
          questions: ['q1'],
        },
      ],
      questions: [
        {
          key: 'q1',
          kind: 'question',
          text: 'Quel prestataire de paiement utiliser ?',
          options: [
            { label: 'Prestataire A', detail: 'Frais fixes, intégration par formulaire hébergé.', proposed: true },
            { label: 'Prestataire B', detail: 'Frais au pourcentage, intégration par API.', proposed: false },
            {
              label: 'Paiement au retrait',
              detail: 'Aucun prestataire : le client paie en boutique.',
              proposed: false,
            },
          ],
          blocks: ['a', 'b'],
        },
      ],
    },
    {
      project: 'Fournil',
      task: 'tour-pdf',
      trigger: 'dependency-done',
      verdict: 'prerequisite',
      confidence: 0.9,
      reasons: ['L’export lit le regroupement par quartier et la carte, qui ne sont pas terminés.'],
      files: ['src/export-tournee.js'],
      dependsOn: ['tour-quartiers', 'tour-carte'],
      subtasks: [
        {
          key: 'a',
          title: 'Gabarit du PDF',
          detail: 'Une page par quartier, la carte en en-tête.',
          doneCriterion: 'Un PDF de test de trois quartiers s’ouvre sans erreur.',
          confidence: 0.9,
        },
      ],
    },
    {
      project: 'Fournil',
      task: 'libre-bandeau',
      trigger: 'created',
      verdict: 'autonomous',
      confidence: 0.99,
      reasons: ['Une faute de frappe dans un texte, sans effet ailleurs.'],
      files: ['src/accueil.html'],
      validated: true,
      subtasks: [
        {
          key: 'a',
          title: 'Corriger le bandeau',
          detail: 'Remplacer le mot fautif dans le texte du bandeau.',
          doneCriterion: 'Le bandeau s’affiche sans la faute.',
          confidence: 0.99,
        },
      ],
    },
    {
      project: 'Fournil',
      task: 'cmd-courriel',
      trigger: 'manual',
      failed: 'La réponse de l’agent n’était pas un JSON valide.',
    },
    {
      project: 'Potager',
      task: 'semis-liste',
      trigger: 'created',
      verdict: 'autonomous',
      confidence: 0.92,
      reasons: ['La table des régions existe déjà.'],
      files: ['src/semis.js'],
      subtasks: [
        {
          key: 'a',
          title: 'Liste des semis du mois',
          detail: 'Filtrer la table par région et par mois courant.',
          doneCriterion: 'Chaque mois affiche au moins un semis pour chaque région.',
          confidence: 0.92,
        },
      ],
      correction: {
        verdict: 'human',
        note: 'Je veux relire la table des régions avant qu’on s’appuie dessus.',
      },
    },
    {
      project: 'Potager',
      task: 'semis-rappels',
      trigger: 'created',
      verdict: 'autonomous',
      confidence: 0.83,
      reasons: ['Le jour d’envoi du rappel reste à fixer.'],
      files: ['src/rappels.js'],
      subtasks: [
        {
          key: 'a',
          title: 'Planifier le rappel hebdomadaire',
          detail: 'Une tâche récurrente qui lit la liste des semis du mois.',
          doneCriterion: 'Le rappel part le jour choisi, avec la liste du mois.',
          confidence: 0.83,
          questions: ['q1'],
        },
      ],
      questions: [
        {
          key: 'q1',
          kind: 'question',
          text: 'Quel jour envoyer le rappel hebdomadaire ?',
          options: [
            { label: 'Lundi matin', detail: 'Pour préparer la semaine.', proposed: true },
            { label: 'Samedi matin', detail: 'Pour semer le week-end.', proposed: false },
          ],
          blocks: ['a'],
        },
      ],
      answered: { q1: { answer: 'Samedi matin', note: null } },
    },
  ],
};

const sampleTasks = (db) => {
  const projects = new Map(db.listProjects().map((project) => [project.name, project]));
  const tasks = db.listTasks();
  const found = [];
  for (const spec of SCENARIO.projects) {
    const project = projects.get(spec.name);
    if (project === undefined) continue;
    for (const task of spec.tasks) {
      const row = tasks.find((candidate) => candidate.projectId === project.id && candidate.text === task.text);
      if (row !== undefined) found.push({ project: spec.name, key: task.key, task: row });
    }
  }
  return found;
};

/** What an earlier --add-analyses wrote on the tasks of ANALYSIS_SCENARIO, and the decisions taken on them since. */
function removeInventedAnalyses(db) {
  const sql = db.connection;
  const touched = (sample) =>
    ANALYSIS_SCENARIO.analyses.some((entry) => entry.project === sample.project && entry.task === sample.key);
  for (const { task } of sampleTasks(db).filter(touched)) {
    const running = sql
      .prepare(`SELECT COUNT(*) AS n FROM task_analyses WHERE task_id = ? AND status IN ('queued', 'running')`)
      .get(task.id).n;
    if (running > 0) {
      throw new Refusal(`une analyse attend ou tourne sur « ${task.text} » : laissez-la finir, puis relancez`);
    }
    sql
      .prepare(
        `DELETE FROM subtask_prerequisites WHERE subtask_id IN (SELECT id FROM task_subtasks WHERE task_id = ?)
         OR (kind = 'question' AND ref IN (SELECT id FROM task_questions WHERE task_id = ?))`,
      )
      .run(task.id, task.id);
    sql.prepare('DELETE FROM task_questions WHERE task_id = ?').run(task.id);
    sql.prepare('DELETE FROM task_subtasks WHERE task_id = ?').run(task.id);
    sql.prepare('DELETE FROM task_analyses WHERE task_id = ?').run(task.id);
    sql
      .prepare(
        `DELETE FROM task_events WHERE task_id = ? AND (kind IN ('validated', 'dependency-refused')
         OR (kind = 'note' AND text LIKE 'Réponse à « %'))`,
      )
      .run(task.id);
    sql.prepare('UPDATE tasks SET validated_at = NULL WHERE id = ?').run(task.id);
  }
}

/** Writes ANALYSIS_SCENARIO into an open database; the modules are loaded by the caller, once the environment is set. */
function insertInventedAnalyses(db, { TaskAnalysisStore, taskVersion }) {
  const counts = { projects: 0, analyses: 0, failed: 0, subtasks: 0, questions: 0, corrections: 0 };
  const store = new TaskAnalysisStore(db);
  const waitingNow = () =>
    db.connection.prepare(`SELECT COUNT(*) AS n FROM task_analyses WHERE status IN ('queued', 'running')`).get().n;
  removeInventedAnalyses(db);
  const waitingBefore = waitingNow();
  for (const project of db.listProjects()) {
    if (!SCENARIO.projects.some((spec) => spec.name === project.name)) continue;
    const current = project.automationSettings;
    db.setProjectAutomationSettings(project.id, { ...current, split: { ...ANALYSIS_SCENARIO.split } });
    counts.projects += 1;
  }
  const samples = sampleTasks(db);
  const taskOf = (projectName, key) => {
    const found = samples.find((sample) => sample.project === projectName && sample.key === key);
    if (found === undefined)
      throw new Refusal(`ANALYSIS_SCENARIO : tâche d'exemple « ${projectName} / ${key} » absente`);
    return db.getTask(found.task.id);
  };
  for (const entry of ANALYSIS_SCENARIO.analyses) {
    const task = taskOf(entry.project, entry.task);
    const project = db.getProject(task.projectId);
    const analysis = store.enqueue(task.id, entry.trigger);
    store.start(analysis.id, { version: taskVersion(task.text), ...ANALYSIS_SCENARIO.split });
    if (entry.failed !== undefined) {
      store.close(analysis.id, 'failed', entry.failed);
      counts.failed += 1;
      continue;
    }
    const result = {
      verdict: entry.verdict,
      confidence: entry.confidence,
      reasons: entry.reasons,
      files: entry.files,
      subtasks: entry.subtasks.map((subtask) => ({ after: [], questions: [], ...subtask })),
      questions: entry.questions ?? [],
      dependsOn: (entry.dependsOn ?? []).map((key) => taskOf(entry.project, key).id),
    };
    const applied = store.apply(task, store.get(analysis.id), result, {
      threshold: project.automationSettings.threshold,
      launch: project.automationSettings.launch,
    });
    counts.analyses += 1;
    counts.subtasks += applied.subtasks;
    counts.questions += applied.questions.length;
    for (const [key, decision] of Object.entries(entry.answered ?? {})) {
      const question = applied.questions.find(
        (candidate) => candidate.text === result.questions.find((q) => q.key === key).text,
      );
      store.markAnswered(question.id, decision.answer, decision.note);
      db.recordTaskEvent(task.id, 'note', `Réponse à « ${question.text.slice(0, 60)} » : ${decision.answer}.`);
    }
    if (entry.validated) {
      db.updateTask(task.id, { validatedAt: Date.now() });
      db.recordTaskEvent(task.id, 'validated', 'Tâche validée.');
    }
    if (entry.correction !== undefined) {
      store.recordCorrection(task.id, entry.correction.verdict, entry.correction.note, []);
      counts.corrections += 1;
    }
  }
  // The instance would call an agent for a queued analysis: this option leaves none, whatever the scenario says.
  const added = waitingNow() - waitingBefore;
  if (added > 0) throw new Refusal(`${added} analyse(s) en file ou en cours écrite(s) : rien n'est écrit`);
  return counts;
}

/**
 * Sets « Découpage » of the sample projects to the cheapest model and the lowest effort, and adds ANALYSIS_SCENARIO to
 * the existing test base, replacing what an earlier call added. Same write rules as addSessions: one IMMEDIATE
 * transaction, tried again when the instance holds the lock. The instance may be running; it shows the rows at its
 * next read of the tasks.
 */
export async function addAnalyses({ dataDir }, home = homedir()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  if (!existsSync(join(target, MARKER)) || !existsSync(join(target, 'cerebro.db'))) {
    throw new Refusal(`${target} n'est pas une base de test (pas de ${MARKER}) : reconstruisez-la d'abord`);
  }
  for (let attempt = 1; ; attempt += 1) {
    let db;
    try {
      db = await openDatabase(target);
      const modules = await import(new URL('../server/task-analysis-store.ts', import.meta.url).href);
      return { dataDir: target, ...db.transaction(() => insertInventedAnalyses(db, modules), 'IMMEDIATE') };
    } catch (error) {
      if (!isLocked(error) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      db?.close();
    }
  }
}

async function main() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const say = (line) => console.log(`[refonte] ${line}`);
    if (options.addCaps) {
      const set = await addCaps(options);
      say(`plafonds bas posés dans ${set.dataDir}`);
      say(
        `  ${LOW_CAPS.maxSessions} session à la fois pour la machine (scheduler.json), ${LOW_CAPS.parallel} par projet (${set.projects} projets)`,
      );
      return;
    }
    if (options.addAnalyses) {
      const added = await addAnalyses(options);
      say(`analyses inventées ajoutées dans ${added.dataDir}`);
      say(
        `  « Découpage » réglé sur ${ANALYSIS_SCENARIO.split.model}, effort ${ANALYSIS_SCENARIO.split.effort}, pour ${added.projects} projets d’exemple`,
      );
      say(
        `  ${added.analyses} analyses terminées, ${added.failed} échouée, ${added.subtasks} sous-tâches, ${added.questions} questions, ${added.corrections} correction ; aucune analyse en file ni en cours`,
      );
      return;
    }
    if (options.addSessions) {
      const added = await addSessions(options);
      say(`sessions inventées ajoutées dans ${added.dataDir}`);
      say(
        `  ${added.sessions} sessions, ${added.subtasks} sous-tâches, ${added.reports} rapport de review (${added.findings} findings), ${added.runs} exécutions d’epic, ${added.pipelines} surveillances de pipeline terminées`,
      );
      say(
        '  aucun processus derrière les sessions : le serveur les ferme à son démarrage, relancez cette commande après un redémarrage',
      );
      say(
        '  pipeline-watches.json n’est relu qu’au démarrage de l’instance : redémarrez-la, puis relancez cette commande pour voir les surveillances terminées',
      );
      return;
    }
    const result = await rebuild(options);
    say(`base de test recréée dans ${result.dataDir}`);
    say(
      `  ${result.projects} projets, ${result.epics} epics, ${result.tasks} tâches, ${result.dependencies} dépendances, ${result.todos} todos`,
    );
    say('  dépôts jetables dans repos/ ; aucun projet ne pointe vers un dossier réel');
    say(`  plafonds bas : ${LOW_CAPS.maxSessions} session à la fois pour la machine, ${LOW_CAPS.parallel} par projet`);
    say(
      result.calendar
        ? '  env : URL de l’agenda reprise de ~/.cerebro/env, aucun jeton Slack'
        : '  env : absent (pas d’URL d’agenda dans ~/.cerebro/env), aucun jeton Slack',
    );
  } catch (error) {
    console.error(
      error instanceof Refusal ? `[refonte] refus : ${error.message}` : `[refonte] échec : ${error.message}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) await main();
