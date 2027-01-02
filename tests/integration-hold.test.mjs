import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  conflictWork,
  copyWork,
  holdOf,
  integrationsToSettle,
  STUCK_AFTER_MS,
  workTitle,
} from '../web/src/integrations/integration-model.ts';
import { parsePendingIntegrations } from '../shared/worktrees.ts';
import { copyHold } from '../web/src/git/copy-hold.ts';
import { copyAction, copyAtWork, copyState } from '../web/src/git/copies.ts';
import { taskPill } from '../web/src/backlog/tasks.ts';
import { taskState } from '../web/src/backlog/task-state.ts';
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

test('[SPEC-PL-7] [SPEC-UI-3] what Cerebro is doing stands for what the files would ask, and counts for nothing', () => {
  const copyDirty = { kind: 'copy-dirty', text: 'x', files: ['README.md'], count: 1 };
  const entry = (blocks, work, more = {}) => ({
    taskId: 't1',
    projectId: 'p1',
    title: 'T',
    run: run({ ...(work === undefined ? {} : { work: { step: work, since: 0 } }), ...more }),
    since: 0,
    copy: blocked(blocks),
  });
  const said = (held, now = 0) => {
    const hold = holdOf(held.copy, held.run, { since: 0, now });
    return [workTitle(held), integrationsToSettle([held], null, now).length, hold.lines.map((line) => line.text)];
  };
  assert.deepEqual(said(entry([copyDirty])), [null, 1, ['1 fichier non commité dans la copie.']]);
  const working = entry([copyDirty, conflicts], 'commit');
  assert.deepEqual(said(working), [
    'Intégration en cours',
    0,
    ['Commit du travail de la copie en cours, rien à faire pour l’instant.'],
  ]);
  assert.deepEqual(
    [actions(holdOf(working.copy, working.run)), holdOf(working.copy, working.run).validate],
    [[null], false],
  );
  assert.match(said(entry([], 'merge'), 130_000)[2][0], /^Fusion dans main en cours depuis 2 min, rien/);
  assert.equal(said(entry([], 'start'))[2][0], 'Vérification de la copie en cours, rien à faire pour l’instant.');
  for (const step of ['resolve', 'launch']) {
    assert.equal(workTitle(entry([conflicts], step)), 'Résolution des conflits en cours');
    assert.equal(copyWork(entry([conflicts], step)), 'resolving');
  }
  const update = { state: 'blocked', kind: 'git', reason: 'x' };
  assert.equal(workTitle(entry([], 'update', { status: 'active', update })), 'Mise à jour de la copie en cours');
  assert.equal(holdOf(blocked([dirty]), run({ status: 'active', work: { step: 'commit', since: 0 } })), null);
  const sent = [{ ...working, copy: null }];
  assert.deepEqual(
    parsePendingIntegrations({ integrations: sent }).integrations,
    sent,
    'the work comes through the API',
  );
});

