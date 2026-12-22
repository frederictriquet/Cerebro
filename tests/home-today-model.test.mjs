import assert from 'node:assert/strict';
import { test } from 'node:test';
// The clocks of this zone change on 28 March 2027 at 2 h: that day is 23 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree, expand, fakeReact, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-4] [SPEC-AG-6] The lines of the home panel « Aujourd'hui », without the screen: which meetings and runs are
// listed, on which day, in which order, with what to say on their right. Hours are local.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
// Tuesday 22 December 2026, 10:30.
const NOW = at(12, 22, 10, 30);
globalThis.window = { location: { hash: '' } };
const model = await createTree({}).load('home/today-model.ts');
const names = { fournil: 'Fournil', potager: 'Potager' };
const nameOf = (id) => names[id] ?? null;

const meeting = (title, start, end) => ({ title, start, end });
const item = (id, label, projectId = 'fournil') => ({ id, label, projectId });
const run = (id, itemId, dueAt, status = 'pending', patch = {}) => ({
  id,
  itemId,
  dueAt,
  status,
  reason: null,
  startedAt: null,
  finishedAt: null,
  ...patch,
});
const plan = (view, { projectId = null, now = NOW, withPast = false } = {}) =>
  model.todayPlan({ meetings: [], items: [], occurrences: [], ...view }, now, projectId, nameOf, withPast);
const titles = (entries) => entries.map((entry) => entry.title);

test('what a run says on its right: going on, waiting for a person or a place, late, or due within the hour', () => {
  const phase = (status, dueAt) => model.runPhase({ status, dueAt }, NOW);
  assert.deepEqual(phase('running', at(12, 22, 9)), { label: 'en cours', tone: 'current' });
  assert.deepEqual(phase('launching', at(12, 22, 10, 30)), { label: 'lancement', tone: 'current' });
  assert.deepEqual(phase('waiting-confirm', at(12, 22, 9)), { label: 'à valider', tone: 'soon' });
  assert.deepEqual(phase('waiting-confirm', at(12, 22, 18)), { label: 'à valider', tone: 'soon' });
  assert.deepEqual(phase('waiting-place', at(12, 22, 12)), { label: 'attend une place', tone: 'soon' });
  // A pending run whose time has come, and which the planner has not started, is late; it does not « go on ».
  assert.deepEqual(phase('pending', NOW), { label: 'en retard', tone: 'soon' });
  assert.deepEqual(phase('pending', NOW - 1), { label: 'en retard', tone: 'soon' });
  assert.deepEqual(phase('pending', at(12, 22, 8)), { label: 'en retard', tone: 'soon' });
  // Within the hour it counts down, as a meeting does; further away it says nothing.
  assert.deepEqual(phase('pending', NOW + 12 * 60_000), { label: 'dans 12 min', tone: 'soon' });
  assert.equal(phase('pending', NOW + 60 * 60_000)?.tone, 'soon');
  assert.equal(phase('pending', NOW + 60 * 60_000 + 1), null);
  // What is over says nothing: it is not listed.
  for (const status of ['succeeded', 'failed', 'missed', 'skipped', 'cancelled']) {
    assert.equal(phase(status, NOW + 60_000), null, status);
  }
});

test('the meetings that are not over and the runs that have not ended are listed, the others are not', () => {
  const found = plan({
    meetings: [
      meeting('Fini', at(12, 22, 9), at(12, 22, 10, 30)),
      meeting('Presque fini', at(12, 22, 9), at(12, 22, 10, 31)),
      meeting('À venir', at(12, 22, 16), at(12, 22, 17)),
    ],
    items: [item('a', 'Sauvegarde')],
    occurrences: [
      run('r1', 'a', at(12, 22, 11), 'pending'),
      run('r2', 'a', at(12, 22, 11), 'waiting-confirm'),
      run('r3', 'a', at(12, 22, 11), 'waiting-place'),
      run('r4', 'a', at(12, 22, 10), 'launching', { startedAt: at(12, 22, 10, 29) }),
      run('r5', 'a', at(12, 22, 10), 'running', { startedAt: at(12, 22, 10) }),
      run('r6', 'a', at(12, 22, 6), 'succeeded', { startedAt: at(12, 22, 6), finishedAt: at(12, 22, 6, 5) }),
      run('r7', 'a', at(12, 22, 7), 'failed'),
      run('r8', 'a', at(12, 22, 8), 'missed'),
      run('r9', 'a', at(12, 22, 12), 'skipped'),
      run('r10', 'a', at(12, 22, 13), 'cancelled'),
    ],
  });
  // A meeting that ends at 10:30 is over at 10:30.
  assert.deepEqual(
    found.today.map((entry) => entry.key),
    [
      'meeting|' + at(12, 22, 9) + '|Presque fini',
      'run|r5',
      'run|r4',
      'run|r1',
      'run|r2',
      'run|r3',
      'meeting|' + at(12, 22, 16) + '|À venir',
    ],
  );
  assert.deepEqual(found.tomorrow, []);
});

