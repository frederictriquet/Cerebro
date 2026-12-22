import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-AG-7] The routes of the agenda: what a period holds, and what writing an item, a run or the place of a to-do
// item changes. The clock of the routes is fixed (Wednesday 10 March 2027, 10:00 in Paris), so that the times the
// recurrences give are known.
process.env.TZ = 'Europe/Paris';
const root = mkdtempSync(join(tmpdir(), 'cerebro-agenda-routes-'));
process.env.HOME = root;
const dataDir = join(root, 'data');
process.env.CEREBRO_DATA_DIR = dataDir;
mkdirSync(dataDir, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;

const { CerebroDatabase } = await import('../server/db.ts');
const { CalendarFeed } = await import('../server/calendar.ts');
const { ScheduledStore } = await import('../server/scheduled-store.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');
const { AGENDA_MAX_SPAN_MS, parseAgenda, virtualOccurrenceId } = await import('../shared/agenda.ts');
const { parseLabelledItem, parseScheduledRun } = await import('../shared/scheduled.ts');
const editor = await import('../web/src/agenda/editor-model.ts');
mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const local = (day, hour = 0, minute = 0) => new Date(2027, 2, day, hour, minute).getTime();
const clock = { at: local(10, 10) };
const HOUR = 3_600_000;

const stamp = (ms) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
const calendarOf = (...events) =>
  new CalendarFeed('https://calendar.example/feed.ics', {
    now: () => clock.at,
    fetch: async () =>
      new Response(
        [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          ...events.flatMap(([uid, summary, start, end, place]) => [
            'BEGIN:VEVENT',
            `UID:${uid}`,
            `SUMMARY:${summary}`,
            `DTSTART:${stamp(start)}`,
            `DTEND:${stamp(end)}`,
            ...(place === undefined ? [] : [`LOCATION:${place}`]),
            'DTSTAMP:20270101T000000Z',
            'END:VEVENT',
          ]),
          'END:VCALENDAR',
          '',
        ].join('\r\n'),
        { status: 200 },
      ),
  });

/** A server with its own calendar feed, over a database emptied of items and to-do items. */
async function serve(t, calendar = new CalendarFeed(undefined)) {
  clock.at = local(10, 10);
  const app = await buildServer({ calendar, now: () => clock.at });
  t.after(() => app.close());
  const db = new CerebroDatabase();
  t.after(() => db.close());
  db.connection.exec('DELETE FROM scheduled_items; DELETE FROM todos;');
  await calendar.refresh();
  const project = db.createProject('Atelier', root);
  current.projectId = project.id;
  const call = (method, url, payload) => app.inject({ method, url, payload });
  return { app, db, project, store: new ScheduledStore(db), call };
}

function session(db, projectId, id = `s-${Math.random().toString(16).slice(2, 8)}`) {
  return db.createSession(
    {
      id,
      projectId,
      agent: 'claude',
      mode: 'auto',
      model: null,
      effort: null,
      prompt: '',
      title: id,
      status: 'idle',
      agentSessionId: null,
    },
    `token-${id}`,
  );
}

const DAILY = { kind: 'daily', time: '08:30' };
/** The project of the latest `serve`: a template that opens a new session names one ([SPEC-AG-3]). */
const current = { projectId: null };
const template = (over = {}) => ({
  kind: 'template',
  title: 'Revue du matin',
  instructions: 'Lire les messages',
  recurrence: DAILY,
  execution: { type: 'new-session' },
  projectId: current.projectId,
  ...over,
});
const once = (at) => ({ kind: 'once', at });

test('the agenda answers a period of at most 62 days, given in milliseconds', async (t) => {
  const { call } = await serve(t);
  const refusals = [
    ['', 'from et to'],
    ['?from=1', 'from et to'],
    ['?from=1&to=abc', 'from et to'],
    ['?from=-5&to=10', 'from et to'],
    ['?from=1.5&to=10', 'from et to'],
    ['?from=10&to=10', 'doit précéder'],
    ['?from=20&to=10', 'doit précéder'],
    [`?from=0&to=${AGENDA_MAX_SPAN_MS + 1}`, 'limitée à 62 jours'],
  ];
  for (const [query, fragment] of refusals) {
    const response = await call('GET', `/api/agenda${query}`);
    assert.equal(response.statusCode, 400, query);
    assert.ok(response.json().error.includes(fragment), `${query} : ${response.json().error}`);
  }
  const longest = await call('GET', `/api/agenda?from=0&to=${AGENDA_MAX_SPAN_MS}`);
  assert.equal(longest.statusCode, 200);
  assert.deepEqual(longest.json().occurrences, []);
  assert.equal(AGENDA_MAX_SPAN_MS >= 62 * 24 * HOUR + 2 * HOUR, true, '62 local days fit across a clock change');
});

test('a period holds the meetings that overlap it, the items with their names, their occurrences and the placed to-do items', async (t) => {
  const calendar = calendarOf(
    ['eve', 'Veille tardive', local(9, 23, 30), local(10, 0, 30)],
    ['closed', 'Fini à minuit', local(9, 22), local(10, 0)],
    ['early', 'Point du matin', local(10, 7), local(10, 8)],
    ['going', 'Réunion en cours', local(10, 9, 30), local(10, 10, 30), 'Salle Ada'],
    ['later', 'Plus tard', local(10, 15), local(10, 16)],
    ['sunday', 'Dimanche', local(14, 14), local(14, 15)],
  );
  const { db, project, call } = await serve(t, calendar);
  const task = db.createTask(project.id, 'Régler la pendule du salon\nPuis noter l’écart', null);
  const epic = db.createEpic(project.id, 'Refaire le cadran', '', null);
  const imposed = session(db, project.id);
  const make = async (payload) => (await call('POST', '/api/scheduled-items', payload)).json();
  const morning = await make(template());
  const timed = await make({ kind: 'task', taskId: task.id, recurrence: once(local(11, 14)) });
  const entrusted = await make({
    kind: 'epic',
    epicId: epic.id,
    recurrence: once(local(12, 9)),
    execution: { type: 'imposed-session', sessionId: imposed.id },
  });
  const paused = await make(template({ title: 'En pause', enabled: false }));
  const place = (text, at, minutes) => {
    const item = db.createTodo(text);
    if (at !== null) db.updateTodo(item.id, { plannedAt: at, plannedMinutes: minutes });
    return item;
  };
  const evening = place('Appeler le garage', local(11, 17), 60);
  const lateNight = place('Finir le courrier', local(9, 23, 30), 60);
  place('Hors période', local(15, 9), 30);
  place('Sans heure', null);

  const response = await call('GET', `/api/agenda?from=${local(10)}&to=${local(13)}`);
  assert.equal(response.statusCode, 200);
  const agenda = response.json();
  assert.deepEqual(parseAgenda(agenda), agenda, 'what the server sends is what the interface reads');

  assert.deepEqual(agenda.calendar, {
    enabled: true,
    error: null,
    fetchedAt: clock.at,
    windowFrom: local(1),
    windowTo: new Date(2027, 3, 1).getTime(),
  });
  assert.deepEqual(
    agenda.meetings.map((meeting) => meeting.title),
    ['Veille tardive', 'Point du matin', 'Réunion en cours', 'Plus tard'],
    'the ended ones too; one that ends when the period starts is out, one that crosses its start is in',
  );
  assert.equal(agenda.meetings[2].location, 'Salle Ada');

  assert.deepEqual(
    agenda.items.map((item) => [item.id, item.label, item.kind, item.enabled]),
    [
      [morning.id, 'Revue du matin', 'template', true],
      [timed.id, 'Régler la pendule du salon', 'task', true],
      [entrusted.id, 'Refaire le cadran', 'epic', true],
      [paused.id, 'En pause', 'template', false],
    ],
  );
  assert.deepEqual(
    agenda.occurrences.map((occurrence) => [occurrence.itemId, occurrence.dueAt]),
    [
      [morning.id, local(11, 8, 30)],
      [timed.id, local(11, 14)],
      [morning.id, local(12, 8, 30)],
      [entrusted.id, local(12, 9)],
    ],
    'by time; nothing before the item was made, nothing for the item that is turned off',
  );
  for (const occurrence of agenda.occurrences) {
    assert.equal(occurrence.stored, false);
    assert.equal(occurrence.status, 'pending');
    assert.equal(occurrence.originalDueAt, occurrence.dueAt);
    assert.equal(occurrence.id, virtualOccurrenceId(occurrence.itemId, occurrence.dueAt));
  }
  assert.deepEqual(agenda.truncated, []);
  assert.deepEqual(
    agenda.todos.map((todo) => todo.id),
    [lateNight.id, evening.id],
    'placed in the period, by start; one that starts the night before and runs into it is in',
  );

  const other = await call('GET', `/api/agenda?from=${local(10)}&to=${local(11)}`);
  assert.deepEqual(
    other.json().occurrences.map((occurrence) => occurrence.itemId),
    [],
    'nothing is due on the 10th after the hour of the clock',
  );
  assert.equal((await call('GET', '/api/calendar')).json().enabled, true, 'the status route reads the same feed');
});

test('a period holds a time as many times as the recurrence gives it, up to a cut that is said', async (t) => {
  const { call } = await serve(t);
  const every = await call(
    'POST',
    '/api/scheduled-items',
    template({ recurrence: { kind: 'cron', expression: '* * * * *' } }),
  );
  assert.equal(every.statusCode, 201);
  const day = (await call('GET', `/api/agenda?from=${local(11)}&to=${local(12)}`)).json();
  assert.equal(day.occurrences.length, 500);
  assert.deepEqual(day.truncated, [every.json().id]);
  assert.equal(day.occurrences[0].dueAt, local(11), 'the first 500 are the first of the period');
});

test('an item is created with what its kind needs, and the refusals say what is wrong', async (t) => {
  const { db, project, call, store } = await serve(t);
  const other = db.createProject('Autre atelier', root);
  const task = db.createTask(project.id, 'Graisser les rails', null);
  const epic = db.createEpic(project.id, 'Poser les étagères', '', null);
  const own = session(db, project.id);
  const foreign = session(db, other.id);
  const post = (payload) => call('POST', '/api/scheduled-items', payload);

  const refusals = [
    [[], 400, 'un objet est attendu'],
    [template({ title: '' }), 400, 'Titre : un texte est attendu'],
    [template({ projectId: 'nope' }), 404, 'Projet introuvable'],
    [template({ projectId: null }), 400, 'Une nouvelle session s’ouvre dans un projet : choisir un projet'],
    [template({ execution: { type: 'imposed-session', sessionId: 'nope' } }), 404, 'Session introuvable'],
    [{ kind: 'task', taskId: 'nope', recurrence: once(local(11, 9)) }, 404, 'Tâche introuvable'],
    [
      {
        kind: 'epic',
        epicId: 'nope',
        recurrence: once(local(11, 9)),
        execution: { type: 'imposed-session', sessionId: own.id },
      },
      404,
      'Epic introuvable',
    ],
    [
      {
        kind: 'epic',
        epicId: epic.id,
        recurrence: once(local(11, 9)),
        execution: { type: 'imposed-session', sessionId: foreign.id },
      },
      409,
      'autre projet que l’epic',
    ],
    [{ kind: 'task', taskId: task.id, recurrence: once(clock.at) }, 400, 'déjà passée'],
    [{ kind: 'task', taskId: task.id, recurrence: once(clock.at - 1) }, 400, 'déjà passée'],
    [{ kind: 'task', taskId: task.id, recurrence: DAILY }, 400, 'part une fois'],
  ];
  for (const [payload, status, fragment] of refusals) {
    const response = await post(payload);
    assert.equal(response.statusCode, status, JSON.stringify(payload).slice(0, 80));
    assert.ok(response.json().error.includes(fragment), `${response.json().error} sans « ${fragment} »`);
  }
  assert.deepEqual(store.listItems(), [], 'a refused item leaves nothing');

  const created = await post({ kind: 'task', taskId: task.id, recurrence: once(clock.at + 1) });
  assert.equal(created.statusCode, 201);
  assert.equal(parseLabelledItem(created.json()) !== null, true);
  assert.deepEqual(
    [created.json().label, created.json().createdAt, created.json().updatedAt, created.json().problem],
    ['Graisser les rails', clock.at, clock.at, null],
  );
  const again = await post({ kind: 'task', taskId: task.id, recurrence: once(local(12, 9)) });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error, 'Cette tâche est déjà planifiée');

  const entrusted = await post({
    kind: 'epic',
    epicId: epic.id,
    recurrence: once(local(12, 9)),
    execution: { type: 'imposed-session', sessionId: own.id },
  });
  assert.equal(entrusted.statusCode, 201);
  assert.equal(entrusted.json().projectId, null, 'an epic is in the project of its epic, the item names none');
  assert.equal(
    (
      await post({
        kind: 'epic',
        epicId: epic.id,
        recurrence: once(local(13, 9)),
        execution: { type: 'imposed-session', sessionId: own.id },
      })
    ).json().error,
    'Cet epic est déjà planifié',
  );
  assert.equal((await post(template({ projectId: project.id }))).statusCode, 201);
  const typed = await post(
    template({ title: 'Dans sa session', projectId: null, execution: { type: 'imposed-session', sessionId: own.id } }),
  );
  assert.equal(typed.statusCode, 201);
  assert.equal(
    typed.json().projectId,
    project.id,
    'a template that types into a session takes the project of the session',
  );
  const named = await post(
    template({ title: 'Ailleurs', projectId: other.id, execution: { type: 'imposed-session', sessionId: own.id } }),
  );
  assert.equal(named.json().projectId, other.id, 'a project the template names is kept');

  const listed = (await call('GET', '/api/scheduled-items')).json();
  assert.deepEqual(
    listed.map((item) => [item.kind, item.label]),
    [
      ['task', 'Graisser les rails'],
      ['epic', 'Poser les étagères'],
      ['template', 'Revue du matin'],
      ['template', 'Dans sa session'],
      ['template', 'Ailleurs'],
    ],
  );
  for (const item of listed) assert.notEqual(parseLabelledItem(item), null, item.kind);
});

