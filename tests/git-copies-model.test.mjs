import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  busyReason,
  copyAction,
  copyChecks,
  startingOrigins,
  copyConflicts,
  copyDiff,
  copiesToIntegrate,
  copyState,
  cycleMarks,
  integrateReason,
  integrationPhase,
  operationNotice,
  publishState,
  runCopyAction,
  updateReason,
} from '../web/src/git/copies.ts';
import { view } from './fixtures/worktree-view.mjs';

// [SPEC-UI-8] The table of the working copies and the inspector of one copy, read from `WorktreeView`.
const states = (marks) => marks.map((mark) => `${mark.key}:${mark.state}`);

test('Cycle shows the four steps of the journey, commit, update, integrate, publish', () => {
  assert.deepEqual(states(cycleMarks(view())), ['commit:done', 'update:done', 'integrate:todo', 'publish:waiting']);
  assert.deepEqual(
    cycleMarks(view()).map((mark) => mark.title),
    ['Commit : fait', 'Mise à jour : faite', 'Intégration : à faire', 'Publication : en attente'],
  );
  // Uncommitted work, and a forecast conflict with the target that blocks the integration.
  const stuck = view({
    dirty: 2,
    behind: 1,
    integrationConflicts: ['a.txt'],
    mergeBlockers: ['Des conflits sont prévus avec la cible.'],
  });
  assert.deepEqual(states(cycleMarks(stuck)), [
    'commit:todo',
    'update:blocked',
    'integrate:blocked',
    'publish:waiting',
  ]);
  assert.equal(cycleMarks(stuck)[0].title, 'Commit : à faire');
  assert.equal(cycleMarks(stuck)[1].title, 'Mise à jour : bloquée');
  // The merge of the target in progress: the commit step waits, the update is the step to do.
  assert.deepEqual(states(cycleMarks(view({ mergeInProgress: true, dirty: 1 }))).slice(0, 2), [
    'commit:waiting',
    'update:todo',
  ]);
  // A copy the server could not read has no state: nothing is marked done from empty counters.
  const unreadable = cycleMarks(view({ error: 'Dossier introuvable' }));
  assert.deepEqual(states(unreadable), ['commit:waiting', 'update:waiting', 'integrate:waiting', 'publish:waiting']);
  assert.equal(unreadable[0].title, 'Commit : état indisponible');
});

test('the publication step is done only once the integrated work is on the remote', () => {
  const integrated = { integration: 'integrated', ahead: 0 };
  assert.equal(publishState(view(integrated)), 'todo');
  assert.equal(publishState(view({ ...integrated, published: false })), 'todo');
  assert.equal(publishState(view({ ...integrated, published: true })), 'done');
  assert.equal(publishState(view({ ahead: 1 })), 'waiting');
  assert.equal(publishState(view({ ...integrated, ahead: 1, published: true })), 'waiting');
  assert.deepEqual(states(cycleMarks(view({ ...integrated, published: true }))), [
    'commit:done',
    'update:done',
    'integrate:done',
    'publish:done',
  ]);
});

