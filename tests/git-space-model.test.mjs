import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FINISHED_KEEP_MS,
  failingTargets,
  latestTargets,
  repositoryCi,
  targetKey,
  targetsOfSessions,
} from '../web/src/git/ci.ts';
import { durationText, failedJobSummary, failuresTitle, pipelineRows } from '../web/src/git/pipelines.ts';
import {
  behindOf,
  commitTitle,
  lastCommitCells,
  previewError,
  pullable,
  pullTitle,
  pushTitle,
  repositoryActions,
  repositoryGap,
  repositorySessions,
} from '../web/src/git/repositories.ts';

// [SPEC-UI-8] Pure parts of the Git space: what the CI column and the failing pipelines read, the rows of « Pipelines
// surveillés », the cells of « Dépôts ».
const now = Date.parse('2026-12-20T12:00:00Z');
const minutes = (count) => count * 60_000;
const hours = (count) => count * 3_600_000;

const target = { provider: 'gitlab', project: 'atelier/fournil', kind: 'merge_request', number: 12 };
let counter = 0;
function watch(overrides = {}) {
  counter += 1;
  return {
    id: `w${counter}`,
    sessionId: 's1',
    url: `https://gitlab.example/atelier/fournil/-/merge_requests/${overrides.number ?? target.number}`,
    link: null,
    ...target,
    state: 'MR !12 : en cours',
    failures: 0,
    lastError: null,
    createdAt: now - minutes(30),
    expiresAt: now + hours(23),
    ...overrides,
  };
}
function finished(overrides = {}) {
  counter += 1;
  return {
    id: `f${counter}`,
    sessionId: 's1',
    url: `https://gitlab.example/atelier/fournil/-/merge_requests/${overrides.number ?? target.number}`,
    link: null,
    ...target,
    state: 'MR !12 : échec',
    outcome: 'failure',
    createdAt: now - hours(3),
    endedAt: now - hours(2),
    durationMs: minutes(14),
    failedJobs: [],
    delivery: { status: 'done', at: now - minutes(40) },
    ...overrides,
  };
}

test('un échec cesse de compter dès qu’une surveillance plus récente de la même cible existe', () => {
  const failed = finished({ createdAt: now - hours(3), endedAt: now - hours(2) });
  // Alone, the failure counts.
  assert.deepEqual(
    failingTargets(latestTargets({ watches: [], finished: [failed] }, now)).map((t) => t.number),
    [12],
  );
  // A watch created later on the same target, still running: the failure no longer counts.
  const again = watch({ createdAt: now - hours(1) });
  const afterRetry = latestTargets({ watches: [again], finished: [failed] }, now);
  assert.equal(afterRetry.length, 1);
  assert.equal(afterRetry[0].state, 'running');
  assert.deepEqual(failingTargets(afterRetry), []);
  // A success created later: same thing; and a failure created after a success counts.
  const success = finished({ outcome: 'success', createdAt: now - hours(1), endedAt: now - minutes(50) });
  assert.deepEqual(failingTargets(latestTargets({ watches: [], finished: [failed, success] }, now)), []);
  const lastFailure = finished({ createdAt: now - minutes(30), endedAt: now - minutes(20) });
  assert.equal(failingTargets(latestTargets({ watches: [], finished: [success, lastFailure] }, now)).length, 1);
});

test('chaque cible compte une fois, à la date de création, et la surveillance en cours gagne une égalité', () => {
  const other = watch({ number: 99, createdAt: now - minutes(5) });
  const sameInstant = watch({ createdAt: now - hours(3) });
  const failed = finished({ createdAt: now - hours(3) });
  const targets = latestTargets({ watches: [other, sameInstant], finished: [failed] }, now);
  assert.equal(targets.length, 2);
  assert.equal(targets.find((t) => t.number === 12).state, 'running');
  assert.equal(targets.find((t) => t.number === 99).state, 'running');
  assert.notEqual(targetKey(other), targetKey(sameInstant));
  assert.equal(targetKey(sameInstant), targetKey(failed));
  // Another provider or project is another target, whatever its number.
  assert.notEqual(targetKey({ ...target, provider: 'github' }), targetKey(target));
  assert.notEqual(targetKey({ ...target, project: 'atelier/potager' }), targetKey(target));
  assert.deepEqual(latestTargets(null, now), []);
  assert.deepEqual(latestTargets({ watches: [] }, now), []);
});

