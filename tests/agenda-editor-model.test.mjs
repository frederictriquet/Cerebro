import assert from 'node:assert/strict';
import { test } from 'node:test';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree } from './fixtures/component-harness.mjs';

// [SPEC-AG-6] The editor of a scheduled item, without the screen: the form as a draft, what it says to the server, and what
// the editor shows next to it.

const at = (month, day, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
// Monday 21 December 2026, 10:30.
const now = at(12, 21, 10, 30);
const model = await createTree({}).load('agenda/editor-model.ts');
const DEFAULT_GUARDS = {
  catchUp: true,
  oneAtATime: true,
  newSessionOverQuota: true,
  confirmBefore: false,
  notifyOnFailure: true,
};

const draftOf = (patch = {}) => ({
  ...model.newDraft(at(12, 22, 9), 'p1'),
  title: 'Revue du matin',
  instructions: 'Lire les messages',
  ...patch,
});
const stored = (patch = {}) => ({
  id: 'i1',
  kind: 'template',
  projectId: 'p1',
  taskId: null,
  epicId: null,
  title: 'Sauvegarde',
  instructions: 'Copier la base',
  maxMinutes: 45,
  enabled: true,
  createdAt: at(12, 1),
  updatedAt: at(12, 1),
  problem: null,
  label: 'Sauvegarde',
  recurrence: { kind: 'daily', time: '09:00', end: null },
  execution: { type: 'new-session' },
  guards: {},
  ...patch,
});

test('a new item is a model, once, at the next quarter of an hour of today or at 9 h of a day to come', () => {
  const draft = model.newDraft(at(12, 22, 9), 'p1');
  assert.equal(draft.kind, 'template');
  assert.equal(draft.itemId, null);
  assert.equal(draft.projectId, 'p1');
  assert.deepEqual([draft.recurrence, draft.date, draft.time], ['once', '2026-12-22', '09:00']);
  assert.deepEqual([draft.execution, draft.ownSettings, draft.sessionId], ['new-session', false, null]);
  assert.equal(draft.maxMinutes, '30', 'a model stops after 30 minutes unless told otherwise');
  assert.deepEqual(draft.guards, DEFAULT_GUARDS);
  assert.equal(draft.enabled, true);
  assert.equal(model.newDraft(at(12, 22, 9), null).projectId, null);

  // Today (or a day that is gone): the next quarter, a minute past a quarter included.
  assert.equal(model.nextQuarter(at(12, 21, 10, 30)), at(12, 21, 10, 45));
  assert.equal(model.nextQuarter(at(12, 21, 10, 31)), at(12, 21, 10, 45));
  assert.equal(model.nextQuarter(at(12, 21, 23, 50)), at(12, 22));
  assert.equal(model.planStart(at(12, 21), now), at(12, 21, 10, 45));
  assert.equal(model.planStart(at(12, 14), now), at(12, 21, 10, 45));
  // A day to come: 9 h, whatever the hour of the anchor, and whatever the clock does that day.
  assert.equal(model.planStart(at(12, 24, 17), now), at(12, 24, 9));
  assert.equal(model.planStart(at(3, 29, 12, 0, 2027), at(3, 20, 10, 0, 2027)), at(3, 29, 9, 0, 2027));
  // What the editor reads for the runs to come: from today's midnight for sixty days, within the span of a reading.
  const horizon = model.horizonPeriod(now);
  assert.deepEqual([horizon.from, horizon.to], [at(12, 21), at(2, 19, 0, 0, 2027)]);
  assert.ok(horizon.to - horizon.from <= 62 * 86_400_000);
});

test('« Planifier une tâche récurrente… » of the palette starts a daily model from the text typed there', () => {
  const text = '  Relancer les paniers en retard\nchaque lundi  ';
  const draft = model.recurringDraft(at(12, 21, 10, 45), 'p1', text);
  assert.deepEqual([draft.kind, draft.recurrence, draft.itemId, draft.projectId], ['template', 'daily', null, 'p1']);
  assert.deepEqual([draft.date, draft.time], ['2026-12-21', '10:45']);
  assert.equal(draft.title, 'Relancer les paniers en retard', 'the first line, trimmed, is the title');
  assert.equal(draft.instructions, text, 'the whole text is the instructions');
  assert.deepEqual(
    { ...draft, recurrence: 'once', title: '', instructions: '' },
    model.newDraft(at(12, 21, 10, 45), 'p1'),
    'everything else is a new model',
  );
  assert.equal(model.recurringDraft(at(12, 21, 10, 45), null, 'x').projectId, null);
  const long = model.recurringDraft(at(12, 21, 10, 45), null, `${'a'.repeat(250)}\n${'b'.repeat(25_000)}`);
  assert.equal(long.title.length, 200, 'a title holds 200 characters');
  assert.equal(long.instructions.length, 20_000, 'instructions hold 20 000 characters');
});

test('the day and the hour of the form are read back to an instant, or refused', () => {
  assert.equal(model.dayText(at(12, 5, 23, 59)), '2026-12-05');
  assert.equal(model.timeText(at(12, 5, 8, 5)), '08:05');
  assert.equal(model.instantOf('2026-12-22', '09:30'), at(12, 22, 9, 30));
  for (const [day, hour] of [
    ['2026-02-30', '09:00'],
    ['2026-13-01', '09:00'],
    ['22/12/2026', '09:00'],
    ['2026-12-22', '24:00'],
    ['2026-12-22', '9:00'],
    ['', ''],
  ])
    assert.equal(model.instantOf(day, hour), null, `${day} ${hour}`);
});

test('a model says to the server what its form says, kind of recurrence by kind', () => {
  const input = model.inputOf(draftOf());
  assert.deepEqual(input, {
    kind: 'template',
    projectId: 'p1',
    taskId: null,
    epicId: null,
    title: 'Revue du matin',
    instructions: 'Lire les messages',
    recurrence: { kind: 'once', at: at(12, 22, 9) },
    maxMinutes: 30,
    execution: { type: 'new-session' },
    guards: DEFAULT_GUARDS,
    enabled: true,
  });
  const recurrence = (patch) => model.inputOf(draftOf(patch)).recurrence;
  assert.deepEqual(recurrence({ recurrence: 'daily', time: '08:30' }), { kind: 'daily', time: '08:30', end: null });
  assert.deepEqual(recurrence({ recurrence: 'weekdays', time: '08:30', end: '2027-01-31' }), {
    kind: 'weekdays',
    time: '08:30',
    end: '2027-01-31',
  });
  assert.deepEqual(recurrence({ recurrence: 'weekly', time: '17:00', days: [5, 1, 3] }), {
    kind: 'weekly',
    time: '17:00',
    days: [1, 3, 5],
    end: null,
  });
  assert.deepEqual(recurrence({ recurrence: 'cron', cron: ' 30 8 * * 1-5 ', end: '2027-03-01' }), {
    kind: 'cron',
    expression: '30 8 * * 1-5',
    end: '2027-03-01',
  });
  // The day belongs to « Une fois » alone: a daily item keeps the time and ignores it.
  assert.deepEqual(recurrence({ recurrence: 'daily', date: '2026-12-25', time: '07:15' }), {
    kind: 'daily',
    time: '07:15',
    end: null,
  });
  assert.deepEqual(recurrence({ date: '2026-12-25', time: '07:15' }), { kind: 'once', at: at(12, 25, 7, 15) });
  // The name and the instruction lose their margins; an empty duration is none.
  const trimmed = model.inputOf(draftOf({ title: '  Revue  ', instructions: '\n Lire \n', maxMinutes: '' }));
  assert.deepEqual([trimmed.title, trimmed.instructions, trimmed.maxMinutes], ['Revue', 'Lire', null]);
  assert.equal(model.inputOf(draftOf({ maxMinutes: '90' })).maxMinutes, 90);
  assert.equal(model.inputOf(draftOf({ enabled: false })).enabled, false);
  const guards = { ...DEFAULT_GUARDS, confirmBefore: true, catchUp: false };
  assert.deepEqual(model.inputOf(draftOf({ guards })).guards, guards);
});

test('a new session follows the project unless the item has its own agent, model and effort', () => {
  const execution = (patch) => model.inputOf(draftOf(patch)).execution;
  assert.deepEqual(execution({}), { type: 'new-session' });
  // What was chosen while the item followed the project is not sent.
  assert.deepEqual(execution({ agent: 'codex', model: 'm', effort: 'high' }), { type: 'new-session' });
  assert.deepEqual(execution({ ownSettings: true, agent: 'codex', model: 'm', effort: 'high' }), {
    type: 'new-session',
    agent: 'codex',
    model: 'm',
    effort: 'high',
  });
  assert.deepEqual(execution({ ownSettings: true, agent: 'claude', model: null, effort: null }), {
    type: 'new-session',
    agent: 'claude',
    model: null,
    effort: null,
  });
  assert.deepEqual(execution({ account: 'travail' }), { type: 'new-session', account: 'travail' });
  assert.deepEqual(execution({ execution: 'imposed-session', sessionId: 's1', account: 'travail' }), {
    type: 'imposed-session',
    sessionId: 's1',
  });
  // An item that types into a session may name no project: the machine takes the one of the session.
  assert.equal(
    model.inputOf(draftOf({ execution: 'imposed-session', sessionId: 's1', projectId: null })).projectId,
    null,
  );
});

test('what the form lacks is said in the words of the field, and nothing is sent', () => {
  const problem = (patch) => model.inputOf(draftOf(patch)).error;
  assert.equal(problem({ title: '  ' }), 'Nom : un texte est attendu');
  assert.equal(problem({ title: 'x'.repeat(201) }), 'Nom : 200 caractères au plus');
  assert.equal(problem({ instructions: '' }), 'Consigne : un texte est attendu');
  assert.equal(problem({ instructions: 'x'.repeat(20_001) }), 'Consigne : 20000 caractères au plus');
  assert.equal(problem({ projectId: null }), 'Projet : une nouvelle session s’ouvre dans un projet, à choisir');
  assert.equal(
    problem({ execution: 'imposed-session', sessionId: null, projectId: null }),
    'Session imposée : choisir la session qui reçoit la consigne',
  );
  assert.equal(problem({ date: '2026-02-30' }), 'Jour et heure : une date et une heure valides sont attendues');
  assert.equal(problem({ time: '25:00' }), 'Jour et heure : une date et une heure valides sont attendues');
  assert.equal(problem({ recurrence: 'daily', time: '' }), 'Heure : HH:MM attendu');
  assert.equal(problem({ recurrence: 'weekly', days: [] }), 'Hebdomadaire : choisir au moins un jour');
  assert.equal(
    problem({ recurrence: 'cron', cron: '  ' }),
    'Cron : une expression à cinq champs est attendue (« 30 8 * * 1-5 »)',
  );
  assert.equal(problem({ recurrence: 'daily', end: '2026-13-01' }), 'Fin : une date valide est attendue');
  for (const minutes of ['0', '1441', '1.5', 'dix', '-3'])
    assert.equal(
      problem({ maxMinutes: minutes }),
      'Durée maximale : un nombre entier de minutes entre 1 et 1440, ou vide',
      minutes,
    );
  // The first thing wrong is the one said: the recurrence, then the execution, then the model.
  assert.equal(problem({ title: '', recurrence: 'weekly', days: [] }), 'Hebdomadaire : choisir au moins un jour');
  assert.equal(
    problem({ title: '', execution: 'imposed-session', sessionId: null }),
    'Session imposée : choisir la session qui reçoit la consigne',
  );
});

test('« À une heure… » of an epic starts a draft in an imposed session, to be given a session before it is saved [SPEC-AG-11]', () => {
  const epic = { id: 'e1', title: 'Poser les étagères', projectId: 'p1' };
  const draft = model.epicDraft(epic, at(12, 22, 18, 30));
  assert.deepEqual(
    [draft.itemId, draft.kind, draft.epicId, draft.taskId, draft.label, draft.projectId, draft.execution],
    [null, 'epic', 'e1', null, 'Poser les étagères', 'p1', 'imposed-session'],
  );
  assert.deepEqual(
    [draft.recurrence, draft.date, draft.time, draft.sessionId, draft.maxMinutes],
    ['once', '2026-12-22', '18:30', null, ''],
  );
  // A session is the one thing missing: the editor says so instead of saving.
  assert.ok('error' in model.inputOf(draft));
  assert.deepEqual(model.inputOf({ ...draft, sessionId: 's1', title: 'x', instructions: 'y' }), {
    kind: 'epic',
    projectId: null,
    taskId: null,
    epicId: 'e1',
    title: '',
    instructions: '',
    recurrence: { kind: 'once', at: at(12, 22, 18, 30) },
    maxMinutes: null,
    execution: { type: 'imposed-session', sessionId: 's1' },
    guards: DEFAULT_GUARDS,
    enabled: true,
  });
});

test('a task or an epic keeps its name and its instruction: only the hour, the session and the guards are sent', () => {
  const task = { id: 't1', text: 'Mettre à jour les dépendances', projectId: 'p1' };
  const draft = model.taskDraft(task, at(12, 22, 14));
  assert.deepEqual(
    [draft.kind, draft.taskId, draft.label, draft.execution, draft.projectId],
    ['task', 't1', 'Mettre à jour les dépendances', 'backlog', 'p1'],
  );
  assert.equal(draft.maxMinutes, '');
  // A name and an instruction typed meanwhile are not sent: they belong to the backlog.
  assert.deepEqual(model.inputOf({ ...draft, title: 'x', instructions: 'y', maxMinutes: '20' }), {
    kind: 'task',
    projectId: null,
    taskId: 't1',
    epicId: null,
    title: '',
    instructions: '',
    recurrence: { kind: 'once', at: at(12, 22, 14) },
    maxMinutes: null,
    execution: { type: 'backlog' },
    guards: DEFAULT_GUARDS,
    enabled: true,
  });
  assert.deepEqual(model.patchOf({ ...draft, itemId: 'i9' }), {
    recurrence: { kind: 'once', at: at(12, 22, 14) },
    execution: { type: 'backlog' },
    guards: DEFAULT_GUARDS,
    enabled: true,
  });
  const epic = { ...draft, kind: 'epic', taskId: null, epicId: 'e1', execution: 'imposed-session', sessionId: 's4' };
  assert.deepEqual(model.inputOf(epic).execution, { type: 'imposed-session', sessionId: 's4' });
  assert.equal(model.inputOf(epic).epicId, 'e1');
  assert.equal(
    model.inputOf({ ...epic, sessionId: null }).error,
    'Session imposée : choisir la session qui reçoit la consigne',
  );
  assert.equal(
    model.inputOf({ ...draft, date: 'demain' }).error,
    'Jour et heure : une date et une heure valides sont attendues',
  );

  // A stored model changes all of its form.
  assert.deepEqual(model.patchOf({ ...draftOf(), itemId: 'i1' }), {
    projectId: 'p1',
    title: 'Revue du matin',
    instructions: 'Lire les messages',
    maxMinutes: 30,
    recurrence: { kind: 'once', at: at(12, 22, 9) },
    execution: { type: 'new-session' },
    guards: DEFAULT_GUARDS,
    enabled: true,
  });
  assert.equal(model.patchOf({ ...draftOf({ title: '' }), itemId: 'i1' }).error, 'Nom : un texte est attendu');
});

test('a stored item opens as the form that sends it back unchanged', () => {
  const back = (item) => {
    const draft = model.draftOfItem(item);
    assert.equal(draft.itemId, item.id);
    return model.inputOf(draft);
  };
  const same = (item) => {
    const input = back(item);
    for (const key of ['kind', 'projectId', 'taskId', 'epicId', 'title', 'instructions', 'maxMinutes', 'enabled'])
      assert.deepEqual(input[key], item[key], `${item.recurrence.kind} ${key}`);
    assert.deepEqual(input.recurrence, item.recurrence);
    assert.deepEqual(input.execution, item.execution);
    assert.deepEqual(input.guards, { ...DEFAULT_GUARDS, ...item.guards });
  };
  same(stored());
  same(stored({ recurrence: { kind: 'weekdays', time: '07:45', end: '2027-02-01' }, maxMinutes: null }));
  same(stored({ recurrence: { kind: 'weekly', time: '18:00', days: [2, 4], end: null }, enabled: false }));
  same(stored({ recurrence: { kind: 'cron', expression: '*/15 9-17 * * 1-5', end: null } }));
  same(stored({ recurrence: { kind: 'once', at: at(12, 24, 16, 20) } }));
  same(stored({ execution: { type: 'new-session', agent: 'codex', model: null, effort: 'low', account: 'travail' } }));
  same(
    stored({ execution: { type: 'imposed-session', sessionId: 's1' }, projectId: null, guards: { oneAtATime: false } }),
  );
  same(
    stored({
      kind: 'task',
      taskId: 't1',
      title: '',
      instructions: '',
      maxMinutes: null,
      projectId: null,
      label: 'Mettre à jour',
      recurrence: { kind: 'once', at: at(12, 23, 9) },
      execution: { type: 'backlog' },
    }),
  );

  const own = model.draftOfItem(
    stored({ execution: { type: 'new-session', agent: 'codex', model: 'm', effort: null } }),
  );
  assert.deepEqual([own.ownSettings, own.agent, own.model, own.effort, own.account], [true, 'codex', 'm', null, '']);
  const followed = model.draftOfItem(stored({ execution: { type: 'new-session', account: 'travail' } }));
  assert.deepEqual([followed.ownSettings, followed.agent, followed.account], [false, 'claude', 'travail']);
  const once = model.draftOfItem(stored({ recurrence: { kind: 'once', at: at(12, 24, 16, 20) } }));
  assert.deepEqual([once.recurrence, once.date, once.time], ['once', '2026-12-24', '16:20']);
  const weekly = model.draftOfItem(
    stored({ recurrence: { kind: 'weekly', time: '18:00', days: [2, 4], end: '2027-01-01' } }),
  );
  assert.deepEqual([weekly.days, weekly.end, weekly.time], [[2, 4], '2027-01-01', '18:00']);
  // The label is the name of a task or of an epic; a model has its own title.
  assert.equal(model.draftOfItem(stored()).label, '');
  assert.equal(model.draftOfItem(stored({ kind: 'epic', label: 'Migration', epicId: 'e1' })).label, 'Migration');
  // A row that cannot be read has nothing to edit.
  assert.equal(
    model.draftOfItem({
      ...stored(),
      problem: 'récurrence illisible',
      recurrence: null,
      execution: null,
      guards: null,
    }),
    null,
  );
});

test('a model is copied under another name, and a task or an epic is planned once', () => {
  const draft = model.draftOfItem(stored());
  const copy = model.duplicateDraft(draft);
  assert.equal(copy.itemId, null);
  assert.equal(copy.title, 'Sauvegarde (copie)');
  assert.deepEqual({ ...copy, itemId: draft.itemId, title: draft.title }, draft);
  assert.notEqual(copy.guards, draft.guards, 'the copy has its own guards');
  assert.equal(model.duplicateDraft({ ...draft, title: 'x'.repeat(200) }).title.length, 200);
  assert.equal(model.duplicateDraft({ ...draft, kind: 'task' }), null);
  assert.equal(model.duplicateDraft({ ...draft, kind: 'epic' }), null);
});

test('« 3 sur 4 réussies » says how the runs that are over went, and nothing for a machine that does not say', () => {
  assert.equal(model.historyText({ succeeded: 3, total: 4 }), '3 sur 4 réussies');
  assert.equal(model.historyText({ succeeded: 1, total: 4 }), '1 sur 4 réussie');
  assert.equal(model.historyText({ succeeded: 0, total: 2 }), '0 sur 2 réussie');
  assert.equal(model.historyText({ succeeded: 2, total: 2 }), '2 sur 2 réussies');
  assert.equal(model.historyText({ succeeded: 0, total: 0 }), 'Aucune exécution terminée');
  assert.equal(model.historyText(undefined), null);
});

test('the runs to come of an item are those that have not started, the nearest first, five at most', () => {
  const run = (id, status, dueAt, itemId = 'i1') => ({ id, itemId, status, dueAt, originalDueAt: dueAt });
  const view = {
    occurrences: [
      run('r6', 'pending', at(12, 28, 9)),
      run('r1', 'running', at(12, 21, 10)),
      run('r2', 'pending', at(12, 22, 9)),
      run('r3', 'waiting-confirm', at(12, 23, 9)),
      run('r4', 'succeeded', at(12, 20, 9)),
      run('r5', 'waiting-place', at(12, 21, 10, 31)),
      run('x1', 'pending', at(12, 22, 9), 'i2'),
      run('r7', 'skipped', at(12, 24, 9)),
      run('r8', 'pending', at(12, 29, 9)),
      run('r9', 'pending', at(12, 30, 9)),
      run('r10', 'pending', at(12, 31, 9)),
    ],
  };
  const rows = model.nextRuns(view, 'i1', now);
  assert.deepEqual(
    rows.map((row) => row.id),
    ['r5', 'r2', 'r3', 'r6', 'r8'],
  );
  assert.deepEqual(rows[0], { id: 'r5', at: at(12, 21, 10, 31), when: '10:31', state: 'en attente d’une place' });
  assert.deepEqual([rows[1].when, rows[1].state], ['Dem. 09:00', null]);
  assert.equal(rows[2].state, 'en attente de confirmation');
  assert.equal(model.nextRuns(view, 'i1', now, 2).length, 2);
  assert.deepEqual(model.nextRuns(view, 'i3', now), []);
  assert.deepEqual(model.nextRuns(null, 'i1', now), []);
});

test('each session an item can type into says its state and what happens to the run in it', () => {
  const session = (id, status, patch = {}) => ({
    id,
    projectId: 'p1',
    title: `Session ${id}`,
    status,
    createdAt: at(12, 21, 8),
    updatedAt: at(12, 21, 10),
    pendingFindings: 0,
    ...patch,
  });
  const projects = [
    { id: 'p1', name: 'Fournil' },
    { id: 'p2', name: 'Atelier' },
  ];
  const sessions = [
    session('a', 'running', { updatedAt: at(12, 21, 10, 20) }),
    session('b', 'waiting', { updatedAt: at(12, 21, 10, 10) }),
    session('c', 'idle', { updatedAt: at(12, 21, 10, 5) }),
    session('d', 'exited', { updatedAt: at(12, 21, 10, 15), projectId: 'p2' }),
    session('e', 'idle', { updatedAt: at(12, 10, 9) }),
    session('f', 'starting', { updatedAt: at(12, 21, 10, 25), title: '' }),
  ];
  const rows = model.sessionChoices(sessions, projects, now, null);
  assert.deepEqual(
    rows.map((row) => row.id),
    ['f', 'a', 'd', 'b', 'c', 'e'],
    'the most recently active first',
  );
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId.a.label, 'Session a');
  assert.equal(byId.f.label, 'Session', 'a session without a title still has a name');
  assert.equal(
    byId.a.detail,
    'Fournil · En cours · occupée : l’exécution attend la fin du tour (30 min au plus), puis passe au créneau suivant',
  );
  assert.match(byId.f.detail, /^Fournil · Démarrage · occupée/);
  assert.equal(
    byId.b.detail,
    'Fournil · En attente · attend une réponse : rien n’est envoyé, l’exécution passe au créneau suivant',
  );
  assert.equal(byId.c.detail, 'Fournil · Inactif · libre : reçoit la consigne telle quelle');
  assert.equal(byId.d.detail, 'Atelier · Terminé · terminée : reprise avant l’envoi');
  assert.equal(byId.e.detail, 'Fournil · En sommeil · libre : reçoit la consigne telle quelle');
  // An epic is typed into a session of its own project.
  assert.deepEqual(
    model.sessionChoices(sessions, projects, now, 'p2').map((row) => row.id),
    ['d'],
  );
  // A session of a project that is gone still has its state.
  assert.match(
    model.sessionChoices([session('g', 'idle', { projectId: 'p9' })], projects, now, null)[0].detail,
    /^Inactif · libre/,
  );
  assert.equal(model.projectOfEpic([{ id: 'e1', projectId: 'p2' }], 'e1'), 'p2');
  assert.equal(model.projectOfEpic([{ id: 'e1', projectId: 'p2' }], 'e2'), null);
  assert.equal(model.projectOfEpic([], null), null);
});