test('Diff says the files not committed and the commits ahead of the target, a dash when there is neither', () => {
  const count = (value) => ({ count: value, files: [], inheritedCount: 0, needsReviewCount: 0 });
  const diff = (overrides) => copyDiff(view(overrides));
  // Both, files first.
  const both = diff({ changesSinceCreation: count(3), ahead: 2 });
  assert.equal(both.text, '3 fichiers · 2 commits');
  assert.deepEqual(both.parts, ['3 fichiers', '2 commits']);
  assert.match(both.title, /3 fichiers modifiés depuis la création de la copie, pas encore commités/);
  assert.match(both.title, /2 commits d’avance sur main/);
  assert.equal(diff({ changesSinceCreation: count(1), ahead: 1 }).text, '1 fichier · 1 commit');
  assert.match(
    diff({ changesSinceCreation: count(1), ahead: 1 }).title,
    /1 fichier modifié depuis la création de la copie, pas encore commité[^s]/,
  );
  // One of the two when the other is zero or unknown: a copy whose work is all committed shows its commits.
  assert.equal(diff({ changesSinceCreation: count(0), ahead: 2 }).text, '2 commits');
  assert.equal(diff({ changesSinceCreation: null, ahead: 2 }).text, '2 commits');
  assert.equal(diff({ changesSinceCreation: count(3), ahead: 0 }).text, '3 fichiers');
  assert.equal(diff({ changesSinceCreation: count(3), ahead: null }).text, '3 fichiers');
  assert.deepEqual(diff({ changesSinceCreation: count(0), ahead: 2 }).parts, ['2 commits']);
  // A dash when both are zero or unknown, and its title says which.
  const none = diff({ changesSinceCreation: count(0), ahead: 0 });
  assert.deepEqual([none.text, none.parts], ['—', []]);
  assert.equal(none.title, 'Aucun fichier non commité ; aucun commit d’avance sur main');
  const unread = diff({ changesSinceCreation: null, ahead: null });
  assert.equal(unread.text, '—');
  assert.equal(unread.title, 'Fichiers modifiés : non lus ; commits d’avance : non lus');
  assert.equal(
    diff({ changesSinceCreation: count(0), ahead: null }).title,
    'Aucun fichier non commité ; commits d’avance : non lus',
  );
  // A copy the server could not read shows nothing from its counters.
  assert.equal(diff({ error: 'illisible', changesSinceCreation: count(2), ahead: 4 }).text, '—');
});

test('Conflits gives the files of the update in progress, else those the integration would leave in conflict', () => {
  const inProgress = copyConflicts(
    view({ mergeInProgress: true, conflicts: ['a.txt', 'b.txt'], remainingMarkers: ['b.txt', 'c.txt'] }),
  );
  assert.equal(inProgress.text, '3 fichiers');
  assert.equal(inProgress.tone, 'conflict');
  assert.match(inProgress.title, /a\.txt, b\.txt, c\.txt/);
  const resolved = copyConflicts(view({ mergeInProgress: true }));
  assert.deepEqual([resolved.text, resolved.tone], ['résolus', 'none']);
  const forecast = copyConflicts(view({ ahead: 1, behind: 1, integrationConflicts: ['x.txt'] }));
  assert.deepEqual([forecast.text, forecast.tone], ['1 fichier', 'conflict']);
  assert.match(forecast.title, /Conflits prévus avec main : x\.txt/);
  assert.deepEqual(
    [copyConflicts(view({ integrationConflicts: [] })).text, copyConflicts(view({ integrationConflicts: [] })).tone],
    ['aucun', 'none'],
  );
  // No divergence: the server computes no forecast and there is none to fear.
  assert.equal(copyConflicts(view({ integrationConflicts: null })).text, 'aucun');
  assert.equal(copyConflicts(view({ ahead: null })).text, '—');
  assert.equal(copyConflicts(view({ error: 'illisible' })).text, '—');
});

test('the next action follows the journey of the copy, in the order of the former panel', () => {
  const kind = (overrides, locked = false) => copyAction(view(overrides), locked)?.kind ?? null;
  assert.equal(kind({ error: 'illisible', dirty: 1 }), null);
  assert.equal(kind({ mergeInProgress: true, dirty: 1 }), 'resolve');
  const own = { count: 2, files: ['a.txt'], inheritedCount: 0, needsReviewCount: 0 };
  assert.equal(kind({ dirty: 2, changesSinceCreation: own }), 'commit');
  // Content copied from the project at the creation goes first.
  const inherited = [{ path: 'seed.txt', state: 'inherited', origin: null, separable: false }];
  assert.equal(kind({ dirty: 3, changesSinceCreation: own, startingContent: inherited }), 'remove-starting');
  // Changes that are not the conversation's own work are read before anything is committed.
  const unverified = { count: 2, files: ['a.txt'], inheritedCount: 0, needsReviewCount: 2 };
  assert.equal(kind({ dirty: 2, changesSinceCreation: unverified }), 'examine');
  assert.equal(kind({ dirty: 2, changesSinceCreation: null }), 'examine');
  assert.equal(kind({ ahead: 2, behind: 1, integrationConflicts: ['a.txt'] }), 'update');
  assert.equal(kind({ ahead: 2 }), 'integrate');
  assert.equal(kind({ ahead: 0, integration: 'integrated' }), 'remove');
  assert.equal(kind({ ahead: null, integration: 'unknown' }), null);
  assert.equal(copyAction(view({ mergeInProgress: true }), false).label, 'Résoudre…');
  assert.equal(copyAction(view({ dirty: 2, changesSinceCreation: unverified }), false).label, 'Diff');
});

