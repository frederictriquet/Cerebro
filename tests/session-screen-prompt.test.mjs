import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'cerebro-screen-prompt-'));
process.env.CEREBRO_DATA_DIR = root;
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');

const db = new CerebroDatabase(':memory:');
const project = db.createProject('Demo', root);
const manager = new SessionManager(db, createServices(db));
const alerts = [];
manager.onEvent((event) => {
  if (event.type === 'alert') alerts.push(event.session.id);
});
after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

// Bas d'écran de Claude Code quand il attend une saisie (tour fini ou en cours).
const CLAUDE_COMPOSER = [
  '',
  '─'.repeat(80),
  '❯ ',
  '─'.repeat(80),
  '  Opus 5.5 | 70k/1000k',
  '  ⏵⏵ auto mode on (shift+tab to cycle)',
];

/** Draws `lines` on a fresh terminal of a session in `status`, then runs the 2 s screen check. */
async function inspect(status, lines, { agent = 'claude', alternate = false, attentionDetail = null } = {}) {
  const id = randomUUID();
  db.createSession(
    {
      id,
      projectId: project.id,
      agent,
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Écran',
      status,
      agentSessionId: null,
    },
    'token',
  );
  if (attentionDetail !== null) db.updateSession(id, { attentionReason: 'Tour terminé', attentionDetail });
  const runtime = manager.newRuntime(agent);
  manager.runtimes.set(id, runtime);
  const data = (alternate ? '\x1b[?1049h\x1b[H' : '') + lines.join('\r\n');
  await new Promise((resolve) => runtime.terminal.write(data, resolve));
  manager.inspectScreen(id, runtime);
  manager.runtimes.delete(id);
  runtime.terminal.dispose();
  return { session: db.getSession(id), alerted: alerts.includes(id) };
}

test('transcript text matching a dialog pattern does not make an idle session wait', async () => {
  const { session, alerted } = await inspect('idle', [
    '❯ 1. Reproduire avec cat, 2. corriger la détection',
    '● Bash(cat prompt.sh)',
    '  ⎿  read -p "Continue? (y/n) " answer',
    '     Do you want to proceed?',
    '     Enter to confirm · Esc to cancel',
    '● La détection affichait « (y/n) » comme une question.',
    ...CLAUDE_COMPOSER,
  ]);
  assert.equal(session.status, 'idle');
  assert.equal(alerted, false);
});

test('a finished turn whose message quotes a dialog stays finished while the composer is redrawn', async () => {
  const message =
    'Une invite (par exemple « Trust this folder? ») garde « Ouvrir la session ».\n\nEst-ce que je commite ?';
  const lines = [
    '● Une invite (par exemple « Trust this folder? ») garde « Ouvrir la session ».',
    '',
    'Est-ce que je commite ?',
  ];
  const { session, alerted } = await inspect('idle', lines, { attentionDetail: { kind: 'turn', message } });
  assert.equal(session.status, 'idle');
  assert.equal(session.attentionReason, 'Tour terminé');
  assert.equal(alerted, false);
  // A session at rest without a finished turn (a start, a silence) can still show a real dialog.
  assert.equal(
    (await inspect('idle', ['Do you trust the files in this folder?', ' ❯ 1. Yes'])).session.status,
    'waiting',
  );
});