test('une surveillance terminée plus vieille que les 48 h gardées par le serveur ne compte pas', () => {
  const stale = finished({ createdAt: now - hours(60), endedAt: now - FINISHED_KEEP_MS - minutes(1) });
  const edge = finished({ number: 7, createdAt: now - hours(49), endedAt: now - FINISHED_KEEP_MS });
  const targets = latestTargets({ watches: [], finished: [stale, edge] }, now);
  assert.deepEqual(
    targets.map((t) => t.number),
    [7],
  );
});

test('une cible garde le libellé que sa surveillance la plus récente lui donne, ou aucun', () => {
  const labelled = latestTargets({ watches: [watch({ label: 'Déploiement' })], finished: [] }, now);
  assert.equal(labelled[0].label, 'Déploiement');
  const ended = latestTargets({ watches: [], finished: [finished({ label: 'Remise sur le panier' })] }, now);
  assert.equal(ended[0].label, 'Remise sur le panier');
  // Without a label, or with an empty one, the target has none.
  assert.equal(latestTargets({ watches: [watch()], finished: [] }, now)[0].label, null);
  assert.equal(latestTargets({ watches: [watch({ label: '' })], finished: [] }, now)[0].label, null);
  assert.equal(latestTargets({ watches: [], finished: [finished({ label: '' })] }, now)[0].label, null);
  // The most recent watch decides: a retry without label does not keep the label of the failure.
  const retry = watch({ createdAt: now - minutes(10) });
  const failed = finished({ createdAt: now - hours(3), label: 'Remise sur le panier' });
  assert.equal(latestTargets({ watches: [retry], finished: [failed] }, now)[0].label, null);
});

test('« expirée » et « autre » ne sont pas des échecs', () => {
  const expired = finished({ outcome: 'expired', state: 'MR !12 : en cours' });
  const cancelled = finished({ number: 5, outcome: 'other', state: 'MR !5 : annulé' });
  const targets = latestTargets({ watches: [], finished: [expired, cancelled] }, now);
  assert.deepEqual(
    targets.map((t) => t.state),
    ['other', 'other'],
  );
  assert.deepEqual(failingTargets(targets), []);
});

test('la colonne CI montre la cible la plus grave du projet et compte les autres échecs', () => {
  const targets = (...entries) =>
    latestTargets(
      { watches: entries.filter((e) => 'expiresAt' in e), finished: entries.filter((e) => 'endedAt' in e) },
      now,
    );
  assert.equal(repositoryCi([]), null);
  // Failure first, even when a success or a running watch is more recent.
  const mixed = targets(
    finished({ number: 1, outcome: 'failure', createdAt: now - hours(5), endedAt: now - hours(4) }),
    finished({ number: 2, outcome: 'success', createdAt: now - hours(2), endedAt: now - hours(1) }),
    watch({ number: 3, createdAt: now - minutes(10) }),
  );
  const ci = repositoryCi(mixed);
  assert.equal(ci.shown.number, 1);
  assert.equal(ci.shown.state, 'failure');
  assert.equal(ci.moreFailures, 0);
  // Two failures: the most recent is shown, one more is counted.
  const two = repositoryCi(
    targets(
      finished({ number: 1, createdAt: now - hours(5), endedAt: now - hours(4) }),
      finished({ number: 2, createdAt: now - hours(3), endedAt: now - hours(2) }),
    ),
  );
  assert.equal(two.shown.number, 2);
  assert.equal(two.moreFailures, 1);
  // Without failure: running before success; the most recent on a tie.
  const calm = repositoryCi(
    targets(
      finished({ number: 1, outcome: 'success', createdAt: now - hours(5), endedAt: now - hours(4) }),
      watch({ number: 2, createdAt: now - minutes(10) }),
    ),
  );
  assert.equal(calm.shown.state, 'running');
  const successes = repositoryCi(
    targets(
      finished({ number: 1, outcome: 'success', createdAt: now - hours(5), endedAt: now - hours(4) }),
      finished({ number: 2, outcome: 'success', createdAt: now - hours(3), endedAt: now - hours(2) }),
    ),
  );
  assert.equal(successes.shown.number, 2);
  assert.equal(successes.moreFailures, 0);
});