test('[SPEC-PL-4] posing an hour on a task validates it, and a task the queue cannot take is refused', async (t) => {
  const { db, project, call, store } = await serve(t);
  const post = (taskId) =>
    call('POST', '/api/scheduled-items', { kind: 'task', taskId, recurrence: once(clock.at + HOUR) });
  const validations = (id) => db.listTaskEvents(id).filter((event) => event.kind === 'validated');

  const plain = db.createTask(project.id, 'Huiler les gonds', null);
  assert.equal(db.getTask(plain.id).validatedAt, null);
  assert.equal((await post(plain.id)).statusCode, 201);
  assert.notEqual(db.getTask(plain.id).validatedAt, null, 'the hour validates the task, whatever its score');
  assert.equal(validations(plain.id).length, 1);

  const known = db.createTask(project.id, 'Déjà validée', null);
  db.updateTask(known.id, { validatedAt: 5 });
  assert.equal((await post(known.id)).statusCode, 201);
  assert.equal(db.getTask(known.id).validatedAt, 5, 'its validation stays as it was');
  assert.equal(validations(known.id).length, 0, 'and is not written twice');

  const finished = db.createTask(project.id, 'Finie', null);
  db.updateTask(finished.id, { status: 'done' });
  const mine = db.createTask(project.id, 'Je m’en charge', null);
  db.updateTask(mine.id, { automation: 'manual' });
  for (const [task, message] of [
    [finished, 'Tâche déjà terminée'],
    [mine, 'Cette tâche est hors de l’automatisation : la file ne la lancera pas à l’heure posée'],
  ]) {
    const response = await post(task.id);
    assert.deepEqual([response.statusCode, response.json().error], [409, message]);
    assert.equal(store.itemOfTask(task.id), null, 'nothing is planned');
    assert.equal(db.getTask(task.id).validatedAt, null, 'and nothing is validated');
  }

  const command = db.createTask(project.id, 'Sauvegarder', null);
  db.connection
    .prepare('UPDATE tasks SET execution = ? WHERE id = ?')
    .run(JSON.stringify({ type: 'command', commandId: 'c1', completion: 'manual' }), command.id);
  assert.equal((await post(command.id)).statusCode, 201);
  assert.equal(db.getTask(command.id).validatedAt, null, 'a command takes no validation');

  const refused = db.createTask(project.id, 'Heure passée', null);
  const past = await call('POST', '/api/scheduled-items', {
    kind: 'task',
    taskId: refused.id,
    recurrence: once(clock.at - 1),
  });
  assert.equal(past.statusCode, 400);
  assert.equal(db.getTask(refused.id).validatedAt, null, 'an item refused for its hour leaves the task as it was');
});

