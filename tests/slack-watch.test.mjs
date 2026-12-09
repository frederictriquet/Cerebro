import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, beforeEach, test, mock } from 'node:test';
const root = mkdtempSync(join(tmpdir(), 'cerebro-slack-watch-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
process.env.CEREBRO_SLACK_TOKEN = 'bot-token';
process.env.CEREBRO_SLACK_USER = 'UFRED';
process.env.CEREBRO_SLACK_USER_TOKEN = 'user-token';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { newWatch } = await import('../server/slack-state.ts');
const { WATCH_CALLS_PER_MINUTE } = await import('../server/slack-watches.ts');
const db = new CerebroDatabase(':memory:');
const manager = new SessionManager(db, createServices(db));
const peers = { ready: Promise.resolve(), owns: () => true, setSlackPoster: () => {} };
const notifier = new SlackNotifier(manager, db, peers);
clearInterval(notifier.pollTimer);
const watcher = notifier.watcher;
const project = db.createProject('Demo', root);
for (const id of ['live', 'ended']) {
  db.createSession(
    {
      id,
      projectId: project.id,
      agent: 'claude',
      mode: 'default',
      model: null,
      effort: null,
      prompt: '',
      title: id,
      status: id === 'live' ? 'idle' : 'exited',
      agentSessionId: null,
    },
    `token-${id}`,
  );
}

// Faux Slack : fils et historiques par canal, appels notés avec le jeton utilisé.
const threads = new Map();
const histories = new Map();
const calls = [];
mock.method(globalThis, 'fetch', async (url, init) => {
  const method = String(url).replace('http://slack.test/api/', '');
  const body = Object.fromEntries(new URLSearchParams(init.body));
  const token = init.headers.authorization.replace('Bearer ', '');
  calls.push({ method, body, token });
  const after = (messages) => messages.filter((message) => Number(message.ts) > Number(body.oldest ?? 0));
  const payload =
    method === 'auth.test'
      ? { ok: true, user_id: 'UCEREBRO', bot_id: 'BCEREBRO' }
      : method === 'conversations.open'
        ? { ok: true, channel: { id: 'DM' } }
        : method === 'conversations.replies'
          ? { ok: true, messages: after(threads.get(`${body.channel}:${body.ts}`) ?? []), has_more: false }
          : method === 'conversations.history'
            ? { ok: true, messages: after(histories.get(body.channel) ?? []).reverse(), has_more: false }
            : method === 'users.info'
              ? { ok: true, user: { name: body.user.toLowerCase(), profile: { display_name: `Nom ${body.user}` } } }
              : method === 'chat.getPermalink'
                ? { ok: true, permalink: `https://slack.test/${body.channel}/p${body.message_ts}` }
                : { ok: true, ts: `${Date.now() / 1000}`, channel: body.channel };
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
});
const typed = [];
mock.method(manager, 'writeInput', (sessionId, data) => {
  typed.push({ sessionId, data });
  return true;
});
const posts = () => calls.filter((call) => call.method === 'chat.postMessage');
const reads = () => calls.filter((call) => call.method.startsWith('conversations.') && call.token === 'user-token');
// Les envois Slack de la remise partent en arrière-plan.
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const ROOT = '1700000000.000100';
const ts = (i) => `1700000001.${String(i).padStart(6, '0')}`;
function watch(sessionId, fields = {}) {
  const created = newWatch({ sessionId, channel: 'C1', threadTs: ROOT, lastTs: ROOT, ...fields }, 7);
  notifier.state.watches.set(sessionId, [...(notifier.state.watches.get(sessionId) ?? []), created]);
  return created;
}
async function settings(patch) {
  assert.ok(notifier.updateSettings(patch));
  await notifier.settingsSaved();
}

beforeEach(async () => {
  notifier.state.watches.clear();
  threads.clear();
  histories.clear();
  calls.length = 0;
  typed.length = 0;
  db.updateSession('live', { status: 'idle' });
  await settings({ watchDeliveryLive: ['inject'], watchDeliveryEnded: ['dm'], watchIncludeSelf: false });
});
after(() => {
  notifier.stop();
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('les messages d’un tiers sont tapés dans la session, en une seule injection par cycle', async () => {
  const watched = watch('live', { label: 'PMO' });
  threads.set(`C1:${ROOT}`, [
    { ts: ROOT, text: 'parent', user: 'UFRED' },
    { ts: ts(1), text: 'premier &lt;ok&gt;', user: 'UALICE' },
    { ts: ts(2), text: 'second', user: 'UALICE' },
  ]);
  await watcher.poll();
  assert.deepEqual(
    typed.map(({ data }) => data),
    [
      `[Slack #C1 · thread ${ROOT} · PMO] Nom UALICE : premier <ok>\nhttps://slack.test/C1/p${ts(1)}\n` +
        `[Slack #C1 · thread ${ROOT} · PMO] Nom UALICE : second\nhttps://slack.test/C1/p${ts(2)}`,
      '\r',
    ],
  );
  assert.equal(watched.lastTs, ts(2));
  assert.equal(calls.filter((call) => call.method === 'users.info').length, 1, 'auteur mis en cache');
  assert.ok(
    calls.every((call) => call.token === (call.method === 'auth.test' ? 'bot-token' : 'user-token')),
    'lecture avec le jeton user seulement',
  );
  // Rien de nouveau : rien n’est retapé.
  typed.length = 0;
  await watcher.poll();
  assert.deepEqual(typed, []);
});

test('les messages de l’utilisateur et du bot Cerebro sont ignorés, les bots tiers remis', async () => {
  const watched = watch('live');
  threads.set(`C1:${ROOT}`, [
    { ts: ts(1), text: 'posté par ma session', user: 'UFRED' },
    { ts: ts(2), text: 'alerte Cerebro', user: 'UCEREBRO', bot_id: 'BCEREBRO' },
    { ts: ts(3), text: 'rejoint', user: 'UBOB', subtype: 'channel_join' },
    { ts: ts(4), text: 'réponse PMO', user: 'UPMO', bot_id: 'BPMO', bot_profile: { name: 'Agent PMO' } },
  ]);
  await watcher.poll();
  assert.deepEqual(
    typed.map(({ data }) => data),
    [`[Slack #C1 · thread ${ROOT}] Agent PMO : réponse PMO\nhttps://slack.test/C1/p${ts(4)}`, '\r'],
  );
  assert.equal(watched.lastTs, ts(4), 'le curseur passe aussi les messages filtrés');

  await settings({ watchIncludeSelf: true });
  typed.length = 0;
  threads.get(`C1:${ROOT}`).push({ ts: ts(5), text: 'moi aussi', user: 'UFRED' });
  watcher.polledAt.clear();
  await watcher.poll();
  assert.match(typed[0].data, /Nom UFRED : moi aussi/);
});

test('niveau haut d’un canal : seuls les messages hors fil sont remis', async () => {
  watch('live', { channel: 'C2', threadTs: null });
  histories.set('C2', [
    { ts: ts(1), text: 'nouveau sujet', user: 'UALICE', thread_ts: ts(1) },
    { ts: ts(2), text: 'réponse dans un fil', user: 'UALICE', thread_ts: ts(1) },
    { ts: ts(3), text: 'message simple', user: 'UBOB' },
  ]);
  await watcher.poll();
  assert.equal(reads()[0].method, 'conversations.history');
  assert.equal(reads()[0].body.ts, undefined);
  assert.equal(typed.length, 2);
  assert.match(typed[0].data, /^\[Slack #C2\] Nom UALICE : nouveau sujet\n/);
  assert.match(typed[0].data, /\n\[Slack #C2\] Nom UBOB : message simple\n/);
  assert.doesNotMatch(typed[0].data, /réponse dans un fil/);
});

test('session terminée : le message part en DM, la surveillance reste active', async () => {
  watch('ended');
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'après la fin', user: 'UALICE' }]);
  await watcher.poll();
  await settle();
  assert.deepEqual(typed, []);
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].body.channel, 'DM');
  assert.equal(posts()[0].token, 'bot-token');
  assert.match(posts()[0].body.text, /\*Demo\* · ended \(claude\) · _session terminée_/);
  assert.match(
    posts()[0].body.text,
    /\*Nom UALICE\* dans #C1 · thread .*<https:\/\/slack.test\/C1\/p.*\|Voir dans Slack>\n> après la fin/,
  );
  assert.equal(notifier.state.watches.get('ended').length, 1);
});

test('session terminée et remise « terminée » vide : rien n’est envoyé', async () => {
  await settings({ watchDeliveryEnded: [] });
  const watched = watch('ended');
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'perdu', user: 'UALICE' }]);
  await watcher.poll();
  await settle();
  assert.deepEqual(typed, []);
  assert.deepEqual(posts(), []);
  assert.equal(watched.lastTs, ts(1));
});