test('les cibles d’un projet sont celles des sessions de ce projet', () => {
  const a = watch({ number: 1, sessionId: 'sa' });
  const b = watch({ number: 2, sessionId: 'sb' });
  const all = latestTargets({ watches: [a, b] }, now);
  assert.deepEqual(
    targetsOfSessions(all, new Set(['sb'])).map((t) => t.number),
    [2],
  );
  assert.deepEqual(targetsOfSessions(all, new Set()), []);
});

test('le tableau du haut garde les surveillances en cours et les résultats pas encore remis', () => {
  const running = watch({ number: 1, createdAt: now - minutes(20), startedAt: now - minutes(6) });
  const older = watch({ number: 2, createdAt: now - minutes(50), state: null });
  const pending = finished({ number: 3, endedAt: now - hours(1), delivery: { status: 'pending' } });
  const delivered = finished({
    number: 4,
    endedAt: now - hours(2),
    delivery: { status: 'done', at: now - minutes(40) },
  });
  const lost = finished({ number: 5, endedAt: now - hours(3), outcome: 'success', delivery: { status: 'lost' } });
  const { open, finished: rest } = pipelineRows(
    { watches: [older, running], finished: [lost, delivered, pending] },
    now,
  );
  assert.deepEqual(
    open.map((row) => row.number),
    [1, 2, 3],
    'running by creation, most recent first, then the finished ones still to deliver',
  );
  assert.deepEqual(
    rest.map((row) => row.number),
    [4, 5],
    'delivered or lost: under « Terminées », most recently ended first',
  );
  // Without `finished` (older machine) the block is not shown at all.
  const legacy = pipelineRows({ watches: [running] }, now);
  assert.equal(legacy.finished, null);
  assert.equal(legacy.open.length, 1);
});

test('une surveillance en cours montre l’état lu, la durée depuis son début et des tirets', () => {
  const [row] = pipelineRows(
    { watches: [watch({ createdAt: now - minutes(20), startedAt: now - minutes(6) })], finished: [] },
    now,
  ).open;
  assert.equal(row.state, 'running');
  assert.equal(row.stateText, 'en cours');
  assert.equal(row.durationMs, minutes(6));
  assert.equal(durationText(row.durationMs), '6 min');
  assert.deepEqual(row.failedJobs, []);
  assert.equal(row.delivery, null);
  // No start known (an older machine, or several pipelines): a dash; no state read yet: said so.
  const [unknown] = pipelineRows({ watches: [watch({ state: null })], finished: [] }, now).open;
  assert.equal(unknown.durationMs, null);
  assert.equal(durationText(unknown.durationMs), '—');
  assert.equal(unknown.stateText, 'pas encore lu');
  // A clock a little behind the server never gives a negative duration.
  const [ahead] = pipelineRows({ watches: [watch({ startedAt: now + minutes(1) })], finished: [] }, now).open;
  assert.equal(ahead.durationMs, 0);
  // Reads that fail are carried with their error.
  const [failing] = pipelineRows({ watches: [watch({ failures: 3, lastError: 'HTTP 502' })], finished: [] }, now).open;
  assert.equal(failuresTitle(failing), '3 lectures en échec : HTTP 502');
  assert.equal(failuresTitle({ failures: 1, lastError: null }), '1 lecture en échec : erreur inconnue');
});