test('[SPEC-AG-3] a run that waits for a confirmation is confirmed by the owner, and only such a run', async (t) => {
  const { call, store } = await serve(t);
  const created = (await call('POST', '/api/scheduled-items', template({ guards: { confirmBefore: true } }))).json();
  const confirm = (id) => call('POST', `/api/scheduled-runs/${id}/confirm`);
  const waiting = store.insertRun({
    itemId: created.id,
    dueAt: local(10, 8, 30),
    originalDueAt: local(10, 8, 30),
    status: 'waiting-confirm',
    reason: 'Attend une confirmation',
  });

  const unknown = await confirm('nope');
  assert.deepEqual([unknown.statusCode, unknown.json().error], [404, 'Exécution introuvable']);
  const virtual = await confirm(virtualOccurrenceId(created.id, local(11, 8, 30)));
  assert.equal(virtual.statusCode, 404, 'an occurrence that was not written waits for nothing');

  const accepted = await confirm(waiting.id);
  assert.equal(accepted.statusCode, 202);
  assert.deepEqual(
    [accepted.json().id, accepted.json().status, accepted.json().reason],
    [waiting.id, 'pending', 'Confirmée'],
  );
  assert.deepEqual([store.getRun(waiting.id).status, store.getRun(waiting.id).reason], ['pending', 'Confirmée']);

  const again = await confirm(waiting.id);
  assert.deepEqual(
    [again.statusCode, again.json().error],
    [409, 'Cette exécution est en attente : elle n’attend pas de confirmation'],
  );
  for (const status of ['waiting-place', 'running', 'succeeded', 'failed', 'missed', 'skipped', 'cancelled']) {
    const row = store.insertRun({ itemId: created.id, dueAt: local(12, 8), originalDueAt: null, status });
    const response = await confirm(row.id);
    assert.equal(response.statusCode, 409, status);
    assert.match(response.json().error, /^Cette exécution est .* : elle n’attend pas de confirmation$/);
    assert.equal(store.getRun(row.id).status, status, 'the run is left as it was');
  }
});