test('an action is disabled, with the reason as its title, while something else holds the copy', () => {
  const own = { count: 2, files: ['a.txt'], inheritedCount: 0, needsReviewCount: 0 };
  const writing = { dirty: 2, changesSinceCreation: own };
  assert.equal(copyAction(view(writing), false).disabled, false);
  const working = copyAction(
    view({ ...writing, activeSessions: [{ id: 's9', title: 'Rédaction', status: 'running' }] }),
    false,
  );
  assert.deepEqual([working.label, working.hash, working.disabled], ['Ouvrir la session', '#/s/s9', false]);
  assert.match(working.title, /« Rédaction » travaille dans la copie/);
  // An idle session does not hold the copy.
  assert.equal(
    copyAction(view({ ...writing, activeSessions: [{ id: 's9', title: 'Rédaction', status: 'idle' }] }), false)
      .disabled,
    false,
  );
  const locked = copyAction(view(writing), true);
  assert.equal(locked.disabled, true);
  assert.equal(locked.title, 'Une autre action sur une copie est en cours.');
  const running = copyAction(
    view({ ...writing, operation: { kind: 'merge', status: 'running', error: null, sourceHead: null } }),
    false,
  );
  assert.equal(running.disabled, true);
  assert.match(running.title, /intégration est en cours/);
  // « Intégrer » is not the main action while the server names a blocker, and its title lists them.
  const blocked = copyAction(view({ ahead: 1, mergeBlockers: ['Le dossier cible doit être propre.'] }), false);
  assert.deepEqual([blocked.kind, blocked.disabled, blocked.primary], ['integrate', true, false]);
  assert.equal(blocked.title, 'Le dossier cible doit être propre.');
  const ready = copyAction(view({ ahead: 1 }), false);
  assert.deepEqual([ready.disabled, ready.primary, ready.title], [false, true, 'Intégrer dans main']);
  // A finished copy is removed unless something blocks the removal; ignored files alone do not block it.
  const done = { ahead: 0, integration: 'integrated' };
  const removal = copyAction(view({ ...done, removeBlockers: ['Un push est en cours.'] }), false);
  assert.deepEqual([removal.kind, removal.disabled, removal.danger], ['remove', true, true]);
  assert.equal(removal.title, 'Un push est en cours.');
  const ignoredOnly = copyAction(
    view({ ...done, ignored: 3, removeBlockers: ['3 fichier(s) ignoré(s) : à supprimer avec confirmation.'] }),
    false,
  );
  assert.equal(ignoredOnly.disabled, false);
  assert.match(ignoredOnly.title, /3 fichier\(s\) ignoré\(s\) à confirmer/);
});

test('the inspector buttons say why they cannot be used', () => {
  assert.equal(integrateReason(view({ ahead: 2 }), false), null);
  assert.equal(integrateReason(view({ ahead: 0 }), false), 'Aucun commit à intégrer.');
  assert.match(integrateReason(view({ ahead: null }), false), /ne peuvent pas être comptés/);
  assert.equal(integrateReason(view({ ahead: 1, mergeBlockers: ['a', 'b'] }), false), 'a\nb');
  assert.equal(integrateReason(view({ ahead: 1 }), true), 'Une autre action sur une copie est en cours.');
  assert.match(integrateReason(view({ error: 'illisible' }), false), /État de la copie indisponible : illisible/);

  assert.equal(updateReason(view({ ahead: 1, behind: 2 }), false), null);
  assert.equal(updateReason(view({ behind: 0 }), false), 'La copie contient déjà tous les commits de main.');
  assert.equal(updateReason(view({ behind: null }), false), 'La copie contient déjà tous les commits de main.');
  assert.equal(
    updateReason(view({ behind: 1, targetHead: null }), false),
    'La copie contient déjà tous les commits de main.',
  );
  assert.equal(
    updateReason(view({ behind: 1, dirty: 3 }), false),
    'La copie contient 3 fichiers modifiés : commitez-les d’abord.',
  );
  assert.match(updateReason(view({ behind: 1, mergeInProgress: true }), false), /terminez-la ou annulez-la/);
  // The order of the reasons: another action, the operation, the read error, the merge, the sessions.
  const everything = view({
    error: 'illisible',
    mergeInProgress: true,
    operation: { kind: 'remove', status: 'running' },
    activeSessions: [{ id: 's', title: 'T', status: 'running' }],
  });
  assert.match(busyReason(everything, true), /autre action/);
  assert.match(busyReason(everything, false), /Un retrait est en cours/);
  assert.match(busyReason({ ...everything, operation: null }, false), /illisible/);
  assert.match(busyReason({ ...everything, operation: null, error: null }, false), /mise à jour est en cours/);
  assert.match(
    busyReason({ ...everything, operation: null, error: null, mergeInProgress: false }, false),
    /La session « T »/,
  );
  assert.equal(busyReason(view(), false), null);
});