test('a dialog quoted by a working agent is not one, even while the screen is half drawn', async () => {
  // The composer is not redrawn yet: the text of the agent is the bottom of the screen.
  for (const quoted of ['« Trust this folder? »', '« Trust this', '`Do you want to proceed?`', '"Enter to confirm"']) {
    const lines = [
      '❯ ici ça n’est pas corrigé',
      `⏺ La cause est trouvée : ma réponse contenait ${quoted}, pris pour une invite.`,
    ];
    if (quoted === '« Trust this')
      lines.splice(1, 1, '⏺ Ma réponse contenait « une invite, Trust this', 'folder? », à tort.');
    const { session, alerted } = await inspect('running', lines);
    assert.equal(session.status, 'running', quoted);
    assert.equal(alerted, false);
  }
  // A command with quotes of its own does not hide the question below it.
  const dialog = ['❯ vas-y', ' Bash command', '   echo "a', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
  assert.equal((await inspect('running', dialog)).session.status, 'waiting');
});

test('a running agent printing a pattern above its composer keeps running', async () => {
  const { session, alerted } = await inspect('running', [
    '● Bash(cat CHANGELOG.md)',
    '  ⎿  - Ask (y/n) before overwriting',
    '     … +40 lines (ctrl+o to expand)',
    '✶ Razzmatazzing… (12s · esc to interrupt)',
    ...CLAUDE_COMPOSER,
  ]);
  assert.equal(session.status, 'running');
  assert.equal(alerted, false);
});

test('an old pattern scrolled far above the bottom lines is ignored', async () => {
  const { session } = await inspect('idle', [
    'Do you want to proceed? (y/n)',
    ...Array.from({ length: 20 }, (_, index) => `ligne ${index}`),
  ]);
  assert.equal(session.status, 'idle');
});

test('a Claude permission dialog at the bottom of the screen still makes the session wait', async () => {
  const { session, alerted } = await inspect('running', [
    '❯ Lance les tests',
    '● Bash(npm test)',
    '─'.repeat(80),
    ' Bash command',
    '',
    '   npm test',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    "   2. Yes, and don't ask again for npm test commands",
    '   3. No, and tell Claude what to do differently (esc)',
    '',
    ' Esc to cancel · Tab to amend',
  ]);
  assert.equal(session.status, 'waiting');
  assert.equal(session.attentionReason, 'Do you want to proceed?');
  assert.equal(alerted, true);
});

test('a Codex approval dialog makes the session wait', async () => {
  const { session } = await inspect(
    'running',
    [
      '› Lance les tests',
      '• Running npm test',
      'Would you like to run the following command?',
      '  $ npm test',
      '› 1. Yes, proceed (y)',
      '  2. No, and tell Codex what to do differently (esc)',
      'Press enter to confirm or esc to cancel',
    ],
    { agent: 'codex' },
  );
  assert.equal(session.status, 'waiting');
  assert.equal(session.attentionReason, 'Would you like to run the following command?');
});

test('a full-screen TUI dialog drawn at the top is still detected', async () => {
  const { session } = await inspect(
    'running',
    ['Do you trust the files in this folder?', '  1. Yes  2. No', ...Array.from({ length: 20 }, () => ''), '> '],
    { agent: 'grok', alternate: true },
  );
  assert.equal(session.status, 'waiting');
  assert.equal(session.attentionReason, 'Do you trust the files in this folder?');
});

test('the grok folder trust dialog makes the session wait', async () => {
  // Screen of Grok Build 1.0.77 launched in a folder it does not trust yet (full-screen TUI).
  const { session, alerted } = await inspect(
    'running',
    [
      ' master ~/C/Atelier/Projet-Demo',
      '',
      'Do you trust the contents of this directory?',
      '/Users/demo/Code/Atelier/Projet-Demo',
      'Grok Build may run or modify contents in this directory,',
      'posing security risks.',
      '',
      'Yes, proceed                 y',
      'No, quit                     n',
      '',
      'Grok Build  1.0.77 [stable]',
    ],
    { agent: 'grok', alternate: true },
  );
  assert.equal(session.status, 'waiting');
  assert.equal(session.attentionReason, 'Do you trust the contents of this directory?');
  assert.equal(alerted, true);
});

test('an end of turn reported after a flagged silent idle replaces its reason', async () => {
  const { HEURISTIC_IDLE_REASON, UNCONFIRMED_IDLE_REASON } = await import('../server/sessions.ts');
  const id = randomUUID();
  db.createSession(
    {
      id,
      projectId: project.id,
      agent: 'grok',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Silence',
      status: 'running',
      agentSessionId: null,
    },
    'token',
  );
  db.updateSession(id, { status: 'idle', attention: false, attentionReason: HEURISTIC_IDLE_REASON });
  manager.setReliableState(id, 'idle', UNCONFIRMED_IDLE_REASON);
  assert.equal(db.getSession(id).attention, true);
  assert.equal(db.getSession(id).attentionReason, UNCONFIRMED_IDLE_REASON);
  assert.equal(alerts.includes(id), true);
  // The agent was only thinking: its Stop hook must read as a real end of turn.
  manager.setReliableState(id, 'idle', 'Tour terminé');
  assert.equal(db.getSession(id).attentionReason, 'Tour terminé');
});
