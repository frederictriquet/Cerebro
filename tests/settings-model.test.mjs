import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enqueueSave, saveDraft } from '../web/src/settings/autosave.ts';
import {
  accountAlertsNote,
  cardDomId,
  GATHERED,
  GLOBAL_CARDS,
  MACHINE_CARDS,
  matchingCards,
  PROJECT_CARDS,
  SCOPE_LEVELS,
} from '../web/src/settings/catalog.ts';
import { identityChange, parseRegenerablePaths, regenerablePathsText } from '../web/src/settings/general.ts';
import {
  FALLBACK_POSTING,
  nextProjectSlack,
  projectSlackLabel,
  slackChoice,
} from '../web/src/settings/slack-settings.ts';

// [SPEC-UI-9] Pure parts of the Settings space: the catalog of cards, the search, the rules of the settings that save
// by themselves (a queue per project, the free text that follows the server), the Slack change of a project.

const titles = (cards) => cards.map((card) => card.title);

test('les cartes suivent l’ordre du spec, sans celles dont la donnée arrive avec un lot suivant', () => {
  assert.deepEqual(titles(PROJECT_CARDS), [
    'Général',
    'Sessions par défaut',
    'Commit et push',
    'Résolution des conflits',
    'Copies de travail',
    'Planification',
    'Topics du projet',
    'Automatisation',
    'Council',
    'Slack du projet',
    'Extensions',
    'Supprimer le projet',
  ]);
  assert.deepEqual(titles(GLOBAL_CARDS), [
    'Sessions par défaut',
    'Commit et push',
    'Résolution des conflits',
    'Planification',
    'Automatisation',
    'Extensions',
  ]);
  assert.deepEqual(
    GLOBAL_CARDS.map((card) => card.column),
    ['global', 'global', 'global', 'global', 'global', 'global'],
  );
  assert.deepEqual(GLOBAL_CARDS.map(cardDomId), [
    'settings-global-sessions',
    'settings-global-commit',
    'settings-global-resolution',
    'settings-global-planning',
    'settings-global-automation',
    'settings-global-extensions',
  ]);
  assert.deepEqual(titles(MACHINE_CARDS), [
    'Comptes LLM',
    'Slack',
    'Notifications et son',
    'Signalement de bug',
    'Agenda Outlook',
    'Trust',
    'Planificateur',
    'Topics de la machine',
    'Machines',
  ]);
  const ids = [...PROJECT_CARDS, ...GLOBAL_CARDS, ...MACHINE_CARDS].map(cardDomId);
  assert.equal(new Set(ids).size, ids.length, 'chaque carte a son identifiant dans la page');
});

test('le menu compte les comptes en alerte à droite de « Comptes LLM », et se tait sans alerte', () => {
  const account = (agent, error = null, authError = null) => ({
    agent,
    windows: [],
    error,
    auth:
      authError === null ? null : { loginExpiresAt: null, accessExpiresAt: null, renewedAt: null, error: authError },
    updatedAt: null,
  });
  assert.equal(accountAlertsNote(null), null, 'before the first reading nothing is said');
  assert.equal(accountAlertsNote([]), null);
  assert.equal(accountAlertsNote([account('claude'), account('codex')]), null);
  assert.equal(accountAlertsNote([account('claude'), account('codex', 'hors ligne')]), '1 alerte');
  assert.equal(accountAlertsNote([account('claude', null, 'Non connecté')]), '1 alerte', 'a login that failed counts');
  // An account that fails in two ways is one alert, not two.
  assert.equal(
    accountAlertsNote([account('claude', 'illisible', 'Non connecté'), account('gemini', 'hors ligne')]),
    '2 alertes',
  );
});

test('le menu « Rassemble ici » ne renvoie qu’à des cartes qui existent', () => {
  const known = new Set(titles([...PROJECT_CARDS, ...MACHINE_CARDS]));
  assert.equal(GATHERED.length, 7);
  for (const { was, now } of GATHERED) {
    assert.ok(now.length > 0, was);
    for (const title of now) assert.ok(known.has(title), `${was} → ${title}`);
  }
  assert.deepEqual(
    SCOPE_LEVELS.map((row) => row.level),
    ['Machine', 'Tous les projets', 'Projet', 'Tâche', 'Lancement'],
  );
  assert.match(SCOPE_LEVELS.find((row) => row.level === 'Tous les projets').rule, /écrit dans chaque projet/);
});