test('État tells where the copy stands, and a running or failed operation first', () => {
  const state = (overrides) => {
    const { text, tone } = copyState(view(overrides));
    return [text, tone];
  };
  assert.deepEqual(state({ ahead: 2 }), ['Prêt à intégrer', 'pending']);
  assert.deepEqual(state({ ahead: 0, integration: 'integrated', published: true }), ['Publié', 'done']);
  assert.deepEqual(state({ ahead: 0, integration: 'integrated' }), ['Intégré au projet', 'done']);
  assert.deepEqual(state({ mergeInProgress: true }), ['Conflits à résoudre', 'pending']);
  assert.deepEqual(state({ error: 'Dossier introuvable' }), ['État indisponible', 'error']);
  assert.equal(copyState(view({ error: 'Dossier introuvable' })).title, 'Dossier introuvable');
  const operation = (kind, status, extra = {}) => ({ kind, status, error: null, sourceHead: 'x', ...extra });
  assert.deepEqual(state({ operation: operation('merge', 'running') }), ['Intégration en cours…', 'running']);
  assert.deepEqual(state({ operation: operation('remove', 'running') }), ['Retrait en cours…', 'running']);
  assert.deepEqual(state({ operation: operation('merge', 'failed', { error: 'conflit' }) }), [
    'Intégration échouée',
    'error',
  ]);
  assert.equal(
    copyState(view({ operation: operation('merge', 'failed', { error: 'conflit' }) })).title,
    'Intégration échouée · conflit',
  );
  assert.deepEqual(state({ operation: operation('merge', 'interrupted') }), ['Intégration interrompue', 'error']);
  assert.deepEqual(state({ operation: operation('remove', 'failed') }), ['Retrait échoué', 'error']);
  assert.deepEqual(state({ operation: operation('remove', 'interrupted') }), ['Retrait interrompu', 'error']);
  // A finished operation leaves the journey to speak.
  assert.deepEqual(state({ operation: operation('merge', 'succeeded') }), ['Prêt à intégrer', 'pending']);
});

test('the notice of an operation is dropped once its merge was finished by hand', () => {
  const merge = (status, extra) => ({ kind: 'merge', status, error: null, sourceHead: 'aaaa', ...extra });
  assert.equal(operationNotice(view()), null);
  assert.deepEqual(operationNotice(view({ operation: merge('running') })), {
    text: 'Intégration en cours…',
    tone: 'running',
  });
  assert.deepEqual(operationNotice(view({ operation: merge('succeeded') })), {
    text: 'Intégration terminée',
    tone: 'done',
  });
  assert.deepEqual(operationNotice(view({ operation: { kind: 'remove', status: 'failed', error: 'verrou' } })), {
    text: 'Retrait de la copie échoué · verrou',
    tone: 'error',
  });
  // The failed merge was completed in the project: the copy is integrated at the head the merge started from.
  assert.equal(operationNotice(view({ integration: 'integrated', operation: merge('failed') })), null);
  assert.notEqual(operationNotice(view({ integration: 'integrated', head: 'cccc', operation: merge('failed') })), null);
  assert.notEqual(operationNotice(view({ integration: 'pending', operation: merge('failed') })), null);
});