test('une surveillance expirée est supprimée sans être lue', async () => {
  const expired = watch('ended');
  expired.expiresAt = Date.now() - 1;
  const kept = watch('live');
  await watcher.poll();
  assert.deepEqual(notifier.state.watches.get('live'), [kept]);
  assert.equal(notifier.state.watches.has('ended'), false);
  assert.equal(reads().length, 1);
});

test('la remise propre à une surveillance remplace le réglage de session vivante', async () => {
  watch('live', { deliver: ['dm'] });
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'en DM', user: 'UALICE' }]);
  await watcher.poll();
  await settle();
  assert.deepEqual(typed, []);
  assert.equal(posts().length, 1);
  assert.match(posts()[0].body.text, /^:speech_balloon: \*Demo\* · live \(claude\)\n/);
});

test('notification : dans le fil de la session, ouvert s’il n’existe pas', async () => {
  await settings({ watchDeliveryLive: ['inject', 'notify'] });
  watch('live');
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'à notifier', user: 'UALICE' }]);
  await watcher.poll();
  await settle();
  assert.equal(typed.length, 2);
  assert.equal(posts().length, 1);
  assert.match(posts()[0].body.text, /^:bell: /);
  assert.equal(posts()[0].body.thread_ts, undefined);
  assert.equal(notifier.threads.get('live').kind, 'notify', 'le fil de notification devient celui de la session');
  notifier.threads.delete('live');
});

