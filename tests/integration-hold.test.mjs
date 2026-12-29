import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  conflictWork,
  holdOf,
  integrationsToSettle,
  STUCK_AFTER_MS,
} from '../web/src/integrations/integration-model.ts';
import { parsePendingIntegrations } from '../shared/worktrees.ts';
import { copyHold } from '../web/src/git/copy-hold.ts';
import { copyAction, copyAtWork } from '../web/src/git/copies.ts';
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
  assert.equal(busy.lines[0].text, 'Résolution des conflits avec main en cours, rien à faire pour l’instant.');
  const working = (status, more = {}) =>
    blocked([updating], {
      ...merge,
      conflictResolution: { sessionId: 's2', mergeHead: 'm', startedAt: 1000 },
      resolver: { ...resolver, status, ...more },
      ...(status === 'idle' ? { remainingMarkers: [] } : {}),
    });
  const at = (copy, now) => holdOf(copy, run(), { since: 0, now }).lines[0].text;
  assert.match(at(working('running'), 50_000), /en cours, rien à faire/);
  assert.match(at(working('running'), 141_000), /en cours depuis 2 min, rien à faire pour l’instant\.$/);
  assert.match(at(working('waiting'), 0), /^À toi : « Conflits » attend ta réponse/);
  const cut = holdOf(working('idle', { interrupted: 'Arrêt sur erreur : 400' }), run());
  assert.match(cut.lines[0].text, /s’est arrêtée \(Arrêt sur erreur : 400\)\. Vérifie son travail, puis valide/);
  assert.deepEqual(
    [working('running'), working('waiting'), working('idle'), blocked([conflicts]), null].map(conflictWork),
    ['resolving', 'question', null, null, null],
  );
  const resolved = holdOf(
    blocked([updating], { ...merge, remainingMarkers: [], resolver: { ...resolver, status: 'idle' } }),
    run(),
  );
  assert.match(resolved.lines[0].text, /résolus\. À toi : relis, puis valide/);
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

