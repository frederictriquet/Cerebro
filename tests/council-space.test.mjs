import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';
import { councilPlace, councilRowMeta, councilSelection, NEW_COUNCIL } from '../web/src/council/council-list.ts';

// [SPEC-UI-12] The Council space: the councils of the scope in a list at the left, the form that convenes a new one or
// the report of the council picked at the right. The real components run; the network, the store and the polling are
// replaced, and the form and the report stand for themselves.

const NOW = 10 * 3_600_000;
const world = { runs: null, projects: [], calls: [], listFailure: null, deleteFailure: null, polling: null };
const stubs = {
  'api.ts': {
    listCouncils: async (scope) => {
      world.calls.push(['listCouncils', scope]);
      if (world.listFailure !== null) throw new Error(world.listFailure);
      return world.runs;
    },
    deleteCouncil: async (id) => {
      world.calls.push(['deleteCouncil', id]);
      if (world.deleteFailure !== null) throw new Error(world.deleteFailure);
    },
  },
  'store.tsx': { useStore: () => ({ projects: world.projects }) },
  'polling.tsx': {
    useNow: () => NOW,
    usePolling: (fetcher, interval, options) => {
      world.polling = { fetcher, interval, options };
      return async () => {
        world.calls.push(['reload']);
      };
    },
  },
  'CouncilLaunch.tsx': { CouncilLaunch: function CouncilLaunch() {} },
  'CouncilRunView.tsx': { CouncilRunView: function CouncilRunView() {} },
  'ErrorBoundary.tsx': { ErrorBoundary: function ErrorBoundary() {} },
  'ActivityStatus.tsx': {
    ActivityStatus: function ActivityStatus({ children }) {
      return h('span', { role: 'status' }, children);
    },
  },
};

const advisor = (name) => ({ personaId: name.toLowerCase(), name });
const run = (id, over = {}) => ({
  id,
  projectId: null,
  status: 'succeeded',
  question: `Question ${id} ?`,
  startedAt: NOW - 2 * 3_600_000,
  advisors: [advisor('Pragmatique'), advisor('Sceptique')],
  ...over,
});
const projects = [
  { id: 'a', name: 'Atelier' },
  { id: 'c', name: 'Fournil' },
];

function reset(over = {}) {
  Object.assign(world, {
    runs: null,
    projects,
    calls: [],
    listFailure: null,
    deleteFailure: null,
    polling: null,
    ...over,
  });
}

const byComponent = (name) => (node) => typeof node.type === 'function' && node.type.name === name;
const byClass = (name) => (node) =>
  String(node.props?.className ?? '')
    .split(' ')
    .includes(name);

// The space run as a plain function: `states` feed its useState calls in order (runs, read failure, deletion failure,
// row picked), `props` are its properties.
async function space(props = {}, states = [], options = {}) {
  const fake = fakeReact(states, options);
  const fresh = createTree(stubs, fake.react);
  const { CouncilSpace, CouncilRow } = await fresh.load('council/CouncilSpace.tsx');
  return { tree: CouncilSpace(props), updates: fake.updates, CouncilRow };
}
const realTree = createTree(stubs);
const { CouncilSpace: RealSpace, CouncilRow: RealRow } = await realTree.load('council/CouncilSpace.tsx');

const rowsOf = (tree) => findAll(tree, byComponent('CouncilRow'));
const formRow = (tree) => findAll(tree, byClass('council-row-new'))[0];
const detailOf = (tree) => findAll(tree, byClass('council-detail'))[0];

test('the selection is the row picked, else the council of the route, else the form', () => {
  const picked = { kind: 'run', id: 'x' };
  assert.deepEqual(councilSelection(picked, 'r'), picked);
  assert.deepEqual(councilSelection(NEW_COUNCIL, 'r'), { kind: 'new' }, 'a pick of the form wins over the route');
  assert.deepEqual(councilSelection(null, 'r'), { kind: 'run', id: 'r' });
  assert.deepEqual(councilSelection(null, undefined), { kind: 'new' });
});

test('a council is held outside a project, in a project or in one that was deleted', () => {
  assert.equal(councilPlace({ projectId: null }, projects), 'Hors projet');
  assert.equal(councilPlace({ projectId: 'c' }, projects), 'Fournil');
  assert.equal(councilPlace({ projectId: 'gone' }, projects), 'Projet supprimé');
});

