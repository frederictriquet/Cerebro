import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, findAll, h, textOf } from './fixtures/component-harness.mjs';

// [SPEC-DP-4] The Carte of the Tâches space: the lanes, the columns, the cards, the links, the strip « Hors graphe », the
// buttons of « Afficher » and of the zoom, and the keyboard: a card is a button. The real component runs, on the real
// graph and layout; only the store and the storage are replaced.

const world = { sessions: [], projects: [], strip: false, flags: [], calls: [] };
const stubs = {
  'store.tsx': { useStore: () => ({ sessions: world.sessions, projects: world.projects, tasks: [], epics: [] }) },
  'storage.ts': {
    useStoredFlag: (key, fallback, values) => {
      world.flags.push([key, fallback, values]);
      return [world.strip, (next) => world.calls.push(['strip', next])];
    },
  },
};
const tree = createTree(stubs);
const { analyse, taskGraph } = await tree.load('backlog/graph.ts');
const { layoutGraph, CARD, GRID } = await tree.load('backlog/graph-layout.ts');
const { DEFAULT_MAP_OPTIONS, ZOOM_LEVELS, zoomLabel, zoomStep } = await tree.load('backlog/carte-state.ts');
const { levelLabel, criticalPathLabel } = await tree.load('backlog/carte-labels.ts');
const { CarteView } = await tree.load('backlog/CarteView.tsx');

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
  ...over,
});
const epic = (id, over = {}) => ({ id, projectId: 'p', title: `Epic ${id}`, ...over });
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
  Object.assign(world, { sessions: SESSIONS, projects: PROJECTS, strip, flags: [], calls: [] });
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

// The component as a tree of host elements, to read its handlers: the components below it have no state, so they run as
// functions; the strip keeps its flag in the stub of the storage.
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (node === null || typeof node !== 'object' || !('props' in node)) return node;
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props.children) } };
}
async function plain(given) {
  const fake = fakeReact();
  const loaded = await createTree(stubs, fake.react).load('backlog/CarteView.tsx');
  return expand(loaded.CarteView(given));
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
  assert.match(html, /^<section class="carte" aria-label="Carte des dépendances">/);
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
  const html = markup(props(shown));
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
  const off = markup(
    props(setup({ options: { ...DEFAULT_MAP_OPTIONS, critical: false, hideDone: false, showOthers: false } })),
  );
  assert.equal([...off.matchAll(/aria-pressed="false" class="choice"/g)].length, 3);
});

test('the scope « Tous » has no button for the other projects, since it shows them all', () => {
  const shown = setup({ projectId: null });
  const html = markup(props(shown, { allProjects: true }));
  assert.ok(!html.includes('Autres projets'));
  assert.match(html, />Chemin critique</);
  assert.match(html, />Terminées masquées \(1\)</);
});

test('a button of « Afficher » flips its own option and keeps the others', async () => {
  const given = props(setup());
  const rendered = await plain(given);
  buttonOf(rendered, 'Chemin critique').props.onClick();
  buttonOf(rendered, 'Terminées masquées (1)').props.onClick();
  buttonOf(rendered, 'Autres projets (1)').props.onClick();
  assert.deepEqual(given.changes, [
    { ...DEFAULT_MAP_OPTIONS, critical: false },
    { ...DEFAULT_MAP_OPTIONS, hideDone: false },
    { ...DEFAULT_MAP_OPTIONS, showOthers: false },
  ]);
  const zoomed = props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: 1.25, critical: false } }));
  buttonOf(await plain(zoomed), 'Chemin critique').props.onClick();
  assert.deepEqual(zoomed.changes, [{ ...DEFAULT_MAP_OPTIONS, zoom: 1.25, critical: true }]);
});

test('the zoom has « Zoom arrière », the scale that goes back to 100 %, and « Zoom avant », disabled at the ends of the scale', async () => {
  const html = markup(props(setup()));
  assert.match(html, /<div class="carte-zoom" role="group" aria-label="Zoom">/);
  assert.match(html, /<button type="button" class="btn" aria-label="Zoom arrière">−<\/button>/);
  assert.match(html, /<button type="button" class="btn carte-zoom-value" title="Revenir à 100 %">100 %<\/button>/);
  assert.match(html, /<button type="button" class="btn" aria-label="Zoom avant">\+<\/button>/);
  const least = markup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: ZOOM_LEVELS[0] } })));
  assert.match(least, /class="btn" aria-label="Zoom arrière" disabled=""/);
  assert.match(least, /class="btn" aria-label="Zoom avant"/);
  const most = markup(props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: ZOOM_LEVELS.at(-1) } })));
  assert.match(most, /class="btn" aria-label="Zoom avant" disabled=""/);
  assert.match(most, /class="btn" aria-label="Zoom arrière"/);
  const given = props(setup({ options: { ...DEFAULT_MAP_OPTIONS, zoom: 1.1 } }));
  const rendered = await plain(given);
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
  assert.match(started, /^<button type="button" class="carte-card started/);
  assert.match(started, /aria-label="Task a \(a\), En cours, débloque 2 tâches"/);
  assert.match(started, /<span class="carte-card-code">a<\/span><span class="carte-card-state">En cours<\/span>/);
  assert.match(started, /<span class="carte-card-note">débloque 2<\/span>/);
  assert.match(started, /<span class="carte-card-title">Task a<\/span>/);
  assert.match(started, /title="Task a"/);
  assert.match(card('b'), /class="carte-card blocked[^"]*"[^>]*aria-label="Task b \(b\), Bloquée, débloque 1 tâche"/);
  assert.match(card('c'), /class="carte-card blocked[^"]*"[^>]*aria-label="Task c \(c\), Bloquée"/);
  assert.match(card('w'), /class="carte-card todo[^"]*"[^>]*aria-label="Task w \(w\), À faire"/);
  assert.match(card('w'), /<span class="carte-card-note"><\/span>/, 'nothing waits for it: no note');
});

test('a task of another project says its project in its name and its note, a task of a cycle says so', () => {
  const html = markup(props(setup()));
  const card = (id) => html.match(new RegExp(`<button[^>]*data-card="${id}"[^>]*>.*?</button>`))[0];
  assert.match(card('x'), /aria-label="Task x \(x\), À faire, débloque 2 tâches, projet Labo"/);
  assert.match(card('x'), /<span class="carte-card-note">↗ Labo<\/span>/);
  for (const id of ['y', 'z']) {
    assert.match(card(id), /class="carte-card [^"]*cyclic"/);
    assert.match(card(id), /<span class="carte-card-note">⟲ cycle<\/span>/);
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
  assert.match(html, /<span class="carte-lane-bar" aria-hidden="true"><span style="width:20%"><\/span><\/span>1\/5/);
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
  assert.match(card('a'), /class="carte-card waiting/);
  assert.match(card('b'), /class="carte-card review/);
  assert.match(card('c'), /class="carte-card review/);
});
