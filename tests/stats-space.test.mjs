import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, textOf } from './fixtures/component-harness.mjs';
import { DEFAULT_PERIOD, PERIODS, periodLabel, periodSessionCount, statsPick } from '../web/src/stats/stats-model.ts';

// [SPEC-UI-12] The Stats space: the periods (and, for the scope « Tous », the weekly analysis) in a list at the left,
// the use of the LLMs over the period picked at the right. The real components run; what they show (the use of the
// LLMs, the weekly analysis) stands for itself.

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 21, 12, 0, 0).getTime();
const session = (id, daysAgo, over = {}) => ({
  id,
  agent: 'claude',
  model: null,
  status: 'idle',
  createdAt: NOW - daysAgo * DAY,
  ...over,
});
// Two weeks ago is within 30 days, three months ago only within « Tout », tomorrow is not created yet.
const sessions = [session('a', 1), session('b', 14, { agent: 'codex' }), session('c', 90), session('d', -1)];

const world = { polling: null };
const stubs = {
  'ErrorBoundary.tsx': { ErrorBoundary: function ErrorBoundary() {} },
  'LlmUsageStats.tsx': { LlmUsageStats: function LlmUsageStats() {} },
  'WeeklyMetrics.tsx': { WeeklyMetrics: function WeeklyMetrics() {} },
  'AgentLabel.tsx': { AgentLabel: function AgentLabel() {} },
  'api.ts': { getSessionTokenUsage: async () => [] },
  'polling.tsx': {
    usePolling: (fetcher, interval, options) => {
      world.polling = { fetcher, interval, options };
      return async () => {};
    },
  },
};

const byComponent = (name) => (node) => typeof node.type === 'function' && node.type.name === name;
const byClass = (name) => (node) =>
  String(node.props?.className ?? '')
    .split(' ')
    .includes(name);

// The space run as a plain function: `states` feed its useState (what is picked).
async function space(props, states = []) {
  const fake = fakeReact(states);
  const fresh = createTree(stubs, fake.react);
  const { StatsSpace, StatsRow } = await fresh.load('stats/StatsSpace.tsx');
  return { tree: StatsSpace({ sessions, now: NOW, withWeekly: true, ...props }), updates: fake.updates, StatsRow };
}
const { StatsRow: RealRow } = await createTree(stubs).load('stats/StatsSpace.tsx');
const rowsOf = (tree) =>
  findAll(tree, byComponent('StatsRow')).map((row) => [row.props.label, row.props.count, row.props.selected]);

test('the periods are 7 days, 30 days and all, 7 days being the one shown first', () => {
  assert.deepEqual(
    PERIODS.map((period) => [period.value, period.label]),
    [
      ['7d', '7 jours'],
      ['30d', '30 jours'],
      ['all', 'Tout'],
    ],
  );
  assert.equal(DEFAULT_PERIOD, '7d');
  assert.deepEqual(
    PERIODS.map((period) => periodLabel(period.value)),
    ['7 jours', '30 jours', 'Tout'],
  );
});

test('a period counts the sessions created within it, none that is not created yet', () => {
  assert.equal(periodSessionCount(sessions, '7d', NOW), 1);
  assert.equal(periodSessionCount(sessions, '30d', NOW), 2);
  assert.equal(periodSessionCount(sessions, 'all', NOW), 3);
  assert.equal(periodSessionCount([], 'all', NOW), 0);
});

test('the weekly analysis is a pick of the scope « Tous » only; elsewhere the first period takes its place', () => {
  assert.equal(statsPick('weekly', true), 'weekly');
  assert.equal(statsPick('weekly', false), '7d');
  assert.equal(statsPick('30d', false), '30d');
  assert.equal(statsPick('all', true), 'all');
});

test('the list says each period with its number of sessions, and the one shown is selected', async () => {
  assert.deepEqual(rowsOf((await space({})).tree), [
    ['7 jours', '1 session', true],
    ['30 jours', '2 sessions', false],
    ['Tout', '3 sessions', false],
    ['Analyse hebdomadaire', undefined, false],
  ]);
  assert.deepEqual(rowsOf((await space({}, ['30d'])).tree), [
    ['7 jours', '1 session', false],
    ['30 jours', '2 sessions', true],
    ['Tout', '3 sessions', false],
    ['Analyse hebdomadaire', undefined, false],
  ]);
  assert.deepEqual(rowsOf((await space({}, ['weekly'])).tree)[3], ['Analyse hebdomadaire', undefined, true]);
  assert.deepEqual(rowsOf((await space({ sessions: [] })).tree)[0], ['7 jours', '0 session', true]);
});

test('a project has no weekly analysis: its list holds the periods only', async () => {
  const project = await space({ withWeekly: false, sessions: [session('a', 1)] });
  assert.deepEqual(rowsOf(project.tree), [
    ['7 jours', '1 session', true],
    ['30 jours', '1 session', false],
    ['Tout', '1 session', false],
  ]);
  // A pick of the weekly analysis made in « Tous » does not carry over to a project.
  const carried = await space({ withWeekly: false }, ['weekly']);
  assert.equal(rowsOf(carried.tree)[0][2], true);
  assert.equal(findAll(carried.tree, byComponent('WeeklyMetrics')).length, 0);
});

