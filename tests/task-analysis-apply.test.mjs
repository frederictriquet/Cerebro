import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// [SPEC-PL-2] [SPEC-PL-3] [SPEC-PL-4] The answer of the agent is checked, then applied in one transaction: sub-tasks
// replaced, questions kept or dropped, the confirmation Cerebro asks for itself, the dependencies proposed.
const root = mkdtempSync(join(tmpdir(), 'cerebro-analysis-apply-'));
process.env.HOME = root;
process.env.CEREBRO_DATA_DIR = join(root, 'data');
mkdirSync(process.env.CEREBRO_DATA_DIR, { recursive: true });
process.env.CODEX_HOME = join(root, 'codex');

const { CerebroDatabase } = await import('../server/db.ts');
const { TaskAnalysisStore, taskVersion, normalizeQuestion } = await import('../server/task-analysis-store.ts');
const { AnalysisFormatError, parseAnalysisResult } = await import('../shared/analysis.ts');
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
const open = () => new CerebroDatabase(join(root, `apply-${counter++}.db`));
const policy = { threshold: 0.9, launch: 'auto' };

const subtask = (key, overrides = {}) => ({
  key,
  title: `Sous-tâche ${key}`,
  detail: '',
  doneCriterion: 'Fait',
  confidence: 0.95,
  after: [],
  questions: [],
  ...overrides,
});
const question = (key, overrides = {}) => ({
  key,
  kind: 'question',
  text: `Question ${key} ?`,
  options: [
    { label: 'Oui', detail: '', proposed: true },
    { label: 'Non', detail: '', proposed: false },
  ],
  blocks: [],
  ...overrides,
});
const raw = (overrides = {}) => ({
  verdict: 'autonomous',
  confidence: 0.95,
  reasons: [],
  files: [],
  subtasks: [subtask('a')],
  questions: [],
  dependsOn: [],
  ...overrides,
});

function setup() {
  const db = open();
  const project = db.createProject('Alpha', root);
  const task = db.createTask(project.id, 'Tâche à découper', null);
  const store = new TaskAnalysisStore(db);
  const analyze = (result, p = policy, id = task.id) => {
    const current = db.getTask(id);
    const analysis = store.enqueue(id, 'manual');
    store.start(analysis.id, { version: taskVersion(current.text), agent: 'claude', model: null, effort: null });
    return store.apply(current, analysis, parseAnalysisResult(result), p);
  };
  return { db, project, task, store, analyze };
}

test('parseAnalysisResult returns the answer clean and refuses what [SPEC-PL-2] forbids', () => {
  const ok = parseAnalysisResult(
    raw({
      subtasks: [subtask('a'), subtask('b', { after: ['a'], questions: ['q'] })],
      questions: [question('q', { blocks: ['b'] })],
      dependsOn: ['t1', 't1'],
    }),
  );
  assert.deepEqual(ok.dependsOn, ['t1']);
  assert.deepEqual(ok.subtasks[1].after, ['a']);

  const refused = [
    ['verdict', raw({ verdict: 'peut-être' })],
    ['confidence', raw({ confidence: 1.5 })],
    ['subtasks', raw({ subtasks: [] })],
    ['plus de 12', raw({ subtasks: Array.from({ length: 13 }, (_, i) => subtask(`k${i}`)) })],
    ['plus de 6', raw({ questions: Array.from({ length: 7 }, (_, i) => question(`q${i}`)) })],
    ['utilisée deux fois dans subtasks', raw({ subtasks: [subtask('a'), subtask('a')] })],
    ['utilisée deux fois dans questions', raw({ questions: [question('q'), question('q')] })],
    ['qui n’existe pas', raw({ subtasks: [subtask('a', { after: ['zzz'] })] })],
    ['attend elle-même', raw({ subtasks: [subtask('a', { after: ['a'] })] })],
    ['en boucle', raw({ subtasks: [subtask('a', { after: ['b'] }), subtask('b', { after: ['a'] })] })],
    ['qui n’existe pas', raw({ subtasks: [subtask('a', { questions: ['q9'] })] })],
    ['qui n’existe pas', raw({ questions: [question('q', { blocks: ['zzz'] })] })],
    [
      'plusieurs réponses',
      raw({
        questions: [
          question('q', {
            options: [
              { label: 'A', detail: '', proposed: true },
              { label: 'B', detail: '', proposed: true },
            ],
          }),
        ],
      }),
    ],
    ['kind', raw({ questions: [question('q', { kind: 'confirm' })] })],
    ['title', raw({ subtasks: [subtask('a', { title: '  ' })] })],
    ['un objet', 'texte'],
  ];
  for (const [fragment, value] of refused)
    assert.throws(
      () => parseAnalysisResult(value),
      (error) => error instanceof AnalysisFormatError && error.message.includes(fragment),
      fragment,
    );
});