test('Vérifications lists what the server checks, with its own sentences for the blockers', () => {
  const rows = (overrides) => copyChecks(view(overrides)).map((check) => `${check.id}:${check.state}`);
  assert.deepEqual(rows({ ahead: 2 }), [
    'merge:ok',
    'sessions:ok',
    'integration:info',
    'blockers:ok',
    'publication:info',
  ]);
  const integration = copyChecks(view({ ahead: 2 })).find((check) => check.id === 'integration');
  assert.equal(integration.detail, '2 commits à intégrer dans main.');
  // Each blocker the server names is a line of its own, in its words.
  const blocked = copyChecks(
    view({
      ahead: 1,
      mergeInProgress: true,
      mergeBlockers: [
        'Un merge est en cours dans la copie : terminez-le.',
        'Un pull est en cours dans le dossier cible.',
      ],
      activeSessions: [{ id: 's', title: 'Rédaction', status: 'waiting' }],
    }),
  );
  assert.deepEqual(
    blocked.map((check) => `${check.id}:${check.state}`),
    ['integration:info', 'blocker-0:blocked', 'blocker-1:blocked', 'publication:info'],
  );
  assert.equal(blocked[1].detail, 'Un merge est en cours dans la copie : terminez-le.');
  // An integrated copy has nothing left to integrate: no blocker is listed, and the publication tells where it is.
  const integrated = { ahead: 0, integration: 'integrated', mergeBlockers: ['Aucun nouveau commit à intégrer.'] };
  assert.deepEqual(rows({ ...integrated, published: true }), [
    'merge:ok',
    'sessions:ok',
    'integration:ok',
    'publication:ok',
  ]);
  const local = copyChecks(view({ ...integrated, published: false })).at(-1);
  assert.deepEqual(
    [local.state, local.detail],
    ['info', 'L’intégration reste locale à cette machine : « Push » du projet, dans Git › Dépôts, publie main.'],
  );
  assert.match(copyChecks(view({ ...integrated, published: null })).at(-1).detail, /n’a pas de branche distante/);
  assert.equal(copyChecks(view({ ahead: 1 })).at(-1).detail, 'Rien à publier avant l’intégration.');
  assert.equal(
    copyChecks(view({ integration: 'unknown' })).find((check) => check.id === 'integration').state,
    'blocked',
  );
  // No test, type or lint line: nothing runs those commands in a copy.
  assert.equal(
    copyChecks(view()).some((check) => /test|type|lint/i.test(check.label)),
    false,
  );
  assert.deepEqual(copyChecks(view({ error: 'Dossier introuvable' })), [
    { id: 'state', state: 'blocked', label: 'État de la copie', detail: 'Dossier introuvable', pill: 'État illisible' },
  ]);
});

test('the pills of Vérifications say it in a few words, whatever the state', () => {
  const pills = (overrides) => copyChecks(view(overrides)).map((check) => check.pill);
  assert.deepEqual(pills({ ahead: 2 }), ['Sans fusion', 'Sans session', '2 à intégrer', 'Sans blocage', 'À publier']);
  assert.deepEqual(pills({ ahead: 0 }), [
    'Sans fusion',
    'Sans session',
    'Rien à intégrer',
    'Sans blocage',
    'À publier',
  ]);
  const integrated = { ahead: 0, integration: 'integrated' };
  assert.deepEqual(pills({ ...integrated, published: true }), ['Sans fusion', 'Sans session', 'Intégrée', 'Publiée']);
  assert.equal(pills({ ...integrated, published: false }).at(-1), 'Non publiée');
  assert.equal(pills({ ...integrated, published: null }).at(-1), 'Sans distant');
  assert.equal(pills({ integration: 'unknown' })[2], 'Illisible');
  assert.deepEqual(pills({ ahead: 1, mergeBlockers: ['Un pull est en cours.'] }).slice(2, 4), [
    '1 à intégrer',
    'Bloqué',
  ]);
});

