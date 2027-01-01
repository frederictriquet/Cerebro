import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-UI-6] [SPEC-DP-3] The Liste of a project as the mockup lays it out: the two bars over the table (the views, the
// statuses, the grouping and the « Filtrer… » field; the verdicts with their counts, the epic and the state of the
// automatic launch), the legend under it, and the « Triage » column that says where a task stands.

let pipeline = { view: null, error: null, missing: true };
const stubs = { 'pipeline/usePipeline.ts': { usePipeline: () => pipeline } };
const tree = createTree(stubs);
const { ListToolbar } = await tree.load('backlog/ListToolbar.tsx');
const { LaunchPill } = await tree.load('backlog/LaunchPill.tsx');
const { ListLegend } = await tree.load('backlog/ListLegend.tsx');
const { TriageMark } = await tree.load('backlog/TriageMark.tsx');
const { OPEN_VIEW } = await tree.load('backlog/list-model.ts');
const { rowStatus } = await createTree({}).load('backlog/triage-cell.ts');
const css = readFileSync(new URL('../web/src/backlog/backlog.css', import.meta.url), 'utf8');

const byComponent = (name, label) => (node) =>
  typeof node.type === 'function' && node.type.name === name && (label === undefined || node.props.label === label);
const epic = (id, title = `Epic ${id}`) => ({ id, title });
const props = (over = {}) => ({
  projectId: 'p',
  tasksView: 'list',
  onTasksView: () => {},
  view: OPEN_VIEW,
  counts: { todo: 8, started: 2, done: 6 },
  triageCounts: { autonomous: 6, human: 2, prerequisite: 9 },
  epics: [epic('e'), epic('f', 'An epic whose title is much too long for a button')],
  onChange: () => {},
  withFilters: true,
  ...over,
});

test('the first bar holds the views, the statuses with their counts, the grouping and the « Filtrer… » field', () => {
  const seen = [];
  const bar = ListToolbar(props({ onChange: (view) => seen.push(view) }));
  assert.equal(findAll(bar, byComponent('TasksViewToggle')).length, 1);
  const [statuses] = findAll(bar, byComponent('ToggleGroup', 'Statut'));
  assert.deepEqual([...statuses.props.pressed], ['todo', 'started']);
  assert.deepEqual(
    statuses.props.options.map((option) => option.label),
    ['À faire (8)', 'En cours (2)', 'Terminées (6)'],
  );
  statuses.props.onToggle('done');
  const [grouping] = findAll(bar, byComponent('ChoiceGroup', 'Grouper'));
  grouping.props.onChange('status');
  const [field] = findAll(bar, (node) => node.type === 'input');
  assert.equal(field.props.placeholder, 'Filtrer…');
  assert.equal(field.props.value, '');
  field.props.onChange({ target: { value: 'grille' } });
  assert.deepEqual(
    seen.map((view) => [[...view.statuses], view.grouping, view.query]),
    [
      [['todo', 'started', 'done'], 'epic', ''],
      [['todo', 'started'], 'status', ''],
      [['todo', 'started'], 'epic', 'grille'],
    ],
  );
});

test('the two bars are one block, a bar of the space: the panels come after it, not around it', () => {
  const html = renderToStaticMarkup(h(ListToolbar, props()));
  assert.match(
    html,
    /^<div class="tasks-bars"><div class="list-toolbar">.*<div class="list-toolbar">.*<\/div><\/div>$/s,
  );
  assert.equal([...html.matchAll(/<div class="list-toolbar">/g)].length, 2);
  const bare = renderToStaticMarkup(h(ListToolbar, props({ withFilters: false })));
  assert.equal([...bare.matchAll(/<div class="list-toolbar">/g)].length, 1, 'a project without task: the views only');
});

test('the second bar has one button per verdict with its count, the epics, and the launch pill', () => {
  const seen = [];
  const bar = ListToolbar(props({ onChange: (view) => seen.push(view) }));
  const chips = findAll(bar, (node) => node.type === 'button' && node.props.className?.includes('list-chip'));
  assert.deepEqual(
    chips.map((chip) => [textOf(chip), chip.props['aria-pressed'], chip.props.className]),
    [
      ['Autonome 6', true, 'list-chip triage-autonomous on'],
      ['Humain 2', true, 'list-chip triage-human on'],
      ['Prérequis 9', true, 'list-chip triage-prerequisite on'],
    ],
  );
  chips[1].props.onClick();
  assert.deepEqual([...seen[0].triage].sort(), ['autonomous', 'prerequisite'], 'a pressed button lists no more');
  const off = ListToolbar(props({ view: { ...OPEN_VIEW, triage: new Set(['human']) } }));
  const states = findAll(off, (node) => node.type === 'button' && node.props.className?.includes('list-chip')).map(
    (chip) => chip.props['aria-pressed'],
  );
  assert.deepEqual(states, [false, true, false]);
  const [choice] = findAll(bar, byComponent('ChoiceGroup', 'Epic'));
  assert.deepEqual(
    choice.props.options.map((option) => [option.value, option.label]),
    [
      ['*', 'Toutes'],
      ['e', 'Epic e'],
      ['f', 'An epic whose title is much…'],
      ['-', 'Sans epic'],
    ],
  );
  assert.equal(choice.props.options[2].title, 'An epic whose title is much too long for a button');
  choice.props.onChange('e');
  assert.equal(seen.at(-1).epic, 'e');
  assert.equal(findAll(bar, byComponent('LaunchPill')).length, 1);
  assert.equal(findAll(bar, byComponent('LaunchPill'))[0].props.projectId, 'p');
  const none = ListToolbar(props({ epics: [] }));
  assert.equal(findAll(none, byComponent('ChoiceGroup', 'Epic')).length, 0, 'no epic, nothing to choose');
});

test('a project without a task has the views and nothing to filter', () => {
  const bar = ListToolbar(props({ withFilters: false }));
  assert.equal(findAll(bar, byComponent('TasksViewToggle')).length, 1);
  for (const label of ['Statut', 'Grouper']) {
    assert.equal(findAll(bar, (node) => node.props?.label === label).length, 0, label);
  }
  assert.equal(findAll(bar, (node) => node.type === 'input').length, 0);
  assert.equal(findAll(bar, byComponent('LaunchPill')).length, 0);
});

test('what the head adds goes next to the field', () => {
  const marker = h('button', { 'data-fn': 'extra' }, 'Supprimer toutes les terminées');
  const html = renderToStaticMarkup(h(ListToolbar, props(), marker));
  assert.match(html, /<div class="list-end"><label class="list-search">.*<\/label><button data-fn="extra">/s);
});

test('the launch pill says whether the launch is on, how many tasks wait, and the places in its tooltip', () => {
  const view = (state, queue = 3, error = null) => ({
    launch: { state, error },
    columns: { queue: Array.from({ length: queue }, (_, i) => ({ id: `t${i}` })) },
    places: { machine: { used: 2, max: 4 } },
  });
  const draw = () => renderToStaticMarkup(h(LaunchPill, { projectId: 'p' }));
  pipeline = { view: view('on', 9), error: null, missing: false };
  const on = draw();
  assert.match(on, /class="pill status running list-launch"/);
  assert.match(on, /title="sessions 2\/4, ouvertes à la main comprises · 9 tâches en file dans ce projet"/);
  assert.match(on, /<span class="list-launch-dot"[^>]*><\/span>Lancement automatique · 9 en file/);
  pipeline = { view: view('on', 1), error: null, missing: false };
  assert.match(draw(), /1 tâche en file dans ce projet/);
  pipeline = { view: view('suspended', 0), error: null, missing: false };
  const suspended = draw();
  assert.match(suspended, /class="pill status waiting list-launch"/);
  assert.match(suspended, /list-launch-dot off[^>]*><\/span>Lancement suspendu · 0 en file/);
  pipeline = { view: view('error', 0, 'scheduler.json illisible'), error: null, missing: false };
  assert.match(draw(), /class="pill status failed list-launch" title="scheduler.json illisible">Lancement arrêté/);
  pipeline = { view: null, error: 'HTTP 500', missing: false };
  assert.match(draw(), /class="pill status failed list-launch" title="HTTP 500">Lancement : lecture impossible/);
  pipeline = { view: null, error: null, missing: false };
  assert.equal(draw(), '', 'still reading: nothing yet');
  pipeline = { view: null, error: null, missing: true };
  assert.equal(draw(), '', 'a project the Pipeline does not know');
});

test('the legend counts the tasks and epics of the project and names the marks of the table', () => {
  const html = renderToStaticMarkup(h(ListLegend, { tasks: 25, epics: 4, loose: 6 }));
  assert.match(html, /<span class="list-legend-count">25 tâches · 4 epics · 6 sans epic<\/span>/);
  assert.deepEqual(
    [...html.matchAll(/list-legend-key (triage-[a-z]+)"><i[^>]*><\/i>([^<]+)</g)].map(([, tone, text]) => [tone, text]),
    [
      ['triage-autonomous', 'autonome'],
      ['triage-human', 'humain'],
      ['triage-prerequisite', 'prérequis'],
      ['triage-started', 'en cours'],
      ['triage-running', 'en analyse'],
    ],
  );
  for (const text of ['dépendance bloquante', 'satisfaite', 'autre projet']) assert.ok(html.includes(text), text);
  assert.match(renderToStaticMarkup(h(ListLegend, { tasks: 1, epics: 1, loose: 0 })), /1 tâche · 1 epic · 0 sans epic/);
});

test('the Triage cell marks a verdict with its icon and the other states with a dot', () => {
  const mark = (tone) => renderToStaticMarkup(h(TriageMark, { tone }));
  for (const tone of ['autonomous', 'human', 'prerequisite']) assert.match(mark(tone), /^<svg /, tone);
  assert.notEqual(mark('autonomous'), mark('human'));
  assert.equal(mark('started'), '<i class="triage-mark" aria-hidden="true"></i>');
  assert.equal(mark('blocked'), '<i class="triage-mark" aria-hidden="true"></i>');
  for (const tone of ['todo', 'none', 'done']) assert.match(mark(tone), /class="triage-mark hollow"/, tone);
  assert.match(mark('running'), /class="triage-mark dotted"/);
});

const task = (over = {}) => ({ status: 'todo', execution: { type: 'llm' }, ...over });
const pill = (label, className) => ({ label, className });
const cell = (text, tone, title = text) => ({ text, tone, title });

test('[SPEC-PL-3] a question that waits for its owner shows on the row, whatever else the task is doing', () => {
  const asking = (openQuestions, over = {}) => task({ triage: { openQuestions }, ...over });
  const queued = cell('Analyse en file', 'running', 'Analyse en file : le verdict suivra');
  const shown = (...args) => {
    const { text, tone } = rowStatus(...args);
    return [text, tone];
  };
  assert.deepEqual(shown(asking(2), pill('Bloquée', 'blocked'), queued), ['Bloquée · Humain · 2 questions', 'human']);
  assert.deepEqual(shown(asking(1), pill('À faire', 'todo'), queued), ['Humain · 1 question', 'human']);
  assert.deepEqual(shown(asking(1), pill('Bloquée', 'blocked'), cell('Attend d41f', 'prerequisite')), [
    'Bloquée · Humain · 1 question',
    'human',
  ]);
  const { title } = rowStatus(asking(2), pill('Bloquée', 'blocked'), queued);
  assert.match(title, /^2 questions attendent ta réponse : choisis la tâche pour répondre\. Analyse en file/);
  // A verdict that already says « Humain » keeps its words, a correction included.
  const human = cell('Humain · 1 question · corrigé', 'human');
  assert.deepEqual(rowStatus(asking(1), pill('À faire', 'todo'), human), human);
  // Under way: the question of a later step is told beside the state; a session that waits already says so.
  const started = (className, label) => shown(asking(1, { status: 'started' }), pill(label, className), queued);
  assert.deepEqual(started('started', 'En cours'), ['En cours · 1 question', 'waiting']);
  assert.deepEqual(started('waiting', 'En attente'), ['En attente', 'waiting']);
  // Nothing asked now: the analysis is what the row says.
  assert.deepEqual(shown(asking(0), pill('Bloquée', 'blocked'), queued), ['Bloquée · Analyse en file', 'running']);
  assert.deepEqual(shown(asking(1, { status: 'done' }), pill('Terminée', 'done'), null), ['Terminée', 'done']);
});

test('[SPEC-PL-1] the Triage cell says where the task stands, and the verdict while it waits to be done', () => {
  assert.deepEqual(
    [rowStatus(task({ status: 'done' }), pill('Terminée', 'done'), null)].map(({ text, tone }) => [text, tone]),
    [['Terminée', 'done']],
  );
  const started = (label, className) =>
    rowStatus(task({ status: 'started' }), pill(label, className), cell('Humain · 1 question', 'human'));
  assert.deepEqual(
    [started('En cours', 'started'), started('En attente', 'waiting'), started('À valider', 'review')].map(
      ({ text, tone }) => [text, tone],
    ),
    [
      ['En cours', 'started'],
      ['En attente', 'waiting'],
      ['À valider', 'review'],
    ],
    'a task under way no longer has its verdict to decide',
  );
  const todo = (blocked, triage) =>
    rowStatus(task(), blocked ? pill('Bloquée', 'blocked') : pill('À faire', 'todo'), triage);
  assert.deepEqual(todo(false, cell('Autonome · 0,93', 'autonomous')), cell('Autonome · 0,93', 'autonomous'));
  assert.deepEqual(
    [todo(false, null), todo(false, cell('—', 'none'))].map(({ text, tone }) => [text, tone]),
    [
      ['À faire', 'todo'],
      ['À faire', 'todo'],
    ],
    'never analysed',
  );
  const blocked = todo(true, cell('—', 'none'));
  assert.deepEqual([blocked.text, blocked.tone], ['Bloquée', 'blocked']);
  assert.match(blocked.title, /attend la fin d’une autre tâche/);
  const prerequisite = todo(true, cell('Attend d41f', 'prerequisite'));
  assert.deepEqual([prerequisite.text, prerequisite.tone], ['Attend d41f', 'prerequisite'], 'it already says it waits');
  const both = todo(true, cell('Analyse échouée', 'failed', 'L’analyse a échoué'));
  assert.deepEqual([both.text, both.tone], ['Bloquée · Analyse échouée', 'failed']);
  assert.match(both.title, /^L’analyse a échoué\. Elle attend la fin d’une autre tâche$/);
  const command = rowStatus(
    task({ execution: { type: 'command' } }),
    pill('À faire', 'todo'),
    cell('Commande', 'command'),
  );
  assert.deepEqual([command.text, command.tone], ['Commande', 'command']);
});

test('the stylesheet lays the Liste out as bars at the root, then a panel that fills the height with the table and the legend', () => {
  const rule = (selector) => {
    const found = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()*+?^$|\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
    assert.ok(found, `${selector} has a rule`);
    return Object.fromEntries(
      [...found[1].matchAll(/([a-z-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value.trim()]),
    );
  };
  assert.equal(rule('.pane.padded:has(.list-space)').overflow, 'hidden', 'the screen does not scroll, the table does');
  assert.equal(rule('.list-split')['grid-template-columns'], 'minmax(0, 1fr) clamp(340px, 24vw, 420px)');
  assert.equal(rule('.list-panel').overflow, 'hidden');
  assert.equal(rule('.list-scroll').overflow, 'auto');
  assert.equal(rule('.list-scroll .task-table thead th').position, 'sticky', 'the head stays while the rows scroll');
  assert.equal(
    rule('.list-toolbar')['min-height'],
    '30px',
    'the row of the Pipeline: the views stay at the same height',
  );
  assert.deepEqual(
    Object.keys(rule('.list-toolbar')).filter((key) => /^(border|padding)/.test(key)),
    [],
    'a bar at the root has no frame nor margin of its own',
  );
  assert.equal(rule('.tasks-bars')['flex-direction'], 'column');
  assert.equal(rule('.list-search').width, '170px');
  assert.match(
    css,
    /\.list-space \.backlog-entry-form:has\(\.backlog-entry-text:placeholder-shown\) > button\[type='submit'\]\s*\{\s*display: none;/,
    'Enter adds the task: the button shows once there is a text',
  );
});