test('an item is changed key by key, and what was moved for its old hours stops waiting', async (t) => {
  const { db, project, call, store } = await serve(t);
  const task = db.createTask(project.id, 'Huiler les gonds', null);
  const created = (
    await call('POST', '/api/scheduled-items', template({ projectId: project.id, guards: { confirmBefore: true } }))
  ).json();
  const patch = (id, payload) => call('PATCH', `/api/scheduled-items/${id}`, payload);
  const moved = async () => {
    const virtual = virtualOccurrenceId(created.id, local(11, 8, 30));
    const response = await call('PATCH', `/api/scheduled-runs/${virtual}`, { dueAt: local(11, 12) });
    assert.equal(response.statusCode, 200);
    return response.json().id;
  };

  clock.at = local(10, 11);
  const renamed = await patch(created.id, {
    title: 'Revue de midi',
    maxMinutes: null,
    guards: { confirmBefore: false },
  });
  assert.equal(renamed.statusCode, 200);
  assert.deepEqual(
    [
      renamed.json().label,
      renamed.json().title,
      renamed.json().maxMinutes,
      renamed.json().guards,
      renamed.json().updatedAt,
    ],
    ['Revue de midi', 'Revue de midi', null, { confirmBefore: false }, clock.at],
  );
  assert.equal(renamed.json().createdAt, local(10, 10));

  const first = await moved();
  const changed = await patch(created.id, { recurrence: { kind: 'weekdays', time: '09:00' } });
  assert.equal(changed.statusCode, 200);
  assert.deepEqual(changed.json().recurrence, { kind: 'weekdays', time: '09:00', end: null });
  const stale = store.getRun(first);
  assert.deepEqual([stale.status, stale.reason, stale.finishedAt], ['cancelled', 'Récurrence modifiée', clock.at]);

  const second = (
    await call('PATCH', `/api/scheduled-runs/${virtualOccurrenceId(created.id, local(11, 9))}`, {
      dueAt: local(11, 13),
    })
  ).json().id;
  assert.equal((await patch(created.id, { title: 'Encore' })).statusCode, 200);
  assert.equal(store.getRun(second).status, 'pending', 'a change of title leaves the waiting runs');
  assert.equal((await patch(created.id, { enabled: true })).statusCode, 200);
  assert.equal(store.getRun(second).status, 'pending', 'turning on an item that is on leaves the waiting runs');
  const off = await patch(created.id, { enabled: false });
  assert.equal(off.json().enabled, false);
  assert.deepEqual([store.getRun(second).status, store.getRun(second).reason], ['cancelled', 'Élément désactivé']);
  assert.equal((await patch(created.id, { enabled: true })).json().enabled, true);

  const refusals = [
    ['nope', { title: 'x' }, 404, 'Élément planifié introuvable'],
    [created.id, {}, 400, 'rien à modifier'],
    [created.id, { kind: 'task' }, 400, '« kind » ne change pas'],
    [created.id, { title: '' }, 400, 'Titre : un texte est attendu'],
    [created.id, { projectId: 'nope' }, 404, 'Projet introuvable'],
    [created.id, { projectId: null }, 400, 'Une nouvelle session s’ouvre dans un projet'],
    [created.id, { execution: { type: 'imposed-session', sessionId: 'nope' } }, 404, 'Session introuvable'],
    [created.id, { recurrence: once(clock.at - 1) }, 400, 'déjà passée'],
    [created.id, { execution: { type: 'backlog' } }, 400, 'un modèle se lance'],
  ];
  for (const [id, payload, status, fragment] of refusals) {
    const response = await patch(id, payload);
    assert.equal(response.statusCode, status, JSON.stringify(payload));
    assert.ok(response.json().error.includes(fragment), `${response.json().error} sans « ${fragment} »`);
  }

  // A row written without a project (by another version) that types into a session takes the project of the session
  // when its execution is written again, and cannot become a new session before a project is named.
  const typing = session(db, project.id);
  const legacy = (
    await call(
      'POST',
      '/api/scheduled-items',
      template({ title: 'Ancien', execution: { type: 'imposed-session', sessionId: typing.id } }),
    )
  ).json();
  db.connection.prepare('UPDATE scheduled_items SET project_id = NULL WHERE id = ?').run(legacy.id);
  assert.equal((await patch(legacy.id, { title: 'Ancien renommé' })).statusCode, 200, 'the project is not asked again');
  assert.equal(store.getItem(legacy.id).projectId, null);
  const asNew = await patch(legacy.id, { execution: { type: 'new-session' } });
  assert.equal(asNew.statusCode, 400);
  assert.ok(asNew.json().error.includes('Une nouvelle session s’ouvre dans un projet'));
  assert.equal(store.getItem(legacy.id).projectId, null, 'a refused change writes nothing');
  const retyped = await patch(legacy.id, { execution: { type: 'imposed-session', sessionId: typing.id } });
  assert.equal(retyped.statusCode, 200);
  assert.equal(retyped.json().projectId, project.id);
  const cleared = await patch(legacy.id, {
    projectId: null,
    execution: { type: 'imposed-session', sessionId: typing.id },
  });
  assert.equal(
    cleared.json().projectId,
    project.id,
    'no project named: the one of the session, as when the item is created',
  );
  const withProject = await patch(legacy.id, { projectId: null, execution: { type: 'new-session' } });
  assert.equal(withProject.statusCode, 400, 'naming no project and a new session in the same change is refused');
  const named = await patch(legacy.id, { projectId: project.id, execution: { type: 'new-session' } });
  assert.equal(named.statusCode, 200);
  assert.deepEqual([named.json().projectId, named.json().execution], [project.id, { type: 'new-session' }]);

  const epic = db.createEpic(project.id, 'Poser les étagères', '', null);
  const entrusted = (
    await call('POST', '/api/scheduled-items', {
      kind: 'epic',
      epicId: epic.id,
      recurrence: once(local(12, 9)),
      execution: { type: 'imposed-session', sessionId: typing.id },
    })
  ).json();
  const handedOver = await patch(entrusted.id, {
    execution: { type: 'imposed-session', sessionId: session(db, project.id).id },
  });
  assert.equal(handedOver.statusCode, 200);
  assert.equal(handedOver.json().projectId, null, 'only a template takes the project of its session');

  const planned = (
    await call('POST', '/api/scheduled-items', { kind: 'task', taskId: task.id, recurrence: once(local(12, 9)) })
  ).json();
  const retitled = await patch(planned.id, { title: 'Autre' });
  assert.equal(retitled.statusCode, 400);
  assert.ok(retitled.json().error.includes('ne se change pas sur une tâche ou un epic planifié'));
  const later = await patch(planned.id, { recurrence: once(local(13, 9)) });
  assert.equal(later.statusCode, 200);
  assert.equal(later.json().label, 'Huiler les gonds');
});

test('deleting an item takes its runs with it and leaves the sessions they started', async (t) => {
  const { db, project, call, store } = await serve(t);
  const created = (await call('POST', '/api/scheduled-items', template())).json();
  const kept = (await call('POST', '/api/scheduled-items', template({ title: 'Autre' }))).json();
  const started = session(db, project.id);
  const run = store.insertRun({
    itemId: created.id,
    dueAt: local(11, 8, 30),
    originalDueAt: local(11, 8, 30),
    status: 'running',
  });
  store.updateRun(run.id, { sessionId: started.id });
  const survivor = store.insertRun({
    itemId: kept.id,
    dueAt: local(11, 8, 30),
    originalDueAt: local(11, 8, 30),
    status: 'pending',
  });

  assert.equal((await call('DELETE', `/api/scheduled-items/${created.id}`)).statusCode, 204);
  assert.equal(store.getItem(created.id), null);
  assert.equal(store.getRun(run.id), null);
  assert.notEqual(db.getSession(started.id), null, 'the session stays');
  assert.notEqual(store.getRun(survivor.id), null, 'the runs of another item stay');
  const again = await call('DELETE', `/api/scheduled-items/${created.id}`);
  assert.equal(again.statusCode, 404);
  assert.equal(again.json().error, 'Élément planifié introuvable');
});

