import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  criticalPathLabel,
  levelLabel,
  progressLabel,
  stripLabel,
  unlockLabel,
  unlockNote,
} from '../web/src/backlog/carte-labels.ts';

// [SPEC-DP-4] The words of the Carte: the headers of its columns, the note of a card, the strip and the legend.

test('a column is headed by its level, the first one saying that nothing precedes it, a cycle saying so', () => {
  assert.equal(levelLabel({ level: 0, afterCycle: false }), 'Niveau 0 · sans prérequis');
  assert.equal(levelLabel({ level: 1, afterCycle: false }), 'Niveau 1');
  assert.equal(levelLabel({ level: 12, afterCycle: false }), 'Niveau 12');
  assert.equal(levelLabel({ level: 4, afterCycle: true }), 'Niveau 4 · cycle');
  assert.equal(levelLabel({ level: 0, afterCycle: true }), 'Niveau 0 · cycle', 'the cycle wins over the first level');
});

test('what a task unlocks is said in full for the aria-label and short for the card', () => {
  assert.equal(unlockLabel(1), 'débloque 1 tâche');
  assert.equal(unlockLabel(3), 'débloque 3 tâches');
  assert.equal(unlockLabel(0), 'débloque 0 tâche');
  assert.equal(unlockNote(1), 'débloque 1');
  assert.equal(unlockNote(14), 'débloque 14');
});

test('the strip of the tasks outside the graph carries their number', () => {
  assert.equal(stripLabel(212), 'Hors graphe · 212');
  assert.equal(stripLabel(0), 'Hors graphe · 0');
});

test('the progress of an epic lane is « done/total », and nothing for a lane that holds nothing', () => {
  assert.equal(progressLabel(3, 8), '3/8');
  assert.equal(progressLabel(0, 5), '0/5');
  assert.equal(progressLabel(5, 5), '5/5');
  assert.equal(progressLabel(0, 0), '');
});

test('the critical path is told by the codes of its tasks, and not at all when no task waits for another', () => {
  const graph = (criticalPath) => ({ criticalPath });
  assert.equal(
    criticalPathLabel(graph(['c2d8aaaa-1', '5e0abbbb-2', '2f6dcccc-3'])),
    'Chemin critique : c2d8 → 5e0a → 2f6d · 3 tâches',
  );
  assert.equal(criticalPathLabel(graph(['c2d8aaaa-1', '5e0abbbb-2'])), 'Chemin critique : c2d8 → 5e0a · 2 tâches');
  assert.equal(criticalPathLabel(graph(['c2d8aaaa-1'])), null, 'a task alone is no path');
  assert.equal(criticalPathLabel(graph([])), null);
});
