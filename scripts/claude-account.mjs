#!/usr/bin/env node
// Sets up an extra Claude Code account for Cerebro [SPEC Comptes Claude].
// Creates ~/.claude-accounts/<name>/, a CLAUDE_CONFIG_DIR whose shared entries (transcripts, memory,
// settings, skills, plugins, hooks...) are symlinks to ~/.claude, while credentials and the account
// state (.claude.json, org policy files, caches) stay its own. Idempotent; never replaces a real file, except a
// directory of MERGED, whose entries move into ~/.claude before it becomes a link.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SHARED = [
  'projects',
  // Registry of running sessions: shared so sessions of every account find each other (SendMessage).
  'sessions',
  'file-history',
  'plans',
  'todos',
  'paste-cache',
  'session-env',
  'history.jsonl',
  'settings.json',
  'CLAUDE.md',
  'RTK.md',
  'keybindings.json',
  'mcp_servers.json',
  'hooks',
  'scripts',
  'skills',
  'plugins',
  'agents',
  'commands',
  'output-styles',
  'metrics',
  'sounds',
];
// Directories an older version of this script left to the account: merged into ~/.claude, then linked.
const MERGED = new Set(['sessions']);

// Keys of ~/.claude.json copied into the account's state when it lacks them, so a session started by Cerebro
// does not stop on a first-run screen (onboarding, Code Mode and auto mode caveats).
const SEEDED_STATE_KEYS = [
  'hasCompletedOnboarding',
  'lastOnboardingVersion',
  'installMethod',
  'autoUpdates',
  'hasAcknowledgedCostThreshold',
  'bypassPermissionsModeAccepted',
  'hasSeenAutoModeEntryWarning',
  'effortCalloutV2Dismissed',
  'codeModeCaveatsAcceptedV1',
  'codeModeAutoModeCaveatAcceptedV1',
  'hasSeenAutoModeOutsideReadPrompt',
  'hasSeenAutoDefaultNudge',
  'lowerAutoWindowAskedOf',
  'lowerAutoWindowToldTo',
  'mcpServers',
];

const args = process.argv.slice(2);
const forceLogin = args.includes('--login');
const names = args.filter((arg) => arg !== '--login');
const name = names[0];
if (names.length !== 1 || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
  console.error('Usage : node scripts/claude-account.mjs <nom> [--login]   (minuscules, chiffres et tirets)');
  console.error('        --login : reconnecte le compte même s\'il a déjà une connexion (connexion expirée).');
  process.exit(2);
}
const source = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
const target = join(homedir(), '.claude-accounts', name);
mkdirSync(target, { recursive: true, mode: 0o700 });

let failed = false;
for (const entry of SHARED) {
  const from = join(source, entry);
  const to = join(target, entry);
  if (!existsSync(from)) continue;
  let stat = null;
  try {
    stat = lstatSync(to);
  } catch (cause) {
    if (cause.code !== 'ENOENT') throw cause;
  }
  if (stat === null) {
    symlinkSync(from, to);
    console.log(`lien     ${to} -> ${from}`);
  } else if (stat.isSymbolicLink() && readlinkSync(to) === from) {
    console.log(`déjà lié ${to}`);
  } else if (stat.isDirectory() && MERGED.has(entry)) {
    const children = readdirSync(to);
    const clashes = children.filter((child) => existsSync(join(from, child)));
    if (clashes.length > 0) {
      console.error(`ERREUR   ${to} : déjà présents dans ${from} : ${clashes.join(', ')} ; rien n'est déplacé`);
      failed = true;
      continue;
    }
    for (const child of children) renameSync(join(to, child), join(from, child));
    rmdirSync(to);
    symlinkSync(from, to);
    console.log(`fusionné ${to} -> ${from} (${children.length} entrées déplacées)`);
  } else {
    console.error(`ERREUR   ${to} existe et n'est pas un lien vers ${from} : à vérifier à la main`);
    failed = true;
  }
}

const statePath = join(target, '.claude.json');
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
const mainState = JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8'));
const added = SEEDED_STATE_KEYS.filter((key) => key in mainState && !(key in state));
if (added.length > 0) {
  for (const key of added) state[key] = mainState[key];
  writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  console.log(`état     ${statePath} (${added.join(', ')})`);
}

// Sign the account in when it never was (or on --login), as long as someone is at the terminal to finish it.
const email = state.oauthAccount?.emailAddress;
const loginCommand = `CLAUDE_CONFIG_DIR=${target} claude auth login`;
if (email !== undefined && !forceLogin) {
  console.log(`\nCompte connecté : ${email} (reconnexion : node scripts/claude-account.mjs ${name} --login)`);
} else if (process.stdin.isTTY) {
  console.log('\nConnexion du compte. Le navigateur ouvert est souvent connecté à un autre compte claude.ai :');
  console.log("copiez l'URL affichée dans une fenêtre de navigation privée et connectez-y le compte voulu.\n");
  const login = spawnSync('claude', ['auth', 'login'], {
    stdio: 'inherit',
    env: { ...process.env, CLAUDE_CONFIG_DIR: target },
  });
  if (login.error !== undefined) {
    console.error(`ERREUR   claude auth login : ${login.error.message}`);
    failed = true;
  } else if (login.status !== 0) {
    console.error(`ERREUR   claude auth login a échoué (code ${login.status})`);
    failed = true;
  }
} else {
  console.log(`\nConnexion du compte : ${loginCommand}`);
}
console.log(`Vérification : CLAUDE_CONFIG_DIR=${target} claude auth status --text`);
if (failed) process.exit(1);
