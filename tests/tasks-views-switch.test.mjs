import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-UI-6] The structure of the Pipeline holds for the three views of the Tâches space: the choice « Pipeline · Liste ·
// Carte » and the tools of the view are bars at the root of the space, then the panels; no panel holds the bars. So the
// choice of the view stays at the very same pixel when the view changes, in « Tous » and in a project, at 1440 and
// 1920 px. The style sheets are the application's, the bars are the real components (the Liste, the Carte, the filters
// of « Tous »); the strip of the Pipeline is its markup (`Strip` in pipeline/Pipeline.tsx).

const root = new URL('../web/src/', import.meta.url).pathname;
const sheets = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sheets(join(dir, entry.name)) : entry.name.endsWith('.css') ? [join(dir, entry.name)] : [],
  );
// The base sheet first, the sheets of the spaces after it.
const css = [
  join(root, 'styles.css'),
  ...sheets(root)
    .filter((file) => file !== join(root, 'styles.css'))
    .sort(),
]
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');

const stubs = {
  'pipeline/usePipeline.ts': { usePipeline: () => ({ view: null, error: null, missing: true }) },
  'store.tsx': { useStore: () => ({ epics: [{ id: 'e', projectId: 'p', title: 'Commandes', dueDate: null }] }) },
};
const tree = createTree(stubs);
const { ListToolbar } = await tree.load('backlog/ListToolbar.tsx');
const { ListFilters } = await tree.load('backlog/ListFilters.tsx');
const { CarteBars } = await tree.load('backlog/CarteBars.tsx');
const { TasksViewToggle } = await tree.load('backlog/TasksViewToggle.tsx');
const { OPEN_VIEW } = await tree.load('backlog/list-model.ts');
const { DEFAULT_MAP_OPTIONS } = await tree.load('backlog/carte-state.ts');
const { analyse, taskGraph } = await tree.load('backlog/graph.ts');

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}`,
  status: 'todo',
  sessionId: null,
  dependsOn: [],
  execution: { type: 'llm' },
  epicId: null,
  originTaskId: null,
  dueDate: null,
  triage: null,
  ...over,
});
const tasks = [task('a', { epicId: 'e' }), task('b', { epicId: 'e', dependsOn: ['a'] }), task('d', { status: 'done' })];
const epics = [{ id: 'e', projectId: 'p', title: 'Commandes', dueDate: null }];
const projects = [{ id: 'p', name: 'Atelier' }];
const graph = (projectId) =>
  taskGraph(
    { tasks, epics, projects, analysis: analyse(tasks) },
    { projectId, hideDone: true, showOthers: projectId !== null },
  );

const noop = () => {};
const counts = { todo: 8, started: 2, done: 6 };
const toggle = (view) => h(TasksViewToggle, { view, onChange: noop });
const html = (element) => renderToStaticMarkup(element);

// The bars of each view, as the spaces draw them: a project, then the scope « Tous ».
const bars = {
  project: {
    pipeline: `<div class="pl-strip">${html(toggle('pipeline'))}<span class="pl-vsep" aria-hidden="true"></span><span class="pl-st"><b>Lancement automatique</b> actif</span><span class="pl-st">sessions <b>1/4</b></span></div>`,
    list: html(
      h(ListToolbar, {
        projectId: 'p',
        tasksView: 'list',
        onTasksView: noop,
        view: OPEN_VIEW,
        counts,
        triageCounts: { autonomous: 6, human: 2, prerequisite: 9 },
        epics,
        onChange: noop,
        withFilters: true,
      }),
    ),
    map: html(
      h(CarteBars, {
        graph: graph('p'),
        options: DEFAULT_MAP_OPTIONS,
        onOptions: noop,
        allProjects: false,
        projectId: 'p',
        head: toggle('map'),
      }),
    ),
  },
  all: {
    pipeline: `<div class="pl-strip">${html(toggle('pipeline'))}<span class="pl-vsep" aria-hidden="true"></span><span class="pl-st"><b>Lancement automatique</b> actif</span></div>`,
    list: `<div class="tasks-bars"><div class="list-toolbar">${html(toggle('list'))}<span class="list-vsep" aria-hidden="true"></span>${html(
      h(ListFilters, { view: OPEN_VIEW, counts, epics: [], onChange: noop }),
    )}</div></div>`,
    map: html(
      h(CarteBars, {
        graph: graph(null),
        options: DEFAULT_MAP_OPTIONS,
        onOptions: noop,
        allProjects: true,
        head: toggle('map'),
      }),
    ),
  },
};

// The panels under the bars: what each view puts there, one panel each (the inspector is a panel of its own).
const panels = {
  pipeline: `<div class="pl-cols" style="grid-column:1/-1"><section class="pl-panel">Colonnes</section></div>`,
  list: `<div class="list-split"><section class="list-panel"><div class="list-scroll">Tableau</div></section><aside class="space-inspector">Inspecteur</aside></div>`,
  map: `<div class="list-split"><section class="carte fill">Carte</section><aside class="space-inspector">Inspecteur</aside></div>`,
};

const HEADER = 43;
const FOOTER = 24;
const page = (width, height, view, scope) => {
  const space =
    view === 'pipeline'
      ? `<section class="backlog-space pipeline-space"><section class="pl">${bars[scope][view]}${panels[view]}</section></section>`
      : `<section class="backlog-space list-space">${bars[scope][view]}${panels[view]}</section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>
  <body style="margin:0"><div style="display:flex;flex-direction:column;width:${width}px;height:${height}px">
    <header style="flex:none;height:${HEADER}px">header</header>
    <div class="pane padded"><div class="view-tab-panel">${space}</div></div>
    <footer style="flex:none;height:${FOOTER}px">status</footer>
  </div></body></html>`;
};

const MEASURE = `(() => {
  const choice = document.querySelector('.choice-group[aria-label="Vue"]');
  const box = choice.getBoundingClientRect();
  const panel = choice.closest('.list-panel, .carte, .pl-panel, .list-split, .all-lists, .space-inspector');
  return { box: [box.left, box.top, box.width, box.height], inPanel: panel === null ? null : panel.className };
})()`;

let browser = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skip === false) browser = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (browser !== null) await browser.close();
});

for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
]) {
  for (const scope of ['project', 'all']) {
    test(
      `the choice of the view is at the same pixel in the three views, ${scope === 'all' ? 'in « Tous »' : 'in a project'}, at ${width} px`,
      { skip },
      async () => {
        const seen = {};
        for (const view of ['pipeline', 'list', 'map']) {
          await browser.show(page(width, height, view, scope));
          seen[view] = await browser.evaluate(MEASURE);
          assert.equal(seen[view].inPanel, null, `${view}: the choice of the view is at the root, in no panel`);
        }
        assert.deepEqual(seen.list.box, seen.pipeline.box, 'the Liste against the Pipeline');
        assert.deepEqual(seen.map.box, seen.pipeline.box, 'the Carte against the Pipeline');
        // The pane gives 8 px all around, the bars are 30 px high and the choice (24 px) is centered in the first one.
        assert.deepEqual(seen.pipeline.box.slice(0, 2), [8, HEADER + 8 + 3]);
      },
    );
  }
}

test('the panels start under the bars, 8 px below the last of them, in the Liste and the Carte', { skip }, async () => {
  for (const view of ['list', 'map']) {
    await browser.show(page(1440, 900, view, 'project'));
    const measured = await browser.evaluate(`(() => {
      const bars = document.querySelector('.tasks-bars').getBoundingClientRect();
      const split = document.querySelector('.list-split').getBoundingClientRect();
      const space = document.querySelector('.list-space').getBoundingClientRect();
      return { barsBottom: bars.bottom, splitTop: split.top, splitBottom: split.bottom, spaceBottom: space.bottom };
    })()`);
    assert.equal(measured.splitTop - measured.barsBottom, 8, view);
    assert.equal(measured.splitBottom, measured.spaceBottom, `${view}: the panels fill the height under the bars`);
  }
});
