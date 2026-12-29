import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-BR-5] to [SPEC-BR-10]: a report reaches the one correction session of the Cerebro project.
const root = mkdtempSync(join(tmpdir(), 'cerebro-bug-reports-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
const cerebro = join(root, 'cerebro');
mkdirSync(cerebro);
symlinkSync(cerebro, join(root, 'lien'));

const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { buildServer } = await import('../server/index.ts');
const { bugReportMessage, parseBugReport, parseBugReportResult, parseBugReportTarget, reportedUrl } =
  await import('../shared/bug-report.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
// The sessions of these tests are rows without a terminal. `outcome` says how the next launches end.
const typed = [];
const launches = [];
let linkDown = false;
let outcome = { resume: 'running', create: 'running' };
mock.method(SessionManager.prototype, 'writeInput', function (id, data) {
  if (linkDown) return false;
  typed.push({ id, data });
  // As the real one does: Enter starts a turn.
  if (data === '\r') this.setRunning(id);
  return true;
});
mock.method(SessionManager.prototype, 'launch', async function (project, options) {
  const { agent, mode, tuning, prompt, title, existingId = null, resumeSessionId = null } = options;
  const kind = existingId === null ? 'create' : 'resume';
  launches.push({ kind, prompt, title, existingId, resumeSessionId });
  if (outcome[kind] === 'throw') throw new Error(`${kind} impossible`);
  const status = outcome[kind];
  const ended = status === 'exited' ? { exitCode: 1 } : {};
  if (existingId !== null) return this.db.updateSession(existingId, { status, ...ended });
  const id = randomUUID();
  this.db.createSession(
    { id, projectId: project.id, agent, mode, ...tuning, prompt, title, status, agentSessionId: `agent-${id}` },
    'token',
  );
  return this.db.updateSession(id, { status, ...ended });
});
after(() => {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
});

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

/** The SessionManager of the last server, to end a turn or a session as the agent does: with its event. */
let manager = null;
const remember = (created) => {
  manager = created;
};
const start = SessionManager.prototype.initialize;
mock.method(SessionManager.prototype, 'initialize', function () {
  remember(this);
  return keepSessions ? Promise.resolve() : start.call(this);
});
// A restart finds the sessions as they were: their holder survives the server.
let keepSessions = false;

const build = (bugReports) =>
  buildServer({ bugReports: { root: cerebro, launchCheckMs: 0, retryMs: 20, ...bugReports } });

async function serve(t, { projectPath = cerebro, ...bugReports } = {}) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `cerebro.db${suffix}`), { force: true });
  typed.length = 0;
  launches.length = 0;
  linkDown = false;
  keepSessions = false;
  outcome = { resume: 'running', create: 'running' };
  let app = await build(bugReports);
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  const project = projectPath === null ? null : db.createProject('Cerebro', projectPath, 'shared');
  const target = async () => (await app.inject({ method: 'GET', url: '/api/bug-reports' })).json();
  const report = (fields = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/bug-reports',
      payload: { url: 'http://localhost:4317/#/git', text: 'Bouton grisé', screenshot: null, images: [], ...fields },
    });
  const upload = async (id = project.id) => {
    const reply = await app.inject({
      method: 'POST',
      url: `/api/projects/${id}/attachments`,
      headers: { 'content-type': 'image/png' },
      payload: PNG,
    });
    assert.equal(reply.statusCode, 201);
    return reply.json().path;
  };
  const restart = async (whileDown = () => {}) => {
    await app.close();
    whileDown();
    keepSessions = true;
    app = await build(bugReports);
    await app.ready();
  };
  return { app, db, project, target, report, upload, restart };
}

/** The descriptions of the reports typed so far, one list per message. */
const typedReports = () =>
  typed
    .filter(({ data }) => data !== '\r')
    .map(({ data }) => [...data.matchAll(/Description :\n(.*)/g)].map((m) => m[1]));
