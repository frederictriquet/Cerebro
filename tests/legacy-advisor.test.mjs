import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';

// The Claude Code « advisor » (`claude --advisor`, set in Cerebro) was removed on 23/12/2026. What an older version left
// behind must not break anything and must not show: the stored setting, the `advisor_message` entries of old session
// logs, and the « advisor » rows of the weekly reports that `~/.claude/scripts/weekly_metrics.py` may still write. This
// file is the only place that keeps the word (apart from the Council, whose « advisors » are its personas).

const root = mkdtempSync(join(tmpdir(), 'cerebro-legacy-advisor-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });

const { CerebroDatabase } = await import('../server/db.ts');
const { PeerSync } = await import('../server/peers.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { buildServer } = await import('../server/index.ts');
const { TokenAccumulator } = await import('../server/token-usage.ts');
const { buildAgentCommand } = await import('../server/agents.ts');
const { parseWeeklyMetricsReport } = await import('../shared/weekly-metrics.ts');
const metrics = await import('../web/src/weekly-metrics.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
let app;
before(async () => {
  app = await buildServer();
});
after(async () => {
  if (app) await app.close();
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

test('the setting an older version stored is forgotten at the next start, and a new database starts without error', () => {
  const first = new CerebroDatabase();
  try {
    assert.equal(first.getSetting('claude_advisor'), null, 'a new database has none');
    first.putSetting('claude_advisor', 'claude-fable-5-1');
    first.putSetting('trust_folders', true);
    assert.equal(first.getSetting('claude_advisor'), 'claude-fable-5-1', 'the row was written');
  } finally {
    first.close();
  }
  for (const start of [1, 2]) {
    const reopened = new CerebroDatabase();
    try {
      assert.equal(reopened.getSetting('claude_advisor'), null, `start ${start}: the row is gone`);
      assert.equal(reopened.getSetting('trust_folders'), true, `start ${start}: the other settings stay`);
    } finally {
      reopened.close();
    }
  }
});

test('the route of the setting is gone', async () => {
  for (const method of ['GET', 'PUT']) {
    const response = await app.inject({
      method,
      url: '/api/advisor',
      payload: method === 'PUT' ? { model: 'x' } : undefined,
    });
    assert.equal(response.statusCode, 404, method);
  }
});

test('a Claude command never carries --advisor', () => {
  const tuning = { model: 'claude-sonnet-5-5', effort: null };
  for (const resume of [null, 'previous']) {
    const { args } = buildAgentCommand('claude', 'auto', '', 'id', resume, tuning);
    assert.ok(!args.includes('--advisor'), String(resume));
  }
});

test('an old session log with advisor_message iterations is read for its own tokens only', () => {
  // The shape found in real logs (see transcripts-raw-routes.test.mjs): the iterations sit in `usage`.
  const reader = new TokenAccumulator();
  reader.accept('claude', {
    type: 'assistant',
    uuid: 'a-1',
    message: {
      id: 'msg_01',
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_01', name: 'Bash', input: { command: 'ls -la' } }],
      usage: {
        input_tokens: 1200,
        output_tokens: 85,
        cache_read_input_tokens: 4000,
        iterations: [{ type: 'advisor_message', input_tokens: 900, output_tokens: 210 }],
      },
    },
  });
  assert.deepEqual(reader.total('claude'), {
    inputTokens: 5200,
    outputTokens: 85,
    cachedInputTokens: 4000,
    cacheWriteInputTokens: 0,
  });
});

test('an old weekly report that still has advisor figures and a comment on them is read, and shows nothing of them', () => {
  const week = {
    semaine: '2026-W45',
    debut: '2026-11-02',
    fin: '2026-11-08',
    terminee: true,
    debut_tronque: false,
    volume: { messages_tapes: 297, sessions_interactives: 37 },
    advisor: { sessions_avec_appel: 4, appels: 11, latence_mediane_s: 12.5 },
    tokens: { part_advisor_pct: 3.2 },
  };
  const machine = {
    id: 'local',
    name: 'PC',
    syntheses: {
      semaine: '2026-W45',
      redige_le: '2026-11-14',
      textes: { messages: 'Volume en hausse.', advisor: 'Peu utilisé.' },
    },
    manual: {},
    weeks: [week],
  };
  const report = { directory: root, machines: [{ ...machine, copy: null }], problems: [] };
  const parsed = parseWeeklyMetricsReport(report);
  assert.deepEqual(parsed.machines[0].syntheses.textes, machine.syntheses.textes, 'the comment is kept, not shown');
  const [view] = metrics.weekViews(machine);
  for (const indicator of Object.values(metrics.INDICATORS)) indicator.get(view);
  assert.deepEqual(
    Object.values(metrics.INDICATORS).filter((indicator) => /advisor/i.test(`${indicator.key} ${indicator.label}`)),
    [],
    'no indicator of the report speaks of it',
  );
});