test('a click on a row picks it', async () => {
  const { tree, updates } = await space({});
  const [seven, thirty, all, weekly] = findAll(tree, byComponent('StatsRow'));
  thirty.props.onPick();
  all.props.onPick();
  weekly.props.onPick();
  seven.props.onPick();
  assert.deepEqual(
    updates.map((update) => update.value),
    ['30d', 'all', 'weekly', '7d'],
  );
});

test('the detail shows the use of the LLMs over the period picked, or the weekly analysis', async () => {
  for (const period of ['7d', '30d', 'all']) {
    const { tree } = await space({}, [period]);
    const [stats] = findAll(tree, byComponent('LlmUsageStats'));
    assert.equal(stats.props.period, period);
    assert.equal(stats.props.sessions, sessions);
    assert.equal(stats.props.now, NOW);
    assert.equal(findAll(tree, byComponent('WeeklyMetrics')).length, 0);
    const [guard] = findAll(findAll(tree, byClass('stats-detail')), byComponent('ErrorBoundary'));
    assert.equal(guard.props.zone, 'Statistiques');
  }
  const weekly = await space({}, ['weekly']);
  assert.equal(findAll(weekly.tree, byComponent('LlmUsageStats')).length, 0);
  assert.equal(findAll(weekly.tree, byComponent('WeeklyMetrics')).length, 1);
  assert.equal(
    findAll(findAll(weekly.tree, byClass('stats-detail')), byComponent('ErrorBoundary'))[0].props.zone,
    'Analyse hebdomadaire',
  );
  const fallback = await space({ withWeekly: false }, ['weekly']);
  assert.equal(findAll(fallback.tree, byComponent('LlmUsageStats'))[0].props.period, '7d');
});

test('the space is « Stats », with the periods in the narrow column and the detail in the wide one', async () => {
  const { tree } = await space({});
  assert.equal(tree.props['aria-label'], 'Stats');
  assert.deepEqual(findAll(tree, (node) => node.type === 'h1').map(textOf), ['Stats']);
  const [split] = findAll(tree, byClass('space-split'));
  assert.match(split.props.className, /\bdetail-wide\b/);
  const [list] = findAll(tree, (node) => node.type === 'ul');
  assert.equal(list.props['aria-label'], 'Périodes');
  assert.equal(findAll(tree, byClass('stats-detail')).length, 1);
});

test('a row is a button that says what it is, its count when it has one, and whether it is the one shown', () => {
  const html = renderToStaticMarkup(
    h(RealRow, { label: '30 jours', count: '2 sessions', selected: true, onPick() {} }),
  );
  assert.equal(
    html,
    '<li><button type="button" class="stats-row selected" aria-current="true"><span>30 jours</span><span class="stats-row-count">2 sessions</span></button></li>',
  );
  const bare = renderToStaticMarkup(h(RealRow, { label: 'Analyse hebdomadaire', selected: false, onPick() {} }));
  assert.equal(bare, '<li><button type="button" class="stats-row"><span>Analyse hebdomadaire</span></button></li>');
});

test('the button of a row picks it when it is clicked, and says which row is the one shown', async () => {
  const picks = [];
  const tree = RealRow({ label: 'Tout', count: '3 sessions', selected: true, onPick: () => picks.push('Tout') });
  const [button] = findAll(tree, (node) => node.type === 'button');
  assert.deepEqual(picks, []);
  button.props.onClick();
  assert.deepEqual(picks, ['Tout']);
  assert.equal(button.props['aria-current'], 'true');
  const other = RealRow({ label: 'Tout', selected: false, onPick() {} });
  assert.equal(findAll(other, (node) => node.type === 'button')[0].props['aria-current'], undefined);
});

test('the use of the LLMs follows the period it is given and no longer has a selector of its own', async () => {
  const source = await readFile(new URL('../web/src/LlmUsageStats.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /ChoiceGroup|useState<UsagePeriod>/);
  const render = async (period) => {
    const fake = fakeReact([]);
    const { LlmUsageStats } = await createTree(stubs, fake.react).load('LlmUsageStats.tsx');
    return LlmUsageStats({ sessions, now: NOW, period });
  };
  for (const [period, total, label] of [
    ['7d', '1 session', '7 jours'],
    ['30d', '2 sessions', '30 jours'],
    ['all', '3 sessions', 'Tout'],
  ]) {
    const tree = await render(period);
    assert.equal(textOf(findAll(tree, byClass('llm-stats-total'))[0]), total);
    assert.match(textOf(findAll(tree, (node) => node.type === 'p')[0]), new RegExp(`· période : ${label}$`));
    assert.deepEqual(
      findAll(tree, (node) => String(node.props?.['aria-label'] ?? '').startsWith('Période')),
      [],
      'no selector of the period in the card',
    );
  }
});

test('the home and the project mount the space with the sessions of their scope', async () => {
  const read = (file) => readFile(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
  const [home, project] = await Promise.all([read('HomeView.tsx'), read('ProjectView.tsx')]);
  const mounts = (source, element) =>
    new RegExp(`space === 'stats' \\? \\(\\s*<ErrorBoundary [^>]*>\\s*${element}\\s*</ErrorBoundary>`).test(source);
  assert.ok(mounts(home, '<StatsSpace sessions=\\{sessions\\} now=\\{now\\} withWeekly />'));
  assert.ok(mounts(project, '<StatsSpace sessions=\\{projectSessions\\} now=\\{now\\} withWeekly=\\{false\\} />'));
  assert.doesNotMatch(home + project, /LlmUsageStats|WeeklyMetrics/);
});