test('une surveillance terminée montre son état final, sa durée, ses jobs et la remise du résultat', () => {
  const jobs = [
    { name: 'e2e:chrome', stage: 'test', url: 'https://gitlab.example/jobs/1' },
    { name: 'lint', stage: 'test', url: 'https://gitlab.example/jobs/2' },
    { name: 'build', stage: 'build', url: 'https://gitlab.example/jobs/3' },
  ];
  const { finished: rest } = pipelineRows(
    {
      watches: [],
      finished: [
        finished({
          number: 1,
          outcome: 'failure',
          failedJobs: jobs,
          delivery: { status: 'done', at: now - minutes(40) },
        }),
        finished({
          number: 2,
          outcome: 'success',
          durationMs: null,
          endedAt: now - hours(5),
          delivery: { status: 'lost' },
        }),
        finished({
          number: 3,
          outcome: 'expired',
          state: 'MR !3 : en cours',
          endedAt: now - hours(6),
          delivery: { status: 'lost' },
        }),
        finished({
          number: 4,
          outcome: 'other',
          state: 'MR !4 : annulé',
          endedAt: now - hours(7),
          delivery: { status: 'lost' },
        }),
      ],
    },
    now,
  );
  const [failure, success, expired, cancelled] = rest;
  assert.equal(failure.stateText, 'échec');
  assert.equal(failure.state, 'failure');
  assert.equal(durationText(failure.durationMs), '14 min');
  assert.equal(failure.failedJobs.length, 3);
  assert.deepEqual(failedJobSummary(failure.failedJobs), { shown: jobs.slice(0, 2), more: '+1' });
  assert.deepEqual(failedJobSummary(jobs.slice(0, 2)), { shown: jobs.slice(0, 2), more: null });
  assert.deepEqual(failure.delivery, {
    tone: 'done',
    text: 'il y a 40 min',
    title: failure.delivery.title,
  });
  assert.match(failure.delivery.title, /^Remis à la session le /);
  assert.equal(success.stateText, 'réussi');
  assert.equal(durationText(success.durationMs), '—');
  assert.deepEqual([success.delivery.tone, success.delivery.text], ['lost', 'non remise']);
  assert.equal(expired.stateText, 'surveillance expirée');
  assert.equal(expired.state, 'other');
  assert.equal(cancelled.stateText, 'annulé');
  const [waiting] = pipelineRows({ watches: [], finished: [finished({ delivery: { status: 'pending' } })] }, now).open;
  assert.deepEqual([waiting.delivery.tone, waiting.delivery.text], ['pending', 'en attente']);
  // The link of the pipeline followed, else the address given.
  const [linked] = pipelineRows(
    {
      watches: [watch({ link: 'https://gitlab.example/pipelines/42' }), watch({ number: 8, link: null })],
      finished: [],
    },
    now,
  ).open;
  assert.equal(linked.page.endsWith('/merge_requests/8') || linked.page.endsWith('/pipelines/42'), true);
});

const clean = {
  repository: true,
  branch: 'main',
  dirty: 0,
  ahead: 0,
  behind: 0,
  hasCommits: true,
  hasUpstream: true,
};

test('l’écart d’un dépôt dit les commits à pousser et à tirer', () => {
  assert.deepEqual(repositoryGap({ ...clean }), {
    text: 'à jour',
    tone: 'clean',
    title: 'Identique à la branche distante',
  });
  assert.equal(repositoryGap({ ...clean, ahead: 2 }).text, '↑2');
  assert.equal(repositoryGap({ ...clean, behind: 3 }).text, '↓3');
  assert.deepEqual(
    [repositoryGap({ ...clean, ahead: 2, behind: 1 }).text, repositoryGap({ ...clean, ahead: 2, behind: 1 }).tone],
    ['↑2 ↓1', 'diverged'],
  );
  assert.equal(repositoryGap({ ...clean, hasUpstream: false }).text, 'sans upstream');
  assert.equal(repositoryGap({ ...clean, branch: null }).text, 'HEAD détachée');
  assert.deepEqual(
    [
      repositoryGap({ ...clean, error: 'dépôt corrompu' }).text,
      repositoryGap({ ...clean, error: 'dépôt corrompu' }).title,
    ],
    ['—', 'dépôt corrompu'],
  );
  assert.equal(repositoryGap({ ...clean, repository: false }).text, '—');
  // A machine that does not serve `behind` reads as nothing to pull.
  assert.equal(repositoryGap({ ...clean, behind: undefined, ahead: null }).text, 'à jour');
});

