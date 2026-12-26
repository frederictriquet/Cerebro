import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';
import { working } from './fixtures/working-subtask.mjs';

// Slack configuré avant l'import de server/config.ts afin que SLACK_ENABLED === true sur /api/mcp/:id.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-mcp-notify-slack-'));
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CEREBRO_BIND_TOKEN = 'browser-token';
process.env.CEREBRO_SKIP_AGENT_HOOKS = '1';
process.env.CEREBRO_SLACK_TOKEN = 'test-slack-token';
process.env.CEREBRO_SLACK_USER = 'UFRED';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
delete process.env.CEREBRO_SLACK_USER_TOKEN;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
mock.method(SlackNotifier.prototype, 'poll', async () => {});
mock.method(SessionManager.prototype, 'launch', async () => {
  throw new Error('No agent should be started');
});

const realFetch = globalThis.fetch;
const posted = [];
mock.method(globalThis, 'fetch', async (url, init) => {
  if (!String(url).startsWith('http://slack.test/')) return realFetch(url, init);
  const method = String(url).replace('http://slack.test/api/', '');
  if (method === 'chat.postMessage') {
    posted.push(Object.fromEntries(new URLSearchParams(init.body)));
  }
  const payload =
    method === 'conversations.open'
      ? { ok: true, channel: { id: 'DM' } }
      : { ok: true, ts: `${1_700_000_000 + posted.length}.000100`, channel: 'DM' };
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
});

let app;
let db;
let project;

before(async () => {
  app = await buildServer();
  db = new CerebroDatabase();
  project = db.createProject('MCP Notify Slack', root);
});

beforeEach(() => {
  posted.length = 0;
});