test('[SPEC-AG-6] an item says how the runs that are over went, in the list, in a period and when it is written', async (t) => {
  const { call, store } = await serve(t);
  const item = (await call('POST', '/api/scheduled-items', template())).json();
  const other = (await call('POST', '/api/scheduled-items', template({ title: 'Autre' }))).json();
  assert.deepEqual(item.history, { succeeded: 0, total: 0 }, 'a new item has no history');
  const times = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  const statuses = [
    'succeeded',
    'succeeded',
    'failed',
    'missed',
    'skipped',
    'cancelled',
    'pending',
    'running',
    'waiting-confirm',
    'launching',
  ];
  times.forEach((day, index) => {
    const at = local(day, 8, 30);
    const run = store.insertRun({ itemId: item.id, dueAt: at, originalDueAt: at, status: 'pending' });
    store.updateRun(run.id, { status: statuses[index] });
  });
  const second = local(9, 18);
  const later = store.insertRun({ itemId: other.id, dueAt: second, originalDueAt: second, status: 'pending' });
  store.updateRun(later.id, { status: 'succeeded' });

  const listed = (await call('GET', '/api/scheduled-items')).json();
  // Succeeded, failed and not launched are over; skipped, cancelled, waiting and running runs say nothing about the item.
  assert.deepEqual(listed.find((each) => each.id === item.id).history, { succeeded: 2, total: 4 });
  assert.deepEqual(listed.find((each) => each.id === other.id).history, { succeeded: 1, total: 1 });
  const agenda = (await call('GET', `/api/agenda?from=${local(15)}&to=${local(16)}`)).json();
  assert.deepEqual(agenda.items.find((each) => each.id === item.id).history, { succeeded: 2, total: 4 });
  const patched = (await call('PATCH', `/api/scheduled-items/${item.id}`, { title: 'Revue' })).json();
  assert.deepEqual(patched.history, { succeeded: 2, total: 4 });
  for (const body of [listed[0], agenda.items[0], patched]) assert.notEqual(parseLabelledItem(body), null);
});

test('a « Lancer maintenant » is not moved to another hour, it is skipped', async (t) => {
  const { call, store } = await serve(t);
  const created = (await call('POST', '/api/scheduled-items', template())).json();
  const run = (await call('POST', `/api/scheduled-items/${created.id}/run-now`)).json();
  const moved = await call('PATCH', `/api/scheduled-runs/${run.id}`, { dueAt: clock.at + HOUR });
  assert.equal(moved.statusCode, 409);
  assert.match(moved.json().error, /pas d’heure de récurrence/);
  assert.equal(store.getRun(run.id)?.dueAt, clock.at, 'the run is where it was');
  const skipped = await call('PATCH', `/api/scheduled-runs/${run.id}`, { status: 'skipped' });
  assert.equal(skipped.statusCode, 200);
  assert.equal(store.getRun(run.id)?.status, 'skipped');
});

test('« Lancer maintenant » writes a run due now that has no hour of the recurrence', async (t) => {
  const { db, call, store } = await serve(t);
  const created = (await call('POST', '/api/scheduled-items', template({ enabled: false }))).json();
  const response = await call('POST', `/api/scheduled-items/${created.id}/run-now`);
  assert.equal(response.statusCode, 202);
  const run = response.json();
  assert.deepEqual(
    { ...run, id: 'x' },
    {
      id: 'x',
      itemId: created.id,
      dueAt: clock.at,
      originalDueAt: null,
      status: 'pending',
      reason: null,
      sessionId: null,
      taskRunId: null,
      startedAt: null,
      finishedAt: null,
      summary: null,
      stored: true,
    },
    'an item that is turned off can still be started by hand',
  );
  assert.notEqual(parseScheduledRun(run), null);
  assert.deepEqual(store.getRun(run.id)?.status, 'pending');
  assert.equal(
    (await call('POST', `/api/scheduled-items/${created.id}/run-now`)).statusCode,
    202,
    'each click is a run',
  );

  const day = (await call('GET', `/api/agenda?from=${local(10)}&to=${local(11)}`)).json();
  assert.deepEqual(
    day.occurrences.map((occurrence) => [occurrence.stored, occurrence.originalDueAt]),
    [
      [true, null],
      [true, null],
    ],
  );

  db.connection
    .prepare(
      "INSERT INTO scheduled_items (id, kind, recurrence, execution, guards, enabled, created_at, updated_at) VALUES ('broken', 'template', 'not json', '{}', '{}', 1, 1, 1)",
    )
    .run();
  const unreadable = await call('POST', '/api/scheduled-items/broken/run-now');
  assert.equal(unreadable.statusCode, 409);
  assert.equal(unreadable.json().error, 'Cet élément est illisible : Récurrence : JSON illisible');
  const listed = (await call('GET', '/api/scheduled-items')).json().find((item) => item.id === 'broken');
  assert.deepEqual([listed.problem, listed.recurrence, listed.label], ['Récurrence : JSON illisible', null, '']);
  assert.equal((await call('POST', '/api/scheduled-items/nope/run-now')).statusCode, 404);
});

