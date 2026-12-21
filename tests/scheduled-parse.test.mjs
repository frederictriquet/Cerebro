import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_GUARDS,
  INSTRUCTIONS_MAX,
  MAX_MINUTES_LIMIT,
  MOVABLE_STATUSES,
  RUN_STATUSES,
  TITLE_MAX,
  parseExecution,
  parseGuards,
  parseItemInput,
  parseItemPatch,
} from '../shared/scheduled.ts';
import { PLANNED_MINUTES_MAX, todoPlan } from '../shared/todos.ts';

// [SPEC-AG-2] [SPEC-AG-3] [SPEC-AG-7] What a client may send about a scheduled item: each refusal says why.

const ONCE = { kind: 'once', at: 1_800_000_000_000 };
const DAILY = { kind: 'daily', time: '08:30' };
const TEMPLATE = {
  kind: 'template',
  title: 'Revue du matin',
  instructions: 'Lire les messages',
  recurrence: DAILY,
  execution: { type: 'new-session' },
};

function refused(result, fragment, label) {
  assert.ok('error' in result, `${label} : devrait être refusé`);
  assert.ok(result.error.includes(fragment), `${label} : « ${result.error} » sans « ${fragment} »`);
}

test('an execution is a new session, an imposed session or the backlog, and nothing else', () => {
  assert.deepEqual(parseExecution({ type: 'new-session' }), { type: 'new-session' });
  assert.deepEqual(
    parseExecution({ type: 'new-session', agent: 'codex', model: 'gpt-x', effort: 'high', account: 'a1' }),
    { type: 'new-session', agent: 'codex', model: 'gpt-x', effort: 'high', account: 'a1' },
  );
  assert.deepEqual(parseExecution({ type: 'new-session', model: null, effort: null, account: null }), {
    type: 'new-session',
    model: null,
    effort: null,
    account: null,
  });
  assert.deepEqual(parseExecution({ type: 'imposed-session', sessionId: 's1' }), {
    type: 'imposed-session',
    sessionId: 's1',
  });
  assert.deepEqual(parseExecution({ type: 'backlog' }), { type: 'backlog' });

  const cases = [
    [null, 'un objet est attendu'],
    [[], 'un objet est attendu'],
    ['new-session', 'un objet est attendu'],
    [{}, 'type « undefined » inconnu'],
    [{ type: 'command' }, 'type « command » inconnu'],
    [{ type: 'new-session', sessionId: 's1' }, 'champ « sessionId » inconnu pour une nouvelle session'],
    [{ type: 'new-session', agent: 'copilot' }, 'agent inconnu'],
    [{ type: 'new-session', model: 5 }, 'le modèle est un texte ou null'],
    [{ type: 'new-session', effort: 'extreme' }, 'effort inconnu'],
    [{ type: 'new-session', account: 7 }, 'le compte est un identifiant ou null'],
    [{ type: 'imposed-session' }, 'la session imposée est attendue'],
    [{ type: 'imposed-session', sessionId: '' }, 'la session imposée est attendue'],
    [{ type: 'imposed-session', sessionId: 's1', agent: 'claude' }, 'champ « agent » inconnu pour une session imposée'],
    [{ type: 'backlog', sessionId: 's1' }, 'champ « sessionId » inconnu'],
  ];
  for (const [raw, fragment] of cases) refused(parseExecution(raw), fragment, JSON.stringify(raw));
});

test('the guards are booleans of the five known names, and each default is the one the editor shows', () => {
  assert.deepEqual(parseGuards({}), {});
  assert.deepEqual(
    parseGuards({
      catchUp: false,
      oneAtATime: false,
      newSessionOverQuota: false,
      confirmBefore: true,
      notifyOnFailure: false,
    }),
    { catchUp: false, oneAtATime: false, newSessionOverQuota: false, confirmBefore: true, notifyOnFailure: false },
  );
  refused(parseGuards(null), 'un objet est attendu', 'null');
  refused(parseGuards([]), 'un objet est attendu', 'array');
  refused(parseGuards({ catchup: true }), '« catchup » inconnu', 'unknown key');
  refused(parseGuards({ confirmBefore: 'oui' }), '« confirmBefore » est un booléen', 'text');
  assert.deepEqual(DEFAULT_GUARDS, {
    catchUp: true,
    oneAtATime: true,
    newSessionOverQuota: true,
    confirmBefore: false,
    notifyOnFailure: true,
  });
});