after(async () => {
  db?.close();
  await app?.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

async function until(ready, message) {
  for (let i = 0; i < 300; i += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

function createClassicSession(title = 'Session Classique') {
  const token = `tok-${randomUUID()}`;
  const session = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title,
      status: 'running',
      agentSessionId: `fake-${randomUUID()}`,
    },
    token,
  );
  return { session, token };
}

function callMcpNotify(sessionId, token, args) {
  return app.inject({
    method: 'POST',
    url: `/api/mcp/${sessionId}`,
    headers: { 'x-cerebro-token': token },
    payload: {
      jsonrpc: '2.0',
      id: 'mcp-notify',
      method: 'tools/call',
      params: { name: 'cerebro_notify', arguments: args },
    },
  });
}

function sendStopHook(sessionId, token, agent = 'claude') {
  return app.inject({
    method: 'POST',
    url: `/api/hook/${sessionId}`,
    headers: { 'x-cerebro-token': token },
    payload: { agent, event: 'Stop', payload: {} },
  });
}

test('server/session-notify.ts s’importe dans un processus Node vierge sans charger Fastify', async () => {
  const check = [
    "const mod = await import('./server/session-notify.ts');",
    'const loaded = process.moduleLoadList.join("\\n");',
    'console.log(JSON.stringify({ exports: Object.keys(mod).sort(), fastifyLoaded: /fastify/i.test(loaded) }));',
  ].join(' ');
  const { stdout } = await new Promise((resolve, reject) => {
    execFile(process.execPath, ['--input-type=module', '-e', check], { cwd: process.cwd() }, (error, out) =>
      error ? reject(error) : resolve({ stdout: out }),
    );
  });
  assert.deepEqual(JSON.parse(stdout), {
    exports: ['SESSION_NOTIFY_MAX_LENGTH', 'notifySession'],
    fastifyLoaded: false,
  });
});

test('cerebro_notify avec Slack en session classique : envoi réussi (pending / queued), refus réglages et échec de mise en file', async (t) => {
  const { session, token } = createClassicSession('Classique Slack OK');

  // 1. notify (ask omis) -> envoi en arrière-plan sur Slack.
  const notifyRes = await callMcpNotify(session.id, token, { text: '  Migration terminée avec succès  ' });
  assert.equal(notifyRes.statusCode, 200);
  assert.deepEqual(notifyRes.json().result, {
    content: [
      {
        type: 'text',
        text: "Message en cours d'envoi sur Slack, avec nouvelles tentatives automatiques en cas d'échec passager.",
      },
    ],
  });
  await until(() => posted.length === 1, 'message notify posté sur Slack');
  assert.match(posted[0].text, /Migration terminée avec succès/);

  // 2. ask: true -> marque la question dans l'UI, envoie sur Slack et invite à terminer le tour.
  const askRes = await callMcpNotify(session.id, token, { text: '  Quelle branche déployer ?  ', ask: true });
  assert.equal(askRes.statusCode, 200);
  assert.deepEqual(askRes.json().result, {
    content: [
      {
        type: 'text',
        text: "Question : en cours d'envoi sur Slack, avec nouvelles tentatives automatiques en cas d'échec passager. Termine ton tour maintenant : la réponse arrivera comme prochain message de l'utilisateur.",
      },
    ],
  });
  await until(() => posted.length === 2, 'question ask postée sur Slack');
  assert.match(posted[1].text, /^:question: .*\nQuelle branche déployer \?\n/s);

  assert.equal((await sendStopHook(session.id, token)).statusCode, 204);
  assert.equal(db.getSession(session.id).status, 'waiting');
  assert.equal(db.getSession(session.id).attentionReason, 'Question : Quelle branche déployer ?');

  const hookLines = readFileSync(join(root, 'data', 'hooks.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.event === 'cerebro-notify' && entry.session === session.id);
  assert.deepEqual(
    hookLines.map((entry) => entry.payload),
    [
      { kind: 'notify', text: 'Migration terminée avec succès' },
      { kind: 'ask', text: 'Quelle branche déployer ?' },
    ],
  );

  // 3. Fenêtre 429 (queued: true) sur notify et ask.
  const rateLimited = t.mock.method(SlackNotifier.prototype, 'queueAgentMessage', () => true);
  const queuedNotify = await callMcpNotify(session.id, token, { text: 'En file 429', ask: false });
  assert.deepEqual(queuedNotify.json().result, {
    content: [
      {
        type: 'text',
        text: 'Message en file (limite de débit Slack), envoi automatique dès la fin de la fenêtre.',
      },
    ],
  });
  const queuedAsk = await callMcpNotify(session.id, token, { text: 'Question sous 429 ?', ask: true });
  assert.deepEqual(queuedAsk.json().result, {
    content: [
      {
        type: 'text',
        text: "Question : en file (limite de débit Slack), envoi automatique dès la fin de la fenêtre. Termine ton tour maintenant : la réponse arrivera comme prochain message de l'utilisateur.",
      },
    ],
  });
  rateLimited.mock.restore();

  // 4. Refus par réglages Slack (agentMessagesRefusal) en session classique :
  //    - ask faux -> isError: true avec le motif ;
  //    - ask vrai -> question marquée dans l'interface puis isError: true indiquant Cerebro et de terminer le tour.
  const refusalReason = 'Messages des agents désactivés pour ce projet dans ses réglages Slack';
  const refusedMock = t.mock.method(SlackNotifier.prototype, 'agentMessagesRefusal', () => refusalReason);
  const refusedSession = createClassicSession('Classique Refus');

  const refusedNotify = await callMcpNotify(refusedSession.session.id, refusedSession.token, {
    text: 'Info refusée',
  });
  assert.equal(refusedNotify.json().result.isError, true);
  assert.equal(refusedNotify.json().result.content[0].text, refusalReason);

  const refusedAsk = await callMcpNotify(refusedSession.session.id, refusedSession.token, {
    text: 'Question malgré refus ?',
    ask: true,
  });
  assert.equal(refusedAsk.json().result.isError, true);
  assert.match(refusedAsk.json().result.content[0].text, /Messages des agents désactivés/);
  assert.match(refusedAsk.json().result.content[0].text, /s'affichera dans Cerebro/);
  assert.match(refusedAsk.json().result.content[0].text, /termine ton tour/i);
  assert.equal((await sendStopHook(refusedSession.session.id, refusedSession.token)).statusCode, 204);
  assert.equal(db.getSession(refusedSession.session.id).status, 'waiting');
  assert.equal(db.getSession(refusedSession.session.id).attentionReason, 'Question : Question malgré refus ?');
  refusedMock.mock.restore();

  // 5. Échec immédiat de mise en file (queueAgentMessage lève une erreur) en session classique.
  const failQueueMock = t.mock.method(SlackNotifier.prototype, 'queueAgentMessage', () => {
    throw new Error('Slack hors service');
  });
  const failedSession = createClassicSession('Classique Échec Slack');

  const failedNotify = await callMcpNotify(failedSession.session.id, failedSession.token, {
    text: 'Message perdu',
    ask: false,
  });
  assert.equal(failedNotify.json().result.isError, true);
  assert.equal(failedNotify.json().result.content[0].text, "Impossible d'envoyer le message Slack");

  const failedAsk = await callMcpNotify(failedSession.session.id, failedSession.token, {
    text: 'Question pendant panne ?',
    ask: true,
  });
  assert.equal(failedAsk.json().result.isError, true);
  assert.match(failedAsk.json().result.content[0].text, /Impossible d'envoyer le message Slack/);
  assert.match(failedAsk.json().result.content[0].text, /s'affichera dans Cerebro/);
  assert.match(failedAsk.json().result.content[0].text, /termine ton tour/i);
  assert.equal((await sendStopHook(failedSession.session.id, failedSession.token)).statusCode, 204);
  assert.equal(db.getSession(failedSession.session.id).status, 'waiting');
  assert.equal(db.getSession(failedSession.session.id).attentionReason, 'Question : Question pendant panne ?');
  failQueueMock.mock.restore();
});

test('cerebro_notify avec Slack en session de sous-tâche ([SPEC-PL-9], [SPEC-PL-18]) : succès Slack, refus réglages, échec immédiat et abandon différé notés dans l’historique', async (t) => {
  const sub = working(db, project, { status: 'running' });
  const slackFailureEvents = (taskId = sub.task.id) =>
    db.connection
      .prepare("SELECT text FROM task_events WHERE task_id = ? AND text LIKE 'Le message Slack%'")
      .all(taskId)
      .map((row) => row.text);
  const openSessionQuestions = (taskId = sub.task.id) =>
    db.connection
      .prepare("SELECT * FROM task_questions WHERE task_id = ? AND kind = 'session' AND status = 'open'")
      .all(taskId);

  // 1. Envoi Slack normal en session de sous-tâche (notify puis ask).
  const okNotify = await callMcpNotify(sub.session.id, 'token', { text: 'Étape intermédiaire franchie' });
  assert.equal(okNotify.json().result.isError, undefined);
  assert.match(okNotify.json().result.content[0].text, /^Message en cours d'envoi sur Slack/);
  await until(() => posted.length === 1, 'notify de sous-tâche posté');
  assert.equal(openSessionQuestions().length, 0);

  const okAsk = await callMcpNotify(sub.session.id, 'token', { text: 'Quel schéma SQL ?', ask: true });
  assert.equal(okAsk.json().result.isError, undefined);
  assert.match(okAsk.json().result.content[0].text, /^Question : en cours d'envoi sur Slack.*Termine ton tour/);
  await until(() => posted.length === 2, 'ask de sous-tâche posté');
  assert.equal(openSessionQuestions().length, 1);
  assert.equal(openSessionQuestions()[0].text, 'Quel schéma SQL ?');
  assert.deepEqual(slackFailureEvents(), []);

  // 2. Échec immédiat de mise en file : la question reste enregistrée (succès MCP) et l'échec est noté dans task_events.
  const throwQueue = t.mock.method(SlackNotifier.prototype, 'queueAgentMessage', () => {
    throw new Error('Slack hors service');
  });
  const immediateFailAsk = await callMcpNotify(sub.session.id, 'token', {
    text: 'Quel format CSV ou Parquet ?',
    ask: true,
  });
  assert.equal(immediateFailAsk.json().result.isError, undefined);
  assert.equal(
    immediateFailAsk.json().result.content[0].text,
    'Question enregistrée dans Cerebro : termine ton tour, la réponse sera tapée dans cette session.',
  );
  assert.equal(openSessionQuestions().length, 1);
  assert.equal(openSessionQuestions()[0].text, 'Quel format CSV ou Parquet ?');
  assert.deepEqual(slackFailureEvents(), ['Le message Slack n’a pas pu être envoyé : Slack hors service']);

  // En revanche, un notify ordinaire (ask: false) échoue toujours en isError: true.
  const immediateFailNotify = await callMcpNotify(sub.session.id, 'token', {
    text: 'Contexte pendant panne',
    ask: false,
  });
  assert.equal(immediateFailNotify.json().result.isError, true);
  assert.equal(immediateFailNotify.json().result.content[0].text, "Impossible d'envoyer le message Slack");
  throwQueue.mock.restore();

  // 3. Abandon différé après reprises épuisées (onGivenUp) : noté dans l'historique de la tâche.
  const deferredGiveUp = t.mock.method(
    SlackNotifier.prototype,
    'queueAgentMessage',
    (_sessionId, _kind, _text, onGivenUp) => {
      queueMicrotask(() => onGivenUp(new Error('channel_not_found')));
      return false;
    },
  );
  const deferredAsk = await callMcpNotify(sub.session.id, 'token', { text: 'Et la rétention ?', ask: true });
  assert.equal(deferredAsk.json().result.isError, undefined);
  assert.match(deferredAsk.json().result.content[0].text, /^Question : en cours d'envoi sur Slack/);
  await until(() => slackFailureEvents().length === 2, 'abandon différé noté dans task_events');
  assert.equal(slackFailureEvents()[1], 'Le message Slack n’a pas pu être envoyé : channel_not_found');
  assert.equal(openSessionQuestions().length, 1);
  assert.equal(openSessionQuestions()[0].text, 'Et la rétention ?');
  deferredGiveUp.mock.restore();

  // 4. Messages des agents désactivés dans les réglages Slack : ask réussit sans noter d'échec dans l'historique.
  const settingsRefusal = t.mock.method(
    SlackNotifier.prototype,
    'agentMessagesRefusal',
    () => 'Messages des agents désactivés dans les réglages Slack de Cerebro',
  );
  const eventsBeforeRefusal = slackFailureEvents().length;
  const settingOffAsk = await callMcpNotify(sub.session.id, 'token', {
    text: 'Dernière validation ?',
    ask: true,
  });
  assert.equal(settingOffAsk.json().result.isError, undefined);
  assert.equal(
    settingOffAsk.json().result.content[0].text,
    'Question enregistrée dans Cerebro : termine ton tour, la réponse sera tapée dans cette session.',
  );
  assert.equal(openSessionQuestions()[0].text, 'Dernière validation ?');
  assert.equal(slackFailureEvents().length, eventsBeforeRefusal, 'un réglage désactivé ne note aucun échec Slack');

  const settingOffNotify = await callMcpNotify(sub.session.id, 'token', {
    text: 'Message simple refusé',
    ask: false,
  });
  assert.equal(settingOffNotify.json().result.isError, true);
  assert.match(settingOffNotify.json().result.content[0].text, /Messages des agents désactivés/);
  settingsRefusal.mock.restore();
});