test('an occurrence is moved or skipped, and the first change writes its row', async (t) => {
  const { call, store } = await serve(t);
  const created = (await call('POST', '/api/scheduled-items', template())).json();
  const at = local(11, 8, 30);
  const virtual = virtualOccurrenceId(created.id, at);
  const patch = (id, payload) => call('PATCH', `/api/scheduled-runs/${id}`, payload);
  const agendaOf = async () => (await call('GET', `/api/agenda?from=${local(11)}&to=${local(12)}`)).json();

  assert.equal(store.runOfOccurrence(created.id, at), null, 'nothing is written by reading');
  const moved = await patch(virtual, { dueAt: local(11, 16) });
  assert.equal(moved.statusCode, 200);
  assert.deepEqual(
    [moved.json().itemId, moved.json().dueAt, moved.json().originalDueAt, moved.json().status, moved.json().stored],
    [created.id, local(11, 16), at, 'pending', true],
  );
  assert.notEqual(parseScheduledRun(moved.json()), null);
  const day = await agendaOf();
  assert.deepEqual(
    day.occurrences.map((occurrence) => [occurrence.id === moved.json().id, occurrence.dueAt, occurrence.stored]),
    [[true, local(11, 16), true]],
    'the occurrence is where it was moved to, and not also at its hour',
  );
  const evening = await patch(moved.json().id, { dueAt: local(11, 18) });
  assert.equal(evening.json().dueAt, local(11, 18));
  assert.equal(evening.json().originalDueAt, at, 'the hour the recurrence gave is kept');
  const writtenAgain = await patch(virtual, { dueAt: local(11, 19) });
  assert.equal(writtenAgain.statusCode, 200);
  assert.equal(writtenAgain.json().id, moved.json().id, 'the id of the occurrence leads to its row once written');

  const away = await patch(virtualOccurrenceId(created.id, local(13, 8, 30)), { dueAt: local(14, 10) });
  assert.equal(away.statusCode, 200);
  const thirteenth = (await call('GET', `/api/agenda?from=${local(13)}&to=${local(14)}`)).json();
  assert.deepEqual(
    thirteenth.occurrences,
    [],
    'moved to the next day: nothing is left at its hour, not even a computed one',
  );
  const fourteenth = (await call('GET', `/api/agenda?from=${local(14)}&to=${local(15)}`)).json();
  assert.deepEqual(
    fourteenth.occurrences.map((occurrence) => [
      occurrence.id === away.json().id,
      occurrence.dueAt,
      occurrence.originalDueAt,
    ]),
    [
      [true, local(14, 10), local(13, 8, 30)],
      [false, local(14, 8, 30), local(14, 8, 30)],
    ].sort((a, b) => a[1] - b[1]),
    'and it is on the 14th, next to the computed one of that day',
  );

  const skipped = await patch(virtualOccurrenceId(created.id, local(12, 8, 30)), { status: 'skipped' });
  assert.equal(skipped.statusCode, 200);
  assert.deepEqual(
    [skipped.json().status, skipped.json().finishedAt, skipped.json().dueAt],
    ['skipped', clock.at, local(12, 8, 30)],
  );
  const next = (await call('GET', `/api/agenda?from=${local(12)}&to=${local(13)}`)).json();
  assert.deepEqual(
    next.occurrences.map((occurrence) => [occurrence.status, occurrence.stored]),
    [['skipped', true]],
    'a skipped occurrence stays in the grid as skipped, and is not listed twice',
  );
  const refused = await patch(skipped.json().id, { dueAt: local(12, 12) });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().error, 'Cette exécution est sautée : elle ne peut plus être déplacée');

  for (const status of ['launching', 'running', 'succeeded', 'failed', 'missed', 'cancelled']) {
    const row = store.insertRun({ itemId: created.id, dueAt: local(13, 8), originalDueAt: null, status });
    for (const payload of [{ dueAt: local(13, 9) }, { status: 'skipped' }]) {
      const response = await patch(row.id, payload);
      assert.equal(response.statusCode, 409, `${status} ${JSON.stringify(payload)}`);
      assert.match(response.json().error, /^Cette exécution est .* : elle ne peut plus être (déplacée|sautée)$/);
    }
    assert.equal(store.getRun(row.id).status, status, 'the run is left as it was');
  }
  for (const [status, hour] of [
    ['waiting-confirm', local(14, 8)],
    ['waiting-place', local(14, 9)],
  ]) {
    const row = store.insertRun({ itemId: created.id, dueAt: hour, originalDueAt: hour, status, reason: 'attend' });
    const response = await patch(row.id, { dueAt: hour + 2 * HOUR });
    assert.equal(response.statusCode, 200, status);
    assert.deepEqual(
      [response.json().status, response.json().reason],
      ['pending', null],
      'moved: it waits for its new hour',
    );
    store.updateRun(row.id, { status, reason: 'attend' });
    const skip = await patch(row.id, { status: 'skipped' });
    assert.deepEqual([skip.statusCode, skip.json().status], [200, 'skipped']);
  }
});

test('a change of an occurrence that cannot be made writes nothing', async (t) => {
  const { call, store } = await serve(t);
  const created = (await call('POST', '/api/scheduled-items', template())).json();
  const off = (await call('POST', '/api/scheduled-items', template({ title: 'Éteint', enabled: false }))).json();
  const patch = (id, payload) => call('PATCH', `/api/scheduled-runs/${id}`, payload);
  const at = local(11, 8, 30);
  const virtual = virtualOccurrenceId(created.id, at);

  const refusals = [
    [virtual, undefined, 400, 'Un seul champ attendu'],
    [virtual, [], 400, 'Un seul champ attendu'],
    [virtual, {}, 400, 'Un seul champ attendu'],
    [virtual, { dueAt: local(11, 9), status: 'skipped' }, 400, 'Un seul champ attendu'],
    [virtual, { reason: 'x' }, 400, 'Un seul champ attendu'],
    [virtual, { dueAt: '2027-03-11' }, 400, 'dueAt : un instant en millisecondes attendu'],
    [virtual, { dueAt: 1.5 }, 400, 'dueAt : un instant en millisecondes attendu'],
    [virtual, { dueAt: clock.at }, 400, 'déjà passée'],
    [virtual, { dueAt: clock.at - HOUR }, 400, 'déjà passée'],
    [virtual, { status: 'running' }, 400, 'seule la valeur « skipped »'],
    [virtual, { status: 'cancelled' }, 400, 'seule la valeur « skipped »'],
    ['nope', { status: 'skipped' }, 404, 'Exécution introuvable'],
    [`nope@${at}`, { status: 'skipped' }, 404, 'Élément planifié introuvable'],
    [virtualOccurrenceId(created.id, at + 60_000), { status: 'skipped' }, 404, 'Cette occurrence n’existe plus'],
    [virtualOccurrenceId(created.id, local(10, 8, 30)), { status: 'skipped' }, 404, 'Cette occurrence n’existe plus'],
    [virtualOccurrenceId(off.id, at), { status: 'skipped' }, 404, 'Cette occurrence n’existe plus'],
    [`${created.id}@abc`, { status: 'skipped' }, 404, 'Exécution introuvable'],
  ];
  for (const [id, payload, status, fragment] of refusals) {
    const response = await patch(id, payload);
    assert.equal(response.statusCode, status, `${id} ${JSON.stringify(payload)}`);
    assert.ok(response.json().error.includes(fragment), `${response.json().error} sans « ${fragment} »`);
  }
  assert.deepEqual(
    store.runsDueBetween(0, local(31)).map((run) => run.id),
    [],
    'no row was written by a refusal',
  );
});

