import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTree } from './fixtures/component-harness.mjs';

// [SPEC-UI-1] What the status bar shows of the quotas, without the screen: which accounts, which gauges, under which name.
// The readings are invented, of the shape the machine sends: two Claude accounts with long names, Codex, Grok without a
// quota and Gemini with four gauges.
const { summaryEntries, barLabel } = await createTree({}).load('frame/usage-summary.ts');

const win = (label, percent, minutes = null) => ({ label, percent, resetsAt: null, minutes });
const reading = (agent, windows, extra = {}) => ({
  agent,
  windows,
  auth: null,
  updatedAt: null,
  error: null,
  ...extra,
});
const MAIN = { id: null, label: 'atelier.du.fournil.principal@example.test' };
const SECOND = { id: 'second', label: 'atelier.du.fournil.secours@example.test' };
const usage = () => [
  reading('claude', [win('5 h', 2, 300), win('Semaine', 15, 10_080), win('Semaine Fable', 0, 10_080)], {
    account: MAIN,
  }),
  reading('claude', [win('5 h', 40, 300), win('Semaine', 70, 10_080), win('Semaine Fable', 10, 10_080)], {
    account: SECOND,
  }),
  reading('codex', [win('5 h', 3, 300), win('Semaine', 0, 10_080)]),
  reading('grok', [], { error: 'aucun quota publié' }),
  reading('gemini', [
    win('Gemini 5 h', 20, 300),
    win('Gemini Semaine', 86, 10_080),
    win('Claude/GPT 5 h', 5, 300),
    win('Claude/GPT Semaine', 12, 10_080),
  ]),
];
const shown = (entries) =>
  entries.map((entry) => [entry.name, entry.windows.map((w) => `${w.label} ${w.window.percent}`)]);

test('the bar names each agent briefly and shows the week of every account but the main Claude one, which shows all', () => {
  assert.deepEqual(shown(summaryEntries(usage(), null)), [
    ['claude', ['5 h 2', 'sem. 15', 'Fable 0']],
    ['claude 2', ['sem. 70']],
    ['codex', ['sem. 0']],
    ['gemini', ['sem. 86']],
  ]);
  // The long name of an account is not in the bar: the entry keeps the reading for the tooltip.
  const entries = summaryEntries(usage(), null);
  assert.equal(entries[1].usage.account.label, SECOND.label);
  assert.equal(
    entries.some((entry) => entry.name.includes('atelier')),
    false,
  );
});

test('an account that publishes no quota and the gauges of other models stay in the panel', () => {
  const entries = summaryEntries(usage(), null);
  assert.equal(
    entries.find((entry) => entry.usage.agent === 'grok'),
    undefined,
  );
  assert.equal(
    entries
      .flatMap((entry) => entry.windows.map((w) => w.window.label))
      .some((label) => label.startsWith('Claude/GPT')),
    false,
  );
  // A Grok that failed to read is not « without quota » when it has gauges, and another agent that read nothing is
  // still shown, with its reason.
  const failing = summaryEntries([reading('codex', [], { error: 'hors ligne' })], null);
  assert.deepEqual(shown(failing), [['codex', []]]);
});

test('a gauge at the ceiling of the scheduler is always shown, wherever it comes from', () => {
  const entries = summaryEntries(usage(), 40);
  assert.deepEqual(shown(entries), [
    ['claude', ['5 h 2', 'sem. 15', 'Fable 0']],
    ['claude 2', ['5 h 40', 'sem. 70']],
    ['codex', ['sem. 0']],
    ['gemini', ['sem. 86']],
  ]);
  // The Claude/GPT gauge of Gemini is shown too once it reaches the ceiling, under its own name.
  const hot = usage();
  hot[4].windows[3].percent = 55;
  assert.deepEqual(shown(summaryEntries(hot, 50)).at(-1), ['gemini', ['sem. 86', 'Claude/GPT sem. 55']]);
  // A ceiling of 0 shows every gauge, which is why the accounts of the status bar are then all held out.
  assert.equal(
    summaryEntries(usage(), 0).reduce((count, entry) => count + entry.windows.length, 0),
    3 + 3 + 2 + 4,
  );
});

test('a single Claude account is « claude », and an account that publishes no week shows its own windows', () => {
  assert.deepEqual(shown(summaryEntries([usage()[0]], null)), [['claude', ['5 h 2', 'sem. 15', 'Fable 0']]]);
  const noWeek = [reading('codex', [win('5 h', 9, 300), win('Limite', 4)])];
  assert.deepEqual(shown(summaryEntries(noWeek, null)), [['codex', ['5 h 9', 'Limite 4']]]);
  // The gauges of the other models are left out of that fallback too.
  const noWeekGemini = [reading('gemini', [win('Gemini 5 h', 20, 300), win('Claude/GPT 5 h', 5, 300)])];
  assert.deepEqual(shown(summaryEntries(noWeekGemini, null)), [['gemini', ['5 h 20']]]);
  // Only the first Claude entry is the main one, in whatever order the other agents come.
  const mixed = [usage()[2], usage()[1], usage()[0]];
  assert.deepEqual(
    shown(summaryEntries(mixed, null)).map(([name]) => name),
    ['codex', 'claude', 'claude 2'],
  );
  assert.deepEqual(shown(summaryEntries(mixed, null))[1], ['claude', ['5 h 40', 'sem. 70', 'Fable 10']]);
});

test('the names of the windows in the bar', () => {
  assert.equal(barLabel(win('Semaine', 0), 'claude'), 'sem.');
  assert.equal(barLabel(win('Semaine Fable', 0), 'claude'), 'Fable');
  assert.equal(barLabel(win('Semaine Opus', 0), 'claude'), 'Opus');
  assert.equal(barLabel(win('Gemini Semaine', 0), 'gemini'), 'sem.');
  assert.equal(barLabel(win('Claude/GPT Semaine', 0), 'gemini'), 'Claude/GPT sem.');
  assert.equal(barLabel(win('5 h', 0), 'codex'), '5 h');
});