test('a template is read with its defaults: thirty minutes, no project, enabled, no guard changed', () => {
  assert.deepEqual(parseItemInput({ ...TEMPLATE, title: '  Revue du matin  ', instructions: ' Lire les messages\n' }), {
    kind: 'template',
    projectId: null,
    taskId: null,
    epicId: null,
    title: 'Revue du matin',
    instructions: 'Lire les messages',
    recurrence: { kind: 'daily', time: '08:30', end: null },
    maxMinutes: 30,
    execution: { type: 'new-session' },
    guards: {},
    enabled: true,
  });
  const full = parseItemInput({
    ...TEMPLATE,
    projectId: 'p1',
    maxMinutes: null,
    execution: { type: 'imposed-session', sessionId: 's1' },
    guards: { confirmBefore: true },
    enabled: false,
  });
  assert.deepEqual(
    [full.projectId, full.maxMinutes, full.execution, full.guards, full.enabled],
    ['p1', null, { type: 'imposed-session', sessionId: 's1' }, { confirmBefore: true }, false],
  );
  for (const maxMinutes of [1, 90, MAX_MINUTES_LIMIT])
    assert.equal(parseItemInput({ ...TEMPLATE, maxMinutes }).maxMinutes, maxMinutes);
  assert.equal(parseItemInput({ ...TEMPLATE, title: 'a'.repeat(TITLE_MAX) }).title.length, TITLE_MAX);
  assert.equal(
    parseItemInput({ ...TEMPLATE, instructions: 'a'.repeat(INSTRUCTIONS_MAX) }).instructions.length,
    INSTRUCTIONS_MAX,
  );
});

test('a template that cannot be scheduled says what is wrong', () => {
  const cases = [
    [null, 'un objet est attendu'],
    [[], 'un objet est attendu'],
    [{ ...TEMPLATE, extra: 1 }, 'champ « extra » inconnu'],
    [{ ...TEMPLATE, kind: 'recurring' }, 'sorte « recurring » inconnue'],
    [{ ...TEMPLATE, kind: undefined }, 'sorte « undefined » inconnue'],
    [{ ...TEMPLATE, recurrence: undefined }, 'Récurrence'],
    [{ ...TEMPLATE, recurrence: { kind: 'cron', expression: '0 0 31 2 *' } }, 'aucun jour du calendrier'],
    [{ ...TEMPLATE, title: undefined }, 'Titre : un texte est attendu'],
    [{ ...TEMPLATE, title: '   ' }, 'Titre : un texte est attendu'],
    [{ ...TEMPLATE, title: 'a'.repeat(TITLE_MAX + 1) }, `${TITLE_MAX} caractères au plus`],
    [{ ...TEMPLATE, instructions: '' }, 'Consigne : un texte est attendu'],
    [{ ...TEMPLATE, instructions: 'a'.repeat(INSTRUCTIONS_MAX + 1) }, `${INSTRUCTIONS_MAX} caractères au plus`],
    [{ ...TEMPLATE, execution: undefined }, 'nouvelle session ou session imposée attendue'],
    [{ ...TEMPLATE, execution: { type: 'backlog' } }, 'un modèle se lance dans une nouvelle session'],
    [{ ...TEMPLATE, execution: { type: 'imposed-session' } }, 'la session imposée est attendue'],
    [{ ...TEMPLATE, taskId: 't1' }, 'il ne désigne ni tâche ni epic'],
    [{ ...TEMPLATE, epicId: 'e1' }, 'il ne désigne ni tâche ni epic'],
    [{ ...TEMPLATE, maxMinutes: 0 }, 'Durée maximale'],
    [{ ...TEMPLATE, maxMinutes: MAX_MINUTES_LIMIT + 1 }, 'Durée maximale'],
    [{ ...TEMPLATE, maxMinutes: 1.5 }, 'Durée maximale'],
    [{ ...TEMPLATE, maxMinutes: '30' }, 'Durée maximale'],
    [{ ...TEMPLATE, projectId: '' }, 'Projet : un identifiant'],
    [{ ...TEMPLATE, projectId: 4 }, 'Projet : un identifiant'],
    [{ ...TEMPLATE, guards: { catchup: true } }, '« catchup » inconnu'],
    [{ ...TEMPLATE, enabled: 'oui' }, 'Activé : un booléen est attendu'],
  ];
  for (const [raw, fragment] of cases) refused(parseItemInput(raw), fragment, JSON.stringify(raw)?.slice(0, 90));
});