test('a sub-task and a question may share a key: each link reaches the right one', () => {
  const { task, store, analyze } = setup();
  analyze(
    raw({
      subtasks: [subtask('archify', { questions: ['archify'] }), subtask('b', { after: ['archify'] })],
      questions: [question('archify', { blocks: ['b'] })],
    }),
  );
  const [first, second] = store.subtasks(task.id);
  const [asked] = store.questions(task.id);
  assert.deepEqual(first.prerequisites, [{ kind: 'question', ref: asked.id }]);
  assert.deepEqual(
    [...second.prerequisites].sort((x, y) => x.kind.localeCompare(y.kind)),
    [
      { kind: 'question', ref: asked.id },
      { kind: 'subtask', ref: first.id },
    ],
  );
});

test('applying a result replaces the sub-tasks to do and keeps those finished or under way, in order', () => {
  const { db, task, store, analyze } = setup();
  analyze(raw({ subtasks: [subtask('a'), subtask('b', { after: ['a'] }), subtask('c', { after: ['b'] })] }));
  const [a, b, c] = store.subtasks(task.id);
  assert.deepEqual([a.position, b.position, c.position], [1, 2, 3]);
  assert.deepEqual(b.prerequisites, [{ kind: 'subtask', ref: a.id }]);
  db.connection.prepare(`UPDATE task_subtasks SET status = 'done', summary = 'Livré' WHERE id = ?`).run(a.id);
  db.connection.prepare(`UPDATE task_subtasks SET status = 'in_progress' WHERE id = ?`).run(c.id);
  analyze(raw({ subtasks: [subtask('x', { title: 'Nouvelle' }), subtask('y', { after: ['x'] })] }));
  const after = store.subtasks(task.id);
  assert.deepEqual(
    after.map((s) => [s.title, s.status, s.position]),
    [
      ['Sous-tâche a', 'done', 1],
      ['Sous-tâche c', 'in_progress', 3],
      ['Nouvelle', 'todo', 4],
      ['Sous-tâche y', 'todo', 5],
    ],
  );
  assert.deepEqual(after[3].prerequisites, [{ kind: 'subtask', ref: after[2].id }]);
  assert.equal(
    db.connection
      .prepare(`SELECT COUNT(*) AS n FROM subtask_prerequisites WHERE kind = 'subtask' AND ref = ?`)
      .get(b.id).n,
    0,
    'no prerequisite points to a sub-task that is gone',
  );
  const analyses = store.list(task.id);
  assert.equal(analyses.at(-1).status, 'done');
  assert.deepEqual(
    analyses.at(-1).result.subtasks.map((s) => s.key),
    ['x', 'y'],
  );
});

test('a question already answered keeps its answer, one no longer asked is dropped, a new one opens and blocks', () => {
  const { db, task, store, analyze } = setup();
  analyze(
    raw({
      subtasks: [subtask('a'), subtask('b')],
      questions: [question('q1', { blocks: ['a'] }), question('q2', { text: 'Autre ?', blocks: ['b'] })],
    }),
  );
  const [q1, q2] = store.questions(task.id);
  assert.deepEqual([q1.status, q2.status], ['open', 'open']);
  db.connection
    .prepare(`UPDATE task_questions SET status = 'answered', answer = 'Oui', answered_at = 1 WHERE id = ?`)
    .run(q1.id);
  const applied = analyze(
    raw({
      subtasks: [subtask('a', { questions: ['k1'] }), subtask('b')],
      questions: [
        question('k1', { text: `  ${q1.text.toUpperCase()}  ` }),
        question('k3', { text: 'Nouvelle ?', blocks: ['b'] }),
      ],
    }),
  );
  const after = Object.fromEntries(store.questions(task.id).map((q) => [q.text, q]));
  assert.equal(after[q1.text].status, 'answered');
  assert.equal(after[q1.text].answer, 'Oui');
  assert.equal(after['Autre ?'].status, 'dropped');
  assert.equal(after['Nouvelle ?'].status, 'open');
  assert.deepEqual(
    applied.questions.map((q) => q.text),
    ['Nouvelle ?'],
    'only the question that is new is announced',
  );
  assert.equal(
    store.questions(task.id).filter((q) => normalizeQuestion(q.text) === normalizeQuestion(q1.text)).length,
    1,
  );
  const [sa, sb] = store.subtasks(task.id);
  assert.deepEqual(sa.prerequisites, [{ kind: 'question', ref: q1.id }]);
  assert.deepEqual(sb.prerequisites, [{ kind: 'question', ref: after['Nouvelle ?'].id }]);
});

