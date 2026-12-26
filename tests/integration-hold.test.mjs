import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { holdOf, integrationsToSettle, STUCK_AFTER_MS } from '../web/src/integrations/integration-model.ts';
import { parsePendingIntegrations } from '../shared/worktrees.ts';
import { createTree, h } from './fixtures/component-harness.mjs';
import { view } from './fixtures/worktree-view.mjs';

// [SPEC-PL-7] [SPEC-UI-8] What holds an integration, in words, and the button that lifts each reason.
const run = (overrides = {}) => ({ id: 'r1', status: 'to-validate', review: false, reason: null, ...overrides });
const blocked = (blocks, overrides = {}) =>
  view({
    source: '/p',
    targetPath: '/p',
    projectId: 'p1',
    projectExists: true,
    integrationBlocks: blocks,
    ...overrides,
  });
const dirty = { kind: 'target-dirty', text: 'x', files: ['a.ts', 'b.ts'], count: 54 };
const session = {
  kind: 'session',
  text: 'x',
  place: 'project',
  session: { id: 's9', title: 'Refonte', status: 'running' },
};
const conflicts = { kind: 'conflicts', text: 'x', files: ['a.ts'], count: 1 };
const actions = (hold) => hold.lines.map((line) => line.action?.label ?? null);

test('each reason has its button, and what passes by itself says so', () => {
  const hold = holdOf(blocked([dirty, session]), run());
  assert.deepEqual(
    hold.lines.map((line) => line.text),
    ['54 fichiers non commités dans le dossier du projet.', '« Refonte » travaille dans le dossier du projet.'],
  );
  assert.deepEqual(actions(hold), ['Commiter…', 'Ouvrir la session']);
  assert.deepEqual([hold.lines[0].files, hold.lines[0].more], [['a.ts', 'b.ts'], 52]);
  assert.match(hold.note, /part toute seule/);
  assert.equal(hold.validate, false);
});

test('conflicts offer their resolution, then the session at work, then « Valider »', () => {
  const forecast = holdOf(blocked([conflicts]), run());
  assert.deepEqual(actions(forecast), ['Résoudre les conflits']);
  assert.equal(forecast.validate, false);
  const updating = { kind: 'updating', text: 'x', files: ['a.ts'], count: 1 };
  const merge = { mergeInProgress: true, conflicts: ['a.ts'], remainingMarkers: ['a.ts'] };
  const alone = holdOf(blocked([updating], merge), run());
  assert.deepEqual([actions(alone), alone.validate], [['Résoudre avec l’IA'], false]);
  const resolver = { sessionId: 's2', title: 'Conflits', status: 'running' };
  const busy = holdOf(
    blocked([updating, { ...session, place: 'copy', session: { id: 's2', title: 'Conflits', status: 'running' } }], {
      ...merge,
      resolver,
    }),
    run(),
  );
  assert.equal(busy.lines.length, 1, 'the session that resolves is said once');
  assert.deepEqual([busy.lines[0].passing, busy.validate], [true, false]);
  const resolved = holdOf(
    blocked([updating], { ...merge, remainingMarkers: [], resolver: { ...resolver, status: 'idle' } }),
    run(),
  );
  assert.match(resolved.lines[0].text, /résolus : relis-les, puis valide/);
  assert.equal(resolved.validate, true);
});

test('nothing left: « Valider », and the last refusal once it lasts', () => {
  const free = holdOf(blocked([]), run());
  assert.deepEqual([free.lines.length, free.validate], [0, true]);
  assert.match(free.note, /Plus rien ne bloque/);
  const stuck = holdOf(blocked([]), run({ reason: 'hook refused' }), { since: 0, now: STUCK_AFTER_MS + 1 });
  assert.equal(stuck.note, 'Dernier essai : hook refused');
  const review = holdOf(blocked([dirty]), run({ review: true }));
  assert.equal(review.validate, true, 'a review can be given while the folder is not clean');
});

