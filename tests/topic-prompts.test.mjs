import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';

// [SPEC-TP-2] The prompts of the user become items: Claude's through its hook, the other agents' through the routes of
// the interface and the form of a new session. What Cerebro itself types or composes is not a prompt of the user.
const root = mkdtempSync(join(tmpdir(), 'cerebro-topic-prompts-'));
process.env.CEREBRO_DATA_DIR = root;
process.env.HOME = root;
const { DEFAULT_TOPIC_MACHINE_SETTINGS } = await import('../shared/topic-settings.ts');
const { forgetComposed, markComposed, takeComposed } = await import('../server/composed-texts.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { handleHook } = await import('../server/hooks.ts');
const { SessionManager } = await import('../server/sessions.ts');
const { createServices } = await import('../server/services.ts');
const { typeIntoSession } = await import('../server/session-input.ts');
const { TopicCollector } = await import('../server/topic-collector.ts');
const { TopicStore } = await import('../server/topic-store.ts');
const { makeSession } = await import('./fixtures/topic-fixtures.mjs');

const db = new CerebroDatabase(':memory:');
const store = new TopicStore(db);
const project = db.createProject('Demo', root);
makeSession(db, project, { id: 'claude-1', agent: 'claude' });
makeSession(db, project, { id: 'codex-1', agent: 'codex' });
let clock = Date.now();
const collector = new TopicCollector(db, store, {
  settings: () => DEFAULT_TOPIC_MACHINE_SETTINGS,
  now: () => clock,
});
const prompts = () => store.pendingItems(100).filter((item) => item.source === 'prompt');

beforeEach(() => {
  forgetComposed();
  db.connection.prepare('DELETE FROM topic_items').run();
  clock = Date.now();
  collector.errors.length = 0;
});
after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('a text Cerebro typed is recognised once, in whatever whitespace the terminal gave it back', () => {
  markComposed('claude-1', 'Réponse Slack :\n  ok   merci ');
  assert.equal(takeComposed('codex-1', 'Réponse Slack : ok merci'), false, 'another session');
  assert.equal(takeComposed('claude-1', 'autre texte'), false);
  assert.equal(takeComposed('claude-1', ' Réponse Slack : ok merci'), true);
  assert.equal(takeComposed('claude-1', 'Réponse Slack : ok merci'), false, 'once only');
  markComposed('claude-1', '   ');
  assert.equal(takeComposed('claude-1', ''), false, 'nothing to remember in a blank text');
});

test('a text typed ten minutes ago is forgotten, and a session keeps the last hundred', () => {
  markComposed('claude-1', 'ancien', 1000);
  assert.equal(takeComposed('claude-1', 'ancien', 1000 + 10 * 60_000), false);
  markComposed('claude-1', 'récent', 1000);
  assert.equal(takeComposed('claude-1', 'récent', 1000 + 10 * 60_000 - 1), true);
  for (let i = 0; i < 101; i++) markComposed('claude-1', `texte ${i}`, 5000);
  assert.equal(takeComposed('claude-1', 'texte 0', 5000), false, 'the oldest went');
  assert.equal(takeComposed('claude-1', 'texte 1', 5000), true);
  assert.equal(takeComposed('claude-1', 'texte 100', 5000), true);
});

test('what typeIntoSession types for Cerebro is not a prompt of the user', async () => {
  const written = [];
  const sessions = {
    writeInput: (id, data) => {
      written.push([id, data]);
      return true;
    },
    setPendingQuestions: () => {},
  };
  assert.equal(await typeIntoSession(sessions, 'claude-1', '[Réponse Slack]  oui\nmerci'), true);
  assert.deepEqual(written, [
    ['claude-1', '[Réponse Slack]  oui\nmerci'],
    ['claude-1', '\r'],
  ]);
  assert.equal(collector.userPrompt('claude-1', '[Réponse Slack] oui merci'), null);
  assert.equal(prompts().length, 0);
});

test('a prompt of the user is an item to classify, with its session and its project', () => {
  const item = collector.userPrompt('claude-1', '  Ajoute le flux ICS à l’agenda.\n', 1_800_000_000_000);
  assert.deepEqual(
    [item.source, item.text, item.sessionId, item.projectId, item.topicId, item.occurredAt, item.sourceRef],
    [
      'prompt',
      'Ajoute le flux ICS à l’agenda.',
      'claude-1',
      project.id,
      null,
      1_800_000_000_000,
      'claude-1:1800000000000',
    ],
  );
  assert.deepEqual(
    prompts().map((entry) => entry.id),
    [item.id],
  );
});

test('a blank prompt, or a text Cerebro typed a moment ago, is nothing; the same text typed by the user afterwards is a prompt', () => {
  assert.equal(collector.userPrompt('claude-1', '  \n'), null);
  markComposed('claude-1', 'Ajoute le flux');
  assert.equal(collector.userPrompt('claude-1', 'Ajoute le flux'), null);
  assert.ok(collector.userPrompt('claude-1', 'Ajoute le flux'), 'Cerebro’s text was used up');
});

test('the same prompt at the same moment is stored once, and a prompt of a deleted session is kept without it', () => {
  assert.ok(collector.userPrompt('claude-1', 'un', 1000));
  assert.equal(collector.userPrompt('claude-1', 'un', 1000), null);
  const orphan = collector.userPrompt('supprimée', 'dernier mot', 2000);
  assert.deepEqual([orphan.sessionId, orphan.projectId], [null, null]);
});

test('a failure while reading the session of a prompt is kept for the screen and never thrown', () => {
  const original = db.getSession;
  db.getSession = () => {
    throw new Error('lecture impossible');
  };
  try {
    assert.equal(collector.userPrompt('claude-1', 'perdu'), null);
  } finally {
    db.getSession = original;
  }
  assert.deepEqual(
    collector.errors.map((entry) => [entry.source, entry.message]),
    [['prompt', 'lecture impossible']],
  );
});

test('a failure while storing a prompt is kept for the screen and never thrown', () => {
  const original = store.addItem;
  store.addItem = () => {
    throw new Error('base verrouillée');
  };
  try {
    assert.equal(collector.userPrompt('claude-1', 'perdu'), null);
  } finally {
    store.addItem = original;
  }
  assert.deepEqual(
    collector.errors.map((entry) => [entry.source, entry.message]),
    [['prompt', 'base verrouillée']],
  );
});

test('a message sent from the interface is a prompt for the agents whose hook does not report it, not for Claude', () => {
  assert.equal(collector.sessionPrompt('claude-1', 'dit à Claude'), null, 'Claude’s hook reports it');
  assert.equal(collector.sessionPrompt('inconnue', 'dans le vide'), null);
  assert.deepEqual(collector.errors, [], 'a session that is gone is no error');
  const item = collector.sessionPrompt('codex-1', 'dit à Codex');
  assert.deepEqual([item.text, item.sessionId], ['dit à Codex', 'codex-1']);
});

test('a failure while reading the session of a message is kept for the screen', () => {
  const original = db.getSession;
  db.getSession = () => {
    throw new Error('lecture impossible');
  };
  try {
    assert.equal(collector.sessionPrompt('codex-1', 'x'), null);
  } finally {
    db.getSession = original;
  }
  assert.equal(collector.errors[0].message, 'lecture impossible');
});

test('the first prompt of a launch: what Cerebro composed is not the user’s, what the user wrote joins the agents without a hook', () => {
  const claude = db.getSession('claude-1');
  const codex = db.getSession('codex-1');
  assert.equal(collector.launchPrompt(claude, 'Tâche : lire le flux', false), null);
  assert.equal(
    collector.userPrompt('claude-1', 'Tâche : lire le flux'),
    null,
    'the hook reports it later: not a prompt',
  );
  assert.equal(collector.launchPrompt(claude, 'écrit par le formulaire', true), null, 'Claude’s hook reports it');
  assert.equal(prompts().length, 0);
  assert.equal(collector.launchPrompt(codex, 'Tâche composée', false), null);
  assert.equal(prompts().length, 0);
  const item = collector.launchPrompt(codex, 'écrit par le formulaire', true);
  assert.deepEqual([item.text, item.sessionId], ['écrit par le formulaire', 'codex-1']);
});

const hookSessions = () => {
  const calls = [];
  return {
    calls,
    sessions: {
      clearAsked: (id) => calls.push(['clearAsked', id]),
      setPendingQuestions: (id, value) => calls.push(['setPendingQuestions', id, value]),
      setRunning: (id) => calls.push(['setRunning', id]),
    },
  };
};

test('the hook of Claude reports the prompt it received, and the rest of the hook goes on as before', () => {
  const { calls, sessions } = hookSessions();
  const told = [];
  handleHook(sessions, 'claude-1', 'claude', 'UserPromptSubmit', { prompt: 'Corrige le bug' }, (id, text) =>
    told.push([id, text]),
  );
  assert.deepEqual(told, [['claude-1', 'Corrige le bug']]);
  assert.deepEqual(
    calls.map((call) => call[0]),
    ['clearAsked', 'setPendingQuestions', 'setRunning'],
  );
});

test('no prompt is reported without a text, for another event, or for another agent', () => {
  const told = [];
  const onPrompt = (id, text) => told.push([id, text]);
  const { sessions } = hookSessions();
  handleHook(sessions, 'claude-1', 'claude', 'UserPromptSubmit', {}, onPrompt);
  handleHook(sessions, 'claude-1', 'claude', 'UserPromptSubmit', { prompt: 5 }, onPrompt);
  handleHook(sessions, 'claude-1', 'claude', 'PostToolUse', { prompt: 'non' }, onPrompt);
  handleHook(sessions, 'codex-1', 'grok', 'UserPromptSubmit', { prompt: 'autre agent' }, onPrompt);
  handleHook(sessions, 'claude-1', 'claude', 'UserPromptSubmit', { prompt: '' }, onPrompt);
  assert.deepEqual(told, []);
});

test('the manager tells who wrote the first prompt of a launch: the form, or Cerebro for an automated one', async () => {
  const manager = new SessionManager(db, createServices(db));
  const launched = [];
  mock.method(manager, 'launch', async () => ({ id: 'claude-1', agent: 'claude' }));
  manager.setLaunchPromptListener((session, prompt, user) => launched.push([session.id, prompt, user]));
  const form = await manager.create(project, { prompt: 'écrit à la main' });
  assert.equal(form.id, 'claude-1', 'the session is returned as before');
  await manager.create(project, { prompt: 'composé' }, { rememberDefaults: false });
  assert.deepEqual(launched, [
    ['claude-1', 'écrit à la main', true],
    ['claude-1', 'composé', false],
  ]);
  manager.setLaunchPromptListener(null);
  await manager.create(project, { prompt: 'sans écouteur' });
  assert.equal(launched.length, 2);
});
