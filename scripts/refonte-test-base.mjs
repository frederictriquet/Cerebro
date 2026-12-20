#!/usr/bin/env node
// Rebuilds the data of the refonte test instance from nothing, never in place. [SPEC-DEV-5]
//   node scripts/refonte-test-base.mjs [--yes] [--data-dir <directory>] [--port <n>]
// It deletes ~/.cerebro-refonte (after a confirmation, or with --yes), creates a fresh database with the code of this
// worktree, then fills it with test projects that point at throwaway Git repositories under <data>/repos/, and with
// the epics, tasks and dependencies of SCENARIO below, which follow the structure of the mockups under invented names.
// It also writes <data>/env: no Slack token (two instances on one bot would each post the alerts and read the same
// threads), only CEREBRO_CALENDAR_ICS_URL, copied from ~/.cerebro/env, which is only read. The URL is never printed.
// The test instance holds no project that points at a real folder: its background tasks (automatic push, copy
// cleaning, scheduler) would act on it. Run it again after each change of server/db.ts.
// Not done yet: the low caps (one simultaneous session). They are columns and settings of [SPEC-PL-5], which the
// schema does not have before lot 5; the lot that adds them adds the call here.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
const USAGE = 'Usage : node scripts/refonte-test-base.mjs [--yes] [--data-dir <dossier>] [--port <n>]';

// Invented names only: no real project, person or channel. `after` lists the tasks to finish first (same project).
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
        { key: 'libre-arrosage', text: 'Rappel d’arrosage les jours de canicule' },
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

/** The flags: --yes skips the confirmation, --data-dir and --port exist for the tests. */
export function parseArguments(argv, home = homedir()) {
  const options = { dataDir: refonteDataDirectory(home), port: REFONTE_PORT, yes: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--yes') {
      options.yes = true;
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
    for (const spec_ of spec.tasks) {
      if (spec_.after === undefined) continue;
      db.setTaskDependencies(
        tasks.get(spec_.key).id,
        spec_.after.map((key) => lookup(tasks, key, spec.name).id),
      );
      counts.dependencies += spec_.after.length;
    }
    if (spec.paused) db.setProjectPaused(project.id, true);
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
  } finally {
    db.close();
  }
  return { dataDir: target, calendar: writeTestEnvironment(target, home), ...counts };
}

async function main() {
  try {
    const result = await rebuild(parseArguments(process.argv.slice(2)));
    const say = (line) => console.log(`[refonte] ${line}`);
    say(`base de test recréée dans ${result.dataDir}`);
    say(
      `  ${result.projects} projets, ${result.epics} epics, ${result.tasks} tâches, ${result.dependencies} dépendances, ${result.todos} todos`,
    );
    say('  dépôts jetables dans repos/ ; aucun projet ne pointe vers un dossier réel');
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
