import assert from 'node:assert/strict';
import { test } from 'node:test';

const { formatConfidence, triageCell } = await import('../web/src/backlog/triage-cell.ts');

// [SPEC-DP-3] [SPEC-PL-1] The Triage column of the list: what each task says of its analysis.
const triage = (overrides = {}) => ({
  verdict: 'autonomous',
  confidence: 0.95,
  corrected: false,
  analysis: { status: 'done', trigger: 'created', error: null },
  openQuestions: 0,
  blockedSubtasks: 0,
  subtasksDone: 0,
  subtasksTotal: 2,
  ...overrides,
});
const task = (overrides = {}) => ({
  id: 'c2d8aaaa',
  status: 'todo',
  execution: { type: 'llm' },
  dueDate: null,
  triage: triage(),
  ...overrides,
});

test('the confidence is written with a comma and two decimals', () => {
  assert.equal(formatConfidence(0.95), '0,95');
  assert.equal(formatConfidence(0.9), '0,90');
  assert.equal(formatConfidence(1), '1,00');
});

test('a finished task has no cell, a task never analyzed has a dash that says so', () => {
  assert.equal(triageCell(task({ status: 'done' }), 0.9, []), null);
  const never = triageCell(task({ triage: null }), 0.9, []);
  assert.deepEqual([never.text, never.tone], ['—', 'none']);
  assert.match(never.title, /jamais été analysée/);
});

test('an autonomous task shows its confidence, and says when it is under the threshold of its project', () => {
  assert.equal(triageCell(task(), 0.9, []).text, 'Autonome · 0,95');
  const under = triageCell(task({ triage: triage({ confidence: 0.86 }) }), 0.9, []);
  assert.equal(under.text, 'Autonome · 0,86 · sous le seuil');
  assert.match(under.title, /seuil de 0,90/);
  // Exactly at the threshold the task leaves alone; an unknown project says nothing about the threshold.
  assert.equal(triageCell(task({ triage: triage({ confidence: 0.9 }) }), 0.9, []).text, 'Autonome · 0,90');
  assert.equal(triageCell(task({ triage: triage({ confidence: 0.5 }) }), null, []).text, 'Autonome · 0,50');
  assert.equal(triageCell(task({ triage: triage({ confidence: null }) }), 0.9, []).text, 'Autonome');
});

test('a human task counts its open questions, a task that waits names what it waits for', () => {
  assert.equal(
    triageCell(task({ triage: triage({ verdict: 'human', openQuestions: 1 }) }), 0.9, []).text,
    'Humain · 1 question',
  );
  assert.equal(
    triageCell(task({ triage: triage({ verdict: 'human', openQuestions: 3, confidence: null }) }), 0.9, []).text,
    'Humain · 3 questions',
  );
  assert.equal(triageCell(task({ triage: triage({ verdict: 'human', openQuestions: 0 }) }), 0.9, []).text, 'Humain');
  const early = triageCell(task({ triage: triage({ laterActions: 1 }) }), 0.9, []);
  assert.deepEqual([early.text, early.tone], ['Autonome · 0,95 · puis ton action', 'autonomous']);
  const waiting = triage({ verdict: 'prerequisite', confidence: null });
  assert.equal(
    triageCell(task({ triage: waiting }), 0.9, [{ id: 'd41f1111' }, { id: '9a771111' }]).text,
    'Attend d41f, 9a77',
  );
  assert.equal(triageCell(task({ triage: waiting }), 0.9, []).text, 'Attend une tâche');
});

test('a correction of the owner shows, an analysis under way or failed is told', () => {
  assert.equal(
    triageCell(
      task({ triage: triage({ verdict: 'human', corrected: true, openQuestions: 0, confidence: null }) }),
      0.9,
      [],
    ).text,
    'Humain · corrigé',
  );
  const queued = triageCell(
    task({ triage: triage({ verdict: null, analysis: { status: 'queued', trigger: 'created', error: null } }) }),
    0.9,
    [],
  );
  assert.deepEqual([queued.text, queued.tone], ['Analyse en file', 'running']);
  // [SPEC-PL-2] Held by the quota, the cell says so itself, short; the whole sentence is the tooltip.
  const held = triageCell(
    task({
      triage: triage({
        verdict: null,
        analysis: {
          status: 'queued',
          trigger: 'created',
          error: null,
          waiting: { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 },
        },
      }),
    }),
    0.9,
    [],
  );
  assert.deepEqual([held.text, held.tone], ['En attente · quota 91 %', 'running']);
  assert.equal(held.title, 'Analyse en file, en attente : quota de claude 2 à 91 % (plafond 90 %)');
  const runningAfter = triageCell(
    task({
      triage: triage({
        analysis: {
          status: 'running',
          trigger: 'created',
          error: null,
          waiting: { kind: 'quota', name: 'claude 2', percent: 91, cap: 90 },
        },
      }),
    }),
    0.9,
    [],
  );
  assert.equal(runningAfter.text, 'Analyse en cours', 'a reason left on a running analysis is not shown');
  const running = triageCell(
    task({ triage: triage({ analysis: { status: 'running', trigger: 'manual', error: null } }) }),
    0.9,
    [],
  );
  assert.equal(running.text, 'Analyse en cours', 'a new analysis hides the verdict of the previous one while it runs');
  const failed = triageCell(
    task({
      triage: triage({ verdict: null, analysis: { status: 'failed', trigger: 'created', error: 'Délai dépassé' } }),
    }),
    0.9,
    [],
  );
  assert.deepEqual([failed.text, failed.tone], ['Analyse échouée', 'failed']);
  assert.match(failed.title, /Délai dépassé/);
  // An analysis that failed after a good one leaves the verdict of the good one.
  assert.equal(
    triageCell(task({ triage: triage({ analysis: { status: 'failed', trigger: 'manual', error: 'x' } }) }), 0.9, [])
      .text,
    'Autonome · 0,95',
  );
});

test('a command task is « Commande », never analyzed', () => {
  const command = task({ execution: { type: 'command', command: 'purge.sh' }, triage: null });
  assert.equal(triageCell(command, 0.9, []).text, 'Commande');
  assert.equal(
    triageCell({ ...command, dueDate: '2026-12-24' }, 0.9, []).text,
    'Commande',
    'a due date is not a set hour',
  );
});

test('the threshold is told only while it can hold the task: before it starts', () => {
  const low = triage({ confidence: 0.8 });
  assert.equal(triageCell(task({ triage: low }), 0.9, []).text, 'Autonome · 0,80 · sous le seuil');
  const started = triageCell(task({ status: 'started', triage: low }), 0.9, []);
  assert.deepEqual([started.text, started.title], ['Autonome · 0,80', 'Un agent peut la traiter seul']);
});
