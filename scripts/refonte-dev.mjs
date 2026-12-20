#!/usr/bin/env node
// Test instance of the refonte: scripts/dev.mjs of this worktree, next to the main instance. [SPEC-DEV-5]
//   data       ~/.cerebro-refonte (CEREBRO_DATA_DIR)
//   API        127.0.0.1:4318     (CEREBRO_PORT)
//   Vite       127.0.0.1:5174     (CEREBRO_VITE_PORT)
//   hooks      the Grok and Gemini hook files are left alone (CEREBRO_SKIP_AGENT_HOOKS)
// It refuses to start, before spawning anything, when the data directory is the main instance's (~/.cerebro), when the
// port is the main instance's (4317), or when the data directory holds a remotes.json (scripts/refonte-guard.mjs).
// The flags exist so that these refusals can be exercised; `--dry-run` prints the plan and stops.
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertRefonteTarget,
  parsePortFlag,
  Refusal,
  REFONTE_PORT,
  REFONTE_VITE_PORT,
  refonteDataDirectory,
  refonteEnvironment,
} from './refonte-guard.mjs';

const USAGE = 'Usage : npm run dev:refonte -- [--data-dir <dossier>] [--port <n>] [--vite-port <n>] [--dry-run]';

/** The flags, over the defaults of the test instance. A Refusal for a flag it does not know. */
export function parseArguments(argv, home = homedir()) {
  const options = {
    dataDir: refonteDataDirectory(home),
    port: REFONTE_PORT,
    vitePort: REFONTE_VITE_PORT,
    dryRun: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (flag !== '--data-dir' && flag !== '--port' && flag !== '--vite-port') {
      throw new Refusal(`argument inconnu : ${flag}\n${USAGE}`);
    }
    const value = argv[(index += 1)];
    if (value === undefined) throw new Refusal(`${flag} attend une valeur\n${USAGE}`);
    if (flag === '--data-dir') options.dataDir = value;
    else if (flag === '--port') options.port = parsePortFlag('--port', value);
    else options.vitePort = parsePortFlag('--vite-port', value);
  }
  return options;
}

/**
 * What would run: the checked data directory, the ports and the environment of the child. Throws a Refusal, with no
 * side effect, when the target is not the test instance's.
 */
export function planInstance(argv, parentEnv = process.env, home = homedir()) {
  const options = parseArguments(argv, home);
  const dataDir = assertRefonteTarget(options, home);
  const { port, vitePort, dryRun } = options;
  return { dataDir, port, vitePort, dryRun, env: refonteEnvironment(parentEnv, { dataDir, port, vitePort }) };
}

function main() {
  let plan;
  try {
    plan = planInstance(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`[refonte] refus : ${error.message}`);
    process.exitCode = 1;
    return;
  }
  const say = (line) => console.log(`[refonte] ${line}`);
  say('instance de test');
  say(`  données       ${plan.dataDir}`);
  say(`  API           http://127.0.0.1:${plan.port}`);
  say(`  interface     http://127.0.0.1:${plan.vitePort}`);
  say('  hooks Grok et Gemini : laissés tels quels (CEREBRO_SKIP_AGENT_HOOKS)');
  if (!existsSync(join(plan.dataDir, 'cerebro.db'))) {
    say('  base absente : elle sera créée vide ; `node scripts/refonte-test-base.mjs` la remplit de projets de test');
  }
  if (plan.dryRun) return;
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(root, 'scripts', 'dev.mjs')], {
    cwd: root,
    env: plan.env,
    stdio: 'inherit',
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) main();