const until = async (condition, what) => {
  const deadline = Date.now() + 5_000;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, `never: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
/** Long enough for several looks at the queue. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 120));
const endTurn = (id) => manager.setReliableState(id, 'idle', 'Tour terminé');
const setStatus = (db, id, status) => manager.emit({ type: 'session', session: db.updateSession(id, { status }) });

test('the first report opens a session with the report as its prompt, and remembers it', async (t) => {
  const { db, project, target, report, upload } = await serve(t);
  const before = db.getProject(project.id).sessionDefaults;
  assert.deepEqual(await target(), {
    project: { id: project.id, name: 'Cerebro' },
    error: null,
    sessionId: null,
    waiting: 0,
    deliveryError: null,
  });
  assert.notEqual(parseBugReportTarget(await target()), null);

  const [screenshot, image] = [await upload(), await upload()];
  const reply = await report({ text: 'Voir [Image #1]', screenshot, images: [{ n: 1, path: image }] });
  assert.equal(reply.statusCode, 201, reply.body);
  const result = parseBugReportResult(reply.json());
  assert.equal(result.session, 'created');
  assert.equal(result.resumeError, null);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].title, 'Signalements de bug');
  assert.match(launches[0].prompt, /^\[Signalement de bug sur Cerebro, /);
  for (const expected of [
    `Capture d’écran : ${screenshot}`,
    `Voir ${image}`,
    `- ${image}`,
    'http://localhost:4317/#/git',
  ])
    assert.ok(launches[0].prompt.includes(expected), expected);
  assert.equal((await target()).sessionId, result.sessionId);
  assert.deepEqual(db.getProject(project.id).sessionDefaults, before, 'the form « Nouvelle session » is untouched');
  assert.deepEqual(typed, []);
});

test('an idle session is reused: the report is typed into it', async (t) => {
  const { db, report } = await serve(t);
  const first = (await report()).json();
  db.updateSession(first.sessionId, { status: 'idle' });
  const reply = await report({ text: 'Deuxième\r\ndéfaut\x1b' });
  assert.equal(reply.statusCode, 201, reply.body);
  assert.deepEqual(reply.json(), {
    sessionId: first.sessionId,
    session: 'existing',
    delivered: true,
    resumeError: null,
  });
  assert.equal(launches.length, 1);
  assert.deepEqual(
    typed.map((entry) => entry.id),
    [first.sessionId, first.sessionId],
  );
  assert.ok(typed[0].data.includes('Description :\nDeuxième\ndéfaut\nReproduis'), typed[0].data);
  assert.equal(typed[1].data, '\r');
});

test('[SPEC-BR-8] nothing is typed during a turn or a dialog; the reports then leave in order, one per turn', async (t) => {
  const { db, target, report } = await serve(t);
  const { sessionId } = (await report()).json();
  for (const [text, status] of [
    ['un', 'starting'],
    ['deux', 'running'],
    ['trois', 'waiting'],
  ]) {
    setStatus(db, sessionId, status);
    const reply = await report({ text });
    assert.equal(reply.statusCode, 201, reply.body);
    assert.deepEqual(parseBugReportResult(reply.json()), {
      sessionId,
      session: 'existing',
      delivered: false,
      resumeError: null,
    });
    await settle();
    assert.deepEqual(typed, [], status);
  }
  assert.deepEqual([(await target()).waiting, (await target()).deliveryError], [3, null]);
  for (const [index, expected] of [['un'], ['deux'], ['trois']].entries()) {
    endTurn(sessionId);
    await until(() => typed.length === 2 * (index + 1), `report ${index + 1} typed`);
    await settle();
    assert.equal(typed.length, 2 * (index + 1), 'the next one waits for the end of this turn');
    assert.deepEqual(typedReports()[index], expected);
    assert.equal((await target()).waiting, 2 - index);
  }
  endTurn(sessionId);
  await settle();
  assert.equal(typed.length, 6, 'each report left once');
  assert.equal(launches.length, 1);
});

test('[SPEC-BR-8] a question, a draft or a Git operation holds the report of an idle session', async (t) => {
  const { db, target, report } = await serve(t);
  const { sessionId } = (await report()).json();
  let count = 0;
  const draft = { held: false };
  mock.method(SessionManager.prototype, 'hasDraft', () => draft.held);
  t.after(() => SessionManager.prototype.hasDraft.mock.restore());
  let unlock = () => {};
  for (const [name, hold, release] of [
    [
      'question',
      () => manager.setPendingQuestions(sessionId, [{}]),
      () => manager.setPendingQuestions(sessionId, null),
    ],
    ['draft', () => (draft.held = true), () => (draft.held = false)],
    ['git', () => (unlock = manager.services.gate.lock([cerebro])), () => unlock()],
  ]) {
    hold();
    db.updateSession(sessionId, { status: 'idle' });
    assert.equal((await report({ text: name })).json().delivered, false, name);
    await settle();
    assert.equal(typed.length, count, name);
    // Nothing is emitted here: the regular look at the queue finds the session free.
    release();
    await until(() => typed.length === count + 2, `${name} released`);
    count += 2;
    assert.deepEqual(typedReports().at(-1), [name]);
    await until(async () => (await target()).waiting === 0, 'queue empty');
  }
});

test('[SPEC-BR-11] the reports that wait survive a restart, in order and once', async (t) => {
  const { db, report, restart } = await serve(t);
  const { sessionId } = (await report()).json();
  await report({ text: 'un' });
  await report({ text: 'deux' });
  await restart();
  await settle();
  assert.deepEqual(typed, [], 'the turn goes on');
  assert.equal(db.getSetting('bug_report_pending').length, 2);
  endTurn(sessionId);
  await until(() => typed.length === 2, 'first typed');
  await until(() => db.getSetting('bug_report_pending').length === 1, 'first removed');
  await restart(() => db.updateSession(sessionId, { status: 'idle' }));
  await until(() => typed.length === 4, 'second typed');
  await until(() => db.getSetting('bug_report_pending').length === 0, 'second removed');
  await restart(() => db.updateSession(sessionId, { status: 'idle' }));
  await settle();
  assert.deepEqual(typedReports(), [['un'], ['deux']]);
  assert.equal(launches.length, 1);
});

test('[SPEC-BR-11] a stop while the launch is being checked does not send the report again', async (t) => {
  const { db, report, restart } = await serve(t, { launchCheckMs: 60_000 });
  const reply = report();
  await until(() => launches.length === 1, 'launched');
  await restart();
  assert.equal((await reply).json().delivered, true);
  await settle();
  assert.equal(launches.length, 1);
  assert.deepEqual(db.getSetting('bug_report_pending'), []);
});

test('[SPEC-BR-8] a session that ends, or is deleted, before the delivery takes the reports up again', async (t) => {
  const { app, db, target, report } = await serve(t);
  const { sessionId } = (await report()).json();
  await report({ text: 'un' });
  await report({ text: 'deux' });
  setStatus(db, sessionId, 'exited');
  await until(() => launches.length === 2, 'resumed');
  assert.deepEqual([launches[1].kind, launches[1].existingId], ['resume', sessionId]);
  assert.match(launches[1].prompt, /Description :\nun\n/);
  await settle();
  assert.equal((await target()).waiting, 1, 'the second waits for the end of the turn');
  assert.deepEqual(typed, []);
  outcome.resume = 'throw';
  db.updateSession(sessionId, { status: 'exited' });
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/sessions/${sessionId}` })).statusCode, 204);
  await until(() => launches.length === 3, 'replaced');
  assert.equal(launches[2].kind, 'create');
  assert.match(launches[2].prompt, /Description :\ndeux\n/);
  await until(async () => (await target()).waiting === 0, 'queue empty');
  assert.notEqual((await target()).sessionId, sessionId);
});