test('the files that hold content copied from the project say where it comes from', () => {
  const startingContent = [
    { path: 'a.txt', state: 'inherited', origin: null, separable: false },
    { path: 'b.txt', state: 'mixed', origin: null, separable: false },
    { path: 'c.txt', state: 'settled', origin: null, separable: false },
  ];
  assert.deepEqual(
    [...startingOrigins(view({ startingContent }))],
    [
      ['a.txt', 'départ'],
      ['b.txt', 'mêlé'],
    ],
  );
  assert.deepEqual([...startingOrigins(view({ startingContent: null }))], []);
  assert.deepEqual([...startingOrigins(view())], []);
});

test('the action of a row calls the handler of the panel that matches it', () => {
  const calls = [];
  const actions = {
    open: (id) => calls.push(['open', id]),
    discard: (copy) => calls.push(['discard', copy.id]),
    commit: (copy) => calls.push(['commit', copy.id]),
    act: async (copy, name) => calls.push(['act', copy.id, name]),
    resolve: async (copy) => calls.push(['resolve', copy.id]),
    prepare: async (copy, kind, deleteIgnored) => calls.push(['prepare', copy.id, kind, deleteIgnored]),
    toggle: (id) => calls.push(['toggle', id]),
    chooseTarget: async () => {},
    resolving: () => {},
  };
  const run = (copy) => {
    calls.length = 0;
    runCopyAction(copy, copyAction(copy, false), actions);
    return calls;
  };
  assert.deepEqual(run(view({ mergeInProgress: true, dirty: 1 })), [['open', 'copy-1']], 'resolve opens the inspector');
  assert.deepEqual(
    run(view({ dirty: 1, changesSinceCreation: { count: 1, files: ['a'], inheritedCount: 0, needsReviewCount: 1 } })),
    [['open', 'copy-1']],
    'the diff of the dirty copy opens the inspector',
  );
  assert.deepEqual(
    run(
      view({
        dirty: 2,
        files: [{ path: 'a.txt', status: ' M' }],
        changesSinceCreation: { count: 2, files: ['a.txt'], inheritedCount: 0, needsReviewCount: 0 },
        startingContent: [],
      }),
    ).map(([name]) => name),
    ['commit'],
  );
  assert.deepEqual(
    run(view({ integrationConflicts: ['a.txt'], behind: 1 })),
    [['resolve', 'copy-1']],
    'a forecast conflict is resolved first',
  );
  assert.deepEqual(run(view()), [['prepare', 'copy-1', 'merge', undefined]]);
  assert.deepEqual(
    run(view({ ahead: 0, integration: 'integrated', published: true, ignored: 3 })),
    [['prepare', 'copy-1', 'remove', true]],
    'the removal of a copy with ignored files says so, for the confirmation to list them',
  );
  assert.deepEqual(run(view({ ahead: 0, integration: 'integrated', published: true })), [
    ['prepare', 'copy-1', 'remove', false],
  ]);
});

// Work to save (an own file modified, not committed) and changes whose origin cannot be checked: the rows offer
// « Créer le commit » and « Diff », not « Intégrer ».
const unsaved = { dirty: 2, changesSinceCreation: { count: 2, files: [], inheritedCount: 0, needsReviewCount: 0 } };
const unchecked = { dirty: 2, changesSinceCreation: { count: 2, files: [], inheritedCount: 0, needsReviewCount: 2 } };