test('the desktop day lists what is over too, in its place, with how a run ended', () => {
  const view = {
    meetings: [
      meeting('Fini', at(12, 22, 9), at(12, 22, 10, 30)),
      meeting('Hier soir', at(12, 21, 22), at(12, 21, 23)),
      meeting('À venir', at(12, 22, 16), at(12, 22, 17)),
    ],
    items: [item('a', 'Sauvegarde')],
    occurrences: [
      run('r1', 'a', at(12, 22, 6), 'succeeded', { startedAt: at(12, 22, 6), finishedAt: at(12, 22, 6, 3) }),
      run('r2', 'a', at(12, 22, 7), 'succeeded'),
      run('r3', 'a', at(12, 22, 8), 'failed', { reason: 'code 1' }),
      run('r4', 'a', at(12, 22, 8, 30), 'missed', { reason: 'quota' }),
      run('r5', 'a', at(12, 22, 9, 30), 'skipped'),
      run('r6', 'a', at(12, 22, 9, 40), 'cancelled'),
      run('r7', 'a', at(12, 22, 11), 'waiting-confirm'),
      // Over, but of yesterday: not part of the day.
      run('r8', 'a', at(12, 21, 23), 'succeeded', { startedAt: at(12, 21, 23), finishedAt: at(12, 21, 23, 4) }),
    ],
  };
  const full = plan(view, { withPast: true });
  const row = (entry) => [entry.title, entry.past, entry.result, entry.phase?.label ?? null];
  assert.deepEqual(full.today.map(row), [
    ['Sauvegarde', true, { label: '✓ 3 min', tone: 'ok' }, null],
    ['Sauvegarde', true, { label: '✓ fait', tone: 'ok' }, null],
    ['Sauvegarde', true, { label: 'échouée : code 1', tone: 'bad' }, null],
    ['Sauvegarde', true, { label: 'non lancée : quota', tone: 'bad' }, null],
    ['Fini', true, null, null],
    ['Sauvegarde', true, { label: 'sautée', tone: 'muted' }, null],
    ['Sauvegarde', true, { label: 'annulée', tone: 'muted' }, null],
    ['Sauvegarde', false, null, 'à valider'],
    ['À venir', false, null, null],
  ]);
  // The phone keeps listing what is not over, whatever the day held.
  assert.deepEqual(titles(plan(view).today), ['Sauvegarde', 'À venir']);
  assert.equal(
    plan(view).today.every((entry) => !entry.past && entry.result === null),
    true,
  );
  // Tomorrow is as it was.
  const next = plan({ items: view.items, occurrences: [run('r9', 'a', at(12, 23, 8), 'pending')] }, { withPast: true });
  assert.deepEqual(next.tomorrow.map(row), [['Sauvegarde', false, null, null]]);
});

test('the panel opens on the first line that is not over, else on the last of the day', () => {
  const view = {
    meetings: [meeting('Fini', at(12, 22, 9), at(12, 22, 10)), meeting('À venir', at(12, 22, 16), at(12, 22, 17))],
    items: [item('a', 'Sauvegarde')],
    occurrences: [
      run('r1', 'a', at(12, 22, 6), 'succeeded', { startedAt: at(12, 22, 6), finishedAt: at(12, 22, 6, 3) }),
      run('r2', 'a', at(12, 22, 11), 'waiting-confirm'),
    ],
  };
  const opening = (patch, now = NOW) => model.openingEntry(plan({ ...view, ...patch }, { withPast: true, now }).today);
  // The first that is not over, not the last of the day.
  assert.equal(opening({})?.key, 'run|r2');
  // A run that waits for a person is not over, even when its hour went by.
  assert.equal(opening({}, at(12, 22, 12))?.key, 'run|r2');
  // Everything is over: the last line of the day.
  assert.equal(opening({ meetings: [view.meetings[0]], occurrences: [view.occurrences[0]] })?.title, 'Fini');
  assert.equal(model.openingEntry([]), null);
});

