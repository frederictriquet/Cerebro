import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test, mock } from 'node:test';
const root = mkdtempSync(join(tmpdir(), 'cerebro-notify-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
process.env.CEREBRO_SLACK_TOKEN = 'test';
process.env.CEREBRO_SLACK_USER = 'test';
const { CerebroDatabase } = await import('../server/db.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { SlackNotifier } = await import('../server/slack.ts');
const db = new CerebroDatabase(':memory:');
const manager = new SessionManager(db, createServices(db));
const peers = { ready: Promise.resolve(), owns: () => true, setSlackPoster: () => {} };
const notifier = new SlackNotifier(manager, db, peers);
const project = db.createProject('Demo', root);
const posted = [];
let replies = [];
mock.method(notifier, 'slackApi', async (method, body) => {
  if (method === 'chat.postMessage') posted.push(body);
  if (method === 'conversations.open') return { ok: true, channel: { id: 'DM' } };
  if (method === 'conversations.replies') return { ok: true, messages: replies, has_more: false };
  return { ok: true, ts: String(Date.now()), channel: 'DM' };
});
mock.method(manager, 'screenText', () => ['screen']);
notifier.updateSettings({ idle: true, waiting: true, delaySeconds: 0.02 });
function session(id) {
  const s = db.createSession(
    {
      id,
      projectId: project.id,
      agent: 'codex',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: id,
      status: 'running',
      agentSessionId: id,
    },
    'token',
  );
  notifier.onSessionEvent({ type: 'session', session: s });
  return s;
}
const wait = () => new Promise((r) => setTimeout(r, 70));
after(() => {
  notifier.stop();
  mock.restoreAll();
  db.close();
  rmSync(root, { recursive: true, force: true });
});
test('already relayed turn ends are not duplicated by automatic alerts', async () => {
  session('relay');
  notifier.threads.set('relay', {
    channel: 'DM',
    ts: '1',
    lastTs: '1',
    kind: 'notify',
    createdAt: Date.now(),
    polledAt: 0,
    answered: false,
    awaitingReply: true,
    skipTurnEnd: false,
    moreTurns: false,
    questions: null,
  });
  const n = posted.length;
  manager.setReliableState('relay', 'idle', 'Tour terminé');
  manager.reportTurnComplete('relay', 'Réponse du tour');
  await wait();
  assert.equal(posted.length, n + 1);
  assert.equal(posted.at(-1).thread_ts, '1');
  assert.match(posted.at(-1).text, /Réponse du tour/);
});
test('a reply typed in the notification thread of a session reaches it, and the next turn end is relayed in that thread', async () => {
  // [SPEC-SL-1] The DM is no longer read, but the replies in a session thread are still typed into the session and
  // arm the report of its next turn end into the same thread.
  session('threaded');
  db.updateSession('threaded', { status: 'idle' });
  const thread = {
    channel: 'DM',
    ts: '10',
    lastTs: '10',
    kind: 'notify',
    createdAt: Date.now(),
    polledAt: 0,
    answered: false,
    awaitingReply: false,
    skipTurnEnd: false,
    moreTurns: false,
    questions: null,
  };
  notifier.threads.set('threaded', thread);
  const typed = [];
  const write = mock.method(manager, 'writeInput', (sessionId, data) => {
    typed.push({ sessionId, data });
    return true;
  });
  try {
    replies = [{ ts: '11', text: 'vas-y', user: 'test' }];
    await notifier.poller.pollThread('threaded', thread);
    assert.deepEqual(
      typed,
      [
        { sessionId: 'threaded', data: 'vas-y' },
        { sessionId: 'threaded', data: '\r' },
      ],
      'the reply is typed, then sent',
    );
    assert.equal(thread.awaitingReply, true);
    const n = posted.length;
    db.updateSession('threaded', { status: 'running' });
    manager.setReliableState('threaded', 'idle', 'Tour terminé');
    manager.reportTurnComplete('threaded', 'Réponse à la réponse');
    await wait();
    assert.equal(posted.length, n + 1);
    assert.equal(posted.at(-1).thread_ts, '10', 'the turn end is reported in the thread of the reply');
    assert.match(posted.at(-1).text, /Réponse à la réponse/);
  } finally {
    write.mock.restore();
    replies = [];
    notifier.threads.delete('threaded');
  }
});
test('simultaneous custom result and automatic alert deduplicate without losing extra context', async () => {
  session('custom');
  const n = posted.length;
  manager.setReliableState('custom', 'idle', 'Tour terminé');
  await notifier.agentMessage('custom', 'notify', 'Contexte supplémentaire');
  await wait();
  assert.equal(posted.length, n + 1);
  assert.match(posted.at(-1).text, /Contexte supplémentaire/);
});
test('unanswered semantic question keeps its thread and is not treated as task completion', async () => {
  session('question');
  const task = db.createTask(project.id, 'open', null);
  db.updateTask(task.id, { status: 'started', sessionId: 'question' });
  const n = posted.length;
  manager.markAsked('question', 'Quel choix ?');
  await notifier.agentMessage('question', 'ask', 'Quel choix ?');
  manager.setReliableState('question', 'idle', 'Tour terminé');
  manager.reportTurnComplete('question', null);
  await wait();
  assert.equal(posted.length, n + 1);
  assert.equal(db.getSession('question').status, 'waiting');
  assert.equal(db.getTask(task.id).status, 'started');
  assert.equal(notifier.threads.get('question').kind, 'ask');
});
test('viewed results and disabled settings cancel automatic notifications; durations stay factual', async () => {
  session('seen');
  const n = posted.length;
  manager.setReliableState('seen', 'idle', 'Tour terminé');
  manager.seen('seen');
  await wait();
  assert.equal(posted.length, n);
  notifier.updateSettings({ idle: false, waiting: false });
  session('disabled');
  manager.setReliableState('disabled', 'idle', 'Tour terminé');
  await wait();
  assert.equal(posted.length, n);
  notifier.updateSettings({ idle: true, waiting: true });
  session('duration');
  db.connection
    .prepare('UPDATE notification_turns SET started_at=? WHERE session_id=?')
    .run(Date.now() - 2100, 'duration');
  manager.setReliableState('duration', 'idle', 'Tour terminé');
  await wait();
  assert.equal(posted.length, n + 1);
  assert.match(posted.at(-1).text, /durée du tour : 2 s/);
});
test('known operation success/failure uses no model, preserves question threads and deduplicates persistence', async () => {
  const base = {
    projectId: project.id,
    sessionId: 'question',
    kind: 'command',
    summary: 'Vérification échouée, code 3',
    startedAt: Date.now() - 3000,
    finishedAt: Date.now(),
  };
  let n = posted.length;
  const questionThread = notifier.threads.get('question');
  notifier.operations.record({ ...base, id: 'failed', ok: false });
  await notifier.operations.deliver('failed');
  await notifier.operations.deliver('failed');
  await wait();
  assert.equal(posted.length, n + 1);
  assert.equal(posted.at(-1).thread_ts, questionThread.ts);
  assert.equal(notifier.threads.get('question'), questionThread);
  notifier.operations.record({ ...base, id: 'seen-operation', ok: true });
  notifier.operations.seen('seen-operation');
  await notifier.operations.deliver('seen-operation');
  await wait();
  assert.equal(posted.length, n + 1);
  notifier.updateSettings({ idle: false });
  notifier.operations.record({ ...base, id: 'disabled-operation', ok: true });
  await notifier.operations.deliver('disabled-operation');
  assert.equal(posted.length, n + 1);
  assert.ok(notifier.operations.get('failed').notifiedAt);
  assert.equal(db.getSession('question').status, 'waiting');
});
test('notification persistence survives notifier recreation without re-sending acknowledged results', async () => {
  const { OperationResults } = await import('../server/operation-results.ts');
  const results = new OperationResults(db);
  const sent = [];
  results.wanted = () => true;
  results.delay = () => 0;
  results.send = async (result) => {
    sent.push(result.id);
    return true;
  };
  results.restore();
  await wait();
  assert.ok(!sent.includes('failed'));
  assert.ok(!sent.includes('seen-operation'));
  results.close();
});

test('operation results acknowledge only confirmed sends and leave skipped or failed sends retryable', async () => {
  const { OperationResults } = await import('../server/operation-results.ts');
  const localDb = new CerebroDatabase(':memory:');
  const results = new OperationResults(localDb);
  results.wanted = () => true;
  results.delay = () => 60_000;
  const id = 'council:pending';
  try {
    results.record({
      id,
      projectId: null,
      sessionId: null,
      kind: 'council',
      ok: true,
      summary: 'Résultat local',
      startedAt: Date.now() - 1000,
      finishedAt: Date.now(),
    });
    await results.deliver(id);
    assert.equal(results.get(id).notifiedAt, null);
    results.send = async () => false;
    await results.deliver(id);
    assert.equal(results.get(id).notifiedAt, null);
    results.send = async () => {
      throw new Error('Échec Slack');
    };
    await assert.rejects(results.deliver(id), /Échec Slack/);
    assert.equal(results.get(id).notifiedAt, null);
    let sent = 0;
    results.send = async () => {
      sent++;
      return true;
    };
    await Promise.all([results.deliver(id), results.deliver(id)]);
    assert.ok(results.get(id).notifiedAt);
    assert.equal(sent, 1);
    await results.deliver(id);
    assert.equal(sent, 1);
  } finally {
    results.close();
    localDb.close();
  }
});

test('an operation skipped for another project owner stays pending until an actual post', async (t) => {
  notifier.updateSettings({ idle: true });
  let local = false;
  t.mock.method(peers, 'owns', () => local);
  const id = 'pending-owner';
  const n = posted.length;
  notifier.operations.record({
    id,
    projectId: project.id,
    sessionId: null,
    kind: 'command',
    ok: true,
    summary: 'Commande terminée',
    startedAt: Date.now() - 1000,
    finishedAt: Date.now(),
  });
  await notifier.operations.deliver(id);
  assert.equal(posted.length, n);
  assert.equal(notifier.operations.get(id).notifiedAt, null);
  local = true;
  await notifier.operations.deliver(id);
  assert.equal(posted.length, n + 1);
  assert.ok(notifier.operations.get(id).notifiedAt);
});

test('[SPEC-SL-2] the results set aside while another machine held the lead are sent once, when this machine takes it', async (t) => {
  notifier.updateSettings({ idle: true });
  let local = false;
  t.mock.method(peers, 'owns', () => local);
  const other = db.createProject('Other', root);
  const result = (id, over = {}) => ({
    id,
    projectId: project.id,
    sessionId: null,
    kind: 'command',
    ok: true,
    summary: `Résultat ${id}`,
    startedAt: Date.now() - 1000,
    finishedAt: Date.now(),
    ...over,
  });
  const n = posted.length;
  const day = 86_400_000;
  notifier.operations.record(result('lead-set-aside'));
  notifier.operations.record(result('lead-set-aside-seen'));
  notifier.operations.record(result('lead-set-aside-old', { finishedAt: Date.now() - day - 60_000 }));
  notifier.operations.record(result('lead-set-aside-other', { projectId: other.id }));
  // The delay passes while another machine holds the lead: nothing is posted, nothing is acknowledged.
  await wait();
  assert.equal(posted.length, n);
  for (const id of ['lead-set-aside', 'lead-set-aside-seen', 'lead-set-aside-old', 'lead-set-aside-other'])
    assert.equal(notifier.operations.get(id).notifiedAt, null, id);
  notifier.operations.seen('lead-set-aside-seen');

  // This machine takes the lead of the project: its results of the last 24 hours that nobody saw are sent, once.
  local = true;
  peers.onLead(project.id);
  await wait();
  assert.equal(posted.length, n + 1);
  assert.match(posted.at(-1).text, /Résultat lead-set-aside\b(?!-)/);
  assert.ok(notifier.operations.get('lead-set-aside').notifiedAt);
  for (const id of ['lead-set-aside-seen', 'lead-set-aside-old', 'lead-set-aside-other'])
    assert.equal(notifier.operations.get(id).notifiedAt, null, `${id} stays as it was`);

  // The next takeover finds nothing to send again.
  peers.onLead(project.id);
  await wait();
  assert.equal(posted.length, n + 1);
});

test('an operation seen during peer coordination is not acknowledged as sent', async () => {
  const previous = peers.ready;
  const ready = Promise.withResolvers();
  peers.ready = ready.promise;
  const id = 'seen-during-coordination';
  const n = posted.length;
  try {
    notifier.operations.record({
      id,
      projectId: project.id,
      sessionId: null,
      kind: 'command',
      ok: true,
      summary: 'Résultat consulté',
      startedAt: Date.now() - 1000,
      finishedAt: Date.now(),
    });
    const delivery = notifier.operations.deliver(id);
    notifier.operations.seen(id);
    ready.resolve();
    await delivery;
    assert.equal(posted.length, n);
    assert.ok(notifier.operations.get(id).seenAt);
    assert.equal(notifier.operations.get(id).notifiedAt, null);
  } finally {
    ready.resolve();
    peers.ready = previous;
  }
});
test('a resumed turn drops the previous end-of-turn reason', () => {
  session('resumed');
  manager.setReliableState('resumed', 'idle', 'Tour terminé');
  manager.setRunning('resumed');
  const s = db.getSession('resumed');
  assert.equal(s.status, 'running');
  assert.equal(s.attentionReason, null);
  assert.equal(s.attention, false);
});
test('each new attention state of a turn is notified, a repeated signal is not', async () => {
  session('permissions');
  const n = posted.length;
  manager.setReliableState('permissions', 'waiting', 'Autoriser la commande ?');
  await wait();
  assert.equal(posted.length, n + 1);
  manager.seen('permissions');
  manager.setReliableState('permissions', 'waiting', 'Autoriser la commande ?');
  await wait();
  assert.equal(posted.length, n + 1);
  manager.setRunning('permissions');
  manager.setReliableState('permissions', 'waiting', 'Autoriser la commande ?');
  await wait();
  assert.equal(posted.length, n + 2);
  assert.match(posted.at(-1).text, /En attente/);
  manager.setRunning('permissions');
  manager.setReliableState('permissions', 'idle', 'Tour terminé');
  await wait();
  assert.equal(posted.length, n + 3);
  assert.match(posted.at(-1).text, /Tour terminé/);
});
test('a state change during a slow Slack send does not swallow the next alert', async () => {
  session('slow');
  const n = posted.length;
  const inFlight = Promise.withResolvers();
  const sending = Promise.withResolvers();
  const previous = notifier.slackApi;
  notifier.slackApi = async function (method, body) {
    if (method === 'chat.postMessage' && /En attente/.test(body.text)) {
      sending.resolve();
      await inFlight.promise;
    }
    return previous.call(this, method, body);
  };
  try {
    manager.setReliableState('slow', 'waiting', 'Autoriser la commande ?');
    await Promise.race([sending.promise, wait().then(() => assert.fail('alerte « En attente » non envoyée'))]);
    // Permission validated in the terminal and turn finished before Slack answers.
    manager.setRunning('slow');
    manager.setReliableState('slow', 'idle', 'Tour terminé');
    await wait();
    inFlight.resolve();
    await wait();
  } finally {
    inFlight.resolve();
    notifier.slackApi = previous;
  }
  assert.equal(posted.length, n + 2);
  assert.match(posted.at(-2).text, /En attente/);
  assert.match(posted.at(-1).text, /Tour terminé/);
  assert.equal(
    db.connection.prepare('SELECT automatic_status FROM notification_turns WHERE session_id=?').get('slow')
      .automatic_status,
    'idle',
  );
});
test('a long operation summary is split under the Slack message limit', async () => {
  notifier.updateSettings({ idle: true, waiting: true });
  const id = 'long-operation';
  const n = posted.length;
  const summary = 'x & y\n'.repeat(834).slice(0, 5000);
  notifier.operations.record({
    id,
    projectId: project.id,
    sessionId: null,
    kind: 'command',
    ok: false,
    summary,
    startedAt: Date.now() - 1000,
    finishedAt: Date.now(),
  });
  await notifier.operations.deliver(id);
  const chunks = posted.slice(n);
  assert.ok(chunks.length > 1, 'le résultat échappé dépasse un seul message');
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 4000, `message de ${chunk.text.length} caractères`);
    assert.equal(chunk.channel, 'DM');
  }
  const text = chunks.map((chunk) => chunk.text).join('\n');
  assert.match(text, /^:x: \*Demo\* — command : x &amp; y/);
  assert.match(text, /Durée : 1 s/);
  assert.match(text, /Ouvrir dans Cerebro>$/);
  assert.ok(notifier.operations.get(id).notifiedAt);
});
test('a retried operation message resumes at the chunk that failed instead of reposting the first ones', async () => {
  notifier.updateSettings({ idle: true, waiting: true });
  const id = 'retried-chunks';
  const n = posted.length;
  const summary = '<a> && <b>\n'.repeat(150);
  const previous = notifier.slackApi;
  let calls = 0;
  notifier.slackApi = async function (method, body) {
    if (method === 'chat.postMessage' && ++calls === 2) throw new Error('Slack 429');
    return previous.call(this, method, body);
  };
  try {
    notifier.operations.record({
      id,
      projectId: project.id,
      sessionId: null,
      kind: 'command',
      ok: false,
      summary,
      startedAt: Date.now() - 1000,
      finishedAt: Date.now(),
    });
    await assert.rejects(notifier.operations.deliver(id), /429/);
    assert.equal(posted.length, n + 1, 'seul le premier morceau est parti');
    assert.equal(notifier.operations.get(id).notifiedAt, null);
    await notifier.operations.deliver(id);
  } finally {
    notifier.slackApi = previous;
  }
  const chunks = posted.slice(n).map((chunk) => chunk.text);
  assert.equal(chunks.length, 2, 'le premier morceau n’est pas reposté');
  assert.notEqual(chunks[0], chunks[1]);
  assert.match(chunks[0], /^:x: \*Demo\* — command : &lt;a&gt; &amp;&amp; &lt;b&gt;/);
  assert.match(chunks[1], /Ouvrir dans Cerebro>$/);
  assert.ok(notifier.operations.get(id).notifiedAt);
});