test('« Dernier commit » et « Quand » portent un tiret quand la machine ne sert pas lastCommit', () => {
  const served = lastCommitCells(
    { ...clean, lastCommit: { subject: 'feat: afficher les copies', date: new Date(now - hours(3)).toISOString() } },
    now,
  );
  assert.equal(served.subject, 'feat: afficher les copies');
  assert.equal(served.when, 'il y a 3 h');
  assert.deepEqual(lastCommitCells({ ...clean }, now), { subject: null, when: null, date: null });
  const broken = lastCommitCells({ ...clean, lastCommit: { subject: 'fix: x', date: 'pas une date' } }, now);
  assert.equal(broken.subject, 'fix: x');
  assert.equal(broken.when, null);
});

function session(id, overrides = {}) {
  return {
    id,
    projectId: 'p1',
    status: 'idle',
    attention: false,
    pendingFindings: 0,
    updatedAt: now - minutes(10),
    ...overrides,
  };
}

test('« Sessions » compte les sessions actives du projet et celles qui attendent l’utilisateur', () => {
  const sessions = [
    session('a', { status: 'running' }),
    session('b', { status: 'idle', attention: true }),
    session('c', { status: 'idle', updatedAt: now - hours(48) }),
    session('d', { projectId: 'p2', status: 'running' }),
  ];
  const cell = repositorySessions(sessions, 'p1', now);
  assert.equal(cell.active, 2, 'the dormant session and the other project are left out');
  assert.equal(cell.attention, 1);
  assert.equal(cell.text, '2 actives');
  assert.equal(repositorySessions(sessions, 'p3', now).text, '0 active');
  assert.equal(repositorySessions([session('x', { status: 'running' })], 'p1', now).text, '1 active');
});

test('les boutons d’une ligne ont les raisons de ceux de la page du projet', () => {
  const idle = repositoryActions({ ...clean });
  assert.deepEqual(idle, {
    commit: false,
    review: true,
    push: 'Rien à pousser',
    pull: null,
  });
  const busy = repositoryActions({ ...clean, dirty: 4, ahead: 1, behind: 3 });
  assert.equal(busy.commit, true);
  assert.equal(busy.push, null);
  assert.match(busy.pull, /Modifications en attente/);
  assert.equal(repositoryActions({ ...clean, branch: null }).pull, 'HEAD détachée : choisissez une branche pour tirer');
  const unreadable = repositoryActions({ ...clean, error: 'illisible' });
  assert.deepEqual(
    [unreadable.commit, unreadable.review, unreadable.push, unreadable.pull],
    [false, false, 'Dépôt illisible', 'Dépôt illisible'],
  );
});

test('le nombre de commits à tirer des onglets est nul sans branche ou sans upstream', () => {
  assert.equal(behindOf({ ...clean, behind: 3 }), 3);
  assert.equal(behindOf({ ...clean, behind: 0 }), 0);
  assert.equal(behindOf({ ...clean, behind: undefined }), 0);
  assert.equal(behindOf({ ...clean, branch: null, behind: 3 }), 0, 'detached HEAD: nothing to compare');
});