test('a task at work, a missing copy, a plain conversation', () => {
  assert.equal(holdOf(blocked([dirty]), run({ status: 'active' })), null);
  assert.deepEqual(actions(holdOf(null, run())), ['Annuler l’exécution']);
  assert.equal(holdOf(blocked([]), null), null);
  assert.equal(holdOf(blocked([{ ...session, place: 'copy' }]), null), null, 'its own session is no news');
  assert.deepEqual(actions(holdOf(blocked([dirty]), null)), ['Commiter…']);
  assert.equal(holdOf(blocked([dirty], { dirty: 2 }), null), null, 'its work is not saved yet');
});

test('[SPEC-UI-3] « À traiter » counts what only the owner can lift', () => {
  const entry = (blocks, more = {}) => ({
    taskId: 't1',
    projectId: 'p1',
    title: 'T',
    run: run(more.run),
    since: 0,
    copy: blocked(blocks),
  });
  const count = (list, project = null, now = 0) => integrationsToSettle(list, project, now).length;
  assert.equal(count([entry([dirty]), entry([conflicts])]), 2);
  assert.equal(count([entry([session]), entry([{ kind: 'computing', text: 'x' }]), entry([])]), 0);
  assert.equal(count([entry([dirty])], 'p2'), 0);
  assert.equal(count([entry([], { run: { reason: 'hook refused' } })], null, STUCK_AFTER_MS + 1), 1);
});

test('the answer of the server is checked; the copy of an older machine has no reasons', () => {
  assert.deepEqual(parsePendingIntegrations({ integrations: [] }), { integrations: [] });
  assert.equal(parsePendingIntegrations({ integrations: [{ taskId: 't1' }] }), null);
});

test('the block shows its reasons, the files on demand and its buttons', async () => {
  const { IntegrationHold } = await createTree({
    'integrations/integration-api.ts': {},
    'pipeline/pipeline-api.ts': {},
  }).load('integrations/IntegrationHold.tsx');
  globalThis.window = { location: { hash: '' } };
  const html = renderToStaticMarkup(h(IntegrationHold, { copy: blocked([dirty, session]), run: run() }));
  assert.match(html, /<summary>54 fichiers non commités dans le dossier du projet\.<\/summary>/);
  assert.match(html, /<li>et 52 de plus<\/li>/);
  assert.match(html, /href="#\/s\/s9"/);
  assert.doesNotMatch(html, />Valider</);
  assert.equal(renderToStaticMarkup(h(IntegrationHold, { copy: blocked([]), run: null })), '');
});

test('a Git operation left in the project folder has its two ways out, and replaces its files', () => {
  const operation = (kind, ready, files = []) => ({
    kind: 'target-operation',
    text: 'x',
    files,
    count: files.length,
    operation: { kind, ready },
  });
  const buttons = (blocks) =>
    holdOf(blocked(blocks), run()).lines.map((line) => [line.text, line.action?.label, line.abandon?.label]);
  assert.deepEqual(buttons([dirty, operation('merge', false, ['a.ts'])]), [
    ['Fusion en cours dans le dossier du projet, 1 fichier encore en conflit.', undefined, 'Annuler la fusion'],
  ]);
  assert.deepEqual(buttons([operation('rebase', true, ['a.ts'])]), [
    ['Rebase en cours dans le dossier du projet, sans conflit restant.', 'Terminer le rebase', 'Annuler le rebase'],
  ]);
  assert.deepEqual(
    buttons([operation('merge', true), session])[0].slice(1),
    [undefined, undefined],
    'it may be its own',
  );
  assert.equal(holdOf(blocked([operation('lock', false)]), run()).lines[0].passing, true);
  assert.deepEqual(
    buttons([dirty, operation('lock', true)]).map((line) => line[2]),
    [undefined, 'Retirer le verrou'],
  );
  const older = { kind: 'target-operation', text: 'Une opération Git est en cours.' };
  assert.deepEqual(buttons([older]), [['Une opération Git est en cours.', undefined, undefined]]);
});
