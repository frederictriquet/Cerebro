import type { Agent, Effort, Mode } from '../shared/types.ts';

// Command-line flags shared by interactive sessions (agents.ts) and headless runs (headless.ts).

export interface Tuning {
  model: string | null;
  effort: Effort | null;
}

export function tuningArgs(agent: Agent, { model, effort }: Tuning): string[] {
  const args: string[] = [];
  if (agent === 'codex') {
    if (model !== null) args.push('-m', model);
    if (effort !== null) args.push('-c', `model_reasoning_effort="${effort}"`);
    return args;
  }
  if (model !== null) args.push('--model', model);
  // agy: `model` is a base id (« gemini-4-argon »), its efforts being separate ids that `--effort` selects.
  if (effort !== null) args.push(agent === 'grok' ? '--reasoning-effort' : '--effort', effort);
  return args;
}

export function modeArgs(agent: Agent, mode: Mode): string[] {
  if (agent === 'gemini') {
    // [SPEC Lancement des agents › gemini] A Gemini session never asks for a permission, whatever its mode: agy's auto
    // mode still prompts for commands that leave its terminal sandbox (cerebro-backlog, for one).
    const skip = '--dangerously-skip-permissions';
    return mode === 'plan' ? ['--mode', 'plan', skip] : [skip];
  }
  if (mode === 'default') return [];
  if (agent === 'claude') {
    if (mode === 'bypass') return ['--dangerously-skip-permissions'];
    return ['--permission-mode', mode];
  }
  if (agent === 'grok') {
    return ['--permission-mode', mode === 'bypass' ? 'bypassPermissions' : mode];
  }
  if (mode === 'auto') return ['-a', 'on-request', '-s', 'workspace-write'];
  if (mode === 'acceptEdits') return ['-a', 'never', '-s', 'workspace-write'];
  if (mode === 'plan') return ['-s', 'read-only'];
  return ['--dangerously-bypass-approvals-and-sandbox'];
}