test('the copies to integrate are the rows of the Git table whose action is « Intégrer », within the scope', () => {
  const merge = (status) => ({ kind: 'merge', status, error: null, sourceHead: 'x' });
  const copies = {
    ready: view({ id: 'ready' }),
    // The target moved on: the copy is still ready, updating it is optional.
    behind: view({ id: 'behind', behind: 1 }),
    elsewhere: view({ id: 'elsewhere', projectId: 'p2' }),
    // A failed or interrupted integration is taken up again from the same button.
    failed: view({ id: 'failed', operation: merge('failed') }),
    interrupted: view({ id: 'interrupted', operation: merge('interrupted') }),
    // The button stays « Intégrer » but is greyed: the integration is blocked (a session at work in the copy, the
    // target folder not clean) or running. The copy is not ready, so it is not counted.
    working: view({
      id: 'working',
      activeSessions: [{ id: 's2', title: 'Grille hebdomadaire', status: 'working' }],
      mergeBlockers: ['Session Grille hebdomadaire (working).'],
    }),
    blocked: view({ id: 'blocked', mergeBlockers: ['Le dossier cible doit être propre.'] }),
    merging: view({ id: 'merging', operation: merge('running') }),
    // A merge that succeeded leaves the journey to speak: new commits make the copy ready again.
    again: view({ id: 'again', operation: merge('succeeded') }),
    empty: view({ id: 'empty', ahead: 0 }),
    unsaved: view({ id: 'unsaved', ...unsaved }),
    unchecked: view({ id: 'unchecked', ...unchecked }),
    integrated: view({ id: 'integrated', ahead: 0, integration: 'integrated' }),
    forecast: view({ id: 'forecast', integrationConflicts: ['a.txt'], mergeBlockers: ['Des conflits sont prévus.'] }),
    // The merge of the target is in progress in the copy: the action is « Résoudre… ».
    resolving: view({ id: 'resolving', mergeInProgress: true }),
    // A failed integration of a copy with work to save: the row asks to save it first.
    failedUnsaved: view({ id: 'failedUnsaved', operation: merge('failed'), ...unsaved }),
    unreadable: view({ id: 'unreadable', error: 'Dossier introuvable' }),
    // Neither the folder of the project nor a worktree Cerebro did not create is a copy of a conversation.
    primary: view({ id: 'primary', primary: true }),
    foreign: view({ id: 'foreign', managed: false }),
  };
  const ids = (scope) => copiesToIntegrate(Object.values(copies), scope).map((copy) => copy.id);
  assert.deepEqual(ids(null), ['ready', 'behind', 'elsewhere', 'failed', 'interrupted', 'again']);
  assert.deepEqual(ids('p1'), ['ready', 'behind', 'failed', 'interrupted', 'again']);
  assert.deepEqual(ids('p2'), ['elsewhere']);
  assert.deepEqual(ids('p3'), []);
  assert.deepEqual(copiesToIntegrate([], null), []);
  // Every copy counted offers « Intégrer » in the table of the Git space; the blocked and the running ones offer it
  // too, greyed, and are the only ones to have that button without being counted.
  const offering = Object.values(copies)
    .filter((copy) => copy.managed && !copy.primary && copyAction(copy, false)?.label === 'Intégrer')
    .map((copy) => copy.id);
  assert.deepEqual(
    offering.filter((id) => !ids(null).includes(id)),
    ['blocked', 'merging'],
  );
  assert.ok(ids(null).every((id) => offering.includes(id)));
  assert.deepEqual(
    ['blocked', 'merging'].map((id) => copyAction(copies[id], false)?.disabled),
    [true, true],
  );
  // The others offer another action, or none: that is why the Git space does not list them under « Intégrer ».
  const left = Object.entries(copies)
    .filter(([name]) => !offering.includes(name) && name !== 'primary' && name !== 'foreign')
    .map(([name, copy]) => [name, copyAction(copy, false)?.label ?? null]);
  assert.deepEqual(left, [
    ['working', 'Ouvrir la session'],
    ['empty', null],
    ['unsaved', 'Créer le commit'],
    ['unchecked', 'Diff'],
    ['integrated', 'Retirer la copie'],
    ['forecast', 'Résoudre les conflits'],
    ['resolving', 'Résoudre…'],
    ['failedUnsaved', 'Créer le commit'],
    ['unreadable', null],
  ]);
});

test('the count follows the kind of the row action, not the words of the État column', () => {
  const source = readFileSync(new URL('../web/src/git/copies.ts', import.meta.url), 'utf8');
  const start = source.indexOf('export function copiesToIntegrate');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  assert.ok(start !== -1 && body.includes("copyAction(view, false)?.kind === 'integrate'"));
  assert.ok(body.includes('COUNTED_PHASES.has(integrationPhase(view))'));
  assert.doesNotMatch(body, /copyState|READY_TO_INTEGRATE|Prêt à intégrer|\.text\b|\.label\b/);
});