test('Cerebro asks a confirmation under the threshold, or for every task when the project waits for validation', () => {
  const { db, task, store, analyze } = setup();
  const low = raw({ subtasks: [subtask('a', { confidence: 0.86 }), subtask('b', { confidence: 0.97 })] });
  const first = analyze(low);
  const confirms = () => store.questions(task.id).filter((q) => q.kind === 'confirm');
  assert.equal(confirms().length, 1);
  assert.match(confirms()[0].text, /0,86.*0,90/);
  assert.deepEqual(
    confirms()[0].options.map((o) => o.label),
    ['Lancer', 'Lancer, relecture à la fin', 'Je m’en charge'],
  );
  assert.equal(confirms()[0].options.filter((o) => o.proposed).length, 1);
  const [a, b] = store.subtasks(task.id);
  assert.deepEqual(a.prerequisites, [{ kind: 'question', ref: confirms()[0].id }]);
  assert.deepEqual(b.prerequisites, [], 'only the sub-task under the threshold waits for it');
  assert.equal(first.questions.length, 1);

  // Analyzed again, still under the threshold: the same confirmation stays, it is not asked twice.
  const again = analyze(low);
  assert.equal(confirms().length, 1);
  assert.equal(again.questions.length, 0);
  assert.deepEqual(store.subtasks(task.id)[0].prerequisites, [{ kind: 'question', ref: confirms()[0].id }]);

  // Above the threshold the confirmation is no use: it goes.
  analyze(raw());
  assert.deepEqual(
    confirms().map((q) => q.status),
    ['dropped'],
  );

  // A project that waits for validation asks it whatever the score; a validated task is not asked again.
  analyze(raw(), { threshold: 0.9, launch: 'validated' });
  assert.deepEqual(
    confirms().map((q) => q.status),
    ['dropped', 'open'],
  );
  assert.equal(confirms()[1].text, 'Lancer cette tâche ?');
  db.updateTask(task.id, { validatedAt: Date.now() });
  analyze(low, { threshold: 0.9, launch: 'validated' });
  assert.deepEqual(
    confirms().map((q) => q.status),
    ['dropped', 'dropped'],
  );
});

test('the dependencies proposed go through the usual checks, the refused ones are noted in the history', () => {
  const { db, project, task, analyze } = setup();
  const open = db.createTask(project.id, 'Tâche ouverte du projet', null);
  const finished = db.createTask(project.id, 'Tâche terminée', null);
  db.updateTask(finished.id, { status: 'done' });
  const elsewhere = db.createProject('Beta', root);
  const foreign = db.createTask(elsewhere.id, 'Tâche d’un autre projet', null);
  const loops = db.createTask(project.id, 'Dépend de la tâche analysée', null);
  db.updateTask(loops.id, { dependsOn: [task.id] });
  const applied = analyze(raw({ dependsOn: [open.id, finished.id, foreign.id, loops.id, 'inconnue', task.id] }));
  assert.deepEqual(db.getTask(task.id).dependsOn, [open.id]);
  assert.deepEqual(applied.addedDependencies, [open.id]);
  assert.equal(applied.refusedDependencies.length, 5);
  const refusals = db.listTaskEvents(task.id).filter((event) => event.kind === 'dependency-refused');
  assert.equal(refusals.length, 5);
  assert.ok(refusals.some((event) => /déjà terminée/.test(event.text)));
  assert.ok(refusals.some((event) => /n’est pas une tâche ouverte du projet/.test(event.text)));
  assert.ok(refusals.some((event) => /boucle|cycle|dépend/i.test(event.text)));
  assert.ok(db.listTaskEvents(task.id).some((event) => event.kind === 'dependency-added'));
});
