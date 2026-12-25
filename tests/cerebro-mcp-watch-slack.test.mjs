import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';

// CEREBRO_SLACK_USER_TOKEN défini avant l'import de server/config.ts pour activer SLACK_WATCH_ENABLED sur /api/mcp/:id.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-mcp-watch-slack-'));
process.env.HOME = root;
process.env.CODEX_HOME = join(root, 'codex');
process.env.CEREBRO_DATA_DIR = join(root, 'data');
process.env.CEREBRO_BIND_TOKEN = 'browser-token';
process.env.CEREBRO_SKIP_AGENT_HOOKS = '1';
process.env.TZ = 'UTC';
delete process.env.CEREBRO_SLACK_TOKEN;
process.env.CEREBRO_SLACK_USER = 'UFRED';
process.env.CEREBRO_SLACK_USER_TOKEN = 'xoxp-test-user-token';
process.env.CEREBRO_SLACK_API_URL = 'http://slack.test/api';
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const { MAX_WATCHES_PER_SESSION } = await import('../server/slack.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { describeSlackWatch } = await import('../server/cerebro-mcp.ts');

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
mock.method(globalThis, 'fetch', async (url, init) => {
  if (!String(url).startsWith('http://slack.test/')) return realFetch(url, init);
  return new Response(JSON.stringify({ ok: true, messages: [], has_more: false }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
});

let app;
let db;
let project;
let session;
let otherSession;
const TOKEN = 'mcp-slack-watch-token';
const OTHER_TOKEN = 'mcp-slack-watch-other-token';

before(async () => {
  app = await buildServer();
  db = new CerebroDatabase();
  project = db.createProject('MCP Watch Slack', root);
  session = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Session Slack Watch',
      status: 'idle',
      agentSessionId: 'fake-slack-watch',
    },
    TOKEN,
  );
  otherSession = db.createSession(
    {
      id: randomUUID(),
      projectId: project.id,
      agent: 'codex',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: 'Autre Session Slack Watch',
      status: 'idle',
      agentSessionId: 'fake-slack-watch-other',
    },
    OTHER_TOKEN,
  );
});

after(async () => {
  db?.close();
  await app?.close();
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

function callSlackWatch(args, { sessionId = session.id, token = TOKEN } = {}) {
  return app.inject({
    method: 'POST',
    url: `/api/mcp/${sessionId}`,
    headers: { 'x-cerebro-token': token },
    payload: {
      jsonrpc: '2.0',
      id: 'mcp-watch-slack',
      method: 'tools/call',
      params: { name: 'cerebro_watch', arguments: { target: 'slack', ...args } },
    },
  });
}

function savedWatches() {
  return JSON.parse(readFileSync(join(root, 'data', 'slack-state.json'), 'utf8')).watches;
}

async function listViaApi(sessionId = session.id, token = TOKEN) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/slack-watch/${sessionId}`,
    headers: { 'x-cerebro-token': token },
  });
  return res.json().watches;
}

test('cerebro_watch slack configuré : permalien (fil, réponse, canal), channel + threadTs, list, remove (permalien, id, thread_ts, canal), diffusion WebSocket et WatchError', async (t) => {
  await app.ready();
  const wsMessages = [];
  let wsWaiters = [];
  const socket = await app.injectWS(
    '/ws/events',
    { headers: { authorization: 'Bearer browser-token' } },
    {
      onInit: (ws) =>
        ws.on('message', (data) => {
          const parsed = JSON.parse(data.toString());
          wsMessages.push(parsed);
          const remaining = [];
          for (const waiter of wsWaiters) {
            if (waiter.predicate(parsed)) waiter.resolve(parsed);
            else remaining.push(waiter);
          }
          wsWaiters = remaining;
        }),
    },
  );
  t.after(() => socket.terminate());

  const waitForWs = (fromIndex, predicate) => {
    const existing = wsMessages.slice(fromIndex).find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      wsWaiters.push({ predicate, resolve });
    });
  };
  await waitForWs(0, (msg) => msg.type === 'snapshot');

  // 1. list initial à vide.
  const emptyList = await callSlackWatch({ action: 'list' });
  assert.equal(emptyList.statusCode, 200);
  assert.deepEqual(emptyList.json().result, {
    content: [{ type: 'text', text: 'Aucune surveillance Slack pour cette session.' }],
  });

  // 2. add depuis un permalien de message, avec label, deliver et since + renouvellement via un permalien de réponse du même fil.
  let mark = wsMessages.length;
  const threadMessageLink = 'https://atelier.slack.com/archives/C0ATELIER01/p1700000000000100';
  const threadReplyLink =
    'https://atelier.slack.com/archives/C0ATELIER01/p1700000500000200?thread_ts=1700000000.000100&cid=C0ATELIER01';

  const addedThread = await callSlackWatch({
    action: 'add',
    permalink: `  ${threadMessageLink}  `,
    label: '  Objectif G54  ',
    deliver: ['notify', 'inject'],
    since: '1699999000.000000',
  });
  assert.equal(addedThread.statusCode, 200);
  assert.equal(addedThread.json().result.isError, undefined);
  await waitForWs(mark, (msg) => msg.type === 'slack-watches');
  let [threadWatch] = await listViaApi();
  assert.equal(threadWatch.channel, 'C0ATELIER01');
  assert.equal(threadWatch.threadTs, '1700000000.000100');
  assert.equal(threadWatch.label, 'Objectif G54');
  assert.deepEqual(threadWatch.deliver, ['inject', 'notify']);
  assert.equal(threadWatch.lastTs, '1699999000.000000');
  assert.equal(addedThread.json().result.content[0].text, `Surveillance ajoutée : ${describeSlackWatch(threadWatch)}`);
  assert.match(
    addedThread.json().result.content[0].text,
    /^Surveillance ajoutée : \w{8} {2}fil C0ATELIER01 1700000000\.000100 « Objectif G54 » remise inject,notify, jusqu'au /,
  );

  // Le permalien d'une réponse dans ce fil renouvelle la même surveillance et recule lastTs si since est antérieur.
  const renewedThread = await callSlackWatch({
    action: 'add',
    permalink: threadReplyLink,
    since: '1690000000.000000',
  });
  assert.equal(renewedThread.json().result.isError, undefined);
  [threadWatch] = await listViaApi();
  assert.equal(threadWatch.lastTs, '1690000000.000000');
  assert.equal(
    renewedThread.json().result.content[0].text,
    `Surveillance renouvelée : ${describeSlackWatch(threadWatch)}`,
  );

  // 3. add depuis un permalien de canal seul (threadTs null : niveau principal).
  const channelLink = 'https://app.slack.com/archives/D012ABC';
  const addedChannelByLink = await callSlackWatch({ action: 'add', permalink: channelLink });
  assert.equal(addedChannelByLink.json().result.isError, undefined);
  assert.match(addedChannelByLink.json().result.content[0].text, /^Surveillance ajoutée : \w{8} {2}canal D012ABC,/);

  // 4. add par channel + threadTs (fil privé) et par channel + threadTs: null / omis (niveau principal).
  const addedByChannelThread = await callSlackWatch({
    action: 'add',
    channel: 'G0PRIV01',
    threadTs: '1700000100.000300',
    label: 'Fil privé',
  });
  assert.equal(addedByChannelThread.json().result.isError, undefined);
  assert.match(
    addedByChannelThread.json().result.content[0].text,
    /^Surveillance ajoutée : \w{8} {2}fil G0PRIV01 1700000100\.000300 « Fil privé »,/,
  );

  const addedTopChannel = await callSlackWatch({
    action: 'add',
    channel: 'C0ATELIER01',
    threadTs: null,
    label: 'Niveau principal',
  });
  assert.equal(addedTopChannel.json().result.isError, undefined);
  assert.match(
    addedTopChannel.json().result.content[0].text,
    /^Surveillance ajoutée : \w{8} {2}canal C0ATELIER01 « Niveau principal »,/,
  );

  // 5. list et isolation entre sessions + persistance slack-state.json.
  const allFour = await listViaApi();
  assert.equal(allFour.length, 4);
  assert.deepEqual(savedWatches()[session.id], allFour);

  const listed = await callSlackWatch({ action: 'list' });
  assert.equal(listed.json().result.isError, undefined);
  assert.equal(listed.json().result.content[0].text, allFour.map(describeSlackWatch).join('\n'));

  const otherListed = await callSlackWatch({ action: 'list' }, { sessionId: otherSession.id, token: OTHER_TOKEN });
  assert.equal(otherListed.json().result.content[0].text, 'Aucune surveillance Slack pour cette session.');
  const otherRemove = await callSlackWatch(
    { action: 'remove', ref: allFour[0].id },
    { sessionId: otherSession.id, token: OTHER_TOKEN },
  );
  assert.equal(otherRemove.json().result.isError, true);
  assert.equal(otherRemove.json().result.content[0].text, 'Surveillance introuvable pour cette session');

  // 6. remove :
  // - permalien de réponse passé dans ref -> réduit à son thread_ts (1700000000.000100), sans toucher le canal C0ATELIER01 ;
  // - permalien de canal passé dans ref -> réduit à son canal (D012ABC) ;
  // - permalien passé dans permalink -> réduit à son thread_ts (1700000100.000300) ;
  // - identifiant de surveillance passé dans ref -> retire la dernière surveillance.
  mark = wsMessages.length;
  const removedByReplyPermalink = await callSlackWatch({
    action: 'remove',
    ref: 'https://atelier.slack.com/archives/C0ATELIER01/p1700000999000999?thread_ts=1700000000.000100',
  });
  assert.equal(removedByReplyPermalink.json().result.isError, undefined);
  assert.equal(
    removedByReplyPermalink.json().result.content[0].text,
    `Surveillance retirée : ${describeSlackWatch(allFour[0])}`,
  );
  await waitForWs(mark, (msg) => msg.type === 'slack-watches');
  assert.equal((await listViaApi()).length, 3, 'la surveillance de niveau principal C0ATELIER01 reste présente');

  const removedByChannelPermalink = await callSlackWatch({ action: 'remove', ref: channelLink });
  assert.equal(removedByChannelPermalink.json().result.isError, undefined);
  assert.equal(
    removedByChannelPermalink.json().result.content[0].text,
    `Surveillance retirée : ${describeSlackWatch(allFour[1])}`,
  );

  const removedByPermalinkParam = await callSlackWatch({
    action: 'remove',
    permalink: 'https://atelier.slack.com/archives/G0PRIV01/p1700000100000300',
  });
  assert.equal(removedByPermalinkParam.json().result.isError, undefined);
  assert.equal(
    removedByPermalinkParam.json().result.content[0].text,
    `Surveillance retirée : ${describeSlackWatch(allFour[2])}`,
  );

  const removedById = await callSlackWatch({ action: 'remove', ref: allFour[3].id });
  assert.equal(removedById.json().result.isError, undefined);
  assert.equal(removedById.json().result.content[0].text, `Surveillance retirée : ${describeSlackWatch(allFour[3])}`);

  assert.equal(
    (await callSlackWatch({ action: 'list' })).json().result.content[0].text,
    'Aucune surveillance Slack pour cette session.',
  );
  assert.equal(savedWatches()[session.id], undefined);

  const removeMissing = await callSlackWatch({ action: 'remove', ref: allFour[0].id });
  assert.equal(removeMissing.json().result.isError, true);
  assert.equal(removeMissing.json().result.content[0].text, 'Surveillance introuvable pour cette session');

  // 7. WatchError (permalien invalide, validation watchRequestFrom, plafond 50 surveillances) -> isError: true.
  for (const [badWatchArgs, pattern] of [
    [{ action: 'add', permalink: 'https://example.com/archives/C0ATELIER01/p1700000000000100' }, /Lien Slack attendu/],
    [{ action: 'add', permalink: 'C0ATELIER01' }, /Lien Slack attendu/],
    [{ action: 'remove', permalink: 'https://example.com/not-slack' }, /Lien Slack attendu/],
    [{ action: 'add', channel: 'general' }, /Canal Slack invalide/],
    [{ action: 'add', channel: 'C0ATELIER01', threadTs: 'hier' }, /threadTs invalide/],
    [{ action: 'add', channel: 'C0ATELIER01', since: 'maintenant' }, /since invalide/],
    [{ action: 'add', channel: 'C0ATELIER01', deliver: [] }, /deliver invalide/],
    [{ action: 'add', channel: 'C0ATELIER01', label: 'x'.repeat(201) }, /Libellé invalide/],
  ]) {
    const res = await callSlackWatch(badWatchArgs);
    assert.equal(res.statusCode, 200, JSON.stringify(badWatchArgs));
    assert.equal(res.json().error, undefined, JSON.stringify(badWatchArgs));
    assert.equal(res.json().result.isError, true, JSON.stringify(badWatchArgs));
    assert.match(res.json().result.content[0].text, pattern, JSON.stringify(badWatchArgs));
  }

  // Plafond MAX_WATCHES_PER_SESSION (409 WatchError) -> isError: true.
  const addedIds = [];
  for (let i = 0; i < MAX_WATCHES_PER_SESSION; i += 1) {
    const res = await callSlackWatch({
      action: 'add',
      channel: 'C0ATELIER01',
      threadTs: `1700001000.${String(i).padStart(6, '0')}`,
    });
    assert.equal(res.json().result.isError, undefined);
    addedIds.push(/^Surveillance ajoutée : (\w+)/.exec(res.json().result.content[0].text)[1]);
  }
  const overLimit = await callSlackWatch({
    action: 'add',
    channel: 'C0ATELIER01',
    threadTs: '1700009999.000000',
  });
  assert.equal(overLimit.json().result.isError, true);
  assert.match(overLimit.json().result.content[0].text, /Au plus 50 surveillances par session/);
  for (const id of addedIds) {
    await callSlackWatch({ action: 'remove', ref: id });
  }
});