test('les infobulles de Pull et de Push disent la raison du blocage, sinon ce que le clic fait', () => {
  const titles = (git) => {
    const actions = repositoryActions(git);
    return { pull: pullTitle(git, actions.pull), push: pushTitle(git, actions.push) };
  };
  const idle = titles({ ...clean });
  assert.equal(idle.pull, 'Tirer les commits de l’upstream');
  assert.equal(idle.push, 'Rien à pousser');
  // Commits to pull: the title counts them; blocked, it keeps the reason and the count.
  assert.equal(titles({ ...clean, behind: 2 }).pull, 'Tirer 2 commits depuis l’upstream');
  assert.equal(
    titles({ ...clean, behind: 3, dirty: 1 }).pull,
    'Modifications en attente : commitez ou annulez-les avant de tirer (3 commits à tirer)',
  );
  assert.equal(
    titles({ ...clean, dirty: 2 }).pull,
    'Modifications en attente : commitez ou annulez-les avant de tirer',
  );
  assert.equal(titles({ ...clean, hasUpstream: false }).pull, 'Pas d’upstream configuré pour cette branche');
  // A diverged branch: the pull rebases the local commits, the push rebases first.
  const diverged = titles({ ...clean, behind: 2, ahead: 1 });
  assert.equal(diverged.pull, 'Tirer 2 commits et rebaser automatiquement 1 commit local');
  assert.equal(diverged.push, 'Rebaser sur l’upstream (2 commits à tirer) puis pousser vers les remotes');
  assert.equal(
    titles({ ...clean, behind: 1, ahead: 3 }).pull,
    'Tirer 1 commit et rebaser automatiquement 3 commits locaux',
  );
  assert.equal(titles({ ...clean, ahead: 3 }).push, 'Pousser les commits locaux vers les remotes');
  assert.equal(titles({ ...clean, error: 'illisible' }).push, 'Dépôt illisible');
});

test('« Tout tirer » ne prend que les dépôts qui ont des commits à tirer et un pull permis', () => {
  const rows = [
    { projectId: 'a', git: { ...clean, behind: 2 } },
    { projectId: 'b', git: { ...clean, behind: 2, dirty: 1 } },
    { projectId: 'c', git: { ...clean, behind: 0 } },
    { projectId: 'd', git: { ...clean, behind: 5, hasUpstream: false } },
    { projectId: 'e', git: { ...clean, behind: 1, error: 'illisible' } },
    { projectId: 'f', git: null },
    { projectId: 'g', git: { ...clean, behind: 1 } },
  ];
  assert.deepEqual(pullable(rows), ['a', 'g']);
});

test('l’infobulle de « Commit… » dit le découpage du projet et si les commits sont poussés', () => {
  const settings = (strategy) => ({ agent: 'claude', model: null, effort: null, strategy });
  assert.equal(
    commitTitle({ commitSettings: settings('single'), autoPush: false }),
    'Commiter les changements : un seul commit, sans pousser',
  );
  assert.equal(
    commitTitle({ commitSettings: settings('atomic'), autoPush: false }),
    'Commiter les changements : un commit par intention, sans pousser',
  );
  assert.equal(
    commitTitle({ commitSettings: settings('single'), autoPush: true }),
    'Commiter les changements : un seul commit, puis pousser (push auto)',
  );
});

test('une liste de commits absente a une raison : celle du serveur, une lecture échouée ou une machine trop ancienne', () => {
  const list = { upstream: 'origin/main', commits: [], truncated: false };
  // The list is there: nothing to say, whatever else happened.
  assert.equal(previewError(list, undefined, true, true), null);
  // The server gave its own reason, which wins over the rest, a list included.
  assert.equal(previewError(undefined, 'Lecture impossible', true, true), 'Lecture impossible');
  assert.equal(previewError(list, 'Lecture impossible', true, false), 'Lecture impossible');
  // The read failed: try again later.
  assert.equal(
    previewError(undefined, undefined, false, true),
    'Impossible de charger les commits. Nouvelle tentative dans quelques instants.',
  );
  // The answer came without the list: an older machine.
  assert.equal(previewError(undefined, undefined, true, false), 'Aperçu indisponible sur cette machine.');
  // Still loading: no error yet.
  assert.equal(previewError(undefined, undefined, false, false), null);
});