test('a backlog task is planned once, by its id, and keeps its own text and settings', () => {
  assert.deepEqual(parseItemInput({ kind: 'task', taskId: 't1', recurrence: ONCE }), {
    kind: 'task',
    projectId: null,
    taskId: 't1',
    epicId: null,
    title: '',
    instructions: '',
    recurrence: ONCE,
    maxMinutes: null,
    execution: { type: 'backlog' },
    guards: {},
    enabled: true,
  });
  const given = parseItemInput({
    kind: 'task',
    taskId: 't1',
    recurrence: ONCE,
    title: '',
    instructions: '',
    maxMinutes: null,
    execution: { type: 'backlog' },
    guards: { notifyOnFailure: false },
    enabled: false,
  });
  assert.deepEqual([given.guards, given.enabled], [{ notifyOnFailure: false }, false]);
  const cases = [
    [{ kind: 'task', recurrence: ONCE }, 'la tâche est attendue'],
    [{ kind: 'task', taskId: '', recurrence: ONCE }, 'la tâche est attendue'],
    [{ kind: 'task', taskId: 7, recurrence: ONCE }, 'la tâche est attendue'],
    [{ kind: 'task', taskId: 't1', epicId: 'e1', recurrence: ONCE }, 'ne désigne pas l’autre sorte'],
    [{ kind: 'task', taskId: 't1', recurrence: DAILY }, 'part une fois, à l’heure posée'],
    [{ kind: 'task', taskId: 't1', recurrence: { kind: 'cron', expression: '0 9 * * *' } }, 'part une fois'],
    [{ kind: 'task', taskId: 't1', recurrence: ONCE, title: 'Autre titre' }, 'garde son titre et sa consigne'],
    [
      { kind: 'task', taskId: 't1', recurrence: ONCE, instructions: 'Autre consigne' },
      'garde son titre et sa consigne',
    ],
    [{ kind: 'task', taskId: 't1', recurrence: ONCE, maxMinutes: 30 }, 'n’en a pas'],
    [
      { kind: 'task', taskId: 't1', recurrence: ONCE, execution: { type: 'new-session' } },
      'seule « backlog » est possible',
    ],
    [
      { kind: 'task', taskId: 't1', recurrence: ONCE, execution: { type: 'imposed-session', sessionId: 's1' } },
      'seule « backlog » est possible',
    ],
  ];
  for (const [raw, fragment] of cases) refused(parseItemInput(raw), fragment, JSON.stringify(raw));
});

test('an epic is entrusted to an imposed session at an hour', () => {
  const entrusted = { type: 'imposed-session', sessionId: 's1' };
  assert.deepEqual(parseItemInput({ kind: 'epic', epicId: 'e1', recurrence: ONCE, execution: entrusted }), {
    kind: 'epic',
    projectId: null,
    taskId: null,
    epicId: 'e1',
    title: '',
    instructions: '',
    recurrence: ONCE,
    maxMinutes: null,
    execution: entrusted,
    guards: {},
    enabled: true,
  });
  const cases = [
    [{ kind: 'epic', recurrence: ONCE, execution: entrusted }, 'l’epic est attendu'],
    [
      { kind: 'epic', epicId: 'e1', taskId: 't1', recurrence: ONCE, execution: entrusted },
      'ne désigne pas l’autre sorte',
    ],
    [{ kind: 'epic', epicId: 'e1', recurrence: ONCE }, 'la session imposée est attendue'],
    [
      { kind: 'epic', epicId: 'e1', recurrence: ONCE, execution: { type: 'backlog' } },
      'un epic se confie à une session imposée',
    ],
    [
      { kind: 'epic', epicId: 'e1', recurrence: ONCE, execution: { type: 'new-session' } },
      'un epic se confie à une session imposée',
    ],
    [{ kind: 'epic', epicId: 'e1', recurrence: DAILY, execution: entrusted }, 'part une fois'],
    [
      { kind: 'epic', epicId: 'e1', recurrence: ONCE, execution: entrusted, title: 'Titre' },
      'garde son titre et sa consigne',
    ],
    [{ kind: 'epic', epicId: 'e1', recurrence: ONCE, execution: entrusted, maxMinutes: 10 }, 'n’en a pas'],
  ];
  for (const [raw, fragment] of cases) refused(parseItemInput(raw), fragment, JSON.stringify(raw));
});