test('a to-do item is placed in the grid and taken off it, and the agenda is told', async (t) => {
  const { db, call } = await serve(t);
  const item = db.createTodo('Passer au garage');
  const patch = (payload) => call('PATCH', `/api/todos/${item.id}`, payload);

  const placed = await patch({ plannedAt: local(11, 17) });
  assert.equal(placed.statusCode, 200);
  assert.deepEqual(
    [placed.json().plannedAt, placed.json().plannedMinutes],
    [local(11, 17), 30],
    'a start alone gets thirty minutes',
  );
  const longer = await patch({ plannedMinutes: 90 });
  assert.deepEqual([longer.json().plannedAt, longer.json().plannedMinutes], [local(11, 17), 90]);
  const both = await patch({ plannedAt: local(12, 9), plannedMinutes: 15, done: true, text: 'Passer au garage Ada' });
  assert.deepEqual(
    [both.json().plannedAt, both.json().plannedMinutes, both.json().done, both.json().text],
    [local(12, 9), 15, true, 'Passer au garage Ada'],
  );
  const listed = (await call('GET', '/api/todos')).json().find((todo) => todo.id === item.id);
  assert.deepEqual([listed.plannedAt, listed.plannedMinutes], [local(12, 9), 15]);
  const off = await patch({ plannedAt: null });
  assert.deepEqual([off.json().plannedAt, off.json().plannedMinutes], [null, null], 'off the grid, with its length');

  const refusals = [
    [{}, 'Texte, état ou place dans l’agenda attendu'],
    [{ plannedAt: 'demain' }, 'plannedAt : un instant'],
    [{ plannedAt: -1 }, 'plannedAt : un instant'],
    [{ plannedMinutes: 0 }, 'plannedMinutes : un nombre entier'],
    [{ plannedMinutes: 1441 }, 'plannedMinutes : un nombre entier'],
    [{ plannedAt: null, plannedMinutes: 30 }, 'une durée ne va pas sans heure de début'],
  ];
  for (const [payload, fragment] of refusals) {
    const response = await patch(payload);
    assert.equal(response.statusCode, 400, JSON.stringify(payload));
    assert.ok(response.json().error.includes(fragment), `${response.json().error} sans « ${fragment} »`);
  }
  assert.equal((await call('PATCH', '/api/todos/nope', { plannedAt: 1 })).statusCode, 404);
  const created = await call('POST', '/api/todos', { text: 'Nouvelle' });
  assert.deepEqual([created.json().plannedAt, created.json().plannedMinutes], [null, null]);
});

test(
  'the agenda is announced on the events socket when an item, a run or the place of a to-do item changes, and not otherwise',
  { timeout: 30_000 },
  async (t) => {
    const { app, db, call } = await serve(t);
    await app.ready();
    const types = [];
    const socket = await app.injectWS(
      '/ws/events',
      {},
      { onInit: (ws) => ws.on('message', (data) => types.push(JSON.parse(data.toString()).type)) },
    );
    try {
      const count = () => types.filter((type) => type === 'agenda').length;
      const reached = (expected) =>
        new Promise((resolve) => {
          const check = () => {
            if (count() < expected) return;
            socket.off('message', check);
            resolve();
          };
          socket.on('message', check);
          check();
        });
      let expected = 0;
      const announced = async (label, response, status) => {
        assert.equal(response.statusCode, status, `${label} : ${response.body}`);
        expected += 1;
        await reached(expected);
      };

      assert.equal((await call('POST', '/api/scheduled-items', { kind: 'template' })).statusCode, 400);
      const created = await call('POST', '/api/scheduled-items', template());
      await announced('create', created, 201);
      const id = created.json().id;
      await announced('change', await call('PATCH', `/api/scheduled-items/${id}`, { title: 'Autre' }), 200);
      assert.equal((await call('PATCH', `/api/scheduled-items/${id}`, { title: '' })).statusCode, 400);
      assert.equal((await call('PATCH', `/api/scheduled-items/nope`, { title: 'x' })).statusCode, 404);
      await announced('run now', await call('POST', `/api/scheduled-items/${id}/run-now`), 202);
      assert.equal((await call('POST', '/api/scheduled-items/nope/run-now')).statusCode, 404);
      const virtual = virtualOccurrenceId(id, local(11, 8, 30));
      await announced('move', await call('PATCH', `/api/scheduled-runs/${virtual}`, { dueAt: local(11, 12) }), 200);
      assert.equal((await call('PATCH', `/api/scheduled-runs/${virtual}`, { dueAt: 1 })).statusCode, 400);
      await announced('delete', await call('DELETE', `/api/scheduled-items/${id}`), 204);
      assert.equal((await call('DELETE', `/api/scheduled-items/${id}`)).statusCode, 404);

      const todo = db.createTodo('Appeler');
      await announced('place', await call('PATCH', `/api/todos/${todo.id}`, { plannedAt: local(11, 17) }), 200);
      assert.equal((await call('PATCH', `/api/todos/${todo.id}`, { text: 'Appeler Ada' })).statusCode, 200);
      assert.equal((await call('PATCH', `/api/todos/${todo.id}`, { plannedAt: 'demain' })).statusCode, 400);
      await announced('take off', await call('PATCH', `/api/todos/${todo.id}`, { plannedAt: null }), 200);
      const plain = db.createTodo('Sans heure');
      assert.equal((await call('DELETE', `/api/todos/${plain.id}`)).statusCode, 204, 'not placed: nothing to announce');
      const doomed = db.createTodo('À supprimer');
      await announced('place again', await call('PATCH', `/api/todos/${doomed.id}`, { plannedAt: local(11, 18) }), 200);
      await announced('delete a placed to-do item', await call('DELETE', `/api/todos/${doomed.id}`), 204);
      const planned = db.createTodo('Pour finir');
      await announced('sentinel', await call('PATCH', `/api/todos/${planned.id}`, { plannedAt: local(12, 9) }), 200);
      assert.equal(count(), expected, 'one event for each change, none for a refusal or a change of text');
    } finally {
      socket.terminate();
    }
  },
);