test('une session en attente reçoit les messages à la fermeture du dialogue, une session close en DM', async () => {
  db.updateSession('live', { status: 'waiting' });
  watch('live');
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'patience', user: 'UALICE' }]);
  await watcher.poll();
  assert.deepEqual(typed, [], 'le dialogue n’est pas fermé');
  db.updateSession('live', { status: 'running' });
  await watcher.poll();
  assert.match(typed[0].data, /patience/);

  typed.length = 0;
  db.updateSession('live', { status: 'waiting' });
  threads.get(`C1:${ROOT}`).push({ ts: ts(2), text: 'trop tard', user: 'UALICE' });
  watcher.polledAt.clear();
  await watcher.poll();
  db.updateSession('live', { status: 'exited' });
  await watcher.poll();
  await settle();
  assert.deepEqual(typed, []);
  assert.equal(posts().length, 1);
  assert.match(posts()[0].body.text, /trop tard/);
});

test('une saisie en cours de l’utilisateur retarde l’injection jusqu’à son envoi', async () => {
  watch('live');
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'pendant la frappe', user: 'UALICE' }]);
  for (const status of ['idle', 'running']) {
    db.updateSession('live', { status });
    manager.writeUserInput('live', 'mon prompt');
    typed.length = 0;
    watcher.polledAt.clear();
    await watcher.poll();
    assert.deepEqual(typed, [], `brouillon non mélangé à l’injection (${status})`);
    manager.writeUserInput('live', ' en cours\r');
    typed.length = 0;
    await watcher.poll();
    assert.match(typed[0]?.data ?? '', /pendant la frappe/, `injection après l’envoi du prompt (${status})`);
    threads.get(`C1:${ROOT}`).push({ ts: ts(2), text: 'pendant la frappe', user: 'UALICE' });
  }
});