test('a copy that still holds content of the project offers its removal, not a commit that is always refused', () => {
  const copyDirty = { kind: 'copy-dirty', text: 'x', files: ['a.ts', 'b.ts', 'c.ts'], count: 3 };
  const starting = (path, state) => ({ path, state, origin: null, separable: state === 'mixed' });
  const held = (changes, startingContent, blocks = [copyDirty], more = {}) =>
    holdOf(
      blocked(blocks, { dirty: 3, changesSinceCreation: { needsReviewCount: 0, ...changes }, startingContent }),
      run(more),
    );
  const inherited = [starting('b.ts', 'inherited'), starting('c.ts', 'inherited')];
  const both = held({ count: 1, files: ['a.ts'], inheritedCount: 2 }, [starting('a.ts', 'mixed'), ...inherited]);
  assert.equal(
    both.lines[0].text,
    'À toi : retire les changements recopiés du projet (2 fichiers), puis commite le travail fait dans la copie (1 fichier).',
  );
  assert.deepEqual([both.lines[0].files, both.lines[0].more], [['a.ts'], 0], 'the copied files are not listed again');
  assert.deepEqual([actions(both), both.validate], [['Retirer les changements recopiés…'], false]);
  assert.equal(
    held({ count: 0, files: [], inheritedCount: 2 }, inherited).lines[0].text,
    'À toi : retire les changements recopiés du projet (2 fichiers). Rien d’autre n’attend de commit.',
  );
  const mixed = held({ count: 3, files: ['a.ts', 'b.ts', 'c.ts'], inheritedCount: 0 }, [starting('a.ts', 'mixed')]);
  assert.match(mixed.lines[0].text, /^À toi : .* mêlés au travail fait dans la copie \(3 fichiers\), puis commite/);
  const review = held({ count: 0, files: [], inheritedCount: 2 }, inherited, [copyDirty], { review: true });
  assert.equal(review.validate, false, 'its commit would be refused');
  const project = held({ count: 0, files: [], inheritedCount: 2 }, inherited, [copyDirty, dirty]);
  assert.deepEqual(actions(project), ['Retirer les changements recopiés…', 'Commiter…']);
  const own = held({ count: 3, files: ['a.ts', 'b.ts', 'c.ts'], inheritedCount: 0 }, []);
  assert.deepEqual([actions(own), own.validate], [['Commiter la copie…'], true]);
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

test('[SPEC-UI-8] whatever stops a copy is written under its row with the button that lifts it', () => {
  const block = (overrides) => {
    const hold = copyHold(blocked([], overrides), []);
    return hold?.hold?.lines.map((line) => [line.text, line.action?.label]) ?? null;
  };
  const done = { ahead: 0, integration: 'integrated' };
  const open = { id: 's3', title: 'Étape ·3', status: 'idle' };
  assert.equal(block(done), null);
  assert.deepEqual(
    block({
      ...done,
      ignored: 2,
      activeSessions: [open],
      removeBlockers: ['Session Étape ·3 (idle).', 'Un push est en cours.', '2 fichier(s) ignoré(s).'],
    }),
    [
      ['« Étape ·3 » est encore ouverte : la copie ne peut pas être retirée.', 'Terminer la session'],
      ['Un push est en cours.', 'Vérifier à nouveau'],
    ],
  );
  assert.deepEqual(block({ error: 'Dossier introuvable' }), [
    ['La copie n’a pas pu être lue : Dossier introuvable', 'Réessayer'],
  ]);
  const failed = { taskRun: run({ status: 'failed', reason: 'Sous-tâche 2 : code 1.' }) };
  assert.deepEqual(block(failed), [['La tâche s’est arrêtée. Sous-tâche 2 : code 1.', 'Relancer']]);
  assert.equal(copyHold(view(failed), []).hold.lines[0].abandon.label, 'Annuler l’exécution');
  const merge = { kind: 'merge', status: 'failed', error: 'hook refused', sourceHead: 'x' };
  assert.deepEqual(block({ operation: merge }), [['Intégration échouée · hook refused', undefined]]);
  assert.equal(copyHold(view({ operation: merge }), []).keepsAction, true, 'the row still offers « Intégrer »');
  const lost = blocked([{ kind: 'other', text: 'Choisissez une branche cible.' }], { targetHead: null, ahead: null });
  assert.deepEqual(copyHold(lost, []).hold.lines[0].action.label, 'Choisir la branche…');
  // A task at work needs nothing: its row says who works, without a block.
  assert.equal(block({ taskRun: run({ status: 'active' }), dirty: 3 }), null);
  assert.notEqual(copyHold(view({ taskRun: run({ reason: 'hook refused' }) }), []), null, 'the last refusal is shown');
});

test('[SPEC-UI-8] no state leaves the row of a copy without a usable button', () => {
  const sessions = [[], ['idle'], ['running'], ['waiting']];
  const runs = [null, ...['launching', 'active', 'failed', 'to-validate'].map((status) => run({ status }))];
  const own = { count: 2, files: ['a'], inheritedCount: 0, needsReviewCount: 0 };
  const works = [
    { dirty: 2, ahead: 0, changesSinceCreation: own },
    { ahead: 2 },
    { ahead: 0, integration: 'integrated' },
    { mergeInProgress: true, conflicts: ['a'], remainingMarkers: ['a'] },
    { error: 'Dossier introuvable' },
  ];
  for (const statuses of sessions)
    for (const taskRun of runs)
      for (const work of works) {
        const activeSessions = statuses.map((status, i) => ({ id: `s${i}`, title: 'T', status }));
        const removeBlockers = activeSessions.map((session) => `Session T (${session.status}).`);
        // The server names a session at work in the copy among the reasons of the integration.
        const integrationBlocks = activeSessions
          .filter((session) => session.status !== 'idle')
          .map((session) => ({ kind: 'session', text: 'x', place: 'copy', session }));
        const copy = view({ taskId: 't1', taskRun, activeSessions, removeBlockers, integrationBlocks, ...work });
        const hold = copyHold(copy, []);
        const own = hold === null || hold.keepsAction ? copyAction(copy, false) : null;
        const lifted = hold?.hold?.lines.some((line) => line.action !== null) ?? hold !== null;
        assert.ok(
          (own !== null && !own.disabled) || lifted,
          JSON.stringify({ statuses, run: taskRun?.status, work, state: copyAtWork(copy)?.text }),
        );
      }
});