test('[SPEC-BR-8] a delivery that fails is shown, keeps the reports and is not tried in a loop', async (t) => {
  const { db, target, report, restart } = await serve(t);
  const alerts = [];
  const follow = () => manager.onEvent((event) => event.type === 'alert' && alerts.push(event.session));
  follow();
  const { sessionId } = (await report()).json();
  await report({ text: 'un' });
  outcome = { resume: 'throw', create: 'throw' };
  setStatus(db, sessionId, 'exited');
  await until(async () => (await target()).deliveryError !== null, 'failure shown');
  await settle();
  const shown = await target();
  assert.equal(shown.waiting, 1);
  assert.match(shown.deliveryError, /non ouverte : create impossible \(reprise impossible : resume impossible\)/);
  assert.equal(launches.length, 3, 'one resume, one creation');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].id, sessionId);
  assert.match(alerts[0].attentionReason, /^Signalement de bug non livré : /);

  // A report refused with a 500 stays in the panel only; the one that waited is kept.
  assert.equal((await report({ text: 'deux' })).statusCode, 500);
  assert.deepEqual(
    db.getSetting('bug_report_pending').map(({ text }) => text),
    ['un'],
  );
  outcome = { resume: 'running', create: 'running' };
  await restart();
  await until(async () => (await target()).waiting === 0, 'delivered by the next start');
  assert.match(launches.at(-1).prompt, /Description :\nun\n/);
  assert.equal((await target()).deliveryError, null);
});

