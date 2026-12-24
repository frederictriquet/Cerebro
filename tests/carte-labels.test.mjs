import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cardTriage,
  criticalPathLabel,
  holdsLabel,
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

test('a card says the verdict of the analysis for a task nobody works on, « En analyse » while one is under way', () => {
  const task = (over = {}, status = 'todo') => ({ status, triage: null, ...over });
  const triage = (verdict, analysis = 'done') => ({ triage: { verdict, analysis: { status: analysis } } });
  assert.deepEqual(cardTriage(task(triage('autonomous'))), { label: 'Autonome', tone: 'autonomous' });
  assert.deepEqual(cardTriage(task(triage('human'))), { label: 'Humain', tone: 'human' });
  assert.deepEqual(cardTriage(task(triage('prerequisite'))), { label: 'Prérequis', tone: 'prerequisite' });
  assert.deepEqual(cardTriage(task(triage('autonomous', 'queued'))), { label: 'En analyse', tone: 'running' });
  assert.deepEqual(cardTriage(task(triage(null, 'running'))), { label: 'En analyse', tone: 'running' });
  // [SPEC-PL-2] A queued analysis held by the quota says so on the card.
  const waiting = { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 };
  assert.deepEqual(cardTriage(task({ triage: { verdict: null, analysis: { status: 'queued', waiting } } })), {
    label: 'En attente · quota 91 %',
    tone: 'running',
  });
  assert.deepEqual(
    cardTriage(task({ triage: { verdict: null, analysis: { status: 'running', waiting } } })),
    { label: 'En analyse', tone: 'running' },
    'a running analysis waits for nothing',
  );
  assert.equal(cardTriage(task(triage(null, 'failed'))), null, 'a failed analysis has no verdict to show');
  assert.equal(cardTriage(task()), null, 'never analysed');
  assert.equal(cardTriage(task({ triage: undefined })), null, 'a task of an older server');
  assert.equal(cardTriage(task(triage('human'), 'started')), null);
  assert.equal(cardTriage(task(triage('human'), 'done')), null);
});

test('a decision says how many sub-tasks it holds back, or the whole task', () => {
  assert.equal(holdsLabel(0), 'retient la tâche');
  assert.equal(holdsLabel(1), 'retient 1 sous-tâche');
  assert.equal(holdsLabel(4), 'retient 4 sous-tâches');
});