test('a run that is over by the hour it started, and one that is going on from yesterday', () => {
  const found = plan(
    {
      items: [item('a', 'Sauvegarde')],
      occurrences: [
        // Due the day before, started and ended today: it belongs to today by its start.
        run('r1', 'a', at(12, 21, 23, 50), 'succeeded', {
          startedAt: at(12, 22, 0, 10),
          finishedAt: at(12, 22, 0, 40),
        }),
        // Due and started the day before, over: not today.
        run('r2', 'a', at(12, 21, 23, 0), 'failed', { startedAt: at(12, 21, 23, 5), finishedAt: at(12, 21, 23, 20) }),
        // Going on since yesterday: today, not over.
        run('r3', 'a', at(12, 21, 23), 'running', { startedAt: at(12, 21, 23, 10) }),
      ],
    },
    { withPast: true },
  );
  assert.deepEqual(
    found.today.map((entry) => [entry.key, entry.past, entry.result?.label ?? null]),
    [
      // By the hour it started: the one going on began the evening before.
      ['run|r3', false, null],
      ['run|r1', true, '✓ 30 min'],
    ],
  );
});

test('an entry goes with the local day it starts, and what goes on belongs to today', () => {
  const found = plan({
    meetings: [
      // Started yesterday evening, ends today: it is today's.
      meeting('De nuit', at(12, 21, 22), at(12, 22, 11)),
      // Over since yesterday: not listed.
      meeting('Hier', at(12, 21, 22), at(12, 21, 23)),
      meeting('Fin de journée', at(12, 22, 23, 59), at(12, 23, 0, 30)),
      meeting('Début de demain', at(12, 23, 0, 0), at(12, 23, 0, 30)),
      meeting('Fin de demain', at(12, 23, 23, 59), at(12, 24, 0, 30)),
      meeting('Après-demain', at(12, 24, 0, 0), at(12, 24, 1)),
    ],
    items: [item('a', 'Sauvegarde')],
    occurrences: [
      run('r1', 'a', at(12, 22, 0, 5), 'running', { startedAt: at(12, 21, 23, 50) }),
      run('r2', 'a', at(12, 22, 23, 59)),
      run('r3', 'a', at(12, 23, 0, 0)),
      run('r4', 'a', at(12, 24, 0, 0)),
    ],
  });
  assert.deepEqual(titles(found.today), ['De nuit', 'Sauvegarde', 'Fin de journée', 'Sauvegarde']);
  assert.deepEqual(
    found.today.map((entry) => entry.hours),
    ['22:00–11:00', '23:50', '23:59–00:30', '23:59'],
  );
  assert.deepEqual(titles(found.tomorrow), ['Début de demain', 'Sauvegarde', 'Fin de demain']);
});

test('the day is the local one on the day the clocks change, 23 hours long', () => {
  const now = at(3, 28, 1, 30, 2027);
  const found = plan(
    {
      meetings: [
        meeting('Avant', at(3, 28, 1, 45, 2027), at(3, 28, 2, 15, 2027)),
        meeting('Soir', at(3, 28, 23, 30, 2027), at(3, 29, 0, 30, 2027)),
        meeting('Lendemain', at(3, 29, 0, 0, 2027), at(3, 29, 1, 0, 2027)),
        meeting('Surlendemain', at(3, 30, 0, 0, 2027), at(3, 30, 1, 0, 2027)),
      ],
    },
    { now },
  );
  assert.deepEqual(titles(found.today), ['Avant', 'Soir']);
  assert.deepEqual(titles(found.tomorrow), ['Lendemain']);
});

test('tomorrow is the local day after today, 25 hours long when the clocks go back', () => {
  // Saturday 30 October 2027 is a day of 24 hours, and the day after it lasts 25.
  const now = at(10, 30, 12, 0, 2027);
  const found = plan(
    {
      meetings: [
        meeting('Samedi soir', at(10, 30, 23, 30, 2027), at(10, 31, 0, 30, 2027)),
        meeting('Dimanche soir', at(10, 31, 23, 30, 2027), at(11, 1, 0, 30, 2027)),
        meeting('Lundi', at(11, 1, 0, 0, 2027), at(11, 1, 1, 0, 2027)),
      ],
    },
    { now },
  );
  assert.deepEqual(titles(found.today), ['Samedi soir']);
  assert.deepEqual(titles(found.tomorrow), ['Dimanche soir']);
});

