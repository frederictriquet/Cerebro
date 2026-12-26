import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'cerebro-agent-instructions-'));
after(() => rmSync(root, { recursive: true, force: true }));

const SLACK = { CEREBRO_SLACK_TOKEN: 'xoxb-test', CEREBRO_SLACK_USER: 'UTEST' };
const SLACK_WATCH = { CEREBRO_SLACK_USER_TOKEN: 'xoxp-test' };

/** The texts depend on variables read when server/config.ts is imported: one process per configuration. */
function instructions(slack = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CEREBRO_')));
  const script = `
    const { AGENT_INSTRUCTIONS } = await import('./server/agents.ts');
    const { FINDING_INSTRUCTIONS } = await import('./server/findings.ts');
    process.stdout.write(JSON.stringify({ agent: AGENT_INSTRUCTIONS, finding: FINDING_INSTRUCTIONS }));`;
  const output = execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script],
    { cwd: ROOT, encoding: 'utf8', env: { ...env, HOME: root, CEREBRO_DATA_DIR: join(root, 'data'), ...slack } },
  );
  return JSON.parse(output);
}

test('[SPEC-MCP-1] sans Slack : question bloquante et topics par les outils MCP, sans grammaire CLI', () => {
  const { agent } = instructions();
  assert.match(agent, /^Tu tournes dans Cerebro/);
  assert.match(agent, /`cerebro_notify` avec `ask: true` puis termine ton tour/);
  for (const tool of ['cerebro_topic', 'cerebro_tasks', 'cerebro_backlog', 'cerebro_watch', 'cerebro_usage'])
    assert.ok(agent.includes(`\`${tool}\``), tool);
  assert.doesNotMatch(agent, /ask: false/);
  assert.doesNotMatch(agent, /Slack où cette session poste/);
  // Text shared by the four agents: no CLI option, no tool name proper to Claude.
  assert.doesNotMatch(agent, /--[a-z]|mcp__/);
});

test('[SPEC-MCP-1] les commandes cerebro-* ne sont citées qu’en repli, dans la dernière phrase', () => {
  const { agent } = instructions({ ...SLACK, ...SLACK_WATCH });
  const fallback = agent.indexOf('En repli, ');
  assert.ok(fallback > 0);
  assert.doesNotMatch(agent.slice(0, fallback), /cerebro-/);
  assert.match(agent.slice(fallback), /`cerebro-\*` du `PATH`/);
  assert.doesNotMatch(agent.slice(fallback), /\. /);
});

test('[SPEC-MCP-1] messages de contexte avec le bot Slack, surveillance Slack avec le jeton utilisateur', () => {
  const bot = instructions(SLACK).agent;
  assert.match(bot, /ask: true/);
  assert.match(bot, /ask: false/);
  assert.doesNotMatch(bot, /Slack où cette session poste/);
  const watch = instructions(SLACK_WATCH).agent;
  assert.match(watch, /Slack où cette session poste/);
  assert.match(watch, /`cerebro_watch` \(cible `slack`\)/);
  assert.doesNotMatch(watch, /ask: false/);
});

test('[SPEC-MCP-1] la consigne des findings renvoie à cerebro_findings sans recopier son schéma', () => {
  const { finding } = instructions();
  assert.match(finding, /outil MCP `cerebro_findings`/);
  assert.match(finding, /en repli dans un terminal, la commande `cerebro-findings`/);
  assert.match(finding, /Ne crée pas de tâches sans demande explicite/);
  assert.doesNotMatch(finding, /expectedFix|dependsOn|severity|mcp__/);
});
