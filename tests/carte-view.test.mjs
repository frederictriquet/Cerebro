import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-DP-4] The Carte of the Tâches space: the lanes, the columns, the cards, the links, the strip « Hors graphe », the
// buttons of « Afficher » and of the zoom, and the keyboard: a card is a button. The real component runs, on the real
// graph and layout; only the store and the storage are replaced.

// What the stubs hold: the session and project lists, the strip flag, and the last runs of the epics that « Alertes du graphe » reads.
const world = {
  sessions: [],
  projects: [],
  epics: [],
  strip: false,
  flags: [],
  calls: [],
  runs: new Map(),
  runsError: null,
  runsLoaded: true,
  runsAsked: [],
  questions: [],
  questionsError: null,
};
const stubs = {
  'store.tsx': {
    useStore: () => ({
      sessions: world.sessions,
      projects: world.projects,
      tasks: [],
      epics: world.epics,
      questions: world.questions,
      questionsError: world.questionsError,
    }),
  },
  'storage.ts': {
    useStoredFlag: (key, fallback, values) => {
      world.flags.push([key, fallback, values]);
      return [world.strip, (next) => world.calls.push(['strip', next])];
    },
  },
  'backlog/LaunchPill.tsx': {
    LaunchPill: ({ projectId }) => h('span', { 'data-launch': projectId }),
  },
  'epic-runs.ts': {
    useEpicRuns: (ids) => {
      world.runsAsked.push(ids);
      return { runs: world.runs, error: world.runsError, loaded: world.runsLoaded, refresh: async () => {} };
    },
  },
};
const tree = createTree(stubs);
const { analyse, taskGraph } = await tree.load('backlog/graph.ts');
const { layoutGraph, CARD, GRID } = await tree.load('backlog/graph-layout.ts');
const { DEFAULT_MAP_OPTIONS, ZOOM_LEVELS, zoomLabel, zoomStep } = await tree.load('backlog/carte-state.ts');
const { levelLabel, criticalPathLabel, shortDue, cardLine, laneNote } = await tree.load('backlog/carte-labels.ts');
const { triageCell } = await tree.load('backlog/triage-cell.ts');
const { CarteView } = await tree.load('backlog/CarteView.tsx');
const { CarteBars } = await tree.load('backlog/CarteBars.tsx');

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}\nDetails of ${id}`,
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
const epic = (id, over = {}) => ({ id, projectId: 'p', title: `Epic ${id}`, dueDate: null, ...over });
const PROJECTS = [
  { id: 'p', name: 'Atelier' },
  { id: 'q', name: 'Labo' },
];

// An epic with a chain that waits for a task of another project, a task of the epic that waits for nothing, a finished one,
// a cycle, and two tasks outside the graph.
const SCENARIO = () => ({
  tasks: [
    task('a', { epicId: 'e', status: 'started', sessionId: 's1' }),
    task('b', { epicId: 'e', dependsOn: ['a', 'x'] }),
    task('c', { epicId: 'e', dependsOn: ['b'] }),
    task('w', { epicId: 'e', dependsOn: ['d'] }),
    task('d', { epicId: 'e', status: 'done' }),
    task('y', { dependsOn: ['z'] }),
    task('z', { dependsOn: ['y'] }),
    task('g', { originTaskId: 'w' }),
    task('u1'),
    task('u2'),
    task('x', { projectId: 'q' }),
  ],
  epics: [epic('e', { title: 'Commandes' })],
});
const SESSIONS = [{ id: 's1', status: 'running', title: 'Session s1' }];

function setup({ scenario = SCENARIO(), projectId = 'p', options = DEFAULT_MAP_OPTIONS, strip = false } = {}) {
  Object.assign(world, {
    sessions: SESSIONS,
    projects: PROJECTS,
    epics: scenario.epics,
    strip,
    flags: [],
    calls: [],
    runs: new Map(),
    runsError: null,
    runsLoaded: true,
    runsAsked: [],
    questions: [],
    questionsError: null,
  });
  const graph = taskGraph(
    { ...scenario, projects: PROJECTS, analysis: analyse(scenario.tasks) },
    { projectId, hideDone: options.hideDone, showOthers: projectId !== null && options.showOthers },
  );
  return { graph, layout: layoutGraph(graph), options };
}
function props(shown, over = {}) {
  const picks = [];
  const changes = [];
  return {
    graph: shown.graph,
    layout: shown.layout,
    options: shown.options,
    onOptions: (options) => changes.push(options),
    pick: null,
    onPick: (pick) => picks.push(pick),
    allProjects: false,
    picks,
    changes,
    ...over,
  };
}
const markup = (given) => renderToStaticMarkup(h(CarteView, given));
// The bars are at the root of the space, above the panel of the map: their own component.
const barsMarkup = (given) => renderToStaticMarkup(h(CarteBars, given));

// The component as a tree of host elements, to read its handlers: the components below it have no state, so they run as
// functions; the strip keeps its flag in the stub of the storage.
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (node === null || typeof node !== 'object' || !('props' in node)) return node;
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props.children) } };
}
async function plain(given, { root = null } = {}) {
  const fake = fakeReact();
  // The root of the map as the page would give it, to see what a panel brings into view.
  const react = root === null ? fake.react : { ...fake.react, useRef: () => ({ current: root }) };
  const loaded = await createTree(stubs, react).load('backlog/CarteView.tsx');
  return expand(loaded.CarteView(given));
}
async function plainBars(given) {
  const loaded = await createTree(stubs, fakeReact().react).load('backlog/CarteBars.tsx');
  return expand(loaded.CarteBars(given));
}
// The component as the page runs it, one render after the other: its refs live on from one render to the next, and its
// effects wait for the test to run them once a render is drawn (the page runs them after drawing, for the values that
// changed; the test calls `drawn` after a render that changes what the effect reads).
function page({ root = null } = {}) {
  const refs = [];
  let effects = [];
  return {
    async render(given) {
      let used = 0;
      effects = [];
      const fake = fakeReact();
      const react = {
        ...fake.react,
        // The first ref of the component is the root of the map.
        useRef: (initial) => {
          const index = used++;
          refs[index] ??= { current: index === 0 ? root : initial };
          return refs[index];
        },
        useEffect: (callback) => effects.push(callback),
      };
      const loaded = await createTree(stubs, react).load('backlog/CarteView.tsx');
      return expand(loaded.CarteView(given));
    },
    drawn() {
      for (const effect of effects) effect();
    },
  };
}
const byClass = (name) => (node) =>
  String(node.props?.className ?? '')
    .split(' ')
    .includes(name);
const byCard = (id) => (node) => node.props?.['data-card'] === id;
const buttonOf = (rendered, label) => findAll(rendered, (node) => node.type === 'button' && textOf(node) === label)[0];
// The kinds of the links drawn on the canvas, in the order they are drawn: the swatches of the legend are not links.
const drawnKinds = (html) =>
  [...html.matchAll(/<path class="carte-link ([a-z]+)" d="[^"]+" marker-end=/g)].map(([, kind]) => kind);
const cardIds = (html) => [...html.matchAll(/data-card="([^"]+)"/g)].map(([, id]) => id).sort();

test('the map is a section « Carte des dépendances » with one card per task of its lanes, and none for the hidden ones', () => {
  const html = markup(props(setup()));
  assert.match(html, /^<section class="carte fill" aria-label="Carte des dépendances">/);
  assert.deepEqual(
    cardIds(html),
    ['a', 'b', 'c', 'g', 'w', 'x', 'y', 'z'],
    'the finished task and the two outside are not cards',
  );
  const done = markup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, hideDone: false } })));
  assert.deepEqual(cardIds(done), ['a', 'b', 'c', 'd', 'g', 'w', 'x', 'y', 'z']);
});

test('« Afficher » has the three buttons of the project, pressed as the options say, with the counts of the graph', () => {
  const shown = setup();
  const html = barsMarkup(props(shown));
  assert.match(html, /<div class="choice-group compact" role="group" aria-label="Afficher">/);
  assert.match(html, /aria-pressed="true" class="choice checked" title="Mettre en évidence[^"]*">Chemin critique</);
  assert.match(
    html,
    /aria-pressed="true" class="choice checked" title="Masquer les tâches terminées">Terminées masquées \(1\)</,
  );
  assert.match(
    html,
    /aria-pressed="true" class="choice checked" title="Montrer les prérequis[^"]*">Autres projets \(1\)</,
  );
  const off = barsMarkup(
    props(setup({ options: { ...DEFAULT_MAP_OPTIONS, critical: false, hideDone: false, showOthers: false } })),
  );
  assert.equal([...off.matchAll(/aria-pressed="false" class="choice"/g)].length, 3);
});

test('the scope « Tous » has no button for the other projects, since it shows them all', () => {
  const shown = setup({ projectId: null });
  const html = barsMarkup(props(shown, { allProjects: true }));
  assert.ok(!html.includes('Autres projets'));
  assert.match(html, />Chemin critique</);
  assert.match(html, />Terminées masquées \(1\)</);
});

test('a button of « Afficher » flips its own option and keeps the others', async () => {
  const given = props(setup());
  const rendered = await plainBars(given);
  buttonOf(rendered, 'Chemin critique').props.onClick();
  buttonOf(rendered, 'Terminées masquées (1)').props.onClick();
  buttonOf(rendered, 'Autres projets (1)').props.onClick();
  assert.deepEqual(given.changes, [
    { ...DEFAULT_MAP_OPTIONS, critical: false },
    { ...DEFAULT_MAP_OPTIONS, hideDone: false },
    { ...DEFAULT_MAP_OPTIONS, showOthers: false },
  ]);
  const zoomed = props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: 1.25, critical: false } }));
  buttonOf(await plainBars(zoomed), 'Chemin critique').props.onClick();
  assert.deepEqual(zoomed.changes, [{ ...DEFAULT_MAP_OPTIONS, zoom: 1.25, critical: true }]);
});

test('the zoom has « Zoom arrière », the scale that goes back to 100 %, and « Zoom avant », disabled at the ends of the scale', async () => {
  const html = barsMarkup(props(setup()));
  assert.match(html, /<div class="carte-zoom" role="group" aria-label="Zoom">/);
  assert.match(html, /<button type="button" class="btn" aria-label="Zoom arrière">−<\/button>/);
  assert.match(html, /<button type="button" class="btn carte-zoom-value" title="Revenir à 100 %">100 %<\/button>/);
  assert.match(html, /<button type="button" class="btn" aria-label="Zoom avant">\+<\/button>/);
  const least = barsMarkup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: ZOOM_LEVELS[0] } })));
  assert.match(least, /class="btn" aria-label="Zoom arrière" disabled=""/);
  assert.match(least, /class="btn" aria-label="Zoom avant"/);
  const most = barsMarkup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: ZOOM_LEVELS.at(-1) } })));
  assert.match(most, /class="btn" aria-label="Zoom avant" disabled=""/);
  assert.match(most, /class="btn" aria-label="Zoom arrière"/);
  const given = props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: 1.1 } }));
  const rendered = await plainBars(given);
  findAll(rendered, (node) => node.props?.['aria-label'] === 'Zoom arrière')[0].props.onClick();
  findAll(rendered, (node) => node.props?.['aria-label'] === 'Zoom avant')[0].props.onClick();
  buttonOf(rendered, zoomLabel(1.1)).props.onClick();
  assert.deepEqual(
    given.changes.map((options) => options.zoom),
    [zoomStep(1.1, -1), zoomStep(1.1, 1), 1],
  );
  assert.deepEqual(given.changes[0], { ...DEFAULT_MAP_OPTIONS, zoom: 1 });
});

test('the zoom scales the canvas and the room it takes, not the bands', () => {
  const shown = setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: 0.5 } });
  const { width, height } = shown.layout;
  const html = markup(props(shown));
  assert.match(html, new RegExp(`class="carte-sizer" style="width:${width / 2}px;height:${height / 2}px"`));
  assert.match(
    html,
    new RegExp(`class="carte-canvas" style="width:${width}px;height:${height}px;transform:scale\\(0.5\\)"`),
  );
  const [first] = shown.layout.lanes;
  assert.match(html, new RegExp(`class="carte-band" style="top:${first.y / 2}px;height:${first.height / 2}px"`));
});

test('the columns are headed by their level, and the cards stand where the layout put them, at the size of a card', () => {
  const shown = setup();
  const html = markup(props(shown));
  for (const column of shown.layout.columns) {
    assert.ok(
      html.includes(`<span class="carte-level" style="height:${GRID.levelHead}px">${levelLabel(column)}</span>`),
    );
  }
  assert.ok(html.includes('Niveau 0 · sans prérequis'));
  const [a] = [...shown.layout.cards.values()].filter((at) => at.id === 'a');
  assert.ok(
    html.includes(`style="left:${a.x}px;top:${a.y}px;width:${CARD.width}px;height:${CARD.height}px" data-card="a"`),
  );
});

test('a card is a button with its code, its state, its note and its title, and an accessible name that says it all', () => {
  const html = markup(props(setup()));
  const card = (id) => html.match(new RegExp(`<button[^>]*data-card="${id}"[^>]*>.*?</button>`))[0];
  const started = card('a');
  assert.match(started, /^<button type="button" class="carte-card tone-started/);
  assert.match(started, /aria-label="Task a \(a\), en cours, débloque 2 tâches"/);
  assert.match(started, /<span class="carte-card-code">a<\/span><span class="carte-card-title">Task a<\/span>/);
  // The line under the title says what the « Triage » column says, and the note at its right what the task holds back.
  assert.match(
    started,
    /<span class="carte-card-meta">en cours<span class="carte-card-note">débloque 2<\/span><\/span>/,
  );
  assert.match(started, /title="Task a"/);
  assert.match(
    card('b'),
    /class="carte-card tone-blocked[^"]*"[^>]*aria-label="Task b \(b\), bloquée, débloque 1 tâche"/,
  );
  assert.match(card('c'), /class="carte-card tone-blocked[^"]*"[^>]*aria-label="Task c \(c\), bloquée"/);
  assert.match(card('w'), /class="carte-card tone-todo[^"]*"[^>]*aria-label="Task w \(w\), à faire"/);
  assert.ok(!card('w').includes('carte-card-note'), 'nothing waits for it: no note');
});

test('a task of another project says its project in its name and its note, a task of a cycle says so', () => {
  const html = markup(props(setup()));
  const card = (id) => html.match(new RegExp(`<button[^>]*data-card="${id}"[^>]*>.*?</button>`))[0];
  assert.match(card('x'), /aria-label="Task x \(x\), à faire, débloque 2 tâches, projet Labo"/);
  assert.match(card('x'), /<span class="carte-card-meta"><span class="carte-card-project">Labo<\/span>à faire/);
  for (const id of ['y', 'z']) {
    assert.match(card(id), /class="carte-card [^"]*cyclic"/);
    assert.match(card(id), /aria-label="[^"]*dans un cycle"/);
    assert.match(card(id), /<span class="carte-card-meta">[^<]* · ⟲ cycle/);
  }
  assert.ok(!card('a').includes('cyclic'));
});

test('the critical path is picked out on the cards only while its button is pressed', () => {
  const on = markup(props(setup()));
  const criticalCards = [...on.matchAll(/class="carte-card [^"]*\bcritical\b[^"]*"[^>]*data-card="([^"]+)"/g)].map(
    ([, id]) => id,
  );
  assert.ok(criticalCards.length >= 2, 'a path of at least two tasks');
  const shown = setup();
  assert.deepEqual(criticalCards.sort(), shown.graph.criticalPath.filter((id) => cardIds(on).includes(id)).sort());
  const off = markup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, critical: false } })));
  assert.ok(!off.includes('carte-card critical') && !/carte-card [^"]*\bcritical\b/.test(off));
  assert.match(on, /<span class="carte-summary">Chemin critique : /);
});

test('the legend explains the colours and the line styles, and sums the critical path up', () => {
  const shown = setup();
  const html = markup(props(shown));
  const legend = html.match(/<footer class="carte-legend">.*<\/footer>/s)[0];
  for (const word of [
    'en cours',
    'en attente',
    'à valider',
    'bloquante',
    'satisfaite',
    'chemin critique',
    'délégation',
    'autre projet',
  ]) {
    assert.ok(legend.includes(word), word);
  }
  assert.ok(legend.includes(`<span class="carte-summary">${criticalPathLabel(shown.graph)}</span>`));
  const flat = setup({ scenario: { tasks: [task('only', { epicId: 'e' })], epics: [epic('e')] } });
  assert.ok(!markup(props(flat)).includes('carte-summary'), 'no summary without a path');
});

test('a card picked is marked as the current one, and a click on a card picks it with the project of its task', async () => {
  const given = props(setup(), { pick: { projectId: 'p', selection: { kind: 'task', id: 'b' } } });
  const html = markup(given);
  assert.deepEqual(
    [...html.matchAll(/aria-current="true"[^>]*data-card="([^"]+)"|data-card="([^"]+)"[^>]*aria-current="true"/g)].map(
      (m) => m[1] ?? m[2],
    ),
    ['b'],
  );
  const rendered = await plain(given);
  findAll(rendered, byCard('b'))[0].props.onClick();
  findAll(rendered, byCard('x'))[0].props.onClick();
  assert.deepEqual(given.picks, [
    { projectId: 'p', selection: { kind: 'task', id: 'b' } },
    { projectId: 'q', selection: { kind: 'task', id: 'x' } },
  ]);
  const none = markup(props(setup()));
  assert.ok(!none.includes('aria-current'), 'nothing is picked out when nothing is picked');
});

test('every card and every button is a real button of the page: Tab reaches it, Enter and Space press it', async () => {
  const rendered = await plain(props(setup()));
  const cards = findAll(rendered, (node) => node.props?.['data-card'] !== undefined);
  assert.equal(cards.length, 8);
  for (const card of cards) {
    assert.equal(card.type, 'button', card.props['data-card']);
    assert.equal(card.props.type, 'button');
    assert.equal(card.props.tabIndex, undefined, 'in the order of the page: no tabindex to arrange');
    assert.equal(card.props.disabled, undefined);
    assert.equal(typeof card.props.onClick, 'function');
    assert.ok(card.props['aria-label'].length > 0);
  }
  const clickable = findAll(rendered, (node) => node.props?.onClick !== undefined);
  assert.ok(
    clickable.every((node) => node.type === 'button'),
    'nothing but a button listens to a click',
  );
  assert.ok(
    findAll(rendered, (node) => node.props?.onKeyDown !== undefined).length === 0,
    'no key handler to get wrong',
  );
});

test('[SPEC-UI-1] the name of a lane starts at the first line of its first card, not centered on the lane', () => {
  const html = markup(props(setup()));
  const heads = [
    ...html.matchAll(/class="carte-lane-head"[^>]*style="top:([\d.]+)px;[^"]*height:([\d.]+)px;--lead:([\d.]+)px"/g),
  ];
  assert.ok(heads.length >= 3, 'every lane has a head with its lead');
  const cards = [
    ...html.matchAll(/style="left:[\d.]+px;top:([\d.]+)px;width:[\d.]+px;height:[\d.]+px" data-card=/g),
  ].map(([, y]) => Number(y));
  // 7 px: the distance from the top of a card to the top of a lane name whose first line is level with the card title.
  const CARD_FIRST_LINE = 7;
  for (const [, top, height, lead] of heads) {
    const inside = cards.filter((y) => y >= Number(top) - 1 && y < Number(top) + Number(height));
    if (inside.length === 0) assert.equal(Number(lead), 4, 'an empty lane keeps the minimum');
    else assert.equal(Number(lead), Math.max(4, Math.min(...inside) - Number(top) + CARD_FIRST_LINE), `lane at ${top}`);
  }
  assert.ok(
    heads.every(([, , , lead]) => Number(lead) > 4),
    'the lead follows the first card: more than the minimum when the band has room above it',
  );
});

test('the lanes are groups named by their project and title; the head of an epic is a button that picks the epic', async () => {
  const given = props(setup(), { pick: { projectId: 'p', selection: { kind: 'epic', id: 'e' } } });
  const html = markup(given);
  assert.deepEqual(
    [...html.matchAll(/<div role="group" aria-label="([^"]+)" class="carte-lane">/g)].map(([, name]) => name),
    ['Commandes', 'Sans epic', 'Autres projets'],
  );
  assert.match(html, /<button type="button" class="carte-lane-head"[^>]*aria-current="true"[^>]*title="Commandes">/);
  assert.equal(
    [...html.matchAll(/<button[^>]*class="carte-lane-head"/g)].length,
    1,
    'only the epic lane has a button head',
  );
  assert.match(html, /<div class="carte-lane-head"[^>]*><span class="carte-lane-title">Sans epic<\/span><\/div>/);
  const rendered = await plain(given);
  findAll(rendered, (node) => node.type === 'button' && byClass('carte-lane-head')(node))[0].props.onClick();
  assert.deepEqual(given.picks, [{ projectId: 'p', selection: { kind: 'epic', id: 'e' } }]);
});

test('the head of an epic lane shows its progress as a bar and « done/total », finished tasks counted even when hidden', () => {
  const html = markup(props(setup()));
  assert.match(html, /<span class="carte-lane-bar" aria-hidden="true"><span style="width:20%"><\/span><\/span>/);
  assert.match(html, /<span class="carte-lane-note">1\/5/);
  const lane = html.match(/<div role="group" aria-label="Sans epic"[^]*?<\/div><\/div>/)[0];
  assert.ok(!lane.includes('carte-lane-progress'), 'a lane that is no epic has no progress');
});

test('in the scope « Tous » each lane says its project above its title', () => {
  const all = setup({ projectId: null });
  const html = markup(props(all, { allProjects: true }));
  assert.match(html, /aria-label="Atelier · Commandes"/);
  assert.match(
    html,
    /<span class="carte-lane-project">Atelier<\/span><span class="carte-lane-title">Commandes<\/span>/,
  );
  assert.match(html, /aria-label="Atelier · Sans epic"/);
  const alone = markup(props(setup()));
  assert.ok(!alone.includes('carte-lane-project'), 'a project of its own says nothing of the project');
});

test('the links are drawn under the cards, by kind, and the one of the critical path only while it is picked out', () => {
  const shown = setup();
  const html = markup(props(shown));
  assert.match(html, /<svg class="carte-links" width="\d+" height="\d+" aria-hidden="true">/);
  for (const kind of ['satisfied', 'blocking', 'delegation', 'critical']) {
    assert.ok(html.includes(`<marker id="carte-arrow-${kind}" class="carte-arrow ${kind}"`), kind);
  }
  assert.ok(html.includes('markerUnits="userSpaceOnUse"') || html.includes('markerunits="userSpaceOnUse"'));
  assert.ok(html.indexOf('class="carte-links"') < html.indexOf('data-card='), 'links first: cards over them');
  const drawn = [
    ...html.matchAll(/<path class="carte-link ([a-z]+)" d="([^"]+)" marker-end="url\(#carte-arrow-([a-z]+)\)"/g),
  ];
  assert.equal(drawn.length, shown.layout.links.length);
  assert.ok(
    drawn.every(([, kind, , arrow]) => kind === arrow),
    'the arrowhead is of the colour of its line',
  );
  const paths = new Set(shown.layout.links.map((link) => link.d));
  assert.ok(drawn.every(([, , d]) => paths.has(d)));
  const kinds = drawn.map(([, kind]) => kind);
  assert.deepEqual([...new Set(kinds)].sort(), ['blocking', 'critical', 'delegation']);
  const all = markup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, hideDone: false } })));
  assert.equal(drawnKinds(all).filter((kind) => kind === 'satisfied').length, 1, 'the finished prerequisite d of w');
  const off = markup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, critical: false } })));
  assert.deepEqual(
    [...new Set(drawnKinds(off))].sort(),
    ['blocking', 'delegation'],
    'the links of the path go back to their own colour',
  );
  assert.equal(drawnKinds(off).length, drawn.length, 'the same links, drawn another way');
});

test('the strongest links are drawn last, so that they stay on top where links cross', () => {
  const html = markup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, hideDone: false } })));
  const kinds = drawnKinds(html);
  const order = ['satisfied', 'blocking', 'delegation', 'critical'];
  assert.deepEqual([...new Set(kinds)], order, 'every kind is there, weakest first');
  assert.deepEqual(
    kinds,
    [...kinds].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
  );
});

test('a link to another project carries a diamond on its path, and the links of the picked card are marked', () => {
  const html = markup(props(setup()));
  const diamonds = [...html.matchAll(/<rect class="carte-diamond ([a-z]+)"/g)];
  assert.equal(diamonds.length, 1, 'one link crosses to another project: x to b');
  assert.match(
    html,
    /<rect class="carte-diamond blocking" x="[\d.]+" y="[\d.]+" width="7" height="7" transform="rotate\(45 /,
  );
  assert.equal([...html.matchAll(/class="carte-link-group touching"/g)].length, 0);
  const picked = markup(props(setup(), { pick: { projectId: 'p', selection: { kind: 'task', id: 'b' } } }));
  assert.equal([...picked.matchAll(/class="carte-link-group touching"/g)].length, 3, 'a to b, x to b, b to c');
  const epicPicked = markup(props(setup(), { pick: { projectId: 'p', selection: { kind: 'epic', id: 'e' } } }));
  assert.equal([...epicPicked.matchAll(/class="carte-link-group touching"/g)].length, 0, 'an epic touches no link');
});

test('the strip counts the tasks outside the graph, is closed until opened, and remembers it by machine', async () => {
  const closed = markup(props(setup()));
  assert.match(closed, /<section class="carte-strip" aria-label="Hors graphe">/);
  assert.match(
    closed,
    /<button type="button" class="carte-strip-head" aria-expanded="false"><span aria-hidden="true">▸<\/span>Hors graphe · 2<span class="meta">tâches sans lien et sans epic<\/span><\/button>/,
  );
  assert.ok(!closed.includes('carte-strip-card'));
  assert.deepEqual(
    world.flags,
    [['cerebro.mapStrip', false, ['open', 'closed']]],
    'closed unless the browser says it was opened',
  );
  const open = markup(props(setup({ strip: true })));
  assert.match(open, /aria-expanded="true"><span aria-hidden="true">▾<\/span>/);
  assert.equal([...open.matchAll(/class="carte-strip-card"/g)].length, 2);
  assert.match(
    open,
    /<button type="button" class="carte-strip-card" title="Task u1"><span class="carte-card-code">u1<\/span><span class="carte-strip-title">Task u1<\/span><\/button>/,
  );
  const given = props(setup());
  const rendered = await plain(given);
  findAll(rendered, byClass('carte-strip-head'))[0].props.onClick();
  assert.deepEqual(world.calls, [['strip', true]]);
  const opened = await plain(props(setup({ strip: true })));
  findAll(opened, byClass('carte-strip-head'))[0].props.onClick();
  assert.deepEqual(world.calls.at(-1), ['strip', false]);
});

test('a task of the strip is picked by a click, with its own project, and marked when it is the one picked', async () => {
  const given = props(setup({ strip: true }), { pick: { projectId: 'p', selection: { kind: 'task', id: 'u2' } } });
  const html = markup(given);
  assert.match(html, /<button type="button" class="carte-strip-card" aria-current="true" title="Task u2">/);
  assert.ok(!/class="carte-strip-card" title="Task u1"[^>]*aria-current/.test(html));
  const rendered = await plain(given);
  const cards = findAll(rendered, byClass('carte-strip-card'));
  assert.equal(cards.length, 2);
  cards[0].props.onClick();
  assert.deepEqual(given.picks, [{ projectId: 'p', selection: { kind: 'task', id: 'u1' } }]);
  assert.ok(cards.every((card) => card.type === 'button'));
});

test('without a task outside the graph there is no strip, and without any card a hint says why', () => {
  const scenario = {
    tasks: [task('a', { epicId: 'e' }), task('b', { epicId: 'e', dependsOn: ['a'] })],
    epics: [epic('e')],
  };
  assert.ok(!markup(props(setup({ scenario }))).includes('carte-strip'));
  const lonely = { tasks: [task('u1'), task('u2')], epics: [] };
  const html = markup(props(setup({ scenario: lonely })));
  assert.match(html, /<p class="empty-hint">Aucune tâche liée à afficher sur la carte\.<\/p>/);
  assert.ok(!html.includes('carte-scroll'), 'no canvas for an empty map');
  assert.ok(html.includes('carte-strip'), 'the strip stays: the tasks are not lost');
  assert.ok(html.includes('carte-legend'));
});

test('the hint of an empty map adds that the finished tasks are hidden, while they are', () => {
  const finished = { tasks: [task('a', { epicId: 'e', status: 'done' })], epics: [epic('e')] };
  const hidden = markup(props(setup({ scenario: finished })));
  assert.match(hidden, /Aucune tâche liée à afficher sur la carte\. Les tâches terminées sont masquées\./);
  const shown = markup(props(setup({ scenario: finished, options: { ...DEFAULT_MAP_OPTIONS, hideDone: false } })));
  assert.ok(!shown.includes('empty-hint'), 'shown: the card is there');
  assert.deepEqual(cardIds(shown), ['a']);
  const none = markup(props(setup({ scenario: { tasks: [], epics: [] } })));
  assert.match(
    none,
    /<p class="empty-hint">Aucune tâche liée à afficher sur la carte\.<\/p>/,
    'nothing finished: nothing to add',
  );
  // A finished task with no link and no epic is in the strip, whether the finished tasks are hidden or not: the map is
  // empty either way, and says that they are hidden only while they are.
  const apart = { tasks: [task('z', { status: 'done' })], epics: [] };
  const apartShown = markup(props(setup({ scenario: apart, options: { ...DEFAULT_MAP_OPTIONS, hideDone: false } })));
  assert.match(apartShown, /<p class="empty-hint">Aucune tâche liée à afficher sur la carte\.<\/p>/);
  assert.match(
    markup(props(setup({ scenario: apart }))),
    /Aucune tâche liée à afficher sur la carte\. Les tâches terminées sont masquées\./,
  );
});

test('the counts of « Afficher » are the finished tasks the map hides and the tasks of other projects it shows', () => {
  const scenario = {
    tasks: [
      task('a', { epicId: 'e', dependsOn: ['x'] }),
      task('d1', { epicId: 'e', status: 'done' }),
      task('d2', { epicId: 'e', status: 'done' }),
      task('d3', { epicId: 'e', status: 'done' }),
      task('x', { projectId: 'q' }),
    ],
    epics: [epic('e')],
  };
  const html = barsMarkup(props(setup({ scenario })));
  assert.match(html, />Terminées masquées \(3\)</);
  assert.match(html, />Autres projets \(1\)</);
});

test('a session that waits or reviews gives its task the matching state, an unknown session the one to review', () => {
  const scenario = {
    tasks: [
      task('a', { epicId: 'e', status: 'started', sessionId: 'waiting' }),
      task('b', { epicId: 'e', status: 'started', sessionId: 'exited', dependsOn: ['a'] }),
      task('c', { epicId: 'e', status: 'started', sessionId: 'gone', dependsOn: ['b'] }),
    ],
    epics: [epic('e')],
  };
  const shown = setup({ scenario });
  world.sessions = [
    { id: 'waiting', status: 'waiting', title: 'W' },
    { id: 'exited', status: 'exited', title: 'E' },
  ];
  const html = markup(props(shown));
  const card = (id) => html.match(new RegExp(`<button[^>]*data-card="${id}"[^>]*>`))[0];
  assert.match(card('a'), /class="carte-card tone-waiting/);
  assert.match(card('b'), /class="carte-card tone-review/);
  assert.match(card('c'), /class="carte-card tone-review/);
});

const panel = (html, name) =>
  html.match(new RegExp(`<section class="carte-panel" aria-label="${name}">.*?</section>`))[0];
const rowsOf = (html) =>
  [...html.matchAll(/<button[^>]*class="carte-panel-row[^"]*"[^>]*>(.*?)<\/button>/g)].map(([, row]) => row);
const plainText = (html) => html.replace(/<[^>]*>/g, '');

test('« Goulots » lists the tasks that hold back the most, each with its code, title and what it unlocks, as a button', () => {
  const html = markup(props(setup()));
  const goulots = panel(html, 'Goulots');
  assert.match(
    goulots,
    /<h3 class="carte-panel-title">Goulots · tâches qui débloquent le plus<\/h3>/,
    'five of five: nothing to say about a cap',
  );
  assert.deepEqual(rowsOf(goulots).map(plainText), [
    'aTask adébloque 2',
    'xTask x ↗ Labodébloque 2',
    'bTask bdébloque 1',
    'yTask ydébloque 1',
    'zTask zdébloque 1',
  ]);
  assert.equal([...goulots.matchAll(/<button type="button" class="carte-panel-row"/g)].length, 5);
});

test('« Goulots » stops at five rows and says how many there are, and says so when nothing holds anything back', () => {
  const chain = Array.from({ length: 8 }, (_, at) =>
    task(`t${at}`, { epicId: 'e', dependsOn: at === 0 ? [] : [`t${at - 1}`] }),
  );
  const html = markup(props(setup({ scenario: { tasks: chain, epics: [epic('e')] } })));
  const goulots = panel(html, 'Goulots');
  assert.match(
    goulots,
    /<h3 class="carte-panel-title">Goulots · tâches qui débloquent le plus<span class="meta">5 sur 7<\/span><\/h3>/,
  );
  assert.deepEqual(
    rowsOf(goulots)
      .map(plainText)
      .map((row) => row.slice(0, 2)),
    ['t0', 't1', 't2', 't3', 't4'],
  );
  assert.match(rowsOf(goulots).map(plainText)[0], /débloque 7$/);
  const idle = { tasks: [task('a', { epicId: 'e' }), task('b', { epicId: 'e' })], epics: [epic('e')] };
  const none = panel(markup(props(setup({ scenario: idle }))), 'Goulots');
  assert.match(none, /<p class="carte-panel-empty">Aucune tâche n’en retient d’autres\.<\/p>/);
  assert.equal(rowsOf(none).length, 0);
});

// A page whose root answers every card with the scroll it was asked for.
function scrollingRoot() {
  const asked = [];
  const scrolled = [];
  const root = {
    querySelector: (selector) => {
      asked.push(selector);
      return { scrollIntoView: (options) => scrolled.push(options) };
    },
  };
  return { root, asked, scrolled };
}
const taskPick = (id, projectId = 'p') => ({ projectId, selection: { kind: 'task', id } });

test('a row of « Goulots » picks the card of its task with its project, and the card comes into view once the view is drawn again', async () => {
  const given = props(setup(), { pick: taskPick('x') });
  const html = markup(given);
  assert.match(
    panel(html, 'Goulots'),
    /<button type="button" class="carte-panel-row" aria-current="true"><span class="idc">x<\/span>/,
  );
  const { root, asked, scrolled } = scrollingRoot();
  const view = page({ root });
  const rows = findAll(await view.render(given), byClass('carte-panel-row'));
  view.drawn();
  assert.deepEqual(asked, [], 'showing the map brings nothing into view, whatever is picked');
  rows[0].props.onClick();
  assert.deepEqual(asked, [], 'not at the click: the frame can still narrow when the inspector shows');
  assert.deepEqual(given.picks, [taskPick('a')]);
  const second = findAll(await view.render({ ...given, pick: taskPick('a') }), byClass('carte-panel-row'));
  view.drawn();
  assert.deepEqual(asked, ['[data-card="a"]']);
  second[1].props.onClick();
  await view.render({ ...given, pick: taskPick('x', 'q') });
  view.drawn();
  assert.deepEqual(given.picks, [taskPick('a'), taskPick('x', 'q')]);
  assert.deepEqual(asked, ['[data-card="a"]', '[data-card="x"]']);
  assert.deepEqual(scrolled, [
    { block: 'nearest', inline: 'nearest' },
    { block: 'nearest', inline: 'nearest' },
  ]);
  // A click whose card is not the one picked when the view is drawn does not bring another one, and does not wait for it.
  second[0].props.onClick();
  await view.render({ ...given, pick: taskPick('b') });
  view.drawn();
  await view.render({ ...given, pick: taskPick('a') });
  view.drawn();
  assert.equal(asked.length, 2, 'what is no longer picked is not brought into view, and the request is gone');
  assert.ok(
    rows.every((row) => row.type === 'button' && row.props.type === 'button'),
    'keyboard: real buttons',
  );
});

test('a card of the map comes into view once the view is drawn again, a lane head and a card of the strip do not ask for it', async () => {
  const given = props(setup({ strip: true }));
  const { root, asked } = scrollingRoot();
  const view = page({ root });
  const rendered = await view.render(given);
  view.drawn();
  assert.deepEqual(asked, [], 'a map that opens with a card picked does not move');
  findAll(rendered, byCard('c'))[0].props.onClick();
  assert.deepEqual(asked, [], 'not at the click');
  await view.render({ ...given, pick: taskPick('c') });
  view.drawn();
  assert.deepEqual(asked, ['[data-card="c"]'], 'a click on a card is brought into view like a row of a panel');
  const [strip] = findAll(rendered, byClass('carte-strip-card'));
  strip.props.onClick();
  await view.render({ ...given, pick: taskPick('u1') });
  view.drawn();
  const head = findAll(rendered, (node) => node.type === 'button' && byClass('carte-lane-head')(node))[0];
  head.props.onClick();
  await view.render({ ...given, pick: { projectId: 'p', selection: { kind: 'epic', id: 'e' } } });
  view.drawn();
  assert.deepEqual(
    given.picks,
    [taskPick('c'), taskPick('u1'), { projectId: 'p', selection: { kind: 'epic', id: 'e' } }],
    'each click picks what it names',
  );
  assert.deepEqual(asked, ['[data-card="c"]'], 'the strip is outside the frame and an epic has no card to show');
});

test('a card is brought into view by its attribute, an id with a quote is escaped, and a root or a card that is missing is no error', async () => {
  const { revealCard } = await tree.load('backlog/CartePanels.tsx');
  const asked = [];
  const root = { querySelector: (selector) => (asked.push(selector), null) };
  revealCard(root, 'a"b\\c');
  assert.deepEqual(asked, ['[data-card="a\\"b\\\\c"]']);
  revealCard(null, 'a');
  const found = [];
  revealCard({ querySelector: () => ({ scrollIntoView: (options) => found.push(options) }) }, 'a');
  assert.deepEqual(found, [{ block: 'nearest', inline: 'nearest' }]);
});

test('« Alertes du graphe » lists the cycle and the step to validate that holds tasks back, each leading to its card', async () => {
  const shown = setup();
  world.runs = new Map([['e', { id: 'r', epicId: 'e', status: 'waiting-validation', currentTaskId: 'a' }]]);
  const given = props(shown);
  const html = markup(given);
  const alertes = panel(html, 'Alertes du graphe');
  assert.match(alertes, /<h3 class="carte-panel-title">Alertes du graphe<\/h3>/);
  assert.deepEqual(rowsOf(alertes).map(plainText), [
    'Cycle de dépendances : y, zcycle',
    'aTask a · retient 2 tâchesà valider',
  ]);
  assert.ok(!alertes.includes('Aucune alerte'));
  assert.deepEqual(world.runsAsked.at(-1), ['e'], 'the runs of the epics that have a lane');
  const rendered = await plain(given);
  const rows = findAll(rendered, byClass('carte-panel-row'));
  const [cycle, validation] = rows.slice(-2);
  cycle.props.onClick();
  validation.props.onClick();
  assert.deepEqual(given.picks, [
    { projectId: 'p', selection: { kind: 'task', id: 'y' } },
    { projectId: 'p', selection: { kind: 'task', id: 'a' } },
  ]);
  assert.match(html, /class="carte-panel-row cycle"/);
  assert.match(html, /class="carte-panel-row validation"/);
});

test('without alert the panel says so, while the runs are read it says that, and a failed reading is shown as an alert', () => {
  const quiet = setup({
    scenario: { tasks: [task('a', { epicId: 'e' }), task('b', { epicId: 'e', dependsOn: ['a'] })], epics: [epic('e')] },
  });
  assert.match(panel(markup(props(quiet)), 'Alertes du graphe'), /<p class="carte-panel-empty">Aucune alerte\.<\/p>/);
  world.runsLoaded = false;
  assert.match(
    panel(markup(props(quiet)), 'Alertes du graphe'),
    /<p class="carte-panel-empty">Lecture des étapes à valider…<\/p>/,
  );
  world.runsLoaded = true;
  world.runsError = 'Lecture des exécutions impossible';
  const failed = panel(markup(props(quiet)), 'Alertes du graphe');
  assert.match(
    failed,
    /<p class="form-error" role="alert">Les étapes à valider n’ont pas pu être lues : Lecture des exécutions impossible<\/p>/,
  );
  assert.ok(!failed.includes('Aucune alerte'), 'a failed reading does not claim there is nothing to say');
});

test('a step that waits for the user raises an alert only when it holds a task back, and only when it waits for validation', () => {
  const shown = setup({
    scenario: {
      tasks: [task('a', { epicId: 'e' }), task('b', { epicId: 'e', dependsOn: ['a'] }), task('lone', { epicId: 'e' })],
      epics: [epic('e')],
    },
  });
  const alerts = () => rowsOf(panel(markup(props(shown)), 'Alertes du graphe')).map(plainText);
  const run = (status, currentTaskId) => new Map([['e', { id: 'r', epicId: 'e', status, currentTaskId }]]);
  world.runs = run('waiting-validation', 'lone');
  assert.deepEqual(alerts(), [], 'it holds nothing back');
  world.runs = run('running', 'a');
  assert.deepEqual(alerts(), [], 'it does not wait for the user');
  world.runs = run('waiting-validation', 'a');
  assert.deepEqual(alerts(), ['aTask a · retient 1 tâcheà valider']);
});

test('an empty map has no panel, and so reads no run', () => {
  const lonely = setup({ scenario: { tasks: [task('u1'), task('u2')], epics: [] } });
  const html = markup(props(lonely));
  assert.ok(!html.includes('carte-panel'));
  assert.deepEqual(world.runsAsked, []);
});

test('the panels come after the map and its strip, and before the legend', () => {
  const html = markup(props(setup({ strip: true })));
  const order = ['class="carte-scroll"', 'class="carte-strip"', 'class="carte-panels"', 'class="carte-legend"'].map(
    (mark) => html.indexOf(mark),
  );
  assert.ok(order.every((at) => at > 0));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
});

test('a cycle leads to the first of its tasks that the map shows, whatever the order its tasks come in', async () => {
  // « other » is of another project: with « Autres projets » off it is not on the map, but the cycle is still told.
  const members = (order) =>
    order.map((id) =>
      id === 'own' ? task('own', { dependsOn: ['other'] }) : task('other', { projectId: 'q', dependsOn: ['own'] }),
    );
  for (const order of [
    ['own', 'other'],
    ['other', 'own'],
  ]) {
    const options = { ...DEFAULT_MAP_OPTIONS, showOthers: false };
    const shown = setup({ scenario: { tasks: members(order), epics: [] }, options });
    const given = props(shown);
    const rendered = await plain(given);
    const row = findAll(rendered, byClass('carte-panel-row')).find((node) => textOf(node).startsWith('Cycle'));
    assert.ok(row, `the cycle is told (${order})`);
    assert.equal(row.type, 'button');
    row.props.onClick();
    assert.deepEqual(given.picks, [{ projectId: 'p', selection: { kind: 'task', id: 'own' } }], order.join(' '));
  }
});

// [SPEC-PL-1] [SPEC-PL-3] [SPEC-DP-4] What the analyses add to the Carte: the verdict on the cards, the decisions that block
// agents, and the alert of a task whose analysis is under way.
const triage = (verdict, analysis = 'done', over = {}) => ({
  verdict,
  confidence: 0.9,
  corrected: false,
  analysis: { status: analysis, trigger: 'created', error: null },
  openQuestions: 0,
  blockedSubtasks: 0,
  subtasksDone: 0,
  subtasksTotal: 0,
  ...over,
});
const ANALYSED = () => ({
  tasks: [
    task('h1', { triage: triage('human', 'done', { openQuestions: 2 }) }),
    task('h2', { dependsOn: ['h1'] }),
    task('au', { triage: triage('autonomous') }),
    task('pr', { triage: triage('prerequisite') }),
    task('an', { triage: triage(null, 'running') }),
    task('an2', { dependsOn: ['an'] }),
    task('an3', { dependsOn: ['an'] }),
    // Under analysis but linked to nothing: it holds no task back, so it is no alert.
    task('qu', { triage: triage('autonomous', 'queued') }),
    task('st', { status: 'started', sessionId: 's1', triage: triage('autonomous') }),
    task('end', { dependsOn: ['au', 'pr', 'st'] }),
    task('fin', { status: 'done', triage: triage('human') }),
  ],
  epics: [],
});
const pendingQuestion = (id, taskId, blockedSubtasks, over = {}) => ({
  question: { id, taskId, kind: 'question', status: 'open', text: `Question ${id} ?`, options: [] },
  projectId: 'p',
  taskTitle: `Task ${taskId}`,
  blockedSubtasks,
  subtaskLabels: [],
  ...over,
});

test('a task that waits for nobody says what its analysis made of it on its card, and a task at work keeps its state', () => {
  const html = markup(props(setup({ scenario: ANALYSED() })));
  const card = (id) => html.match(new RegExp(`<button[^>]*data-card="${id}"[^>]*>.*?</button>`))[0];
  assert.match(card('h1'), /class="carte-card tone-human[ "]/);
  assert.match(card('h1'), /<span class="carte-card-meta">humain · 2 questions/);
  assert.match(card('au'), /class="carte-card tone-autonomous[ "][^>]*aria-label="[^"]*autonome/);
  assert.match(card('pr'), /<span class="carte-card-meta">attend /);
  assert.match(card('an'), /<span class="carte-card-meta">analyse en cours/);
  assert.match(card('st'), /<span class="carte-card-meta">en cours/);
  assert.match(
    card('h2'),
    /<span class="carte-card-meta">bloquée/,
    'waiting for a task, it is blocked whatever the verdict',
  );
  assert.doesNotMatch(
    markup(props(setup({ scenario: { tasks: [task('x1')], epics: [] } }))),
    /class="carte-card tone-(autonomous|human|prerequisite)/,
  );
});

test('the legend names the verdicts of the cards', () => {
  const legend = markup(props(setup({ scenario: ANALYSED() }))).match(/<footer class="carte-legend">.*<\/footer>/s)[0];
  for (const word of ['autonome', 'humain', 'prérequis', 'en analyse']) assert.ok(legend.includes(word), word);
});

test('« Décisions qui bloquent des agents » lists the questions of the map, the one that holds most first, each leading to its card', async () => {
  const shown = setup({ scenario: ANALYSED() });
  world.questions = [
    pendingQuestion('q1', 'au', 1),
    pendingQuestion('q2', 'h1', 3),
    pendingQuestion('q3', 'gone', 5),
    pendingQuestion('q4', 'pr', 0),
  ];
  const given = props(shown);
  const html = markup(given);
  const decisions = panel(html, 'Décisions qui bloquent des agents');
  assert.match(decisions, /<h3 class="carte-panel-title">Décisions qui bloquent des agents<\/h3>/);
  assert.deepEqual(rowsOf(decisions).map(plainText), [
    'h1Question q2 ?retient 3 sous-tâches',
    'auQuestion q1 ?retient 1 sous-tâche',
    'prQuestion q4 ?retient la tâche',
  ]);
  assert.ok(!decisions.includes('Aucune décision'));
  const rendered = await plain(given);
  const rows = findAll(rendered, byClass('carte-panel-row')).filter((node) => /^(h1|au|pr)Question/.test(textOf(node)));
  rows[0].props.onClick();
  assert.deepEqual(given.picks, [{ projectId: 'p', selection: { kind: 'task', id: 'h1' } }]);
});

test('without decision the panel says so, and a failed reading of the questions is written in it', () => {
  const shown = setup({ scenario: ANALYSED() });
  const calm = panel(markup(props(shown)), 'Décisions qui bloquent des agents');
  assert.match(calm, /Aucune décision n’attend\./);
  assert.ok(!calm.includes('form-error'), 'no error while the questions are read');
  world.questionsError = 'Lecture des questions impossible';
  const failed = panel(markup(props(shown)), 'Décisions qui bloquent des agents');
  assert.match(
    failed,
    /<p class="form-error" role="alert">Les questions n’ont pas pu être lues : Lecture des questions impossible<\/p>/,
  );
  assert.ok(!failed.includes('Aucune décision'));
});

test('a task whose analysis is under way raises an alert only when it holds other tasks back', async () => {
  const shown = setup({ scenario: ANALYSED() });
  const given = props(shown);
  const html = markup(given);
  const alertes = panel(html, 'Alertes du graphe');
  assert.deepEqual(rowsOf(alertes).map(plainText), ['anTask an · retient 2 tâchesen analyse']);
  assert.match(html, /class="carte-panel-row analysis"/);
  const rendered = await plain(given);
  findAll(rendered, byClass('analysis'))[0].props.onClick();
  assert.deepEqual(given.picks, [{ projectId: 'p', selection: { kind: 'task', id: 'an' } }]);
});

test('the first bar holds the choice of the view, what the map lays out, the « Epic » filter and the zoom', async () => {
  const shown = setup();
  const head = h('span', { id: 'vues' }, 'Vue');
  const html = barsMarkup(props(shown, { head, projectId: 'p' }));
  assert.match(html, /^<div class="tasks-bars">/, 'the two bars are one block at the root of the space');
  assert.match(
    html,
    /<div class="list-toolbar"><span id="vues">Vue<\/span><span class="list-vsep" aria-hidden="true"><\/span>/,
  );
  // The layout is fixed, so its two labels are not buttons.
  assert.match(html, /<span class="list-chip on static" title="Une ligne par epic">Couloirs : epics<\/span>/);
  assert.match(
    html,
    /<span class="list-chip on static" title="Une colonne par niveau de dépendances">Colonnes : niveaux<\/span>/,
  );
  assert.ok(!/<button[^>]*>Couloirs/.test(html) && !/<button[^>]*>Colonnes/.test(html));
  // The zoom ends the bar, after the filter; the second bar starts with « Afficher » and ends with the launch pill.
  const bars = html.match(/<div class="list-toolbar">.*?(?=<div class="list-toolbar">|$)/gs);
  assert.equal(bars.length, 2);
  assert.match(bars[0], /Colonnes : niveaux<\/span>.*Epic<\/span>.*role="group" aria-label="Zoom"/s);
  assert.match(
    bars[1],
    /^<div class="list-toolbar"><span class="meta">Afficher<\/span>.*<span data-launch="p"><\/span><\/div><\/div><\/div>$/s,
  );
  assert.ok(!barsMarkup(props(shown, { head: undefined })).includes('list-vsep'), 'without head, no separator');
  assert.ok(!markup(props(shown)).includes('list-toolbar'), 'the panel of the map holds no bar');
});

test('« Epic » lists the epics of the project with « Toutes » and « Sans epic », and chooses one through the options', async () => {
  const scenario = SCENARIO();
  scenario.epics = [
    epic('e', { title: 'Commandes' }),
    epic('f', { title: 'Livraison' }),
    epic('x', { projectId: 'q' }),
  ];
  const shown = setup({ scenario });
  const given = props(shown, { projectId: 'p' });
  const html = barsMarkup(given);
  const group = html.match(/<div class="choice-group compact" role="radiogroup" aria-label="Epic">.*?<\/div>/s)[0];
  assert.deepEqual(
    [...group.matchAll(/<button[^>]*aria-checked="(true|false)"[^>]*>([^<]*)<\/button>/g)].map(([, on, label]) => [
      on,
      label,
    ]),
    [
      ['true', 'Toutes'],
      ['false', 'Commandes'],
      ['false', 'Livraison'],
      ['false', 'Sans epic'],
    ],
    'the epics of this project only',
  );
  const rendered = await plainBars(given);
  buttonOf(rendered, 'Livraison').props.onClick();
  assert.deepEqual(given.changes, [{ ...DEFAULT_MAP_OPTIONS, epic: 'f' }]);
  // The epic chosen is the one checked; one that is gone is not, « Toutes » is.
  const chosen = barsMarkup(props(shown, { projectId: 'p', options: { ...DEFAULT_MAP_OPTIONS, epic: 'f' } }));
  assert.match(chosen, /aria-checked="true"[^>]*>Livraison</);
  const gone = barsMarkup(props(shown, { projectId: 'p', options: { ...DEFAULT_MAP_OPTIONS, epic: 'gone' } }));
  assert.match(gone, /aria-checked="true"[^>]*>Toutes</);
  // « Tous » has an epic per project: no filter there, nor a launch pill (that of a project).
  const all = barsMarkup(props(setup({ projectId: null, scenario }), { allProjects: true }));
  assert.ok(!all.includes('aria-label="Epic"') && !all.includes('data-launch'));
  assert.ok(!barsMarkup(props(setup())).includes('aria-label="Epic"'), 'a project without epic has no filter');
});

test('the map is a panel that fills the height in a project and a block of the page in « Tous »', () => {
  assert.match(markup(props(setup())), /^<section class="carte fill"/);
  assert.match(markup(props(setup({ projectId: null }), { allProjects: true })), /^<section class="carte"/);
});

test('a date of a card is short, with the year only when it is not this one', () => {
  assert.equal(shortDue('2027-01-09', '2027-03-01'), '9 janv.');
  assert.equal(shortDue('2027-01-09', '2026-12-22'), '9 janv. 2027');
  assert.equal(shortDue('2026-12-22', '2026-12-22'), '22 déc.');
});

test('the line of a card is what the « Triage » column says, lower case, then the due date while the task is open', () => {
  const analysed = (over = {}) =>
    task('c', {
      triage: { verdict: 'autonomous', confidence: 0.95, analysis: null, corrected: false, openQuestions: 0, ...over },
    });
  const line = (given, pill, blockers = []) => cardLine(given, pill, triageCell(given, 0.9, blockers), '2027-03-01');
  const todo = { label: 'À faire', className: 'todo' };
  assert.deepEqual(line(analysed({}), todo), { text: 'autonome · 0,95', tone: 'autonomous' });
  assert.equal(line({ ...analysed(), dueDate: '2027-01-09' }, todo).text, 'autonome · 0,95 · 9 janv.');
  assert.equal(line({ ...analysed({ confidence: 0.8 }) }, todo).text, 'autonome · 0,80 · sous le seuil');
  assert.equal(
    line(
      task('h', { triage: { verdict: 'human', confidence: 0.5, analysis: null, corrected: false, openQuestions: 2 } }),
      todo,
    ).text,
    'humain · 2 questions',
  );
  const waits = task('w', {
    triage: { verdict: 'prerequisite', confidence: 0.7, analysis: null, corrected: false, openQuestions: 0 },
    dependsOn: ['a'],
  });
  assert.equal(line(waits, todo, [task('d41f')]).text, 'attend d41f');
  assert.deepEqual(line(task('n'), todo), { text: 'à faire', tone: 'todo' }, 'not analysed yet');
  assert.deepEqual(line(task('s', { status: 'started' }), { label: 'En cours', className: 'started' }), {
    text: 'en cours',
    tone: 'started',
  });
  assert.equal(
    line(task('f', { status: 'done', dueDate: '2027-01-09' }), { label: 'Terminée', className: 'done' }).text,
    'terminée',
    'a finished task has no date to keep',
  );
});

test('the note of a lane gives the progress, the due date and the finished tasks hidden, and a lane that is no epic gives none', () => {
  const lane = (over) => ({ kind: 'epic', done: 1, total: 5, dueDate: '2027-01-15', hidden: 1, ...over });
  assert.equal(laneNote(lane({}), '2027-03-01'), '1/5 · échéance 15 janv. · 1 terminée masquée');
  assert.equal(laneNote(lane({ hidden: 3 }), '2027-03-01'), '1/5 · échéance 15 janv. · 3 terminées masquées');
  assert.equal(laneNote(lane({ dueDate: null, hidden: 0 }), '2027-03-01'), '1/5');
  assert.equal(laneNote(lane({ kind: 'loose', done: 0, total: 0, dueDate: null, hidden: 0 }), '2027-03-01'), '');
  assert.equal(laneNote(lane({ kind: 'others', done: 0, total: 0, dueDate: null, hidden: 0 }), '2027-03-01'), '');
});

test('the panels have a pill at the right of each row: what it unlocks, what it holds, the kind of alert', () => {
  const html = markup(props(setup()));
  assert.match(panel(html, 'Goulots'), /<span class="carte-panel-pill info">débloque 2<\/span>/);
  assert.match(panel(markup(props(setup())), 'Alertes du graphe'), /<span class="carte-panel-pill warn">cycle<\/span>/);
});

test('the title of an « Epic » button is cut past 28 characters, and a title of 28 is kept whole [SPEC-DP-4]', async () => {
  const { epicChoices } = await tree.load('backlog/epic-choices.ts');
  const exact = 'a'.repeat(28);
  const over = 'b'.repeat(29);
  const options = epicChoices([epic('x', { title: exact }), epic('y', { title: over })]);
  assert.deepEqual(
    options.map((option) => option.label),
    ['Toutes', exact, `${'b'.repeat(27)}…`, 'Sans epic'],
  );
  assert.equal(options[2].title, over, 'the whole title stays in the tooltip');
});

test('the × of an inspector stays in the top right corner of its head, whatever the chips of the row do [SPEC-DP-4]', async () => {
  const css = await readFile(new URL('../web/src/backlog/inspector.css', import.meta.url), 'utf8');
  assert.match(css, /\.insp-h \{[^}]*position: relative;/);
  assert.match(css, /\.insp-h-row \.insp-close \{[^}]*position: absolute;[^}]*top: \d+px;[^}]*right: \d+px;/);
  assert.match(css, /\.insp-h-row:has\(\.insp-close\) \{\s*padding-right: \d+px;/, 'the chips leave the corner free');
});