test('[SPEC-BR-8] a terminal out of reach is shown, then the report leaves once', async (t) => {
  const { db, target, report } = await serve(t);
  const { sessionId } = (await report()).json();
  db.updateSession(sessionId, { status: 'idle' });
  linkDown = true;
  assert.equal((await report({ text: 'un' })).json().delivered, false);
  assert.match((await target()).deliveryError, /^Rapport non envoyé : le terminal de la session n’est plus actif/);
  linkDown = false;
  await until(() => typed.length === 2, 'typed');
  await settle();
  assert.deepEqual(typedReports(), [['un']]);
  assert.deepEqual([(await target()).waiting, (await target()).deliveryError], [0, null]);
});

test('an ended session is resumed with the report as its prompt', async (t) => {
  const { db, report } = await serve(t);
  const { sessionId } = (await report()).json();
  db.updateSession(sessionId, { status: 'exited' });
  const reply = await report({ text: 'Après la fin' });
  assert.equal(reply.statusCode, 201, reply.body);
  assert.deepEqual(reply.json(), { sessionId, session: 'resumed', delivered: true, resumeError: null });
  const { kind, existingId, resumeSessionId, prompt } = launches[1];
  assert.deepEqual([kind, existingId, resumeSessionId], ['resume', sessionId, `agent-${sessionId}`]);
  assert.ok(prompt.includes('Après la fin'));
  assert.deepEqual(typed, [], 'nothing is typed before the agent is ready');
});

test('a session that cannot be resumed is replaced, and the reply says why', async (t) => {
  const { db, target, report } = await serve(t);
  let { sessionId } = (await report()).json();
  const cases = [
    ['throw', /resume impossible/],
    ['exited', /arrêté aussitôt \(code 1\)/],
  ];
  for (const [resume, reason] of cases) {
    db.updateSession(sessionId, { status: 'exited' });
    outcome.resume = resume;
    const result = (await report()).json();
    assert.equal(result.session, 'created', resume);
    assert.match(result.resumeError, reason);
    assert.notEqual(result.sessionId, sessionId);
    sessionId = result.sessionId;
    assert.equal((await target()).sessionId, sessionId);
  }
  db.updateSession(sessionId, { status: 'exited' });
  db.connection.prepare('UPDATE sessions SET agent_session_id = NULL WHERE id = ?').run(sessionId);
  const result = (await report()).json();
  assert.equal(result.session, 'created');
  assert.match(result.resumeError, /ne peut pas être reprise/);
});

