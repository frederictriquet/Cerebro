import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, settle } from './fixtures/component-harness.mjs';

// [SPEC-PL-11] The cards Projet › Planification and Machine › Planificateur: the words, the checks made before a save,
// and what each click sends.
const calls = [];
const store = {
  pipelineVersion: 0,
  connected: true,
  updateProject: async (id, patch) => calls.push(['updateProject', id, patch]),
};
const stubs = {
  'store.tsx': { useStore: () => store },
  'LlmSelector.tsx': { LlmSelector: () => null },
  'settings/scheduler-api.ts': {
    loadScheduler: async () => view(),
    saveScheduler: async (patch) => {
      calls.push(['saveScheduler', patch]);
      return { ...view(), ...patch };
    },
  },
};
const planning = await createTree({}).load('settings/planning.ts');
const { parseWhole, parsePercentText, formatPercent, isClock, windowHint, DEFAULT_WINDOW } = planning;

const view = (over = {}) => ({
  maxSessions: 4,
  quotaPercent: 90,
  catchUpHours: 2,
  oneEntrustedRunAtATime: true,
  suspended: false,
  error: null,
  ...over,
});
const project = (over = {}) => ({
  id: 'p1',
  planningSettings: { window: null, parallel: 2, notifyOnFailure: true, proposeSessionOnQuota: false },
  ...over,
});

function expand(node) {
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
}
const text = (node) =>
  typeof node === 'string'
    ? node
    : Array.isArray(node)
      ? node.map(text).join('')
      : node?.props
        ? text(node.props.children)
        : '';
async function render(file, name, props, states = []) {
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load(file);
  return { tree: expand(tree[name](props)), updates: fake.updates };
}
const buttons = (tree, label) => findAll(tree, (node) => node.type === 'button' && text(node) === label);
const markup = async (file, name, props) => {
  const tree = await createTree(stubs).load(file);
  return renderToStaticMarkup(h(tree[name], props)).replaceAll('<!-- -->', '');
};

test('the fields read whole numbers, percentages and hours, and refuse the rest', () => {
  assert.equal(parseWhole('2', 64), 2);
  assert.equal(parseWhole(' 64 ', 64), 64);
  assert.equal(parseWhole('0', 64), 0);
  for (const refused of ['', 'deux', '-1', '2,5', '65', '1e2', '1 2', '0x10'])
    assert.equal(parseWhole(refused, 64), null, refused);
  assert.equal(parsePercentText('90'), 90);
  assert.equal(parsePercentText('87,5'), 87.5);
  assert.equal(parsePercentText('100'), 100);
  for (const refused of ['', '101', 'beaucoup', '-5', '90%']) assert.equal(parsePercentText(refused), null, refused);
  assert.equal(formatPercent(87.5), '87,5');
  assert.equal(formatPercent(90), '90');
  assert.equal(isClock('09:00'), true);
  assert.equal(isClock('23:59'), true);
  for (const refused of ['9:00', '24:00', '12:60', '', 'midi']) assert.equal(isClock(refused), false, refused);
});

test('the window says what it covers, and when it crosses midnight', () => {
  assert.equal(windowHint(null), 'Les tâches peuvent partir à toute heure.');
  assert.match(windowHint({ start: '09:00', end: '18:00' }), /hors de 09:00 – 18:00 ; « Lancer » part à toute heure/);
  assert.doesNotMatch(windowHint({ start: '09:00', end: '18:00' }), /minuit/);
  assert.match(windowHint({ start: '22:00', end: '06:00' }), /la fenêtre passe minuit/);
  assert.deepEqual(DEFAULT_WINDOW, { start: '09:00', end: '18:00' });
});

test('the answer of the scheduler route is read with its error, and a body that is not settings is refused', async () => {
  const { parseSchedulerView } = await import('../shared/scheduler.ts');
  assert.deepEqual(
    parseSchedulerView({
      maxSessions: 3,
      quotaPercent: 80,
      catchUpHours: 1,
      oneEntrustedRunAtATime: false,
      suspended: true,
      error: null,
    }),
    {
      maxSessions: 3,
      quotaPercent: 80,
      catchUpHours: 1,
      oneEntrustedRunAtATime: false,
      suspended: true,
      error: null,
    },
  );
  assert.equal(parseSchedulerView({ ...view(), error: 'JSON invalide' }).error, 'JSON invalide');
  assert.equal(parseSchedulerView({ ...view(), error: 3 }).error, null);
  assert.equal(parseSchedulerView(null), null);
  assert.equal(parseSchedulerView({ error: 'x' }), null, 'a body without the caps is not the settings');
  assert.equal(parseSchedulerView([]), null);
});