test('the phase of an integration comes from the operation and the blockers the server names', () => {
  const merge = (status, extra = {}) => ({ kind: 'merge', status, error: null, sourceHead: 'x', ...extra });
  const phase = (overrides) => integrationPhase(view(overrides));
  assert.equal(phase({}), 'ready');
  assert.equal(phase({ behind: 3 }), 'ready');
  assert.equal(phase({ mergeBlockers: ['Un pull est en cours dans le dossier cible.'] }), 'blocked');
  assert.equal(phase({ operation: merge('running') }), 'running');
  assert.equal(phase({ operation: merge('failed', { error: 'conflit' }) }), 'failed');
  assert.equal(phase({ operation: merge('interrupted') }), 'interrupted');
  // The operation wins over the blockers it may have left, as the État column does.
  assert.equal(
    phase({ operation: merge('failed'), mergeBlockers: ['Un pull est en cours dans le dossier cible.'] }),
    'failed',
  );
  // A merge that succeeded, or a removal in any state, leaves the copy to its blockers.
  assert.equal(phase({ operation: merge('succeeded') }), 'ready');
  assert.equal(phase({ operation: { kind: 'remove', status: 'failed', error: null, sourceHead: 'x' } }), 'ready');
  // A failed merge finished by hand (the commits are in the target) is dropped, like its notice.
  assert.equal(phase({ ahead: 0, integration: 'integrated', head: 'x', operation: merge('failed') }), 'ready');
});

test('[SPEC-WS-2] the copy of a task: who works in it while it works, « Valider » once it is finished', () => {
  const run = (status) => ({ id: 'r1', status, review: false, reason: null });
  // The report of 2026-12-26: 22 files not committed by a sub-task at work, shown as work to save, without any button.
  const own = { count: 22, files: ['a.ts'], inheritedCount: 0, needsReviewCount: 0 };
  const atWork = (sessions, status = 'active') =>
    view({
      taskId: 't1',
      dirty: 22,
      ahead: 0,
      changesSinceCreation: own,
      taskRun: run(status),
      activeSessions: sessions.map((state, index) => ({ id: `s${index}`, title: 'Étape ·5', status: state })),
    });
  const row = (copy) => {
    const action = copyAction(copy, false);
    return [copyState(copy).text, copyState(copy).tone, action.label, action.hash, action.primary];
  };
  assert.deepEqual(row(atWork(['running'])), ['Tâche en cours', 'running', 'Ouvrir la session', '#/s/s0', false]);
  assert.match(copyState(atWork(['running'])).title, /Rien à faire/);
  assert.equal(cycleMarks(atWork(['running']))[0].state, 'waiting');
  assert.deepEqual(row(atWork(['idle', 'waiting'])), [
    'Attend ta réponse',
    'pending',
    'Ouvrir la session',
    '#/s/s1',
    true,
  ]);
  assert.deepEqual(row(atWork(['idle'])), ['Tour terminé', 'pending', 'Ouvrir la session', '#/s/s0', true]);
  assert.deepEqual(row(atWork([], 'launching')), [
    'Suite en attente',
    'running',
    'Voir la tâche',
    '#/p/p1/tasks/t1',
    false,
  ]);
  assert.deepEqual(row(atWork([], 'failed')), ['Tâche arrêtée', 'error', 'Voir la tâche', '#/p/p1/tasks/t1', false]);
  assert.match(integrateReason(view({ taskRun: run('active') }), false), /La tâche travaille encore/);
  const ready = copyAction(view({ taskRun: run('to-validate') }), false);
  assert.deepEqual([ready.kind, ready.label, ready.disabled], ['integrate', 'Valider', false]);
  assert.equal(copyAction(view({ taskRun: null }), false).label, 'Intégrer');
});

test('conflicts still being computed, or that could not be, are not said to be « aucun »', () => {
  const waiting = (kind) =>
    view({ behind: 1, integrationConflicts: null, integrationBlocks: [{ kind, text: 'Conflits.' }] });
  assert.equal(copyConflicts(waiting('computing')).text, 'calcul…');
  assert.equal(copyState(waiting('computing')).text, 'Calcul des conflits');
  assert.equal(copyConflicts(waiting('unknown')).text, 'non calculés');
  assert.equal(copyConflicts(view({ behind: 1, integrationConflicts: [] })).text, 'aucun');
});