test('what starts at the same hour is ordered by its end, a meeting before a run, then by name of key', () => {
  const found = plan({
    // By the key, « Atelier long » would come first: it is the end that puts « Visite courte » before it.
    meetings: [
      meeting('Atelier long', at(12, 22, 14), at(12, 22, 16)),
      meeting('Visite courte', at(12, 22, 14), at(12, 22, 15)),
    ],
    items: [item('a', 'Sauvegarde'), item('b', 'Relecture')],
    occurrences: [run('r2', 'a', at(12, 22, 14)), run('r1', 'b', at(12, 22, 14))],
  });
  assert.deepEqual(titles(found.today), ['Visite courte', 'Atelier long', 'Relecture', 'Sauvegarde']);
  assert.deepEqual(
    found.today.map((entry) => entry.kind),
    ['meeting', 'meeting', 'run', 'run'],
  );
});

test('a run goes by the hour it started when it has, and is named by its item', () => {
  const found = plan({
    items: [item('a', 'Sauvegarde du carnet')],
    occurrences: [
      run('r1', 'a', at(12, 22, 9), 'running', { startedAt: at(12, 22, 9, 4) }),
      run('r2', 'a', at(12, 22, 9, 30), 'launching'),
      run('r3', 'a', at(12, 22, 13), 'pending', { startedAt: at(12, 22, 12) }),
    ],
  });
  assert.deepEqual(
    found.today.map((entry) => [entry.hours, entry.start === entry.end, entry.title]),
    [
      ['09:04', true, 'Sauvegarde du carnet'],
      ['09:30', true, 'Sauvegarde du carnet'],
      // Only a run that goes on has started: a waiting one keeps the hour it is due.
      ['13:00', true, 'Sauvegarde du carnet'],
    ],
  );
  assert.deepEqual(
    found.today.map((entry) => entry.phase?.label ?? null),
    ['en cours', 'lancement', null],
  );
});

test('the project of a run is named on « Tous » only, and a project lists the runs of its items alone', () => {
  const view = {
    meetings: [meeting('Atelier', at(12, 22, 15), at(12, 22, 16))],
    items: [item('a', 'Sauvegarde', 'fournil'), item('b', 'Relecture', 'potager'), item('c', 'Nettoyage', null)],
    occurrences: [
      run('r1', 'a', at(12, 22, 14)),
      run('r2', 'b', at(12, 22, 17)),
      run('r3', 'c', at(12, 22, 18)),
      // The item is gone from the view (deleted meanwhile): the run keeps a neutral name and belongs to no project.
      run('r4', 'gone', at(12, 22, 19)),
    ],
  };
  const all = plan(view);
  assert.deepEqual(
    all.today.map((entry) => [entry.title, entry.project]),
    [
      ['Sauvegarde', 'Fournil'],
      ['Atelier', null],
      ['Relecture', 'Potager'],
      ['Nettoyage', null],
      ['Élément planifié', null],
    ],
  );
  const own = plan(view, { projectId: 'fournil' });
  assert.deepEqual(
    own.today.map((entry) => [entry.title, entry.project]),
    [
      ['Sauvegarde', null],
      ['Atelier', null],
    ],
  );
  assert.deepEqual(titles(plan(view, { projectId: 'potager' }).today), ['Atelier', 'Relecture']);
  assert.deepEqual(titles(plan(view, { projectId: 'absent' }).today), ['Atelier']);
});

test('an empty reading gives an empty plan, and the meetings a phase as in the palette', () => {
  assert.deepEqual(plan({}), { today: [], tomorrow: [] });
  const found = plan({
    meetings: [
      meeting('En cours', at(12, 22, 10), at(12, 22, 11)),
      meeting('Proche', at(12, 22, 10, 42), at(12, 22, 11)),
      meeting('Loin', at(12, 22, 15), at(12, 22, 16)),
    ],
  });
  assert.deepEqual(
    found.today.map((entry) => entry.phase),
    [{ label: 'en cours', tone: 'current' }, { label: 'dans 12 min', tone: 'soon' }, null],
  );
});