test('the planning card shows the window, the parallelism, the failure and the quota of the project', async () => {
  const day = await markup('settings/PlanningCard.tsx', 'PlanningCard', { project: project() });
  assert.match(day, /aria-checked="true"[^>]*>toute la journée/);
  assert.match(day, /Les tâches peuvent partir à toute heure/);
  assert.doesNotMatch(day, /type="time"/, 'no hour to set while the window is the whole day');
  assert.match(day, /aria-label="Sessions en parallèle"[^>]*value="2"/);
  // The number comes with its unit, the two switches share the line « Échec ».
  assert.match(day, /aria-label="Sessions en parallèle"[^>]*\/><span class="unit">sessions au plus<\/span>/);
  assert.match(
    day,
    /<span class="field-label">Échec<\/span><div class="setting-control"><label[^>]*><input type="checkbox" checked=""[^>]*\/>me notifier<\/label><label/,
  );
  assert.match(day, /type="checkbox" checked=""[^>]*\/>me notifier/);
  assert.match(day, /type="checkbox"[^>]*\/>quota atteint : proposer une nouvelle session/);
  assert.doesNotMatch(day, /<select/);

  const windowed = await markup('settings/PlanningCard.tsx', 'PlanningCard', {
    project: project({
      planningSettings: {
        window: { start: '22:00', end: '06:00' },
        parallel: 3,
        notifyOnFailure: false,
        proposeSessionOnQuota: true,
      },
    }),
  });
  assert.match(windowed, /aria-checked="true"[^>]*>de … à …/);
  assert.match(windowed, /aria-label="Début de la fenêtre" value="22:00"/);
  assert.match(windowed, /aria-label="Fin de la fenêtre" value="06:00"/);
  assert.match(windowed, /la fenêtre passe minuit/);
  assert.match(windowed, /value="3"/);
  assert.match(windowed, /type="checkbox"[^>]*\/>quota atteint[^]*$/);
  assert.doesNotMatch(windowed, /checked=""[^>]*\/>Échec/, 'the failure box is off');
});

test('a click on the window, the failure or the quota saves that setting of the project and nothing else', async () => {
  calls.length = 0;
  const { tree } = await render('settings/PlanningCard.tsx', 'PlanningCard', { project: project() });
  buttons(tree, 'de … à …')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['updateProject', 'p1', { planningSettings: { window: { start: '09:00', end: '18:00' } } }],
  ]);
  calls.length = 0;
  const boxes = findAll(tree, (node) => node.type === 'input' && node.props.type === 'checkbox');
  boxes[0].props.onChange({ target: { checked: false } });
  boxes[1].props.onChange({ target: { checked: true } });
  await settle();
  assert.deepEqual(calls, [
    ['updateProject', 'p1', { planningSettings: { notifyOnFailure: false } }],
    ['updateProject', 'p1', { planningSettings: { proposeSessionOnQuota: true } }],
  ]);
  calls.length = 0;
  const windowed = await render('settings/PlanningCard.tsx', 'PlanningCard', {
    project: project({ planningSettings: { ...project().planningSettings, window: { start: '09:00', end: '18:00' } } }),
  });
  buttons(windowed.tree, 'toute la journée')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [['updateProject', 'p1', { planningSettings: { window: null } }]]);
  calls.length = 0;
  buttons(windowed.tree, 'de … à …')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [], 'the choice already made is not sent again');
});

test('the scheduler card says it is reading, shows the settings of the machine and what an unreadable file means', async () => {
  const reading = await render('settings/SchedulerCard.tsx', 'SchedulerCard', {});
  assert.match(text(reading.tree), /Lecture du planificateur…/);
  const failed = await render('settings/SchedulerCard.tsx', 'SchedulerCard', {}, [null, 'Délai dépassé']);
  assert.match(text(failed.tree), /Délai dépassé/);
  assert.equal(buttons(failed.tree, 'Réessayer').length, 1);

  const loaded = await render('settings/SchedulerCard.tsx', 'SchedulerCard', {}, [view()]);
  const fields = Object.fromEntries(
    findAll(loaded.tree, (node) => node.type === 'input' && node.props['data-field']).map((node) => [
      node.props['data-field'],
      node.props.value,
    ]),
  );
  assert.deepEqual(fields, { maxSessions: '4', quotaPercent: '90', catchUpHours: '2' });
  const words = text(loaded.tree);
  assert.match(words, /Lancement automatique/);
  assert.match(words, /une exécution à la fois/);
  assert.doesNotMatch(words, /illisible/);
  const broken = await render('settings/SchedulerCard.tsx', 'SchedulerCard', {}, [view({ error: 'JSON invalide' })]);
  assert.match(text(broken.tree), /scheduler\.json est illisible, rien ne part tout seul : JSON invalide/);
});

test('the scheduler card sends the choice made, and nothing when the choice is the one already in force', async () => {
  calls.length = 0;
  const { tree } = await render('settings/SchedulerCard.tsx', 'SchedulerCard', {}, [view()]);
  buttons(tree, 'suspendu')[0].props.onClick();
  buttons(tree, 'plusieurs en même temps')[0].props.onClick();
  buttons(tree, 'actif')[0].props.onClick();
  buttons(tree, 'une exécution à la fois')[0].props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['saveScheduler', { suspended: true }],
    ['saveScheduler', { oneEntrustedRunAtATime: false }],
  ]);
});