test('la recherche garde les cartes dont le titre ou un réglage contient chaque mot', () => {
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, '')), titles(PROJECT_CARDS));
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, '   ')), titles(PROJECT_CARDS));
  // The Slack box of « Topics du projet » is one of its controls: the card is found by it too.
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, 'slack')), ['Topics du projet', 'Slack du projet']);
  assert.deepEqual(titles(matchingCards(MACHINE_CARDS, 'slack')), ['Slack', 'Agenda Outlook']);
  // A control found by its own name: the colour is in « Général », the split in « Commit et push » and in the
  // Automatisation card, whose « Découpage » is the one of the tasks.
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, 'couleur')), ['Général']);
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, 'découpage')), ['Commit et push', 'Automatisation']);
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, 'seuil')), ['Topics du projet', 'Automatisation']);
  assert.deepEqual(titles(matchingCards(MACHINE_CARDS, 'retenus')), ['Topics de la machine']);
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, 'à classer')), ['Topics du projet']);
  assert.deepEqual(titles(matchingCards(PROJECT_CARDS, 'MODÈLE effort')), [
    'Sessions par défaut',
    'Commit et push',
    'Résolution des conflits',
    'Automatisation',
  ]);
  assert.deepEqual(titles(matchingCards(GLOBAL_CARDS, '')), titles(GLOBAL_CARDS));
  assert.deepEqual(titles(matchingCards(GLOBAL_CARDS, 'découpage')), ['Commit et push', 'Automatisation']);
  assert.deepEqual(titles(matchingCards(GLOBAL_CARDS, 'MODÈLE effort')), [
    'Sessions par défaut',
    'Commit et push',
    'Résolution des conflits',
    'Automatisation',
  ]);
  assert.deepEqual(titles(matchingCards(GLOBAL_CARDS, 'mcp')), ['Extensions']);
  assert.deepEqual(titles(matchingCards(GLOBAL_CARDS, 'fenêtre')), ['Planification']);
  assert.deepEqual(matchingCards(GLOBAL_CARDS, 'couleur'), []);
  assert.deepEqual(matchingCards(MACHINE_CARDS, 'introuvable'), []);
  assert.deepEqual(titles(matchingCards(MACHINE_CARDS, 'bug')), ['Signalement de bug']);
  // The Planificateur card found the words of a setting that was retired (24/12/2026): « session imposée » is not one of its
  // settings any more, the Agenda editor keeps that choice.
  assert.deepEqual(titles(matchingCards(MACHINE_CARDS, 'rattrapage')), ['Planificateur']);
  assert.deepEqual(matchingCards(MACHINE_CARDS, 'imposée'), []);
});

test('deux enregistrements d’un même projet ne se chevauchent jamais, et un échec ne bloque pas le suivant', async () => {
  const log = [];
  const gate = () => {
    let open;
    const promise = new Promise((resolve) => {
      open = resolve;
    });
    return { promise, open };
  };
  const first = gate();
  const one = enqueueSave('p1', async () => {
    log.push('start 1');
    await first.promise;
    log.push('end 1');
    return 'one';
  });
  const two = enqueueSave('p1', async () => {
    log.push('start 2');
    throw new Error('refusé');
  });
  const three = enqueueSave('p1', async () => {
    log.push('start 3');
    return 'three';
  });
  // Another project does not wait for the first one.
  const other = await enqueueSave('p2', async () => 'other');
  assert.equal(other, 'other');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ['start 1'], 'the second save waits for the first');
  first.open();
  assert.equal(await one, 'one');
  await assert.rejects(two, /refusé/, 'the caller of a failed save gets its failure');
  assert.equal(await three, 'three');
  assert.deepEqual(log, ['start 1', 'end 1', 'start 2', 'start 3']);
});

