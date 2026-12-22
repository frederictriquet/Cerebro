#!/usr/bin/env node
// Rebuilds the data of the refonte test instance from nothing, never in place. [SPEC-DEV-5]
//   node scripts/refonte-test-base.mjs [--yes] [--data-dir <directory>] [--port <n>]
//   node scripts/refonte-test-base.mjs --add-sessions [--data-dir <directory>]
//   node scripts/refonte-test-base.mjs --add-analyses [--data-dir <directory>]
//   node scripts/refonte-test-base.mjs --add-planning [--data-dir <directory>]
//   node scripts/refonte-test-base.mjs --add-topics [--data-dir <directory>]
//   node scripts/refonte-test-base.mjs --add-copies [--data-dir <directory>]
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
// --add-planning does not rebuild either: it adds invented scheduled items to the Agenda ([SPEC-AG-11], see
// PLANNING_SCENARIO): templates (daily, weekly, once) with the runs they already had, a task and two command tasks at an
// hour, an epic given to a session at an hour. It replaces what an earlier call added. Every item is enabled, so the
// option refuses to write unless the launches of the instance are held (`suspended` in scheduler.json, written by
// scripts/hold-launches.mjs): an item that is not held starts at its hour. The planned sessions come from
// --add-sessions, which must have run first.
// --add-topics does the same for the topics ([SPEC-TP-12], see TOPICS_SCENARIO): topics with their contributions of
// every source, syntheses, items « À classer » with a proposal, batches, meeting notes and subscriptions of the sample
// sessions. It refuses to write unless the batches are held (`held` in topics.json, written by scripts/hold-launches.mjs):
// a contribution that waits is sent to an agent otherwise. Run --add-sessions first.
// --add-copies lends an isolated working copy to seven of the sample sessions ([SPEC-UI-8], see COPY_SCENARIO): real
// git worktrees under <data>/repos/copies/ with commits and uncommitted files, one of them conflicting with master, so
// that the Git space has copies to show. Run --add-sessions first, and again before this option after a restart: the
// next --add-sessions puts the shared workspaces back.
// The low caps (one simultaneous session) are written by the rebuild and by --add-caps, which sets them on an existing
// base: maxSessions 1 in scheduler.json (the other keys of the file are kept, an unreadable file is refused) and
// `parallel` 1 in the planning settings of every project (the other settings are kept). scripts/hold-launches.mjs takes
// the machine cap back to 0 when the instance must start nothing.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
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
import { dirname, join } from 'node:path';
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
  '        node scripts/refonte-test-base.mjs --add-planning [--data-dir <dossier>]\n' +
  '        node scripts/refonte-test-base.mjs --add-topics [--data-dir <dossier>]\n' +
  '        node scripts/refonte-test-base.mjs --add-copies [--data-dir <dossier>]\n' +
  '        node scripts/refonte-test-base.mjs --add-caps [--data-dir <dossier>]';

