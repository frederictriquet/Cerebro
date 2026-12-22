import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

// [SPEC-DP-4] « Dans le graphe »: what the map says of the task picked, under the inspector of the list: its level, what it
// unlocks, its place on the critical path and its epic.

// The preview of the launch message reads the server: its own tests cover it.
const tree = createTree({
  'backlog/LaunchPreview.tsx': { LaunchPreview: ({ taskId }) => h('div', { 'data-preview': taskId }) },
});
const { analyse, taskGraph } = await tree.load('backlog/graph.ts');
const { GraphFacts } = await tree.load('backlog/GraphFacts.tsx');

const task = (id, over = {}) => ({
  id,
  projectId: 'p',
  text: `Task ${id}`,
  status: 'todo',
  dependsOn: [],
  epicId: null,
  originTaskId: null,
  ...over,
});
const tasks = [
  task('a', { epicId: 'e' }),
  task('b', { epicId: 'e', dependsOn: ['a', 'x'] }),
  task('c', { epicId: 'e', dependsOn: ['b'] }),
  task('w', { epicId: 'e' }),
  task('d', { epicId: 'e', status: 'done' }),
  task('y', { dependsOn: ['z'] }),
  task('z', { dependsOn: ['y'] }),
  task('t', { dependsOn: ['y'] }),
  task('x', { projectId: 'q' }),
];
const projects = [
  { id: 'p', name: 'Atelier' },
  { id: 'q', name: 'Labo' },
];
const graph = taskGraph(
  { tasks, epics: [{ id: 'e', projectId: 'p', title: 'Commandes' }], projects, analysis: analyse(tasks) },
  { projectId: 'p', hideDone: false, showOthers: true },
);

// The rows of the block: label to text.
function facts(taskId) {
  const html = renderToStaticMarkup(h(GraphFacts, { graph, taskId }));
  return Object.fromEntries(
    [...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(([, label, text]) => [label, text]),
  );
}

test('the block is a section « Dans le graphe » with four rows, in the order of the spec', () => {
  const html = renderToStaticMarkup(h(GraphFacts, { graph, taskId: 'a' }));
  assert.match(
    html,
    /^<section class="task-relations graph-facts" aria-label="Dans le graphe"><h3 class="task-relations-head">Dans le graphe<\/h3><dl class="insp-kv graph-facts-list">/,
  );
  assert.deepEqual(Object.keys(facts('a')), ['Niveau', 'Débloque', 'Chemin critique', 'Epic']);
});

test('the preview of the launch message follows the block, for the same task', () => {
  const html = renderToStaticMarkup(h(GraphFacts, { graph, taskId: 'b' }));
  assert.match(html, /<\/section><div data-preview="b"><\/div>$/);
});

test('the head of a chain is on the level 0, unlocks what follows it and opens the critical path', () => {
  assert.deepEqual(facts('a'), {
    Niveau: 'Niveau 0 · sans prérequis',
    Débloque: '2 tâches, dont 1 directement',
    'Chemin critique': 'étape 1 sur 3',
    Epic: 'Commandes',
  });
});

test('the tasks after it are on the next levels, and the last one unlocks nothing', () => {
  assert.deepEqual(facts('b'), {
    Niveau: 'Niveau 1',
    Débloque: '1 tâche',
    'Chemin critique': 'étape 2 sur 3',
    Epic: 'Commandes',
  });
  assert.deepEqual(facts('c'), {
    Niveau: 'Niveau 2',
    Débloque: 'aucune tâche',
    'Chemin critique': 'étape 3 sur 3',
    Epic: 'Commandes',
  });
});

test('a task of the epic that no link joins is outside the critical path, and says its epic', () => {
  assert.deepEqual(facts('w'), {
    Niveau: 'Niveau 0 · sans prérequis',
    Débloque: 'aucune tâche',
    'Chemin critique': 'hors du chemin critique',
    Epic: 'Commandes',
  });
});

test('a finished task holds nothing back any more', () => {
  assert.equal(facts('d').Débloque, 'rien, la tâche est terminée');
});

test('a task of a cycle says its level is that of a cycle, and a task without epic says none', () => {
  const { Niveau, Epic } = facts('y');
  assert.match(Niveau, /^Niveau \d+ · cycle$/);
  assert.equal(Epic, 'aucun');
});

test('a task that waits for a cycle is placed after it, and says so', () => {
  assert.match(facts('t').Niveau, /^Niveau \d+ · cycle$/);
  assert.equal(graph.nodes.get('t').cyclic, false, 'it is not in the cycle, it waits for it');
});

test('a task of another project, shown in « Autres projets », belongs to none of the epics of the map', () => {
  assert.equal(facts('x').Epic, 'aucun');
  assert.equal(facts('x').Débloque, '2 tâches, dont 1 directement');
  assert.equal(
    facts('x')['Chemin critique'],
    'hors du chemin critique',
    'a tie: the first prerequisite listed is the path',
  );
});

test('a task the map does not show has no block', () => {
  assert.equal(renderToStaticMarkup(h(GraphFacts, { graph, taskId: 'unknown' })), '');
  const hidden = taskGraph(
    { tasks, epics: [], projects, analysis: analyse(tasks) },
    { projectId: 'p', hideDone: true, showOthers: false },
  );
  assert.equal(
    renderToStaticMarkup(h(GraphFacts, { graph: hidden, taskId: 'd' })),
    '',
    'a finished task that is hidden',
  );
  assert.equal(
    renderToStaticMarkup(h(GraphFacts, { graph: hidden, taskId: 'x' })),
    '',
    'a task of another project that is hidden',
  );
});