test('the second line of a row says when, where (every project only) and who', () => {
  const held = run('r', { projectId: 'a' });
  assert.equal(councilRowMeta(held, NOW, projects), 'il y a 2 h · Atelier · Pragmatique · Sceptique');
  assert.equal(councilRowMeta(held, NOW, null), 'il y a 2 h · Pragmatique · Sceptique');
  assert.equal(councilRowMeta({ ...held, advisors: [] }, NOW, null), 'il y a 2 h', 'no empty part is left');
  assert.equal(councilRowMeta({ ...held, projectId: null }, NOW, projects).split(' · ')[1], 'Hors projet');
});

test('the head says « Council » and counts the councils once the list has arrived', async () => {
  reset();
  const count = async (runs) => {
    const { tree } = await space({}, [runs]);
    return findAll(tree, byClass('space-count')).map(textOf);
  };
  assert.deepEqual(findAll((await space({}, [[run('a')]])).tree, (node) => node.type === 'h1').map(textOf), [
    'Council',
  ]);
  assert.deepEqual(await count([run('a'), run('b'), run('c')]), ['3 councils']);
  assert.deepEqual(await count([run('a')]), ['1 council']);
  assert.deepEqual(await count([]), ['0 council']);
  assert.deepEqual(await count(null), [], 'before the first answer nothing is counted');
});

test('the form comes first in the list and is open when nothing else is picked', async () => {
  reset();
  const { tree } = await space({}, [[run('a'), run('b')]]);
  const [form] = findAll(tree, byClass('council-row-new'));
  assert.equal(textOf(form), 'Nouveau council');
  assert.equal(form.props['aria-current'], 'true');
  assert.match(form.props.className, /\bselected\b/);
  assert.equal(
    findAll(tree, byClass('council-row')).indexOf(form),
    0,
    'the form is the first row, before the councils',
  );
  assert.deepEqual(
    rowsOf(tree).map((row) => [row.props.run.id, row.props.selected]),
    [
      ['a', false],
      ['b', false],
    ],
    'the councils follow in the order the server gave',
  );
  const detail = detailOf(tree);
  // The title carries what the form does as its help; no paragraph is written under it.
  const [title] = findAll(detail, (node) => node.type === 'h2');
  const [help] = findAll(title, (node) => typeof node.type === 'function' && node.type.name === 'Help');
  assert.equal(textOf(help.props.children), 'Nouveau council');
  assert.match(help.props.text, /^Soumettez une question à plusieurs conseillers/);
  assert.equal(findAll(detail, byClass('hint')).length, 0);
  assert.equal(findAll(detail, byComponent('CouncilRunView')).length, 0);
  const [launch] = findAll(detail, byComponent('CouncilLaunch'));
  assert.equal(launch.props.projectId, undefined, 'the scope « Tous » convenes outside any project');
  assert.equal(typeof launch.props.onOpened, 'function');
  assert.equal((await space({ projectId: 'a' }, [[]])).tree.props.className, 'council-space');
  const inProject = findAll((await space({ projectId: 'a' }, [[]])).tree, byComponent('CouncilLaunch'))[0];
  assert.equal(inProject.props.projectId, 'a');
});

test('the list and the detail sit in the shared split, the detail being the wide column', async () => {
  reset();
  const { tree } = await space({}, [[]]);
  assert.equal(tree.props['aria-label'], 'Council');
  const [split] = findAll(tree, byClass('space-split'));
  assert.match(split.props.className, /\bdetail-wide\b/);
  const [list] = findAll(tree, (node) => node.type === 'ul');
  assert.equal(list.props['aria-label'], 'Councils');
});