test('a deleted session is replaced by a new one', async (t) => {
  const { app, db, target, report } = await serve(t);
  const { sessionId } = (await report()).json();
  db.updateSession(sessionId, { status: 'exited' });
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/sessions/${sessionId}` })).statusCode, 204);
  assert.equal((await target()).sessionId, null);
  const result = (await report()).json();
  assert.deepEqual([result.session, result.resumeError], ['created', null]);
  assert.notEqual(result.sessionId, sessionId);
  assert.equal((await target()).sessionId, result.sessionId);
});

test('a session that does not open is an error, and is not remembered', async (t) => {
  const { db, target, report } = await serve(t);
  for (const [create, reason] of [
    ['throw', /non ouverte : create impossible/],
    ['exited', /non ouverte : l’agent s’est arrêté aussitôt/],
  ]) {
    outcome.create = create;
    const reply = await report();
    assert.equal(reply.statusCode, 500);
    assert.match(reply.json().error, reason);
    assert.equal((await target()).sessionId, null);
  }
  outcome = { resume: 'throw', create: 'running' };
  const { sessionId } = (await report()).json();
  db.updateSession(sessionId, { status: 'exited' });
  outcome.create = 'throw';
  assert.match((await report()).json().error, /create impossible \(reprise impossible : resume impossible\)/);
});

test('two reports sent together open one session', async (t) => {
  const { db, report } = await serve(t);
  const replies = await Promise.all([report(), report()]);
  assert.deepEqual(
    replies.map((reply) => [reply.statusCode, reply.json().session, reply.json().delivered]),
    [
      [201, 'created', true],
      [201, 'existing', false],
    ],
    'the second finds the first at work',
  );
  assert.equal(db.listSessions().length, 1);
});

test('without a Cerebro project the error names the folder and no project is created', async (t) => {
  const { db, target, report } = await serve(t, { projectPath: null });
  db.createProject('Parent', root);
  db.createProject('Disparu', join(root, 'absent'));
  const { project, error } = await target();
  assert.equal(project, null);
  assert.ok(error.includes(cerebro), error);
  const reply = await report();
  assert.equal(reply.statusCode, 409);
  assert.equal(reply.json().error, error);
  assert.equal(db.listProjects().length, 2);
  assert.deepEqual(launches, []);
});

test('the project is found through a symbolic link, an active one before a paused one', async (t) => {
  const { db, project, target } = await serve(t, { projectPath: join(root, 'lien') });
  assert.equal((await target()).project.id, project.id);
  const second = db.createProject('Cerebro bis', cerebro);
  assert.equal((await target()).project.id, project.id);
  db.setProjectPaused(project.id, true);
  assert.equal((await target()).project.id, second.id);
  db.setProjectPaused(second.id, true);
  assert.equal((await target()).project.id, project.id);
});

test('an image outside the attachments of the project is refused', async (t) => {
  const { db, project, report, upload } = await serve(t);
  const outside = join(root, 'secret.png');
  writeFileSync(outside, PNG);
  const other = db.createProject('Autre', root);
  const folder = join(dataDir, 'attachments', `project-${project.id}`);
  await upload();
  for (const path of [
    outside,
    await upload(other.id),
    join(folder, '..', '..', '..', 'secret.png'),
    join(folder, 'absente.png'),
    folder,
    'secret.png',
  ]) {
    for (const fields of [{ screenshot: path }, { images: [{ n: 1, path }] }]) {
      const reply = await report(fields);
      assert.equal(reply.statusCode, 400, path);
      assert.match(reply.json().error, /hors du dossier des pièces jointes|introuvable|format non pris en charge/);
    }
  }
  assert.deepEqual(launches, []);
});

test('an invalid body is refused', async (t) => {
  const { report } = await serve(t);
  for (const fields of [
    { url: 'javascript:alert(1)' },
    { url: `http://localhost/${'a'.repeat(4000)}` },
    { text: ' \n' },
    { text: 'a'.repeat(20_001) },
    { screenshot: 3 },
    { images: {} },
    { images: [{ n: 0, path: 'a.png' }] },
    {
      images: [
        { n: 1, path: 'a.png' },
        { n: 1, path: 'b.png' },
      ],
    },
  ])
    assert.equal((await report(fields)).statusCode, 400, JSON.stringify(fields).slice(0, 80));
  assert.deepEqual(launches, []);
});

test('[SPEC-BR-5] the access token leaves the address, the machine displayed stays', () => {
  assert.equal(reportedUrl('http://localhost:4317/?token=secret#/m/autre/git'), 'http://localhost:4317/#/m/autre/git');
  assert.equal(reportedUrl('https://c.test/?a=1&token=secret'), 'https://c.test/?a=1');
  assert.equal(reportedUrl('file:///etc/passwd'), null);
});

test('[SPEC-BR-9] the message, with and without images', () => {
  const at = new Date(2026, 11, 29, 15, 4);
  const parse = (fields) => {
    const parsed = parseBugReport({ url: 'http://localhost:4317/#/git', screenshot: null, images: [], ...fields });
    assert.equal(parsed.ok, true);
    return bugReportMessage(parsed.report, at);
  };
  assert.equal(
    parse({
      text: 'Un [Image #1]\r\ndeux [Image #2] [Image #9]\x1b',
      screenshot: '/a/capture.png',
      images: [
        { n: 2, path: '/a/2.png' },
        { n: 1, path: '/a/1.png' },
      ],
    }),
    `[Signalement de bug sur Cerebro, 29/12/2026 15:04]
URL de la page : http://localhost:4317/#/git
Capture d’écran : /a/capture.png
Description :
Un /a/1.png
deux /a/2.png [Image #9]
Images jointes :
- /a/1.png
- /a/2.png
Reproduis ce défaut, corrige-le dans ce projet, puis vérifie qu’il a disparu.`,
  );
  assert.equal(
    parse({ text: 'Rien ne bouge' }),
    `[Signalement de bug sur Cerebro, 29/12/2026 15:04]
URL de la page : http://localhost:4317/#/git
Capture d’écran : aucune
Description :
Rien ne bouge
Reproduis ce défaut, corrige-le dans ce projet, puis vérifie qu’il a disparu.`,
  );
});