test('[SPEC-PL-7] the files a commit of Cerebro is taking are not asked of the owner', () => {
  const copyDirty = { kind: 'copy-dirty', text: 'x', files: ['a.ts'], count: 1 };
  const commit = (place) => ({ kind: 'busy', text: 'Un commit automatique utilise ce worktree.', place, commit: true });
  const entry = (blocks) => ({ projectId: 'p1', run: run(), since: 0, copy: blocked(blocks) });
  const said = (blocks) => {
    const held = entry(blocks);
    const lines = holdOf(held.copy, held.run).lines.map((line) => line.text);
    return [workTitle(held), integrationsToSettle([held], null, 0).length, lines];
  };
  assert.deepEqual(said([dirty, commit('project')]), [
    'Commit en cours',
    0,
    ['Commit du dossier du projet en cours, rien à faire pour l’instant.'],
  ]);
  assert.deepEqual(said([copyDirty, commit('copy')]), [
    'Commit en cours',
    0,
    ['Commit de la copie en cours, rien à faire pour l’instant.'],
  ]);
  const both = said([dirty, copyDirty, commit('copy')]);
  assert.deepEqual([both[0], both[1]], [null, 1], 'the folder of the project still needs its owner');
  const update = { state: 'blocked', kind: 'copy-dirty', reason: 'x' };
  const held = holdOf(blocked([copyDirty, commit('copy')], { dirty: 1 }), run({ status: 'active', update }));
  assert.deepEqual([held.lines[0].work, held.lines[0].action], ['Commit en cours', null]);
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

// [SPEC-PL-7] The update of a copy between two sub-tasks: the run is « active », held by `run.update`.
const NEXT = 'La sous-tâche suivante part une fois la copie à jour.';
const updating = (state, more = {}) =>
  run({ status: 'active', reason: 'la raison', update: { state, reason: 'la raison', ...more } });
const merging = (overrides = {}) =>
  blocked([{ kind: 'updating', text: 'x', files: ['a.ts'], count: 1 }], {
    mergeInProgress: true,
    conflicts: ['a.ts'],
    remainingMarkers: ['a.ts'],
    ...overrides,
  });
const resolverOf = (status, more = {}) => ({ sessionId: 's2', title: 'Conflits · Étape', status, ...more });
const said = (hold) => hold.lines.map((line) => [line.text, line.action?.label ?? null, line.passing]);

test('[SPEC-PL-7] conflicts between two sub-tasks: being resolved, then the turn of the owner, never « Valider »', () => {
  const launching = holdOf(merging(), updating('resolving', { reason: 'Conflits en cours de résolution' }));
  assert.deepEqual(said(launching), [['Conflits en cours de résolution.', null, true]], 'not in the copy yet');
  const working = holdOf(merging({ resolver: resolverOf('running') }), updating('resolving', { sessionId: 's2' }));
  assert.deepEqual(said(working), [
    ['Résolution des conflits avec main en cours, rien à faire pour l’instant.', 'Ouvrir la session', true],
  ]);
  assert.equal(working.note, NEXT);
  const asks = holdOf(merging({ resolver: resolverOf('waiting') }), updating('owner', { sessionId: 's2' }));
  assert.match(asks.lines[0].text, /^À toi : « Conflits · Étape » attend ta réponse/);
  assert.deepEqual([actions(asks), asks.lines[0].passing], [['Ouvrir la session'], false]);

  const resolved = holdOf(
    merging({ remainingMarkers: [], resolver: resolverOf('idle') }),
    updating('owner', { sessionId: 's2' }),
  );
  assert.deepEqual(said(resolved), [
    ['Conflits avec main résolus. À toi : relis, puis termine la mise à jour.', 'Terminer la mise à jour', false],
  ]);
  assert.deepEqual([resolved.lines[0].read.label, resolved.lines[0].read.sessionId], ['Ouvrir la session', 's2']);
  const cut = holdOf(
    merging({ remainingMarkers: [], resolver: resolverOf('idle', { interrupted: 'Erreur 400' }) }),
    updating('owner', { sessionId: 's2' }),
  );
  assert.match(cut.lines[0].text, /s’est arrêtée \(Erreur 400\)\. Vérifie son travail, puis termine la mise à jour\.$/);

  // Conflicts left: the session while it is open, another one otherwise, with why there is none.
  const left = (resolver, reason) => said(holdOf(merging({ resolver }), updating('owner', { reason })))[0].slice(0, 2);
  assert.deepEqual(left(resolverOf('idle'), 'x'), [
    'À toi : 1 fichier encore en conflit avec main.',
    'Ouvrir la session',
  ]);
  assert.deepEqual(left(resolverOf('idle', { interrupted: 'Erreur 400' }), 'x'), [
    'À toi : la session qui résout les conflits s’est arrêtée (Erreur 400). 1 fichier encore en conflit avec main.',
    'Ouvrir la session',
  ]);
  assert.deepEqual(left(resolverOf('exited'), 'x'), [
    'À toi : la session qui résolvait les conflits est fermée. 1 fichier encore en conflit avec main.',
    'Résoudre avec l’IA',
  ]);
  assert.deepEqual(left(null, 'À toi : la session n’a pas pu être lancée : modèle inconnu'), [
    'À toi : la session n’a pas pu être lancée : modèle inconnu. 1 fichier encore en conflit avec main.',
    'Résoudre avec l’IA',
  ]);
  const notYet = holdOf(merging(), updating('waiting'));
  assert.deepEqual(said(notYet), [
    ['1 fichier en conflit avec main : la session qui les résout n’est pas encore lancée.', 'Résoudre avec l’IA', true],
  ]);
  const over = holdOf(blocked([]), updating('owner'));
  assert.deepEqual([over.lines.length, over.lines[0].passing], [1, true], 'finished a moment ago');
  for (const hold of [launching, working, asks, resolved, cut, notYet, over]) assert.equal(hold.validate, false);
});

test('[SPEC-PL-7] each reason an update cannot be made has its line and its button', () => {
  const copyDirty = { kind: 'copy-dirty', text: 'x', files: ['.env'], count: 1 };
  const held = (kind, copy) => holdOf(copy, updating('blocked', { kind }));
  const starting = blocked([copyDirty], {
    dirty: 1,
    changesSinceCreation: { count: 0, files: [], inheritedCount: 1, needsReviewCount: 0 },
    startingContent: [{ path: '.env', state: 'inherited', origin: null, separable: false }],
  });
  const own = blocked([copyDirty], { dirty: 1 });
  const cases = [
    ['starting-content', starting, 'Retirer les changements recopiés…'],
    ['copy-dirty', starting, 'Retirer les changements recopiés…'],
    ['copy-dirty', own, 'Commiter la copie…'],
    ['target', blocked([]), 'Choisir la branche…'],
    ['operation', blocked([]), 'Ouvrir la copie'],
    ['unfinished', merging({ conflicts: [], remainingMarkers: [] }), 'Terminer la mise à jour'],
    ['git', blocked([]), null],
    ['abandoned', blocked([]), null],
  ];
  for (const [kind, copy, label] of cases) {
    const hold = held(kind, copy);
    assert.deepEqual([kind, actions(hold), hold.lines[0].passing], [kind, [label], false]);
    assert.deepEqual([hold.retry, hold.validate], [true, false], `${kind}: « Réessayer », not « Valider »`);
  }
  const aside = held('copy-dirty', own).lines[0];
  assert.deepEqual([aside.text, aside.files], ['la raison', ['.env']], 'why the file was set aside is written');
  const missing = held('missing', null);
  assert.deepEqual([said(missing), missing.retry ?? false], [[['la raison', 'Annuler l’exécution', false]], false]);
});

test('[SPEC-PL-7] a Git operation left in the copy is finished or given up from its line', () => {
  const left = (kind, ready, blocks = [], conflicts = []) => {
    const files = { kind: 'updating', text: 'x', files: conflicts, count: conflicts.length };
    const copy = blocked([files, ...blocks], { mergeInProgress: true, gitOperation: { kind, ready }, conflicts });
    const [line] = holdOf(copy, updating('blocked', { kind: 'operation' })).lines;
    return [line.text, line.action?.label, line.action?.place, line.abandon?.label, line.abandon?.place];
  };
  assert.deepEqual(left('rebase', false, [], ['a.ts']), [
    'Rebase en cours dans la copie, 1 fichier encore en conflit.',
    'Ouvrir la copie',
    undefined,
    'Annuler le rebase',
    'copy',
  ]);
  assert.deepEqual(left('cherry-pick', true), [
    'Cherry-pick en cours dans la copie, sans conflit restant.',
    'Terminer le cherry-pick',
    'copy',
    'Annuler le cherry-pick',
    'copy',
  ]);
  assert.deepEqual(left('lock', true).slice(1), [undefined, undefined, 'Retirer le verrou', 'copy']);
  const atWork = { ...session, place: 'copy' };
  assert.deepEqual(left('rebase', true, [atWork]).slice(1), [undefined, undefined, undefined, undefined]);
});

test('[SPEC-PL-7] an update that goes on by itself asks nothing; what works in the copy is named', () => {
  const now = holdOf(blocked([]), updating('updating'));
  assert.deepEqual([said(now), now.note, now.retry ?? false], [[['la raison', null, true]], null, false]);
  const inCopy = { ...session, place: 'copy' };
  const busy = holdOf(blocked([inCopy, session, dirty]), updating('waiting', { kind: 'busy' }));
  assert.deepEqual(said(busy), [['« Refonte » travaille dans la copie.', 'Ouvrir la session', true]]);
  assert.deepEqual(said(holdOf(blocked([]), updating('waiting', { kind: 'busy' }))), [['la raison', null, true]]);
});

test('[SPEC-UI-3] « À traiter » and the status of the task only call the owner when they are expected', () => {
  const entry = (state, copy, more) => ({
    taskId: 't1',
    projectId: 'p1',
    title: 'T',
    run: updating(state, more),
    since: 0,
    copy,
  });
  const cases = [
    [entry('updating', blocked([])), 0, null, 'En cours'],
    [entry('waiting', merging()), 0, null, 'En cours'],
    [entry('waiting', blocked([]), { kind: 'busy' }), 0, null, 'En cours'],
    [entry('resolving', merging()), 0, 'resolving', 'Conflits en cours de résolution'],
    [
      entry('resolving', merging({ resolver: resolverOf('running') })),
      0,
      'resolving',
      'Conflits en cours de résolution',
    ],
    [entry('owner', merging({ resolver: resolverOf('waiting') })), 1, 'question', 'En attente'],
    [entry('owner', merging({ remainingMarkers: [], resolver: resolverOf('idle') })), 1, 'held', 'En attente'],
    [entry('blocked', blocked([]), { kind: 'git' }), 1, 'held', 'En attente'],
    [entry('blocked', null, { kind: 'missing' }), 1, 'held', 'En attente'],
  ];
  const task = {
    id: 't1',
    status: 'started',
    sessionId: null,
    dependsOn: [],
    automation: 'auto',
    triage: { subtasksDone: 1, subtasksTotal: 3 },
  };
  const world = { sessions: [], tasks: [task], launching: new Set(), commandActive: false };
  for (const [held, count, work, label] of cases) {
    assert.equal(integrationsToSettle([held], null, 0).length, count, held.run.update.state);
    assert.equal(copyWork(held), work);
    assert.equal(taskPill(task, undefined, false, work).label, label);
    assert.equal(taskState(task, { ...world, conflicts: work }).start === null, work !== null, 'no session by hand');
  }
  assert.equal(copyWork(undefined), null);
});

test('[SPEC-UI-8] the row of a copy held by its update says so, with the same block under it', () => {
  const row = (state, copy, more) => {
    const taskRun = updating(state, more);
    const held = { ...copy, taskId: 't1', taskRun };
    const hold = copyHold(held, []);
    return [copyState(held).text, copyAtWork(held).tone, hold.keepsAction, hold.hold ?? null];
  };
  assert.deepEqual(row('resolving', merging({ resolver: resolverOf('running') })), [
    'Conflits en cours de résolution',
    'running',
    false,
    null,
  ]);
  assert.deepEqual(row('owner', merging()).slice(0, 2), ['Attend ta réponse', 'pending']);
  assert.deepEqual(row('blocked', blocked([]), { kind: 'git' }).slice(0, 2), ['Mise à jour bloquée', 'pending']);
});

test('[SPEC-PL-7] the block of an update shows its reason and its buttons, without « Valider »', async () => {
  const { IntegrationHold } = await createTree({
    'integrations/integration-api.ts': {},
    'pipeline/pipeline-api.ts': {},
  }).load('integrations/IntegrationHold.tsx');
  globalThis.window = { location: { hash: '' } };
  const render = (copy, state, more) =>
    renderToStaticMarkup(h(IntegrationHold, { copy, run: updating(state, more), since: 0 }));
  const read = render(merging({ remainingMarkers: [], resolver: resolverOf('idle') }), 'owner', { sessionId: 's2' });
  assert.match(read, /aria-label="Mise à jour de la copie"/);
  assert.match(read, /href="#\/s\/s2"[^>]*>Ouvrir la session</);
  assert.match(read, /btn sm primary"[^>]*>[^<]*(<[^/][^>]*>)*Terminer la mise à jour/);
  const failed = render(blocked([]), 'blocked', { kind: 'git' });
  assert.match(failed, /ih-text">la raison</);
  assert.match(failed, /btn sm primary"[^>]*>[^<]*(<[^/][^>]*>)*Réessayer/);
  for (const html of [read, failed]) assert.doesNotMatch(html, /Valider/);
});