test('a row says the status, the question, when, where and who, and carries the whole question as title', () => {
  reset();
  const long = `${'Faut-il tout réécrire ? '.repeat(10)}fin`;
  const html = renderToStaticMarkup(
    h(RealRow, {
      run: run('r', { status: 'failed', question: long }),
      meta: 'il y a 2 h · Atelier',
      selected: false,
      onPick() {},
    }),
  );
  assert.match(html, /^<li><button type="button" class="council-row failed" title="Faut-il tout réécrire \?/);
  assert.match(html, /<span class="council-run-status failed">échec<\/span>/);
  assert.match(html, /<span class="council-row-question">Faut-il tout réécrire \? [^<]*…<\/span>/);
  assert.doesNotMatch(html, /fin<\/span>/, 'the question shown is shortened');
  assert.ok(html.includes(`title="${long}"`), 'the title keeps it whole');
  assert.match(html, /<span class="council-row-meta">il y a 2 h · Atelier<\/span>/);
  assert.doesNotMatch(html, /aria-current/);
  const picked = renderToStaticMarkup(
    h(RealRow, { run: run('r', { status: 'running' }), meta: '', selected: true, onPick() {} }),
  );
  assert.match(picked, /class="council-row running selected" aria-current="true"/);
  assert.match(picked, />en cours<\/span>/);
});

test('a click on a row is handed to its owner', () => {
  const picks = [];
  const tree = RealRow({ run: run('r'), meta: '', selected: false, onPick: () => picks.push('r') });
  const [button] = findAll(tree, (node) => node.type === 'button');
  button.props.onClick();
  assert.deepEqual(picks, ['r']);
});

test('the rows of every project name where the council was held, the rows of one project do not', async () => {
  reset();
  const runs = [run('a', { projectId: 'a' }), run('n')];
  const everywhere = rowsOf((await space({}, [runs])).tree).map((row) => row.props.meta);
  assert.deepEqual(everywhere, [
    'il y a 2 h · Atelier · Pragmatique · Sceptique',
    'il y a 2 h · Hors projet · Pragmatique · Sceptique',
  ]);
  const inProject = rowsOf((await space({ projectId: 'a' }, [runs])).tree).map((row) => row.props.meta);
  assert.deepEqual(inProject, ['il y a 2 h · Pragmatique · Sceptique', 'il y a 2 h · Pragmatique · Sceptique']);
});

test('the council the route names is open, its row selected, and the form is not', async () => {
  reset();
  const { tree } = await space({ councilId: 'b' }, [[run('a'), run('b')]]);
  assert.deepEqual(
    rowsOf(tree).map((row) => [row.props.run.id, row.props.selected]),
    [
      ['a', false],
      ['b', true],
    ],
  );
  assert.equal(formRow(tree).props['aria-current'], undefined);
  assert.doesNotMatch(formRow(tree).props.className, /selected/);
  const detail = detailOf(tree);
  assert.equal(findAll(detail, byComponent('CouncilLaunch')).length, 0);
  const [view] = findAll(detail, byComponent('CouncilRunView'));
  assert.equal(view.props.councilId, 'b');
  assert.equal(typeof view.props.onDelete, 'function');
  assert.equal(typeof view.props.onLeave, 'function');
  assert.equal(view.key, 'b', 'another council is another report: nothing of the previous one carries over');
  const [guard] = findAll(detail, byComponent('ErrorBoundary'));
  assert.equal(guard.props.zone, 'Council', 'the zone an error names');
  assert.equal(guard.props.resetKey, 'b', 'another council starts the report afresh');
  assert.equal(findAll(detailOf((await space({}, [[]])).tree), byComponent('ErrorBoundary'))[0].props.resetKey, 'new');
  // The route may name a council the list does not hold (yet): the report opens all the same.
  const unknown = await space({ councilId: 'zz' }, [[run('a')]]);
  assert.equal(findAll(detailOf(unknown.tree), byComponent('CouncilRunView'))[0].props.councilId, 'zz');
});

test('a pick wins over the route: a click on a row, then on the form, moves the detail', async () => {
  reset();
  const { tree, updates } = await space({ councilId: 'a' }, [[run('a'), run('b')]]);
  rowsOf(tree)[1].props.onPick();
  formRow(tree).props.onClick();
  assert.deepEqual(updates, [
    { index: 3, value: { kind: 'run', id: 'b' } },
    { index: 3, value: { kind: 'new' } },
  ]);
  const afterForm = await space({ councilId: 'a' }, [[run('a')], null, null, { kind: 'new' }]);
  assert.equal(findAll(detailOf(afterForm.tree), byComponent('CouncilLaunch')).length, 1);
  assert.equal(rowsOf(afterForm.tree)[0].props.selected, false);
  const afterRow = await space({}, [[run('a'), run('b')], null, null, { kind: 'run', id: 'b' }]);
  assert.equal(findAll(detailOf(afterRow.tree), byComponent('CouncilRunView'))[0].props.councilId, 'b');
});

test('leaving a council that runs on shows the form again, the council staying in the list', async () => {
  reset();
  const running = run('a', { status: 'running' });
  const { tree, updates } = await space({ councilId: 'a' }, [[running]]);
  findAll(detailOf(tree), byComponent('CouncilRunView'))[0].props.onLeave();
  assert.deepEqual(updates, [{ index: 3, value: { kind: 'new' } }]);
  assert.deepEqual(world.calls, [], 'nothing is read or deleted: the council goes on, the list keeps its row');
  const afterwards = await space({ councilId: 'a' }, [[running], null, null, { kind: 'new' }]);
  assert.equal(findAll(detailOf(afterwards.tree), byComponent('CouncilLaunch')).length, 1);
  assert.equal(rowsOf(afterwards.tree).length, 1);
});

test('a link to a council replaces the row picked by hand, and nothing else resets the pick', async () => {
  reset();
  const runs = [run('a'), run('b')];
  const picked = { kind: 'run', id: 'a' };
  // The route moves from one council to another, or from a council back to the space: the pick is dropped.
  const moved = await space({ councilId: 'b' }, [runs, null, null, picked, 'x']);
  assert.deepEqual(moved.updates, [
    { index: 4, value: 'b' },
    { index: 3, value: null },
  ]);
  const toSpace = await space({}, [runs, null, null, picked, 'x']);
  assert.deepEqual(
    toSpace.updates.map((update) => update.value),
    [undefined, null],
    'from #/c/x back to #/council',
  );
  // Same route: the pick stays, and the first draw makes no update.
  const same = await space({ councilId: 'b' }, [runs, null, null, picked, 'b']);
  assert.deepEqual(same.updates, []);
  assert.equal(findAll(detailOf(same.tree), byComponent('CouncilRunView'))[0].props.councilId, 'a');
  assert.deepEqual((await space({ councilId: 'b' }, [runs])).updates, []);
  assert.deepEqual((await space({}, [runs])).updates, []);
});

test('the form opens the report of the council it convened in the scope it is in, and reads the list again', async () => {
  reset();
  const { tree, updates } = await space({ projectId: 'a' }, [[run('a')]]);
  const [launch] = findAll(detailOf(tree), byComponent('CouncilLaunch'));
  launch.props.onOpened('new1');
  assert.deepEqual(updates, [{ index: 3, value: { kind: 'run', id: 'new1' } }]);
  assert.deepEqual(world.calls, [['reload']]);
});

test('deleting a council drops its row and returns to the form; another council stays open', async () => {
  reset();
  const states = [[run('a'), run('b')], null, 'old failure'];
  const open = await space({ councilId: 'a' }, states);
  findAll(detailOf(open.tree), byComponent('CouncilRunView'))[0].props.onDelete('a');
  await settle();
  assert.deepEqual(world.calls, [['deleteCouncil', 'a']]);
  assert.deepEqual(open.updates, [
    { index: 0, value: [run('b')] },
    { index: 3, value: { kind: 'new' } },
    { index: 2, value: null },
  ]);
  // A pick of another row is left as it is when a different council goes.
  reset();
  const other = await space({}, [[run('a'), run('b')], null, null, { kind: 'run', id: 'b' }]);
  findAll(detailOf(other.tree), byComponent('CouncilRunView'))[0].props.onDelete('a');
  await settle();
  assert.deepEqual(
    other.updates.map((update) => update.index),
    [0, 3, 2],
  );
  assert.deepEqual(other.updates[1].value, { kind: 'run', id: 'b' });
  // The route names the council that goes, no pick was made: the form takes its place.
  reset();
  const named = await space({ councilId: 'a' }, [[run('a')]]);
  findAll(detailOf(named.tree), byComponent('CouncilRunView'))[0].props.onDelete('a');
  await settle();
  assert.deepEqual(named.updates[1], { index: 3, value: { kind: 'new' } });
});

test('a deletion that fails says why next to the list and keeps the council', async () => {
  reset({ deleteFailure: 'Disque plein' });
  const { tree, updates } = await space({ councilId: 'a' }, [[run('a')]]);
  findAll(detailOf(tree), byComponent('CouncilRunView'))[0].props.onDelete('a');
  await settle();
  assert.deepEqual(updates, [{ index: 2, value: 'Disque plein' }]);
  const shown = await space({}, [[run('a')], null, 'Disque plein']);
  const [alert] = findAll(shown.tree, (node) => node.props?.role === 'alert');
  assert.equal(textOf(alert), 'Suppression impossible : Disque plein');
  assert.match(alert.props.className, /form-error space-error/);
});

test('a failed read says why, counts nothing and does not claim that no council exists', async () => {
  reset();
  const failed = await space({}, [null, 'Hors ligne']);
  const alerts = findAll(failed.tree, (node) => node.props?.role === 'alert').map(textOf);
  assert.deepEqual(alerts, ['Historique indisponible : Hors ligne']);
  assert.equal(findAll(failed.tree, byClass('space-count')).length, 0);
  assert.equal(findAll(failed.tree, byComponent('ActivityStatus')).length, 0, 'nothing is loading any more');
  assert.equal(findAll(failed.tree, byClass('empty-hint')).length, 0);
  assert.equal(textOf(formRow(failed.tree)), 'Nouveau council', 'the form stays reachable');
  assert.equal(findAll(failed.tree, byComponent('CouncilLaunch')).length, 1);
  // After a good answer, the failure and the failure of a deletion are two different notes.
  const both = await space({}, [[run('a')], 'Hors ligne', 'Disque plein']);
  assert.deepEqual(findAll(both.tree, (node) => node.props?.role === 'alert').map(textOf), [
    'Historique indisponible : Hors ligne',
    'Suppression impossible : Disque plein',
  ]);
  assert.deepEqual(
    findAll((await space({}, [[run('a')]])).tree, (node) => node.props?.role === 'alert'),
    [],
  );
});

test('the list says it is loading, then that there is no council yet', async () => {
  reset();
  const loading = await space({}, [null]);
  assert.deepEqual(
    findAll(loading.tree, byComponent('ActivityStatus')).map((node) => textOf(node.props.children)),
    ['Chargement…'],
  );
  assert.equal(findAll(loading.tree, byClass('empty-hint')).length, 0, 'unknown is not empty');
  const empty = await space({}, [[]]);
  assert.deepEqual(findAll(empty.tree, byClass('empty-hint')).map(textOf), ['Aucun council pour l’instant.']);
  assert.equal(findAll(empty.tree, byComponent('ActivityStatus')).length, 0);
  const some = await space({}, [[run('a')]]);
  assert.equal(findAll(some.tree, byClass('empty-hint')).length, 0);
  assert.equal(findAll(some.tree, byComponent('ActivityStatus')).length, 0);
});

test('the list is read at once, for the scope, and followed every 5 s while a council runs', async () => {
  reset({ runs: [run('a')] });
  const idle = await space({}, [[run('a'), run('b', { status: 'failed' })]], { effects: true });
  assert.deepEqual(world.calls, [['reload']], 'read at mount');
  assert.equal(world.polling.interval, 5000);
  assert.equal(world.polling.options.enabled, false, 'nothing runs: no follow-up');
  assert.equal(world.polling.options.immediate, false);
  await world.polling.fetcher();
  assert.deepEqual(world.calls.at(-1), ['listCouncils', undefined], 'every council for the scope « Tous »');
  world.polling.options.onData([run('a')]);
  world.polling.options.onError(new Error('Coupé'));
  assert.deepEqual(idle.updates, [
    { index: 0, value: [run('a')] },
    { index: 1, value: null },
    { index: 1, value: 'Coupé' },
  ]);
  await space({}, [[run('a'), run('b', { status: 'running' })]]);
  assert.equal(world.polling.options.enabled, true, 'a council runs: follow it');
  await space({}, [null]);
  assert.equal(world.polling.options.enabled, false);
  await space({ projectId: 'c' }, [[]]);
  await world.polling.fetcher();
  assert.deepEqual(world.calls.at(-1), ['listCouncils', 'c'], 'the councils of the project only');
});

test('the whole space renders for the scope, with the form while nothing else is picked', () => {
  reset();
  const html = renderToStaticMarkup(h(RealSpace, {}));
  assert.match(
    html,
    /^<section class="council-space" aria-label="Council"><header class="space-head"><h1>Council<\/h1><\/header>/,
  );
  assert.match(html, /<div class="space-split detail-wide">/);
  assert.match(
    html,
    /<button type="button" class="council-row council-row-new selected" aria-current="true">Nouveau council<\/button>/,
  );
  assert.match(html, /<span role="status">Chargement…<\/span>/);
  assert.doesNotMatch(html, /space-count|empty-hint/);
});

test('the home, the project and the route of a council mount the space, which the route tells which council', async () => {
  const read = (file) => readFile(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
  const [home, project, app] = await Promise.all([read('HomeView.tsx'), read('ProjectView.tsx'), read('App.tsx')]);
  const mounts = (source, element) =>
    new RegExp(`space === 'council' \\? \\(\\s*<ErrorBoundary [^>]*>\\s*${element}\\s*</ErrorBoundary>`).test(source);
  assert.ok(mounts(home, '<CouncilSpace councilId=\\{councilId\\} />'));
  assert.ok(mounts(project, '<CouncilSpace projectId=\\{project.id\\} />'));
  assert.match(app, /route\.kind === 'council' \? \(\s*<HomeView space="council" councilId=\{route\.councilId\} \/>/);
  assert.doesNotMatch(app, /CouncilRunView/);
  assert.doesNotMatch(home + project, /CouncilLaunch|home-council|project-panel/);
});
