import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClaudeUsage } from '../server/usage.ts';

// Shape returned by GET /api/oauth/usage on 2026-12-18 (trimmed).
const body = {
  five_hour: { utilization: 2.0, resets_at: '2026-12-18T14:40:00+00:00' },
  seven_day: { utilization: 8.0, resets_at: '2026-12-23T23:00:00+00:00' },
  seven_day_opus: null,
  seven_day_sonnet: null,
  limits: [
    { kind: 'session', percent: 2, resets_at: '2026-12-18T14:40:00+00:00', scope: null },
    { kind: 'weekly_all', percent: 8, resets_at: '2026-12-23T23:00:00+00:00', scope: null },
    {
      kind: 'weekly_scoped',
      percent: 31,
      resets_at: '2026-12-23T23:00:00+00:00',
      scope: { model: { id: null, display_name: 'Fable' }, surface: null },
      scope_key: 'fable',
    },
  ],
};

test('a model-scoped weekly limit becomes a « Semaine <model> » window', () => {
  assert.deepEqual(parseClaudeUsage(body), [
    { label: '5 h', percent: 2, minutes: 300, resetsAt: '2026-12-18T14:40:00+00:00' },
    { label: 'Semaine', percent: 8, minutes: 10_080, resetsAt: '2026-12-23T23:00:00+00:00' },
    { label: 'Semaine Fable', percent: 31, minutes: 10_080, resetsAt: '2026-12-23T23:00:00+00:00' },
  ]);
});

test('a model already covered by a fixed key is not listed twice', () => {
  const windows = parseClaudeUsage({
    seven_day_opus: { utilization: 40, resets_at: null },
    limits: [{ kind: 'weekly_scoped', percent: 41, resets_at: null, scope: { model: { display_name: 'Opus' } } }],
  });
  assert.deepEqual(windows, [{ label: 'Semaine Opus', percent: 40, minutes: 10_080, resetsAt: null }]);
});

test('scoped limits without a model name and bodies without limits are ignored', () => {
  assert.deepEqual(
    parseClaudeUsage({ limits: [{ kind: 'weekly_scoped', percent: 5, scope: { surface: 'cowork' } }] }),
    [],
  );
  assert.deepEqual(parseClaudeUsage({ five_hour: { utilization: 150, resets_at: null } }), [
    { label: '5 h', percent: 100, minutes: 300, resetsAt: null },
  ]);
});