test('brouillon : paste, séquences d’échappement, Retour arrière et Ctrl+C', async () => {
  const { nextDraftLength } = await import('../server/sessions.ts');
  assert.equal(nextDraftLength(0, '\x1b[200~ligne 1\rligne 2\x1b[201~'), 1, 'Entrée collée ≠ envoi');
  assert.equal(nextDraftLength(3, '\x1b[I'), 3, 'rapport de focus');
  assert.equal(nextDraftLength(3, '\x1b[A'), 3, 'flèche');
  assert.equal(nextDraftLength(3, '\x1b[3~'), 3, 'Suppr : estimation laissée haute');
  assert.equal(nextDraftLength(2, '\x7f'), 1);
  assert.equal(nextDraftLength(0, '\x7f'), 0, 'Retour arrière sans brouillon');
  assert.equal(nextDraftLength(0, '\x1b]11;rgb:1e1e/1e1e/1e1e\x07'), 0, 'réponse OSC du terminal');
  assert.equal(nextDraftLength(0, '\x1bP>|xterm.js(5.5.0)\x1b\\'), 0, 'réponse DCS du terminal');
  assert.equal(nextDraftLength(4, '\x1b\r'), 4, 'Alt+Entrée : nouvelle ligne, pas un envoi');
  assert.equal(nextDraftLength(0, 'texte\x03'), 0, 'Ctrl+C vide la saisie');
  assert.equal(nextDraftLength(0, '\rsuite'), 5);
  assert.equal(nextDraftLength(0, 'à é'), 3, 'caractères accentués');
});

test('un brouillon resté longtemps sans frappe retient toujours l’injection', async () => {
  watch('live');
  threads.set(`C1:${ROOT}`, [{ ts: ts(1), text: 'arrivé pendant la pause', user: 'UALICE' }]);
  manager.writeUserInput('live', 'go pour 1 à ');
  typed.length = 0;
  const now = Date.now();
  const clock = mock.method(Date, 'now', () => now + 10 * 60_000);
  try {
    await watcher.poll();
  } finally {
    clock.mock.restore();
  }
  assert.deepEqual(typed, [], 'brouillon de dix minutes non mélangé à l’injection');
  manager.writeUserInput('live', '3\r');
  typed.length = 0;
  watcher.polledAt.clear();
  await watcher.poll();
  assert.match(typed[0]?.data ?? '', /arrivé pendant la pause/, 'injection après l’envoi du prompt');
});