test('a change is read for the kind of the item, and says when something cannot change', () => {
  assert.deepEqual(
    parseItemPatch(
      {
        title: ' Nouveau titre ',
        instructions: 'Nouvelle consigne',
        recurrence: { kind: 'weekdays', time: '09:00' },
        maxMinutes: 45,
        projectId: 'p2',
        execution: { type: 'imposed-session', sessionId: 's2' },
        guards: { catchUp: false },
        enabled: false,
      },
      'template',
    ),
    {
      title: 'Nouveau titre',
      instructions: 'Nouvelle consigne',
      recurrence: { kind: 'weekdays', time: '09:00', end: null },
      maxMinutes: 45,
      projectId: 'p2',
      execution: { type: 'imposed-session', sessionId: 's2' },
      guards: { catchUp: false },
      enabled: false,
    },
  );
  assert.deepEqual(parseItemPatch({ maxMinutes: null, projectId: null }, 'template'), {
    maxMinutes: null,
    projectId: null,
  });
  assert.deepEqual(parseItemPatch({ recurrence: ONCE, enabled: true }, 'task'), { recurrence: ONCE, enabled: true });
  assert.deepEqual(parseItemPatch({ execution: { type: 'backlog' } }, 'task'), { execution: { type: 'backlog' } });
  assert.deepEqual(parseItemPatch({ execution: { type: 'imposed-session', sessionId: 's2' } }, 'epic'), {
    execution: { type: 'imposed-session', sessionId: 's2' },
  });

  const cases = [
    [null, 'template', 'un objet est attendu'],
    [{}, 'template', 'rien à modifier'],
    [{ kind: 'task' }, 'template', '« kind » ne change pas'],
    [{ taskId: 't2' }, 'task', '« taskId » ne change pas'],
    [{ epicId: 'e2' }, 'epic', '« epicId » ne change pas'],
    [{ colour: 'red' }, 'template', 'champ « colour » inconnu'],
    [{ title: '  ' }, 'template', 'Titre : un texte est attendu'],
    [{ instructions: '' }, 'template', 'Consigne : un texte est attendu'],
    [{ maxMinutes: 0 }, 'template', 'Durée maximale'],
    [{ projectId: '' }, 'template', 'Projet : un identifiant'],
    [{ enabled: 1 }, 'template', 'Activé : un booléen est attendu'],
    [{ guards: { confirmBefore: 'oui' } }, 'template', '« confirmBefore » est un booléen'],
    [{ recurrence: { kind: 'daily' } }, 'template', 'heure « undefined » invalide'],
    [{ recurrence: DAILY }, 'task', 'part une fois'],
    [{ recurrence: DAILY }, 'epic', 'part une fois'],
    [{ execution: { type: 'backlog' } }, 'template', 'un modèle se lance'],
    [{ execution: { type: 'new-session' } }, 'task', 'seule « backlog » est possible'],
    [{ execution: { type: 'new-session' } }, 'epic', 'un epic se confie à une session imposée'],
    [{ title: 'Autre' }, 'task', '« title » ne se change pas sur une tâche ou un epic planifié'],
    [{ instructions: 'Autre' }, 'epic', '« instructions » ne se change pas'],
    [{ maxMinutes: 30 }, 'task', '« maxMinutes » ne se change pas'],
    [{ projectId: 'p2' }, 'epic', '« projectId » ne se change pas'],
  ];
  for (const [raw, kind, fragment] of cases)
    refused(parseItemPatch(raw, kind), fragment, `${kind} ${JSON.stringify(raw)}`);
});

test('the statuses of a run are the ten of the spec and only the three that wait can be moved', () => {
  assert.deepEqual(
    [...RUN_STATUSES],
    [
      'pending',
      'waiting-confirm',
      'waiting-place',
      'launching',
      'running',
      'succeeded',
      'failed',
      'missed',
      'skipped',
      'cancelled',
    ],
  );
  assert.deepEqual([...MOVABLE_STATUSES], ['pending', 'waiting-confirm', 'waiting-place']);
});

test('the place of a to-do item in the grid is a start and a length, and a length needs a start', () => {
  assert.deepEqual(todoPlan({}), {});
  assert.deepEqual(todoPlan({ text: 'x' }), {});
  assert.deepEqual(todoPlan({ plannedAt: 1_800_000_000_000 }), { plannedAt: 1_800_000_000_000 });
  assert.deepEqual(todoPlan({ plannedAt: 0, plannedMinutes: 60 }), { plannedAt: 0, plannedMinutes: 60 });
  assert.deepEqual(todoPlan({ plannedAt: null }), { plannedAt: null });
  assert.deepEqual(todoPlan({ plannedAt: null, plannedMinutes: null }), { plannedAt: null, plannedMinutes: null });
  assert.deepEqual(todoPlan({ plannedMinutes: PLANNED_MINUTES_MAX }), { plannedMinutes: PLANNED_MINUTES_MAX });
  assert.deepEqual(todoPlan({ plannedMinutes: 1 }), { plannedMinutes: 1 });
  const cases = [
    [{ plannedAt: '2026-12-21' }, 'plannedAt : un instant'],
    [{ plannedAt: -1 }, 'plannedAt : un instant'],
    [{ plannedAt: 1.5 }, 'plannedAt : un instant'],
    [{ plannedMinutes: 0 }, 'plannedMinutes : un nombre entier'],
    [{ plannedMinutes: PLANNED_MINUTES_MAX + 1 }, 'plannedMinutes : un nombre entier'],
    [{ plannedMinutes: 1.5 }, 'plannedMinutes : un nombre entier'],
    [{ plannedMinutes: '30' }, 'plannedMinutes : un nombre entier'],
    [{ plannedAt: null, plannedMinutes: 30 }, 'une durée ne va pas sans heure de début'],
  ];
  for (const [raw, fragment] of cases) refused(todoPlan(raw), fragment, JSON.stringify(raw));
});
