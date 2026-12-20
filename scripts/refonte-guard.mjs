// Safety checks shared by the scripts of the refonte test instance (scripts/refonte-*.mjs). [SPEC-DEV-3] [SPEC-DEV-5]
// The test instance must never open, rewrite or delete the data of the main instance (~/.cerebro), join its port, or
// declare itself to another machine. Every check lives here, as plain functions with no side effect, so that the
// scripts refuse before they spawn or delete anything and the tests can drive them with a scratch home.
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { dataDirectory } from './db-backup.mjs';

export const MAIN_PORT = 4317;
export const REFONTE_PORT = 4318;
export const REFONTE_VITE_PORT = 5174;

/** A refusal to act: the message is meant for the person who typed the command. */
export class Refusal extends Error {}

/** The test instance's data directory. */
export function refonteDataDirectory(home = homedir()) {
  return join(home, '.cerebro-refonte');
}

/** Data directories of the main instance: the default one, and the one its own env file may name. */
export function mainDataDirectories(home = homedir()) {
  return [...new Set([join(home, '.cerebro'), resolve(dataDirectory({}, home))])];
}

/** `~` and `~/…` as a shell would expand them, for a value that arrived quoted. */
export function expandHome(path, home = homedir()) {
  if (path === '~') return home;
  return path.startsWith('~/') ? join(home, path.slice(2)) : path;
}

/**
 * Absolute path with every symbolic link resolved, for the part that exists (a directory to create may not). The
 * native call also gives each existing component the letter case it has on disk: on a volume that ignores case
 * (macOS default), `~/.CEREBRO` is the main data directory, and the plain JavaScript realpath would keep it as typed.
 */
export function canonicalPath(path) {
  let current = resolve(path);
  const missing = [];
  for (;;) {
    try {
      return join(realpathSync.native(current), ...missing.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.push(basename(current));
      current = parent;
    }
  }
}

function isInside(path, directory) {
  return path === directory || path.startsWith(directory.endsWith(sep) ? directory : directory + sep);
}

/** Strict integer between 1 and 65535, like CEREBRO_PORT (server/config.ts): Number() would accept '', '12abc'. */
export function parsePortFlag(name, value) {
  const port = /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Refusal(`${name} invalide : « ${value} » (entier entre 1 et 65535 attendu)`);
  }
  return port;
}

/**
 * Throws a Refusal when `dataDir` is the main instance's data directory, one inside it, or one containing it.
 * Returns the canonical data directory. The only check of the script that rebuilds the test base: a remotes.json left
 * in a data directory must not keep it from being rebuilt.
 */
export function assertRefonteDataDirectory(dataDir, home = homedir()) {
  const target = canonicalPath(expandHome(dataDir, home));
  for (const main of mainDataDirectories(home).map(canonicalPath)) {
    if (isInside(target, main)) {
      throw new Refusal(
        `le dossier de données ${target} est celui de l'instance principale (${main}) ou l'un de ses sous-dossiers`,
      );
    }
    if (isInside(main, target)) {
      throw new Refusal(`le dossier de données ${target} contient celui de l'instance principale (${main})`);
    }
  }
  return target;
}

/**
 * Throws a Refusal unless `dataDir` and `port` may host the test instance: not the main instance's data directory
 * (nor one inside it, nor one containing it), not the main instance's port, and no `remotes.json` (the test
 * instance neither declares itself to a machine nor declares any).
 * Returns the canonical data directory.
 */
export function assertRefonteTarget({ dataDir, port }, home = homedir()) {
  const target = assertRefonteDataDirectory(dataDir, home);
  if (port === MAIN_PORT) throw new Refusal(`le port ${port} est celui de l'instance principale`);
  if (existsSync(join(target, 'remotes.json'))) {
    throw new Refusal(
      `${join(target, 'remotes.json')} existe : l'instance de test ne se déclare à aucune machine et n'en déclare aucune`,
    );
  }
  return target;
}

/** Throws a Refusal when `file` is, links to or sits inside the main instance's database or data directory. */
export function assertNotMainDatabase(file, home = homedir()) {
  const target = canonicalPath(file);
  for (const main of mainDataDirectories(home).map(canonicalPath)) {
    if (isInside(target, main))
      throw new Refusal(`${target} est dans le dossier de données de l'instance principale (${main})`);
    const database = join(main, 'cerebro.db');
    if (!existsSync(database) || !existsSync(target)) continue;
    const [a, b] = [statSync(database), statSync(target)];
    if (a.dev === b.dev && a.ino === b.ino)
      throw new Refusal(`${target} est la base de l'instance principale (même fichier que ${database})`);
  }
  return target;
}

/**
 * Environment of the test instance: the parent's, minus every CEREBRO_* variable (a session's token and URL, a bind
 * token, the Slack credentials, a public URL… all name the main instance), plus the four that make it a test instance.
 * CEREBRO_DATA_DIR goes in the process environment, never in ~/.cerebro/env: that file is read before the data
 * directory is computed (server/config.ts).
 */
export function refonteEnvironment(parentEnv, { dataDir, port, vitePort }) {
  const env = {};
  for (const [name, value] of Object.entries(parentEnv)) {
    if (!name.startsWith('CEREBRO_') && value !== undefined) env[name] = value;
  }
  return {
    ...env,
    CEREBRO_DATA_DIR: dataDir,
    CEREBRO_PORT: String(port),
    CEREBRO_VITE_PORT: String(vitePort),
    CEREBRO_SKIP_AGENT_HOOKS: '1',
  };
}