// Invented names only: no real project, person or channel. `after` lists the tasks to finish first (same project);
// `afterOther` lists tasks of another project of the machine, as { project, key } ([SPEC-DP-2]).
export const SCENARIO = {
  projects: [
    {
      name: 'Fournil',
      slug: 'fournil',
      color: '#e25c6a',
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
        {
          key: 'cmd-suivi',
          epic: 'commandes',
          text: 'Suivi de la livraison pour le client',
          after: ['cmd-courriel'],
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
        {
          key: 'fiche-photos',
          epic: 'fiches',
          text: 'Photos : import et recadrage',
          after: ['fiche-gabarit'],
          afterOther: [{ project: 'Potager', key: 'libre-photos' }],
        },
        { key: 'libre-bandeau', text: 'Corriger la faute dans le bandeau d’accueil' },
        { key: 'libre-vitrine', text: 'Remplacer la photo de la vitrine', dueDate: '2027-01-12' },
        { key: 'libre-cache', text: 'Mettre en cache la liste des produits' },
      ],
    },
    {
      name: 'Potager',
      slug: 'potager',
      color: '#3ecf8e',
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
        { key: 'libre-photos', text: 'Banque de photos des légumes, partagée avec d’autres projets' },
      ],
    },
    {
      name: 'Cadran',
      slug: 'cadran',
      color: '#5ea2d8',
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
      model: 'sonnet',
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
      model: 'gpt-5.5',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
        ['Formulaire de carte', 'done', 'Numéro, échéance et code, vérifiés avant l’envoi'],
        ['Page de confirmation', 'in_progress', 'Récapitulatif de la commande et courriel de confirmation'],
        ['Gestion des erreurs', 'todo'],
      ],
    },
    {
      key: 'tour-distance',
      project: 'Fournil',
      agent: 'claude',
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
      model: 'opus',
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
    addPlanning: false,
    addTopics: false,
    addCaps: false,
    addCopies: false,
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
    if (flag === '--add-planning') {
      options.addPlanning = true;
      continue;
    }
    if (flag === '--add-topics') {
      options.addTopics = true;
      continue;
    }
    if (flag === '--add-caps') {
      options.addCaps = true;
      continue;
    }
    if (flag === '--add-copies') {
      options.addCopies = true;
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
    // The tabs and the dots of the screens carry the color of their project, as the mockups do.
    db.updateProject(project.id, { color: spec.color });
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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * [SPEC-AG-11] Invented scheduled items for the Agenda, the Pipeline and the mobile home, added by --add-planning.
 * `project`, `epic` and `task` are names and keys of SCENARIO, `session` a key of SESSION_SCENARIO (run --add-sessions
 * first), `command` a key of `commands`. `at` is `{ day, time }` (days from today, local hour) or `{ inHours }`; a task
 * or an epic is planned once, so only templates carry a `history` (the runs the item already had, the most recent
 * last). Each entry goes through parseItemInput, as an item typed in the editor would.
 */
export const PLANNING_SCENARIO = {
  // Commands of a project that only exit 0: a command task of the scenario never touches anything when it is launched.
  commands: [
    {
      key: 'sauvegarde',
      project: 'Fournil',
      name: 'Sauvegarde des commandes',
      task: 'Sauvegarder la base des commandes',
    },
    { key: 'purge', project: 'Potager', name: 'Purge des journaux d’arrosage', task: 'Purger les journaux d’arrosage' },
  ],
  items: [
    {
      key: 'revue',
      kind: 'template',
      project: 'Fournil',
      title: 'Relire les commandes du matin',
      instructions: 'Lire les commandes arrivées cette nuit et signaler celles qui n’ont pas de créneau de retrait.',
      recurrence: { kind: 'daily', time: '08:30', end: null },
      maxMinutes: 30,
      execution: { type: 'new-session' },
      history: ['succeeded', 'succeeded', 'failed', 'succeeded', 'missed'],
    },
    {
      key: 'point',
      kind: 'template',
      project: 'Potager',
      title: 'Point hebdomadaire des semis',
      instructions: 'Résumer ce qui a été semé cette semaine et ce qui reste à semer.',
      recurrence: { kind: 'weekly', time: '09:00', days: [1], end: null },
      maxMinutes: 45,
      session: 'planches',
      history: ['succeeded', 'skipped'],
    },
    {
      key: 'certificat',
      kind: 'template',
      project: 'Cadran',
      title: 'Renouveler le certificat du site',
      instructions: 'Vérifier la date d’expiration du certificat et préparer son renouvellement.',
      recurrence: { kind: 'once', at: { day: 1, time: '10:00' } },
      maxMinutes: null,
      execution: { type: 'new-session', agent: 'claude', model: 'haiku', effort: 'low' },
    },
    {
      key: 'resume',
      kind: 'template',
      project: 'Fournil',
      title: 'Résumé des ventes de la journée',
      instructions: 'Résumer les commandes retirées aujourd’hui et les produits les plus demandés.',
      recurrence: { kind: 'once', at: { inHours: 3 } },
      maxMinutes: 20,
      execution: { type: 'new-session' },
    },
    {
      key: 'panier',
      kind: 'task',
      project: 'Fournil',
      task: 'cmd-panier',
      recurrence: { kind: 'once', at: { day: 1, time: '14:00' } },
    },
    {
      key: 'sauvegarde',
      kind: 'task',
      command: 'sauvegarde',
      recurrence: { kind: 'once', at: { inHours: 5 } },
    },
    {
      key: 'purge',
      kind: 'task',
      command: 'purge',
      recurrence: { kind: 'once', at: { day: 2, time: '21:00' } },
    },
    {
      key: 'fiches',
      kind: 'epic',
      project: 'Fournil',
      epic: 'fiches',
      recurrence: { kind: 'once', at: { day: 1, time: '18:30' } },
      session: 'levain',
    },
  ],
};

const RUN_REASON = {
  failed: 'Session sortie avec le code 1',
  missed: 'Machine en veille : le rattrapage est décoché',
};

/** `at` of a scenario entry as a time: a day from today at a local hour, or some hours from now. */
function planningTime(at, now) {
  if (at.inHours !== undefined) return now + at.inHours * HOUR;
  const [hour, minute] = at.time.split(':').map(Number);
  const date = new Date(now);
  date.setDate(date.getDate() + at.day);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

/** The scheduler.json of the data directory as an object: a file that cannot be read is refused, never guessed. */
function readSchedulerFile(target) {
  const file = join(target, 'scheduler.json');
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('un objet est attendu');
    return value;
  } catch (error) {
    throw new Refusal(`scheduler.json est illisible (${error.message}) : corrigez-le ou supprimez-le`);
  }
}

/** The tasks and the epic an entry of PLANNING_SCENARIO names, looked up in the base. */
function planningTargets(db) {
  const projects = new Map(db.listProjects().map((project) => [project.name, project]));
  const samples = sampleTasks(db);
  const epics = db.listEpics();
  const tasks = db.listTasks();
  const commandTask = (key) => {
    const spec = PLANNING_SCENARIO.commands.find((candidate) => candidate.key === key);
    const project = projects.get(spec.project);
    return tasks.find((task) => task.projectId === project?.id && task.text === spec.task) ?? null;
  };
  return {
    projects,
    template: (spec) => (spec.kind !== 'template' ? null : (projects.get(spec.project) ?? null)),
    task: (spec) =>
      spec.kind !== 'task'
        ? null
        : spec.command !== undefined
          ? commandTask(spec.command)
          : (samples.find((sample) => sample.project === spec.project && sample.key === spec.task)?.task ?? null),
    epic: (spec) => {
      if (spec.kind !== 'epic') return null;
      const owner = projects.get(spec.project);
      const title = SCENARIO.projects
        .find((project) => project.name === spec.project)
        ?.epics.find((epic) => epic.key === spec.epic)?.title;
      return epics.find((epic) => epic.projectId === owner?.id && epic.title === title) ?? null;
    },
    commandTask,
  };
}

/** What an earlier --add-planning wrote: the items of the scenario (their runs go with them), the command tasks. */
function removeInventedPlanning(db, store) {
  const targets = planningTargets(db);
  for (const item of store.listItems()) {
    const spec = PLANNING_SCENARIO.items.find((candidate) => {
      if (item.kind === 'template')
        return item.title === candidate.title && item.projectId === targets.template(candidate)?.id;
      if (item.kind === 'task') return item.taskId === targets.task(candidate)?.id;
      return item.epicId === targets.epic(candidate)?.id;
    });
    if (spec !== undefined) store.deleteItem(item.id);
  }
  for (const spec of PLANNING_SCENARIO.commands) {
    const task = targets.commandTask(spec.key);
    if (task !== null) db.deleteTask(task.id);
    db.connection
      .prepare(`DELETE FROM project_commands WHERE project_id = ? AND json_extract(data, '$.name') = ?`)
      .run(targets.projects.get(spec.project)?.id ?? '', spec.name);
  }
}

/** Writes PLANNING_SCENARIO into an open database; the modules are loaded by the caller, once the environment is set. */
function insertInventedPlanning(db, { ScheduledStore, parseItemInput, previousOccurrence }, now) {
  const store = new ScheduledStore(db);
  const counts = { commandTasks: 0, items: 0, runs: 0, templates: 0, tasks: 0, epics: 0 };
  removeInventedPlanning(db, store);
  const projects = new Map(db.listProjects().map((project) => [project.name, project]));
  for (const spec of PLANNING_SCENARIO.commands) {
    const project = lookup(projects, spec.project, `PLANNING_SCENARIO (${spec.key})`);
    const command = {
      id: randomUUID(),
      projectId: project.id,
      name: spec.name,
      executable: '/usr/bin/true',
      args: [],
      cwd: '.',
      timeoutSeconds: 60,
    };
    db.connection
      .prepare('INSERT INTO project_commands VALUES (?, ?, ?)')
      .run(command.id, project.id, JSON.stringify(command));
    db.createTask(project.id, spec.task, null, null, {
      type: 'command',
      commandId: command.id,
      completion: 'exit-zero',
    });
    counts.commandTasks += 1;
  }
  const targets = planningTargets(db);
  for (const spec of PLANNING_SCENARIO.items) {
    const where = `PLANNING_SCENARIO (${spec.key})`;
    const raw = {
      kind: spec.kind,
      recurrence:
        spec.recurrence.kind === 'once' ? { kind: 'once', at: planningTime(spec.recurrence.at, now) } : spec.recurrence,
    };
    if (spec.kind === 'template') {
      Object.assign(raw, {
        projectId: lookup(projects, spec.project, where).id,
        title: spec.title,
        instructions: spec.instructions,
        maxMinutes: spec.maxMinutes,
        execution: spec.execution,
      });
    } else {
      const target = spec.kind === 'task' ? targets.task(spec) : targets.epic(spec);
      if (target === null)
        throw new Refusal(`${where} : la ${spec.kind === 'task' ? 'tâche' : 'l’epic'} d'exemple est absent(e)`);
      Object.assign(raw, spec.kind === 'task' ? { taskId: target.id } : { epicId: target.id });
    }
    if (spec.session !== undefined) {
      const sessionId = `${SESSION_PREFIX}${spec.session}`;
      if (db.getSession(sessionId) === null)
        throw new Refusal(
          `${where} : la session d'exemple « ${sessionId} » est absente : lancez d'abord --add-sessions`,
        );
      raw.execution = { type: 'imposed-session', sessionId };
    }
    const input = parseItemInput(raw);
    if ('error' in input) throw new Refusal(`${where} : ${input.error}`);
    const item = store.createItem(input, now - 21 * DAY);
    counts.items += 1;
    counts[`${spec.kind}s`] += 1;
    // The runs the item already had: its latest occurrences before now, the oldest first.
    const due = [];
    for (let before = now; due.length < (spec.history?.length ?? 0);) {
      const at = previousOccurrence(spec.recurrence, before - 1, now - 21 * DAY);
      if (at === null) throw new Refusal(`${where} : moins de ${spec.history.length} occurrences avant maintenant`);
      due.unshift(at);
      before = at;
    }
    due.forEach((dueAt, index) => {
      const status = spec.history[index];
      const run = store.insertRun({
        itemId: item.id,
        dueAt,
        originalDueAt: dueAt,
        status,
        reason: RUN_REASON[status] ?? null,
        finishedAt: status === 'skipped' || status === 'missed' ? dueAt : dueAt + 6 * 60_000,
      });
      if (status === 'succeeded' || status === 'failed')
        store.updateRun(run.id, {
          startedAt: dueAt + 2_000,
          ...(status === 'succeeded' ? { summary: 'Terminé : rien à signaler.' } : {}),
        });
      counts.runs += 1;
    });
  }
  return counts;
}

/**
 * Adds PLANNING_SCENARIO to the existing test base, replacing what an earlier call added: scheduled items with the runs
 * they had, and the two command tasks they plan. Same write rules as addSessions (one IMMEDIATE transaction, tried again
 * when the instance holds the lock). Refused, writing nothing, unless the launches of the instance are held
 * (`suspended` in scheduler.json, see scripts/hold-launches.mjs): an enabled item starts at its hour otherwise.
 */
export async function addPlanning({ dataDir }, home = homedir(), now = Date.now()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  if (!existsSync(join(target, MARKER)) || !existsSync(join(target, 'cerebro.db'))) {
    throw new Refusal(`${target} n'est pas une base de test (pas de ${MARKER}) : reconstruisez-la d'abord`);
  }
  if (readSchedulerFile(target).suspended !== true) {
    throw new Refusal(
      `le lancement automatique n'est pas suspendu (${join(target, 'scheduler.json')}) : les éléments planifiés partiraient seuls à leur heure ; lancez scripts/hold-launches.mjs d'abord`,
    );
  }
  for (let attempt = 1; ; attempt += 1) {
    let db;
    try {
      db = await openDatabase(target);
      const modules = {
        ...(await import(new URL('../server/scheduled-store.ts', import.meta.url).href)),
        ...(await import(new URL('../shared/scheduled.ts', import.meta.url).href)),
        ...(await import(new URL('../shared/recurrence.ts', import.meta.url).href)),
      };
      return { dataDir: target, ...db.transaction(() => insertInventedPlanning(db, modules, now), 'IMMEDIATE') };
    } catch (error) {
      if (!isLocked(error) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      db?.close();
    }
  }
}

/**
 * [SPEC-TP-12] Invented topics for the Topics space, the sessions' subscriptions and the Collecte et classement panel,
 * added by --add-topics: six topics (one archived, one not followed, one without project), their contributions of every
 * source, three syntheses, items « À classer » with a proposal and a nearest topic, three batches, two meeting notes and
 * two subscriptions of the sample sessions. Nothing here calls an agent: the rows are written through the store and the
 * option refuses to write unless the batches are held (`held` in topics.json). `ageHours` counts back from now; the
 * references of a contribution are `demo-<key>`, so that a later call finds them again.
 */
export const TOPICS_SCENARIO = {
  topics: [
    {
      key: 'commandes',
      title: 'Commandes en ligne et créneaux de retrait',
      project: 'Fournil',
      keywords: ['commande', 'retrait', 'créneau'],
      description: 'Le client choisit un créneau de retrait ; la boulangerie voit les commandes du jour.',
      sources: [
        { kind: 'slack', ref: 'commandes-fournil' },
        { kind: 'branch', ref: 'feature/commandes' },
        { kind: 'meeting', ref: 'demo-revue-hebdo' },
      ],
      seenHoursAgo: 24,
    },
    {
      key: 'tournees',
      title: 'Tournées de livraison',
      project: 'Fournil',
      keywords: ['tournée', 'carte', 'quartier'],
      description: 'Regrouper les commandes du jour par quartier et les afficher sur une carte.',
      sources: [{ kind: 'file', ref: 'src/tournees.ts' }],
      seenHoursAgo: 6,
    },
    {
      key: 'semis',
      title: 'Calendrier des semis',
      project: 'Potager',
      keywords: ['semis', 'région'],
      seenHoursAgo: 48,
    },
    { key: 'fuseau', title: 'Changement de fuseau horaire en voyage', project: 'Cadran', followed: false },
    { key: 'charte', title: 'Charte graphique de la boutique', project: null },
    { key: 'vitrine', title: 'Ancien chantier du site vitrine', project: 'Fournil', archived: true },
  ],
  // `mode` is how the contribution joined its topic; a contribution without `topic` waits in « À classer ».
  items: [
    {
      key: 'c1',
      topic: 'commandes',
      source: 'slack',
      mode: 'thread',
      author: 'Camille',
      ageHours: 96,
      url: 'https://chat.example.test/archives/C1/p1',
      text: 'Le client doit voir les créneaux restants avant de payer, pas après.',
    },
    {
      key: 'c2',
      topic: 'commandes',
      source: 'prompt',
      mode: 'session',
      ageHours: 72,
      text: 'Ajoute le choix du créneau de retrait à la page de paiement.',
    },
    {
      key: 'c3',
      topic: 'commandes',
      source: 'turn',
      mode: 'session',
      ageHours: 71,
      text: 'Le créneau est choisi et enregistré ; reste le cas d’un créneau complet entre le choix et le paiement.',
    },
    {
      key: 'c4',
      topic: 'commandes',
      source: 'ci',
      mode: 'branch',
      ageHours: 48,
      url: 'https://ci.example.test/pipelines/12',
      text: 'Pipeline feature/commandes : 2 échecs sur le test des créneaux complets.',
    },
    {
      key: 'c5',
      topic: 'commandes',
      source: 'meeting',
      mode: 'meeting',
      ageHours: 6,
      ref: 'demo-revue-hebdo',
      author: 'Équipe',
      text: 'Revue hebdomadaire : les créneaux du samedi partent en premier, prévoir un plafond par créneau.',
    },
    {
      key: 'c6',
      topic: 'commandes',
      source: 'slack',
      mode: 'thread',
      author: 'Luc',
      ageHours: 1,
      text: 'Un plafond de 12 commandes par créneau suffit pour le samedi.',
    },
    {
      key: 't1',
      topic: 'tournees',
      source: 'file',
      mode: 'file',
      ageHours: 30,
      text: 'src/tournees.ts : le regroupement par quartier ignore les adresses sans code postal.',
    },
    {
      key: 't2',
      topic: 'tournees',
      source: 'prompt',
      mode: 'manual',
      ageHours: 20,
      text: 'Compare deux façons de découper une tournée trop longue.',
    },
    {
      key: 's1',
      topic: 'semis',
      source: 'slack',
      mode: 'manual',
      author: 'Ana',
      ageHours: 100,
      text: 'Les semis de tomates se font à l’intérieur avant avril dans la région du nord.',
    },
    {
      key: 's2',
      topic: 'semis',
      source: 'prompt',
      mode: 'manual',
      ageHours: 90,
      text: 'Liste les semis du mois par région.',
    },
    {
      key: 'f1',
      topic: 'fuseau',
      source: 'prompt',
      mode: 'manual',
      ageHours: 200,
      text: 'Que fait l’alarme quand le fuseau change pendant un voyage ?',
    },
    {
      key: 'g1',
      topic: 'charte',
      source: 'slack',
      mode: 'manual',
      author: 'Luc',
      ageHours: 50,
      text: 'La charte impose un fond clair et une seule police sur tous les supports de la boutique.',
    },
    {
      key: 'v1',
      topic: 'vitrine',
      source: 'prompt',
      mode: 'manual',
      ageHours: 400,
      text: 'Ancien prompt sur la photo de la vitrine.',
    },
    {
      key: 'o1',
      project: 'Fournil',
      source: 'slack',
      author: 'Ana',
      ageHours: 2,
      text: 'Quelqu’un a-t-il la procédure de sauvegarde de la base des commandes ?',
    },
    {
      key: 'o2',
      project: 'Fournil',
      source: 'prompt',
      ageHours: 1.5,
      nearest: { topic: 'commandes', score: 0.52 },
      text: 'Compare les coûts des modèles par usage.',
    },
    { key: 'o3', source: 'meeting', ageHours: 1, text: 'Revue des coûts : à rediscuter.' },
  ],
  syntheses: [
    {
      topic: 'commandes',
      ageHours: 48,
      read: ['c1', 'c2'],
      text: 'Le chantier laisse le client choisir son créneau de retrait avant de payer.',
      decisions: [
        {
          id: 'D1',
          date: '2026-12-19',
          statement: 'Les créneaux restants s’affichent avant le paiement.',
          items: ['c1'],
        },
      ],
      questions: ['Que faire d’un créneau complet entre le choix et le paiement ?'],
    },
    {
      topic: 'commandes',
      ageHours: 1,
      read: ['c1', 'c2', 'c3', 'c4'],
      text: 'Le chantier laisse le client choisir son créneau de retrait avant de payer.\nLe choix est enregistré ; le cas d’un créneau complet échoue encore en intégration continue.',
      decisions: [
        {
          id: 'D1',
          date: '2026-12-19',
          statement: 'Les créneaux restants s’affichent avant le paiement.',
          items: ['c1'],
        },
        {
          id: 'D2',
          date: '2026-12-20',
          statement: 'Le choix du créneau est enregistré dès la page de paiement.',
          items: ['c2', 'c3'],
        },
      ],
      facts: [{ label: 'CI feature/commandes', text: '2 échecs sur le test des créneaux complets', items: ['c4'] }],
      questions: [
        'Que faire d’un créneau complet entre le choix et le paiement ?',
        'Faut-il un plafond de commandes par créneau ?',
      ],
      actions: [
        { kind: 'task', label: 'Corriger le test des créneaux complets' },
        { kind: 'subscribe', label: 'Abonner la session de revue' },
      ],
      added: [
        { kind: 'decision', ref: 'D2', text: 'Le choix du créneau est enregistré dès la page de paiement.' },
        { kind: 'fact', ref: 'CI feature/commandes', text: '2 échecs sur le test des créneaux complets' },
      ],
    },
    {
      topic: 'semis',
      ageHours: 80,
      read: ['s1', 's2'],
      text: 'Les semis de tomates se font à l’intérieur avant avril dans le nord.',
      decisions: [],
      questions: ['Faut-il un calendrier par région ou un seul calendrier avec des décalages ?'],
    },
  ],
  proposals: [
    {
      title: 'Choix des modèles par usage',
      project: 'Fournil',
      description: 'Inclut le modèle de chaque usage et son coût.',
      items: ['o2'],
      score: 0.8,
      ageHours: 0.5,
    },
  ],
  // Batches, the oldest first. Their duration is LOT_DURATION_MS, which tells them from the ones of the instance.
  lots: [
    { ageHours: 3, stats: { items: 5, byRule: 3, classified: 2, unclassified: 0, proposals: 0 } },
    { ageHours: 1, stats: { items: 4, byRule: 0, classified: 1, unclassified: 3, proposals: 1 } },
    { ageHours: 0.2, failed: 'quota atteint' },
  ],
  notes: [
    {
      key: 'demo-revue-hebdo',
      title: 'Revue hebdomadaire',
      startHoursAgo: 7,
      text: 'Les créneaux du samedi partent en premier.\nPrévoir un plafond par créneau.',
    },
    {
      key: 'demo-point-livraison',
      title: 'Point livraisons',
      startHoursAgo: 30,
      text: 'La carte des tournées manque pour le quartier du marché.',
    },
  ],
  // The sample sessions subscribed to a topic; `received` is the version of its synthesis they have already received.
  subscriptions: [
    { session: 'levain', topic: 'commandes', received: 1 },
    { session: 'planches', topic: 'semis', received: 1 },
  ],
};

/** A batch of TOPICS_SCENARIO lasts exactly this long; the batches of the instance never do. */
const LOT_DURATION_MS = 1_234;

/** The topics.json of the data directory as an object: a file that cannot be read is refused, never guessed. */
function readTopicsFile(target) {
  const file = join(target, 'topics.json');
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('un objet est attendu');
    return value;
  } catch (error) {
    throw new Refusal(`topics.json est illisible (${error.message}) : corrigez-le ou supprimez-le`);
  }
}

/**
 * What an earlier --add-topics wrote: its topics (with their contributions, syntheses and subscriptions), the waiting
 * contributions, the proposal and the batches. The meeting notes are written again by key, so they need no removal.
 */
function removeInventedTopics(db) {
  const sql = db.connection;
  const projects = new Map(db.listProjects().map((project) => [project.name, project.id]));
  const ids = sql.prepare('SELECT id, title, project_id FROM topics').all();
  for (const spec of TOPICS_SCENARIO.topics) {
    const projectId = spec.project === null ? null : (projects.get(spec.project) ?? '');
    for (const row of ids.filter((topic) => topic.title === spec.title && topic.project_id === projectId))
      sql.prepare('DELETE FROM topics WHERE id = ?').run(row.id);
  }
  sql.prepare(`DELETE FROM topic_items WHERE source_ref LIKE 'demo-%'`).run();
  for (const proposal of TOPICS_SCENARIO.proposals)
    sql.prepare('DELETE FROM topic_proposals WHERE title = ?').run(proposal.title);
  sql.prepare('DELETE FROM topic_lots WHERE finished_at - started_at = ?').run(LOT_DURATION_MS);
}

/** Writes TOPICS_SCENARIO into an open database; the modules are loaded by the caller, once the environment is set. */
function insertInventedTopics(db, { TopicStore }, now) {
  const store = new TopicStore(db);
  const counts = { topics: 0, items: 0, syntheses: 0, proposals: 0, lots: 0, notes: 0, subscriptions: 0 };
  removeInventedTopics(db);
  const projects = new Map(db.listProjects().map((project) => [project.name, project]));
  const ago = (hours) => now - Math.round(hours * 3_600_000);
  const projectOf = (name, where) => (name === null ? null : lookup(projects, name, where).id);
  const topics = new Map();
  for (const spec of TOPICS_SCENARIO.topics) {
    const projectId = projectOf(spec.project, `TOPICS_SCENARIO (${spec.key})`);
    const topic = store.createTopic(
      {
        title: spec.title,
        projectId,
        keywords: spec.keywords ?? [],
        description: spec.description ?? '',
        sources: spec.sources ?? [],
        followed: spec.followed,
      },
      ago(24 * 30),
    );
    if (spec.archived) store.updateTopic(topic.id, { status: 'archived' }, ago(24 * 10));
    topics.set(spec.key, topic);
    counts.topics += 1;
  }
  const items = new Map();
  for (const spec of TOPICS_SCENARIO.items) {
    const topic = spec.topic === undefined ? null : topics.get(spec.topic);
    const { item } = store.addItem(
      {
        source: spec.source,
        sourceRef: spec.ref ?? `demo-${spec.key}`,
        projectId: topic === null ? projectOf(spec.project ?? null, spec.key) : topic.projectId,
        author: spec.author ?? null,
        text: spec.text,
        url: spec.url ?? null,
        occurredAt: ago(spec.ageHours),
        topicId: topic?.id ?? null,
        attachMode: topic === null ? null : spec.mode,
      },
      ago(spec.ageHours),
    );
    if (spec.nearest !== undefined) store.setNearest(item.id, topics.get(spec.nearest.topic).id, spec.nearest.score);
    items.set(spec.key, item);
    counts.items += 1;
  }
  for (const spec of TOPICS_SCENARIO.topics) {
    if (spec.seenHoursAgo !== undefined) store.markSeen(topics.get(spec.key).id, ago(spec.seenHoursAgo));
  }
  for (const spec of TOPICS_SCENARIO.syntheses) {
    const itemIds = (keys) => keys.map((key) => items.get(key).id);
    const synthesis = {
      text: spec.text,
      decisions: spec.decisions.map(({ items: keys, ...decision }) => ({ ...decision, itemIds: itemIds(keys) })),
      facts: (spec.facts ?? []).map(({ items: keys, ...fact }) => ({ ...fact, itemIds: itemIds(keys) })),
      questions: spec.questions,
      actions: spec.actions ?? [],
    };
    store.saveSynthesis(
      topics.get(spec.topic).id,
      { synthesis, added: spec.added ?? [] },
      spec.read.map((key) => items.get(key)),
      ago(spec.ageHours),
    );
    counts.syntheses += 1;
  }
  for (const spec of TOPICS_SCENARIO.proposals) {
    store.createProposal(
      {
        projectId: projectOf(spec.project, spec.title),
        title: spec.title,
        description: spec.description,
        itemIds: spec.items.map((key) => items.get(key).id),
        score: spec.score,
      },
      ago(spec.ageHours),
    );
    counts.proposals += 1;
  }
  for (const spec of TOPICS_SCENARIO.lots) {
    const started = ago(spec.ageHours);
    const id = store.startLot(started);
    if (spec.failed === undefined) store.finishLot(id, spec.stats, started + LOT_DURATION_MS);
    else store.failLot(id, spec.failed, started + LOT_DURATION_MS);
    counts.lots += 1;
  }
  for (const spec of TOPICS_SCENARIO.notes) {
    store.saveNote({ eventKey: spec.key, title: spec.title, start: ago(spec.startHoursAgo), text: spec.text }, now);
    counts.notes += 1;
  }
  for (const spec of TOPICS_SCENARIO.subscriptions) {
    const sessionId = `${SESSION_PREFIX}${spec.session}`;
    if (db.getSession(sessionId) === null)
      throw new Refusal(
        `TOPICS_SCENARIO : la session d'exemple « ${sessionId} » est absente : lancez d'abord --add-sessions`,
      );
    store.subscribe(topics.get(spec.topic).id, sessionId, spec.received, now);
    counts.subscriptions += 1;
  }
  return counts;
}

/**
 * Adds TOPICS_SCENARIO to the existing test base, replacing what an earlier call added (the contributions that were
 * attached to those topics since go with them). Same write rules as addSessions. Refused, writing nothing, unless the
 * batches are held (`held` in topics.json, see scripts/hold-launches.mjs): a contribution that waits is sent to an agent
 * otherwise. The sample sessions come from --add-sessions, which must have run first.
 */
export async function addTopics({ dataDir }, home = homedir(), now = Date.now()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  if (!existsSync(join(target, MARKER)) || !existsSync(join(target, 'cerebro.db'))) {
    throw new Refusal(`${target} n'est pas une base de test (pas de ${MARKER}) : reconstruisez-la d'abord`);
  }
  if (readTopicsFile(target).held !== true) {
    throw new Refusal(
      `les lots de topics ne sont pas retenus (${join(target, 'topics.json')}) : les éléments à classer partiraient chez un agent ; lancez scripts/hold-launches.mjs d'abord`,
    );
  }
  for (let attempt = 1; ; attempt += 1) {
    let db;
    try {
      db = await openDatabase(target);
      const modules = await import(new URL('../server/topic-store.ts', import.meta.url).href);
      return { dataDir: target, ...db.transaction(() => insertInventedTopics(db, modules, now), 'IMMEDIATE') };
    } catch (error) {
      if (!isLocked(error) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      db?.close();
    }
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

/**
 * What the invented sessions find in their folder, written by --add-sessions: sources that are committed (the tree of
 * the « Fichiers » panel) and changes that are not (the « n modifié » of the branch and the list of modified files of the
 * session view). The sources are written first, so a second run commits nothing and puts the changes back.
 */
export const FOLDER_SCENARIO = {
  Fournil: {
    sources: {
      'src/panier.js': 'export const panier = [];\n',
      'src/commande.js': 'export const commande = { lignes: [] };\n',
      'tests/panier.test.js': "import { panier } from '../src/panier.js';\nconsole.log(panier.length);\n",
      'docs/recettes.md': '# Recettes\n\nLe levain se nourrit deux fois par jour.\n',
    },
    changes: {
      'src/panier.js': 'export const panier = [];\nexport const ajouter = (ligne) => panier.push(ligne);\n',
      'README.md':
        "# Fournil\n\nDépôt jetable de l'instance de test de la refonte de Cerebro.\n\nCommandes en ligne : en cours.\n",
      'src/livraison.js': 'export const creneaux = ["matin", "soir"];\n',
    },
  },
};

/** Writes FOLDER_SCENARIO into the repositories of the base; a repository that is not there is left alone. */
function prepareFolders(dataDir) {
  for (const [name, spec] of Object.entries(FOLDER_SCENARIO)) {
    const project = SCENARIO.projects.find((candidate) => candidate.name === name);
    const path = join(dataDir, 'repos', project.slug);
    if (!existsSync(join(path, '.git'))) continue;
    const write = (files) => {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(path, file)), { recursive: true });
        writeFileSync(join(path, file), content);
      }
    };
    write(spec.sources);
    git(path, 'add', '--', ...Object.keys(spec.sources));
    if (git(path, 'diff', '--cached', '--name-only').trim() !== '') {
      git(path, 'commit', '-q', '-m', 'chore: add the sources');
    }
    write(spec.changes);
  }
}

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
  sql.prepare('DELETE FROM session_workspaces WHERE session_id LIKE ?').run(like);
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
    // The folder of the project, shared: the session view reads where the conversation works from this row.
    db.connection.prepare('INSERT INTO session_workspaces (session_id, data) VALUES (?, ?)').run(
      id,
      JSON.stringify({
        sessionId: id,
        projectId: project.id,
        projectName: project.name,
        projectRoot: project.path,
        mode: 'shared',
        path: project.path,
        root: project.path,
        source: project.path,
        base: null,
        branch: null,
        initialDirty: [],
        baseline: {},
        reason: 'Dossier du projet : session inventée de la base de test, sans copie isolée.',
        createdAt: now - spec.created * 60_000,
      }),
    );
    counts.sessions += 1;
    // A subtask is [title, status] or [title, status, note]: the note is the line the Suivi shows under the title.
    for (const [title, status, note] of spec.subtasks ?? []) {
      insertSessionTask(db, id, { title, status, ...(note === undefined ? {} : { note }) });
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
  prepareFolders(target);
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
 * [SPEC-UI-8] Invented isolated working copies for the Git space, added by --add-copies: real `git worktree`s of the
 * sample repositories, each lent to one invented session of SESSION_SCENARIO (whose workspace row becomes `isolated`).
 * `from` is `sources` (the commit that adds the sources, before `master` moves on) or `master`. `commits` are made in
 * order, `dirty` is written afterwards and left uncommitted. The first copy branches before `master` changes the same
 * file, so its merge conflicts. Run --add-sessions first: it is what gives each session its workspace row.
 */
const steps = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);
const sample = (name, count) =>
  `export function ${name}(valeur) {\n${steps('  // étape', count).join('\n')}\n  return valeur;\n}\n`;
const sheet = (title, item, count) => `# ${title}\n\n${steps(`- ${item}`, count).join('\n')}\n`;
// What createRepository writes in src/index.js: --add-sessions never touches this file, so master can change it.
const INDEX = 'console.log("Fournil");\n';

export const COPY_SCENARIO = {
  /** The commit `master` of Fournil gets after the sources, on the file the first copy also changes (not a source). */
  master: {
    project: 'Fournil',
    message: 'feat: add the order total',
    files: { 'src/index.js': `${INDEX}\n${sample('total', 14)}` },
  },
  copies: [
    {
      session: 'hydratation',
      project: 'Fournil',
      branch: 'hydratation-pate',
      from: 'sources',
      commits: [
        {
          message: 'feat: compute the dough hydration from flour and water',
          files: {
            'src/index.js': `${INDEX}\n${sample('hydratation', 18)}`,
            'src/pate.js': sample('taux', 30),
            'docs/hydratation.md': sheet('Hydratation', 'règle', 12),
          },
        },
      ],
    },
    {
      session: 'revue-panier',
      project: 'Fournil',
      branch: 'retrait-creneaux',
      from: 'master',
      commits: [
        {
          message: 'feat: choose a pickup slot before paying',
          files: {
            'src/creneaux.js': sample('creneauxLibres', 46),
            'tests/creneaux.test.js': sample('testCreneaux', 20),
          },
        },
        { message: 'test: cover the slot limits', files: { 'tests/limites.test.js': sample('testLimites', 24) } },
        { message: 'docs: describe the pickup slots', files: { 'docs/retrait.md': sheet('Retrait', 'créneau', 10) } },
      ],
    },
    {
      session: 'cmd-paiement',
      project: 'Fournil',
      branch: 'page-paiement',
      from: 'master',
      commits: [{ message: 'feat: draft the payment page', files: { 'src/paiement.js': sample('payer', 30) } }],
      dirty: { 'src/paiement.js': sample('payer', 44), 'src/recu.js': sample('recu', 12) },
    },
    {
      session: 'farines',
      project: 'Fournil',
      branch: 'farines-locales',
      from: 'master',
      dirty: { 'docs/farines.md': sheet('Farines locales', 'meunier', 22), 'src/farines.js': sample('comparer', 26) },
    },
    {
      session: 'levain',
      project: 'Fournil',
      branch: 'fiche-levain',
      from: 'master',
      commits: [
        { message: 'docs: write the sourdough sheet', files: { 'docs/levain.md': sheet('Levain', 'étape', 18) } },
      ],
    },
    {
      session: 'semis',
      project: 'Potager',
      branch: 'calendrier-semis',
      from: 'master',
      dirty: { 'semis.md': sheet('Semis', 'planche', 16) },
    },
    {
      session: 'planches',
      project: 'Potager',
      branch: 'carte-planches',
      from: 'master',
      commits: [{ message: 'docs: map the garden beds', files: { 'planches.md': sheet('Planches', 'planche', 14) } }],
    },
  ],
};

function writeFiles(root, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

/**
 * Creates the worktrees of COPY_SCENARIO under <data>/repos/copies/ (a copy of an earlier call is removed first) and
 * returns the workspace rows to write. `master` gets its extra commit once: a second call finds it and adds nothing.
 */
function createCopies(dataDir, workspaces) {
  const repository = (name) => join(dataDir, 'repos', SCENARIO.projects.find((project) => project.name === name).slug);
  const master = repository(COPY_SCENARIO.master.project);
  const sources = git(master, 'log', '--format=%H', '--grep=^chore: add the sources$', '-1').trim();
  if (sources === '') throw new Refusal(`${master} n'a pas les sources du scénario : lancez --add-sessions d'abord`);
  const moved = git(master, 'log', '--format=%H', `--grep=^${COPY_SCENARIO.master.message}$`, '-1').trim() !== '';
  const rows = [];
  for (const spec of COPY_SCENARIO.copies) {
    const source = repository(spec.project);
    const path = join(dataDir, 'repos', 'copies', spec.branch);
    git(source, 'worktree', 'prune');
    if (existsSync(path)) rmSync(path, { recursive: true, force: true });
    git(source, 'worktree', 'prune');
    if (git(source, 'branch', '--list', spec.branch).trim() !== '') git(source, 'branch', '-D', spec.branch);
    const start = spec.from === 'sources' ? sources : 'master';
    // The copy that conflicts starts before `master` moves; master moves right after it, once.
    git(source, 'worktree', 'add', '-q', '-b', spec.branch, path, start);
    const base = git(path, 'rev-parse', 'HEAD').trim();
    for (const commit of spec.commits ?? []) {
      writeFiles(path, commit.files);
      git(path, 'add', '-A');
      git(path, 'commit', '-q', '-m', commit.message);
    }
    writeFiles(path, spec.dirty ?? {});
    const previous = workspaces.get(`${SESSION_PREFIX}${spec.session}`);
    rows.push({
      sessionId: `${SESSION_PREFIX}${spec.session}`,
      data: {
        ...previous,
        mode: 'isolated',
        path,
        root: path,
        source,
        base,
        branch: spec.branch,
        targetBranch: 'refs/heads/master',
        reason: 'Copie isolée inventée de la base de test.',
      },
    });
    if (spec.from === 'sources' && !moved) {
      writeFiles(master, COPY_SCENARIO.master.files);
      git(master, 'add', '--', ...Object.keys(COPY_SCENARIO.master.files));
      git(master, 'commit', '-q', '-m', COPY_SCENARIO.master.message);
    }
  }
  return rows;
}

/**
 * Lends an isolated copy to each session of COPY_SCENARIO. Nothing is written when a session or a repository is
 * missing (a Refusal says so); the instance may be running, the rows are written in one transaction.
 */
export async function addCopies({ dataDir }, home = homedir()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  if (!existsSync(join(target, MARKER)) || !existsSync(join(target, 'cerebro.db'))) {
    throw new Refusal(`${target} n'est pas une base de test (pas de ${MARKER}) : reconstruisez-la d'abord`);
  }
  for (const name of new Set(COPY_SCENARIO.copies.map((spec) => spec.project))) {
    const slug = SCENARIO.projects.find((project) => project.name === name).slug;
    if (!existsSync(join(target, 'repos', slug, '.git'))) {
      throw new Refusal(`${join(target, 'repos', slug)} n'est pas un dépôt : reconstruisez la base d'abord`);
    }
  }
  const db = await openDatabase(target);
  try {
    const workspaces = new Map(
      db.connection
        .prepare('SELECT session_id, data FROM session_workspaces WHERE session_id LIKE ?')
        .all(`${SESSION_PREFIX}%`)
        .map((row) => [row.session_id, JSON.parse(row.data)]),
    );
    for (const spec of COPY_SCENARIO.copies) {
      if (!workspaces.has(`${SESSION_PREFIX}${spec.session}`)) {
        throw new Refusal(`la session « ${spec.session} » n'a pas d'espace de travail : lancez --add-sessions d'abord`);
      }
    }
    const rows = createCopies(target, workspaces);
    for (let attempt = 1; ; attempt += 1) {
      try {
        db.transaction(() => {
          for (const row of rows) {
            db.connection
              .prepare('UPDATE session_workspaces SET data = ? WHERE session_id = ?')
              .run(JSON.stringify(row.data), row.sessionId);
          }
        }, 'IMMEDIATE');
        return {
          dataDir: target,
          copies: rows.length,
          conflicting: COPY_SCENARIO.copies.filter((spec) => spec.from === 'sources').length,
        };
      } catch (error) {
        if (!isLocked(error) || attempt === 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  } finally {
    db.close();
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
      task: 'cmd-historique',
      trigger: 'created',
      verdict: 'autonomous',
      confidence: 0.93,
      reasons: ['Une requête sur la table des commandes et une page de liste.'],
      files: ['src/commande.js'],
      subtasks: [
        {
          key: 'a',
          title: 'Lister les commandes d’un client',
          detail: 'Une page qui liste les commandes passées, de la plus récente à la plus ancienne.',
          doneCriterion: 'Un client avec trois commandes les voit dans le bon ordre.',
          confidence: 0.93,
        },
      ],
    },
    {
      project: 'Fournil',
      task: 'tour-distance',
      trigger: 'created',
      verdict: 'autonomous',
      confidence: 0.97,
      reasons: ['Une fonction pure : deux adresses en entrée, une distance en sortie.'],
      files: ['src/distance.js', 'tests/distance.test.js'],
      subtasks: [
        {
          key: 'a',
          title: 'Calculer la distance',
          detail: 'Distance à vol d’oiseau entre deux adresses déjà géocodées.',
          doneCriterion: 'Les tests de distance passent sur cinq paires d’adresses.',
          confidence: 0.97,
        },
      ],
    },
    {
      project: 'Fournil',
      task: 'fiche-allergenes',
      trigger: 'created',
      verdict: 'autonomous',
      confidence: 0.88,
      reasons: ['La liste officielle des allergènes est connue et fermée.'],
      files: ['src/fiche.js'],
      subtasks: [
        {
          key: 'a',
          title: 'Afficher les allergènes',
          detail: 'Une ligne d’icônes sous la composition de chaque fiche.',
          doneCriterion: 'Chaque fiche de la base de test montre ses allergènes.',
          confidence: 0.88,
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
    if (options.addCopies) {
      const added = await addCopies(options);
      say(`copies de travail inventées ajoutées dans ${added.dataDir}`);
      say(
        `  ${added.copies} copies isolées (dont ${added.conflicting} en conflit avec master), des worktrees sous repos/copies/`,
      );
      return;
    }
    if (options.addTopics) {
      const added = await addTopics(options);
      say(`topics inventés ajoutés dans ${added.dataDir}`);
      say(
        `  ${added.topics} topics, ${added.items} contributions, ${added.syntheses} synthèses, ${added.proposals} proposition, ${added.lots} lots, ${added.notes} notes de réunion, ${added.subscriptions} abonnements de sessions`,
      );
      say('  rien ne part : les lots de topics sont retenus, aucun agent n’est appelé');
      return;
    }
    if (options.addPlanning) {
      const added = await addPlanning(options);
      say(`éléments planifiés inventés ajoutés dans ${added.dataDir}`);
      say(
        `  ${added.items} éléments (${added.templates} modèles, ${added.tasks} tâches dont ${added.commandTasks} commandes, ${added.epics} epic), ${added.runs} exécutions passées`,
      );
      say(
        '  rien ne part : le lancement automatique est suspendu, seul « Lancer » d’une exécution démarre quelque chose',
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
