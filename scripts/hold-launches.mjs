#!/usr/bin/env node
// [SPEC-PL-5] [SPEC-PL-11] [SPEC-AG-3] [SPEC-DEV-5] Holds every automatic launch of the test instance, without touching the
// code it runs:
//   - scheduler.json: the machine cap of sessions (maxSessions) goes to 0 and the suspension (suspended) is on, « Suspendre »
//     of the Pipeline screen: no automatic launch, the runs of the agenda included (a command task or a message typed into
//     an imposed session takes no place, so the cap alone does not stop them); the other keys of the file are kept;
//   - every project: automation_settings.launch goes to « validated » (after my validation); the other settings are kept;
//   - topics.json: held goes to true ([SPEC-TP-8]): the batches and the syntheses of the topics send nothing to an agent,
//     whatever waits. A file that cannot be read holds them too; the other keys of the file are kept. Lifting it is a
//     change of this key by hand, once the user has said so.
// With these, the scheduler starts nothing by itself, at start-up or after a validation: only the « Lancer » gesture of the
// user does. The command is idempotent. It reads and writes the files directly (node:sqlite and fs) and imports no
// code of the server, so it does not migrate the database it holds: it can run before the scheduler is deposited.
//   node --disable-warning=ExperimentalWarning scripts/hold-launches.mjs [--data-dir <dossier>] [--check]
// `--check` writes nothing, prints the state (« lots de topics : retenus » when the topics are held) and exits 1 unless
// every launch is held. The data directory defaults to
// ~/.cerebro-refonte and is refused when it belongs to the main instance (scripts/refonte-guard.mjs).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertRefonteDataDirectory, Refusal, refonteDataDirectory } from './refonte-guard.mjs';

const USAGE =
  'Usage : node --disable-warning=ExperimentalWarning scripts/hold-launches.mjs [--data-dir <dossier>] [--check]';

export function parseArguments(argv, home = homedir()) {
  const options = { dataDir: refonteDataDirectory(home), check: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--check') options.check = true;
    else if (flag === '--data-dir') {
      const value = argv[++i];
      if (value === undefined) throw new Refusal(`--data-dir attend une valeur\n${USAGE}`);
      options.dataDir = value;
    } else throw new Refusal(`argument inconnu : ${flag}\n${USAGE}`);
  }
  return options;
}

function readJsonFile(file, what) {
  if (!existsSync(file)) return null;
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('un objet JSON est attendu');
    return value;
  } catch (error) {
    throw new Refusal(`${what} (${file}) est illisible : ${error.message}`);
  }
}

/** The state of the data directory and, unless `check`, the written holds. Returns what it found and what it did. */
export function holdLaunches({ dataDir, check }, home = homedir()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  const databaseFile = join(target, 'cerebro.db');
  if (!existsSync(databaseFile)) throw new Refusal(`${databaseFile} n'existe pas : lance d'abord l'instance de test`);
  const database = new DatabaseSync(databaseFile, { readOnly: check });
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    const columns = database.prepare('PRAGMA table_info(projects)').all();
    if (!columns.some((column) => column.name === 'automation_settings'))
      throw new Refusal(
        "la table projects n'a pas la colonne automation_settings : la base n'a jamais été ouverte par le code du lot 4",
      );
    const projects = database.prepare('SELECT id, name, automation_settings FROM projects ORDER BY name').all();
    const planned = projects.map((project) => {
      let settings = {};
      if (project.automation_settings !== null) {
        try {
          settings = JSON.parse(project.automation_settings);
          if (typeof settings !== 'object' || settings === null || Array.isArray(settings))
            throw new Error('un objet JSON est attendu');
        } catch (error) {
          throw new Refusal(
            `les réglages d'automatisation du projet « ${project.name} » sont illisibles : ${error.message}`,
          );
        }
      }
      return {
        id: project.id,
        name: project.name,
        before: settings.launch ?? 'auto (défaut)',
        next: { ...settings, launch: 'validated' },
      };
    });

    const schedulerFile = join(target, 'scheduler.json');
    const scheduler = readJsonFile(schedulerFile, 'scheduler.json') ?? {};
    const nextScheduler = { ...scheduler, maxSessions: 0, suspended: true };
    const topicsFile = join(target, 'topics.json');
    const topics = readJsonFile(topicsFile, 'topics.json') ?? {};
    const nextTopics = { ...topics, held: true };
    const held =
      planned.every((project) => project.before === 'validated') &&
      scheduler.maxSessions === 0 &&
      scheduler.suspended === true &&
      topics.held === true;

    if (!check) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const update = database.prepare('UPDATE projects SET automation_settings = ? WHERE id = ?');
        for (const project of planned) update.run(JSON.stringify(project.next), project.id);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
      mkdirSync(target, { recursive: true });
      const temporary = `${schedulerFile}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(nextScheduler, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, schedulerFile);
      const temporaryTopics = `${topicsFile}.${process.pid}.tmp`;
      writeFileSync(temporaryTopics, `${JSON.stringify(nextTopics, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporaryTopics, topicsFile);
    }
    return {
      target,
      held,
      projects: planned.map(({ name, before }) => ({ name, before, after: check ? before : 'validated' })),
      scheduler: check ? scheduler : nextScheduler,
      topics: check ? topics : nextTopics,
    };
  } finally {
    database.close();
  }
}

function main() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = holdLaunches(options);
    console.log(`${options.check ? 'Contrôle' : 'Lancements retenus'} : ${result.target}`);
    console.log(`scheduler.json : ${JSON.stringify(result.scheduler)}`);
    console.log(`topics.json : ${JSON.stringify(result.topics)}`);
    console.log(`lots de topics : ${result.topics.held === true ? 'retenus' : 'non retenus'}`);
    for (const project of result.projects)
      console.log(
        `  ${project.name} : lancement ${project.before}${project.before === project.after ? '' : ` → ${project.after}`}`,
      );
    if (options.check && !result.held) {
      console.error("Tout n'est pas retenu : relance sans --check pour poser les verrous.");
      process.exitCode = 1;
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`Refusé : ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