test('[SPEC-AG-6] a run of a task or an epic belongs to the project of that task or epic, on the home and in the names', () => {
  // The items of a task or an epic store no project: `ownerProjectId` says the one they work in.
  const view = {
    items: [
      { ...item('t', 'Sauvegarde de la base', null), ownerProjectId: 'fournil' },
      { ...item('e', 'Fiches produits', null), ownerProjectId: 'potager' },
      { ...item('m', 'Relecture', 'potager'), ownerProjectId: 'potager' },
      item('old', 'Machine ancienne', 'fournil'),
      item('none', 'Sans projet', null),
    ],
    occurrences: [
      run('r1', 't', at(12, 22, 12)),
      run('r2', 'e', at(12, 22, 13)),
      run('r3', 'm', at(12, 22, 14)),
      run('r4', 'old', at(12, 22, 15)),
      run('r5', 'none', at(12, 22, 16)),
    ],
  };
  assert.deepEqual(
    plan(view).today.map((entry) => [entry.title, entry.project]),
    [
      ['Sauvegarde de la base', 'Fournil'],
      ['Fiches produits', 'Potager'],
      ['Relecture', 'Potager'],
      ['Machine ancienne', 'Fournil'],
      ['Sans projet', null],
    ],
  );
  assert.deepEqual(titles(plan(view, { projectId: 'fournil' }).today), ['Sauvegarde de la base', 'Machine ancienne']);
  assert.deepEqual(titles(plan(view, { projectId: 'potager' }).today), ['Fiches produits', 'Relecture']);
});

test('the legend hides a kind of line without changing the order or the day of the others', () => {
  const entry = (key, kind, start) => ({
    key,
    kind,
    start,
    end: start,
    hours: '',
    title: key,
    project: null,
    phase: null,
  });
  const plan = {
    today: [entry('m1', 'meeting', 1), entry('r1', 'run', 2), entry('m2', 'meeting', 3), entry('r2', 'run', 4)],
    tomorrow: [entry('m3', 'meeting', 5), entry('r3', 'run', 6)],
  };
  const keys = (list) => list.map((item) => item.key);
  const all = model.visibleEntries(plan, { meeting: true, run: true });
  assert.deepEqual(keys(all.today), ['m1', 'r1', 'm2', 'r2']);
  assert.deepEqual(keys(all.tomorrow), ['m3', 'r3']);
  const runs = model.visibleEntries(plan, { meeting: false, run: true });
  assert.deepEqual([keys(runs.today), keys(runs.tomorrow)], [['r1', 'r2'], ['r3']]);
  const meetings = model.visibleEntries(plan, { meeting: true, run: false });
  assert.deepEqual([keys(meetings.today), keys(meetings.tomorrow)], [['m1', 'm2'], ['m3']]);
  const none = model.visibleEntries(plan, { meeting: false, run: false });
  assert.deepEqual([none.today, none.tomorrow], [[], []]);
});

test('a click on a legend button hides or shows its kind of line, and an emptied list says why', async () => {
  const view = {
    calendar: { enabled: true, error: null },
    meetings: [meeting('Atelier', at(12, 22, 15), at(12, 22, 16))],
    items: [item('i1', 'Sauvegarde')],
    occurrences: [run('r1', 'i1', at(12, 22, 14))],
  };
  const load = async (states) => {
    const fake = fakeReact(states);
    const tree = await createTree(
      {
        'polling.tsx': { useNow: () => NOW },
        'store.tsx': { useStore: () => ({ projects: [] }) },
        'home/HomePanel.tsx': { HomePanel: ({ tools, children }) => h('div', null, tools, children) },
      },
      fake.react,
    ).load('home/TodayPanel.tsx');
    const rendered = expand(tree.TodayView({ view, failure: null, now: NOW, projectId: null, nameOf }), []);
    return { rendered, updates: fake.updates };
  };
  const { rendered, updates } = await load([]);
  const legend = findAll(
    rendered,
    (node) => node.type === 'button' && String(node.props.className).startsWith('home-legend'),
  );
  assert.deepEqual(
    legend.map((node) => node.props['aria-pressed']),
    [true, true],
  );
  legend[0].props.onClick();
  legend[1].props.onClick();
  assert.deepEqual(updates, [
    { index: 0, value: { meeting: false, run: true } },
    { index: 0, value: { meeting: true, run: false } },
  ]);
  const runsOnly = await load([{ meeting: false, run: true }]);
  assert.match(textOf(runsOnly.rendered), /Sauvegarde/);
  assert.doesNotMatch(textOf(runsOnly.rendered), /Atelier/);
  const hidden = await load([{ meeting: false, run: false }]);
  assert.match(textOf(hidden.rendered), /Tout ce qui est prévu aujourd’hui est masqué par la légende\./);
  assert.doesNotMatch(textOf(hidden.rendered), /Rien de prévu|Atelier|Sauvegarde/);
  const pressed = findAll(hidden.rendered, (node) => node.type === 'button' && 'aria-pressed' in node.props);
  assert.deepEqual(
    pressed.map((node) => node.props['aria-pressed']),
    [false, false],
  );
});