test('une file qui se vide n’en libère pas une autre : un enregistrement ajouté attend ceux qui restent', async () => {
  const order = [];
  const gates = { a: null, b: null };
  const hold = (name) =>
    new Promise((resolve) => {
      gates[name] = resolve;
    });
  const a = enqueueSave('q', async () => {
    order.push('a');
    await hold('a');
  });
  const b = enqueueSave('q', async () => {
    order.push('b');
    await hold('b');
    order.push('b end');
  });
  await new Promise((resolve) => setImmediate(resolve));
  gates.a();
  await a;
  // Let the end of the first save be noticed: the queue must not be forgotten while the second one still runs.
  await new Promise((resolve) => setImmediate(resolve));
  const c = enqueueSave('q', async () => {
    order.push('c');
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['a', 'b'], 'c waits for b, which is still running');
  gates.b();
  await Promise.all([b, c]);
  assert.deepEqual(order, ['a', 'b', 'b end', 'c']);
});

test('un texte quitté n’est envoyé que s’il diffère du serveur, et le champ reprend la valeur du serveur ensuite', async () => {
  const calls = [];
  let shown = 0;
  const save = (outcome) => async (value) => {
    calls.push(value);
    return outcome;
  };
  const showStored = () => {
    shown += 1;
  };
  // The answer says whether the text is now the server's, for a window that waits to close.
  assert.equal(await saveDraft('web/dist', 'web/dist', save(true), showStored), true);
  assert.deepEqual([calls, shown], [[], 0], 'unchanged: nothing sent, nothing reset');
  assert.equal(await saveDraft('web/dist\n', 'web/dist', save(true), showStored), true);
  assert.deepEqual([calls, shown], [['web/dist\n'], 1], 'saved: the field shows what the server kept');
  assert.equal(await saveDraft('autre', 'web/dist', save(false), showStored), false);
  assert.deepEqual([calls, shown], [['web/dist\n', 'autre'], 2], 'refused: the field shows the server value again');
});

test('le nom et le dossier n’envoient que ce qui a changé, sans espaces autour', () => {
  const project = { name: 'Fournil', path: '/work/fournil' };
  assert.deepEqual(identityChange(project, 'Fournil', '/work/fournil'), { kind: 'unchanged' });
  assert.deepEqual(identityChange(project, '  Fournil ', ' /work/fournil '), { kind: 'unchanged' });
  assert.deepEqual(identityChange(project, 'Boulangerie', '/work/fournil'), {
    kind: 'patch',
    patch: { name: 'Boulangerie' },
  });
  assert.deepEqual(identityChange(project, 'Fournil', '/work/pain'), { kind: 'patch', patch: { path: '/work/pain' } });
  assert.deepEqual(identityChange(project, 'Boulangerie', '/work/pain'), {
    kind: 'patch',
    patch: { name: 'Boulangerie', path: '/work/pain' },
  });
  assert.equal(identityChange(project, '', '/work/fournil').kind, 'invalid');
  assert.equal(identityChange(project, 'Fournil', '   ').kind, 'invalid');
});

test('les chemins régénérables se lisent et s’écrivent un par ligne', () => {
  assert.deepEqual(parseRegenerablePaths(' web/dist \n\nnode_modules\n  \n'), ['web/dist', 'node_modules']);
  assert.deepEqual(parseRegenerablePaths(''), []);
  assert.equal(regenerablePathsText(['web/dist', 'node_modules']), 'web/dist\nnode_modules');
  assert.equal(regenerablePathsText([]), '');
});

const own = (overrides = {}) => ({
  mode: 'custom',
  waiting: true,
  idle: false,
  agentMessages: true,
  watchDeliveryLive: ['inject'],
  watchDeliveryEnded: ['dm'],
  ...overrides,
});

test('le choix Slack d’un projet part des réglages de la machine, ou des valeurs de repli', () => {
  const machine = {
    waiting: false,
    idle: true,
    agentMessages: false,
    watchDeliveryLive: ['dm'],
    watchDeliveryEnded: ['notify'],
  };
  assert.equal(slackChoice(null), 'machine');
  assert.equal(slackChoice(own({ mode: 'off' })), 'off');
  assert.equal(projectSlackLabel({ slackSettings: null }), null);
  assert.equal(projectSlackLabel({ slackSettings: own({ mode: 'off' }) }), 'coupé');
  assert.equal(projectSlackLabel({ slackSettings: own() }), 'personnalisé');

  assert.equal(nextProjectSlack(own(), machine, { kind: 'choice', choice: 'machine' }), null);
  assert.deepEqual(nextProjectSlack(null, machine, { kind: 'choice', choice: 'custom' }), {
    mode: 'custom',
    ...machine,
  });
  assert.deepEqual(nextProjectSlack(null, null, { kind: 'choice', choice: 'off' }), {
    mode: 'off',
    ...FALLBACK_POSTING,
  });
  // An own setting keeps its values when the mode changes.
  assert.deepEqual(
    nextProjectSlack(own({ idle: true }), machine, { kind: 'choice', choice: 'off' }),
    own({ mode: 'off', idle: true }),
  );
});

test('chaque case Slack d’un projet change une valeur et garde les autres', () => {
  const start = own({ watchDeliveryLive: ['dm'], watchDeliveryEnded: [] });
  assert.deepEqual(nextProjectSlack(start, null, { kind: 'alert', key: 'idle', on: true }), { ...start, idle: true });
  assert.deepEqual(nextProjectSlack(start, null, { kind: 'alert', key: 'waiting', on: false }), {
    ...start,
    waiting: false,
  });
  // The modes keep their canonical order, whatever the order of the clicks.
  assert.deepEqual(nextProjectSlack(start, null, { kind: 'live', mode: 'inject', on: true }).watchDeliveryLive, [
    'inject',
    'dm',
  ]);
  assert.deepEqual(nextProjectSlack(start, null, { kind: 'ended', mode: 'notify', on: true }).watchDeliveryEnded, [
    'notify',
  ]);
  assert.deepEqual(
    nextProjectSlack(own({ watchDeliveryEnded: ['dm', 'notify'] }), null, { kind: 'ended', mode: 'dm', on: false })
      .watchDeliveryEnded,
    ['notify'],
  );
  // A running session keeps at least one way to receive a watched message: the last one cannot be switched off.
  assert.equal(nextProjectSlack(start, null, { kind: 'live', mode: 'dm', on: false }), start);
  // « Session terminée » may be empty: the messages are then dropped.
  assert.deepEqual(
    nextProjectSlack(own({ watchDeliveryEnded: ['dm'] }), null, { kind: 'ended', mode: 'dm', on: false })
      .watchDeliveryEnded,
    [],
  );
});