test('[SPEC-AG-6] what the editor says is what the routes read: a new model, a task, and the change of a model, a task and an epic', async (t) => {
  const { db, project, call } = await serve(t);
  const at = clock.at + HOUR;
  const sent = (payload) => {
    assert.ok(!('error' in payload), JSON.stringify(payload));
    return payload;
  };
  const post = (payload) => call('POST', '/api/scheduled-items', sent(payload));
  const patch = (item, payload) => call('PATCH', `/api/scheduled-items/${item.id}`, sent(payload));
  const read = (response) => {
    assert.ok([200, 201].includes(response.statusCode), response.body);
    return parseLabelledItem(response.json());
  };

  // A new model, from the form as « Planifier » opens it: once, in a new session of the project.
  const fresh = read(
    await post(editor.inputOf({ ...editor.newDraft(at, project.id), title: 'Revue', instructions: 'Lire' })),
  );
  assert.deepEqual(
    [fresh.kind, fresh.title, fresh.recurrence, fresh.maxMinutes],
    ['template', 'Revue', { kind: 'once', at }, 30],
  );
  // The same model changed from the form of the stored item: weekly, on two days, in the session of its own settings.
  const weekly = {
    ...editor.draftOfItem(fresh),
    recurrence: 'weekly',
    days: [3, 1],
    time: '18:00',
    end: '2027-06-30',
    ownSettings: true,
    agent: 'codex',
    maxMinutes: '',
  };
  const changed = read(await patch(fresh, editor.patchOf(weekly)));
  assert.deepEqual(changed.recurrence, { kind: 'weekly', time: '18:00', days: [1, 3], end: '2027-06-30' });
  assert.deepEqual(
    [changed.maxMinutes, changed.execution.type, changed.execution.agent],
    [null, 'new-session', 'codex'],
  );
  // The form read back from the machine is the one that was written.
  assert.deepEqual(editor.draftOfItem(changed), { ...weekly, days: [1, 3], label: '' });

  // A model that types into a session, with its guards.
  const own = session(db, project.id);
  const imposed = read(
    await post(
      editor.inputOf({
        ...editor.newDraft(at, null),
        title: 'Relance',
        instructions: 'Continuer',
        execution: 'imposed-session',
        sessionId: own.id,
        guards: { ...editor.newDraft(at, null).guards, confirmBefore: true, oneAtATime: false },
      }),
    ),
  );
  assert.deepEqual(
    [imposed.execution, imposed.guards.confirmBefore, imposed.guards.oneAtATime],
    [{ type: 'imposed-session', sessionId: own.id }, true, false],
  );
  assert.equal(imposed.projectId, project.id, 'a model without a project takes the one of its session');

  // A task put on the grid: it keeps its own text and settings, the form gives the hour.
  const task = db.createTask(project.id, 'Huiler les gonds', null);
  const planned = read(await post(editor.inputOf(editor.taskDraft(task, at))));
  assert.deepEqual(
    [planned.kind, planned.taskId, planned.recurrence, planned.execution],
    ['task', task.id, { kind: 'once', at }, { type: 'backlog' }],
  );
  assert.notEqual(db.getTask(task.id).validatedAt, null, 'an hour posed in the editor validates the task');
  const later = read(
    await patch(
      planned,
      editor.patchOf({
        ...editor.draftOfItem(planned),
        time: '15:30',
        guards: { ...planned.guards, notifyOnFailure: false },
      }),
    ),
  );
  assert.equal(later.recurrence.kind, 'once');
  assert.equal(later.guards.notifyOnFailure, false);

  // An epic of the project: its hour and its guards change, nothing else is sent.
  const epic = db.createEpic(project.id, 'Poser les étagères', '', null);
  const entrusted = read(
    await post({
      kind: 'epic',
      epicId: epic.id,
      recurrence: once(at),
      execution: { type: 'imposed-session', sessionId: own.id },
    }),
  );
  const form = { ...editor.draftOfItem(entrusted), time: '16:45', enabled: false };
  const moved = read(await patch(entrusted, editor.patchOf(form)));
  assert.equal(moved.enabled, false);
  assert.equal(moved.recurrence.kind, 'once');
  assert.equal(moved.title, entrusted.title);
});

test('[SPEC-AG-6] the agenda of a day that starts at midnight holds the run left the evening before that goes on in it', async (t) => {
  const { db, project, call, store } = await serve(t);
  const created = await call(
    'POST',
    '/api/scheduled-items',
    template({ recurrence: { kind: 'once', at: local(11, 23, 50) } }),
  );
  assert.equal(created.statusCode, 201);
  const itemId = created.json().id;
  const own = session(db, project.id, 's-night');
  const left = local(10, 23, 50);
  const stored = store.insertRun({ itemId, dueAt: left, originalDueAt: null, status: 'pending' });
  store.updateRun(stored.id, { status: 'running', startedAt: left, sessionId: own.id });
  const idsOf = async (from, to) =>
    (await call('GET', `/api/agenda?from=${from}&to=${to}`))
      .json()
      .occurrences.filter((each) => each.stored)
      .map((each) => each.id);

  clock.at = local(11, 0, 10);
  assert.deepEqual(await idsOf(local(10), local(11)), [stored.id], 'the day it left');
  assert.deepEqual(
    await idsOf(local(11), local(12)),
    [stored.id],
    'the next day, which starts at midnight, while it goes on',
  );
  assert.deepEqual(await idsOf(local(12), local(13)), [], 'a day that starts after now');
  assert.deepEqual(await idsOf(local(9), local(10)), [], 'not before it left');
  clock.at = local(12, 9);
  assert.deepEqual(await idsOf(local(12), local(13)), [stored.id], 'it goes on: it ends now, in that day');

  store.updateRun(stored.id, { status: 'succeeded', finishedAt: local(11, 0, 20) });
  clock.at = local(12, 9);
  assert.deepEqual(await idsOf(local(11), local(12)), [stored.id], 'over after midnight: it was in that day');
  assert.deepEqual(await idsOf(local(12), local(13)), [], 'and not in the day after');
});

test('[SPEC-AG-6] the items of a task and of an epic say the project they work in, though they store none', async (t) => {
  const { db, project, call } = await serve(t);
  const task = db.createTask(project.id, 'Régler la pendule', null);
  const epic = db.createEpic(project.id, 'Refaire le cadran', '', null);
  const imposed = session(db, project.id);
  const make = async (payload) => (await call('POST', '/api/scheduled-items', payload)).json();
  const timed = await make({ kind: 'task', taskId: task.id, recurrence: once(local(11, 14)) });
  const entrusted = await make({
    kind: 'epic',
    epicId: epic.id,
    recurrence: once(local(12, 9)),
    execution: { type: 'imposed-session', sessionId: imposed.id },
  });
  const own = await make(template());
  const owners = (items) => Object.fromEntries(items.map((item) => [item.id, [item.projectId, item.ownerProjectId]]));
  const expected = {
    [timed.id]: [null, project.id],
    [entrusted.id]: [null, project.id],
    [own.id]: [project.id, project.id],
  };
  assert.deepEqual(owners([timed, entrusted, own]), expected, 'as created');
  const listed = (await call('GET', '/api/scheduled-items')).json();
  assert.deepEqual(owners(listed), expected, 'as listed');
  const agenda = (await call('GET', `/api/agenda?from=${local(10)}&to=${local(13)}`)).json();
  assert.deepEqual(owners(agenda.items), expected, 'as read by the agenda');
});