test('the limits of the form are included, and the spaces around a text count for nothing', () => {
  const input = (patch) => model.inputOf(draftOf(patch));
  assert.equal(input({ title: 'x'.repeat(200) }).error, undefined);
  assert.equal(input({ instructions: 'x'.repeat(20_000) }).error, undefined);
  assert.equal(input({ maxMinutes: '1440' }).maxMinutes, 1440);
  assert.equal(input({ maxMinutes: '1' }).maxMinutes, 1);
  assert.equal(input({ title: ` ${'x'.repeat(200)} ` }).title.length, 200);
  assert.equal(input({ instructions: `\n ${'x'.repeat(20_000)} ` }).instructions.length, 20_000);
  assert.equal(input({ instructions: ' \n ' }).error, 'Consigne : un texte est attendu');
});

test('an item that names an agent, a model or an effort has settings of its own, whichever of the three it names', () => {
  for (const [named, expected] of [
    [{ agent: 'codex' }, ['codex', null, null]],
    [{ model: 'm' }, ['claude', 'm', null]],
    [{ effort: 'low' }, ['claude', null, 'low']],
  ]) {
    const draft = model.draftOfItem(stored({ execution: { type: 'new-session', ...named } }));
    assert.deepEqual(
      [draft.ownSettings, draft.agent, draft.model, draft.effort],
      [true, ...expected],
      JSON.stringify(named),
    );
  }
});