test('une réponse dans le fil Slack de la session attend l’envoi du brouillon', async () => {
  const active = {
    channel: 'C9',
    ts: ROOT,
    lastTs: ROOT,
    kind: 'ask',
    createdAt: Date.now(),
    polledAt: 0,
    answered: false,
    awaitingReply: true,
    skipTurnEnd: false,
    moreTurns: false,
    questions: null,
    fromDm: false,
  };
  notifier.threads.set('live', active);
  try {
    threads.set(`C9:${ROOT}`, [{ ts: ts(1), text: 'ma réponse', user: 'UFRED' }]);
    manager.writeUserInput('live', 'brouillon');
    typed.length = 0;
    await notifier.poller.pollThread('live', active);
    assert.deepEqual(typed, [], 'réponse non mélangée au brouillon');
    assert.equal(active.lastTs, ROOT, 'réponse relue au prochain passage');
    await notifier.poller.pollThread('live', active);
    assert.equal(
      posts().filter((call) => /Saisie en cours/.test(call.body.text)).length,
      1,
      'retenue signalée une fois dans le fil',
    );
    manager.writeUserInput('live', '\x03');
    typed.length = 0;
    await notifier.poller.pollThread('live', active);
    assert.equal(typed[0]?.data, '[Réponse Slack] ma réponse', 'réponse tapée une fois la saisie vidée');
    assert.equal(active.lastTs, ts(1));

    // Une touche pour le dialogue ouvert ne va pas dans la saisie : elle passe malgré le brouillon.
    active.kind = 'alert';
    manager.writeUserInput('live', 'brouillon');
    db.updateSession('live', { status: 'waiting' });
    threads
      .get(`C9:${ROOT}`)
      .push({ ts: ts(2), text: '1', user: 'UFRED' }, { ts: ts(3), text: 'entrée', user: 'UFRED' });
    typed.length = 0;
    await notifier.poller.pollThread('live', active);
    assert.deepEqual(
      typed.map(({ data }) => data),
      ['1', '\r'],
      'touches de dialogue transmises',
    );
    db.updateSession('live', { status: 'idle' });
    threads.get(`C9:${ROOT}`).push({ ts: ts(4), text: 'entrée', user: 'UFRED' });
    typed.length = 0;
    await notifier.poller.pollThread('live', active);
    assert.deepEqual(typed, [], 'Entrée depuis Slack n’envoie pas le brouillon');
    manager.writeUserInput('live', '\x03');
  } finally {
    notifier.threads.delete('live');
  }
});

test('une commande DM vers une session en cours de saisie n’est pas tapée', async () => {
  Object.assign(peers, { generalResponder: () => true, conflictMachines: () => [] });
  manager.writeUserInput('live', 'brouillon');
  typed.length = 0;
  await notifier.handleDmMessage('DM', { ts: ts(7), text: 'Demo: fais ceci', user: 'UFRED' });
  assert.deepEqual(typed, [], 'commande non mélangée au brouillon');
  assert.match(posts().at(-1)?.body.text ?? '', /saisie en cours/i, 'refus expliqué dans Slack');
  manager.writeUserInput('live', '\x03');
});

test('brouillon : une ligne effacée ou une touche de dialogue ne retient rien', () => {
  manager.writeUserInput('live', 'ab');
  assert.ok(manager.hasDraft('live'));
  manager.writeUserInput('live', '\x7f');
  assert.ok(manager.hasDraft('live'), 'un caractère reste');
  manager.writeUserInput('live', '\x7f\x7f');
  assert.equal(manager.hasDraft('live'), false, 'ligne effacée');
  manager.writeUserInput('live', 'x');
  assert.ok(manager.hasDraft('live'), 'Retour arrière de trop sans effet sur la suite');
  manager.writeUserInput('live', '\x03');
  db.updateSession('live', { status: 'waiting' });
  manager.writeUserInput('live', '1');
  assert.equal(manager.hasDraft('live'), false, 'choix d’une option de dialogue');
  db.updateSession('live', { status: 'idle' });
});

test('budget de lecture du jeton user et intervalle par surveillance respectés', async () => {
  await settings({ watchIntervalSec: 60 });
  const all = Array.from({ length: WATCH_CALLS_PER_MINUTE + 10 }, (_, i) => watch('live', { channel: `C${i}` }));
  watcher.reads.length = 0;
  await watcher.poll();
  assert.equal(reads().length, WATCH_CALLS_PER_MINUTE);
  // Budget épuisé : rien de plus dans la minute.
  await watcher.poll();
  assert.equal(reads().length, WATCH_CALLS_PER_MINUTE);
  // Budget libéré : les surveillances pas encore lues passent d’abord, les autres attendent leur intervalle.
  watcher.reads.length = 0;
  await watcher.poll();
  assert.equal(reads().length, WATCH_CALLS_PER_MINUTE + 10);
  assert.deepEqual(
    reads()
      .slice(WATCH_CALLS_PER_MINUTE)
      .map((call) => call.body.channel),
    all.slice(WATCH_CALLS_PER_MINUTE).map((created) => created.channel),
  );
  await settings({ watchIntervalSec: 30 });
});
