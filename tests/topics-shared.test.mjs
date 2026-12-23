import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_TOPIC_MACHINE_SETTINGS,
  parseTopicMachineSettings,
  patchTopicMachineSettings,
} from '../shared/topic-settings.ts';
import {
  CLASSIFIED_SOURCES,
  DEFAULT_TOPIC_PROJECT_SETTINGS,
  ITEM_TEXT_MAX,
  clipItemText,
  parseTopicProjectSettings,
  patchTopicProjectSettings,
  readSources,
  slackSourceRef,
  topicSlug,
} from '../shared/topics.ts';
import { parseProject } from '../shared/types.ts';

// [SPEC-TP-1] [SPEC-TP-2] [SPEC-TP-8] What the vocabulary of the topics reads and refuses.

test('the project settings default to every classified source, 0.75, 30 days and the injection', () => {
  assert.deepEqual(DEFAULT_TOPIC_PROJECT_SETTINGS, {
    sources: ['slack', 'ci', 'prompt', 'turn', 'meeting'],
    threshold: 0.75,
    keepUnclassifiedDays: 30,
    injectNews: true,
  });
  assert.deepEqual(parseTopicProjectSettings(null), DEFAULT_TOPIC_PROJECT_SETTINGS);
  assert.deepEqual(parseTopicProjectSettings([]), DEFAULT_TOPIC_PROJECT_SETTINGS);
  const own = parseTopicProjectSettings(null);
  own.sources.pop();
  assert.equal(DEFAULT_TOPIC_PROJECT_SETTINGS.sources.length, 5, 'a copy, not the shared defaults');
});

test('reading takes the default field by field and never keeps a value that cannot be one', () => {
  assert.deepEqual(
    parseTopicProjectSettings({
      sources: ['turn', 'slack'],
      threshold: 0.6,
      keepUnclassifiedDays: 7,
      injectNews: false,
    }),
    { sources: ['slack', 'turn'], threshold: 0.6, keepUnclassifiedDays: 7, injectNews: false },
    'the sources come back in the order of the vocabulary',
  );
  const broken = parseTopicProjectSettings({
    sources: ['slack', 'mail'],
    threshold: 0,
    keepUnclassifiedDays: 0,
    injectNews: 'yes',
  });
  assert.deepEqual(broken, DEFAULT_TOPIC_PROJECT_SETTINGS);
  assert.equal(parseTopicProjectSettings({ threshold: 1.2 }).threshold, 0.75, 'above 1');
  assert.equal(parseTopicProjectSettings({ threshold: 1 }).threshold, 1, '1 is a threshold');
  assert.equal(parseTopicProjectSettings({ keepUnclassifiedDays: 366 }).keepUnclassifiedDays, 30);
  assert.equal(parseTopicProjectSettings({ keepUnclassifiedDays: 365 }).keepUnclassifiedDays, 365);
  assert.equal(parseTopicProjectSettings({ keepUnclassifiedDays: 2.5 }).keepUnclassifiedDays, 30);
  assert.deepEqual(parseTopicProjectSettings({ sources: [] }).sources, [], 'no source at all is a choice');
});

test('a patch changes what it names, says what is wrong and null gives the defaults', () => {
  const base = { ...DEFAULT_TOPIC_PROJECT_SETTINGS, sources: [...DEFAULT_TOPIC_PROJECT_SETTINGS.sources] };
  assert.deepEqual(patchTopicProjectSettings(base, { threshold: 0.9 }), { ...base, threshold: 0.9 });
  assert.deepEqual(patchTopicProjectSettings(base, { sources: ['ci'] }), { ...base, sources: ['ci'] });
  assert.deepEqual(patchTopicProjectSettings(base, { keepUnclassifiedDays: 10, injectNews: false }), {
    ...base,
    keepUnclassifiedDays: 10,
    injectNews: false,
  });
  assert.equal(patchTopicProjectSettings(base, null), null);
  assert.deepEqual(base, DEFAULT_TOPIC_PROJECT_SETTINGS, 'the previous settings are not changed');
  for (const [body, message] of [
    [{ sources: ['file'] }, /sources sont à choisir/],
    [{ sources: 'slack' }, /sources sont à choisir/],
    [{ threshold: 0 }, /seuil/],
    [{ threshold: '0.8' }, /seuil/],
    [{ keepUnclassifiedDays: 0 }, /conservation/],
    [{ keepUnclassifiedDays: 366 }, /conservation/],
    [{ injectNews: 1 }, /injectNews/],
    [{ other: true }, /invalides/],
    ['x', /invalides/],
  ]) {
    const result = patchTopicProjectSettings(base, body);
    assert.ok(result !== null && 'error' in result, JSON.stringify(body));
    assert.match(result.error, message);
  }
});

test('the machine settings default as the spec says and a patch refuses what cannot be', () => {
  assert.deepEqual(DEFAULT_TOPIC_MACHINE_SETTINGS, {
    ruleThread: true,
    ruleBranch: true,
    batchMinutes: 2,
    agent: 'claude',
    model: 'haiku',
    effort: 'low',
    createAlone: false,
    createScore: 0.9,
    proposeItems: 3,
    proposeSources: 2,
    archiveDays: 30,
    held: false,
  });
  assert.deepEqual(parseTopicMachineSettings(undefined), DEFAULT_TOPIC_MACHINE_SETTINGS);
  assert.deepEqual(
    parseTopicMachineSettings({ batchMinutes: 0, agent: 'nobody', model: '', effort: 'huge', createScore: 2 }),
    DEFAULT_TOPIC_MACHINE_SETTINGS,
  );
  assert.equal(parseTopicMachineSettings({ model: null }).model, null, 'the agent default is a choice');
  assert.equal(parseTopicMachineSettings({ effort: null }).effort, null);
  assert.equal(parseTopicMachineSettings({ batchMinutes: 60 }).batchMinutes, 60);
  assert.equal(parseTopicMachineSettings({ batchMinutes: 61 }).batchMinutes, 2);
  assert.equal(parseTopicMachineSettings({ held: true }).held, true);
  assert.equal(parseTopicMachineSettings({ held: 'yes' }).held, false, 'only true holds');
  assert.equal(
    patchTopicMachineSettings({ ...DEFAULT_TOPIC_MACHINE_SETTINGS, held: true }, { batchMinutes: 5 }).held,
    true,
  );
  const base = { ...DEFAULT_TOPIC_MACHINE_SETTINGS };
  assert.deepEqual(patchTopicMachineSettings(base, { batchMinutes: 5, createAlone: true, model: null }), {
    ...base,
    batchMinutes: 5,
    createAlone: true,
    model: null,
  });
  for (const [body, message] of [
    [{ batchMinutes: 0 }, /minutes/],
    [{ batchMinutes: 1.5 }, /minutes/],
    [{ proposeItems: 21 }, /éléments/],
    [{ proposeSources: 0 }, /fils ou sources/],
    [{ archiveDays: 366 }, /archivage/],
    [{ createScore: 0 }, /score/],
    [{ agent: 'nobody' }, /Agent/],
    [{ model: '' }, /modèle/],
    [{ effort: 'huge' }, /effort/],
    [{ ruleThread: 'yes' }, /ruleThread/],
    [{ createAlone: 1 }, /createAlone/],
    [{ suspended: true }, /invalides/],
    [{ held: 'yes' }, /held attend vrai ou faux/],
    [{ held: null }, /held attend vrai ou faux/],
    [{ held: true, batchMinutes: 0 }, /minutes/],
  ]) {
    const result = patchTopicMachineSettings(base, body);
    assert.ok('error' in result, JSON.stringify(body));
    assert.match(result.error, message);
  }
});

test('a project read from a server older than the topics gets the default settings', () => {
  const project = parseProject({
    id: 'p',
    name: 'P',
    path: '/x',
    defaultAgent: 'claude',
    createdAt: 1,
  });
  assert.deepEqual(project?.topicSettings ?? null, DEFAULT_TOPIC_PROJECT_SETTINGS);
});

test('a slug has no accent, no punctuation and at most 60 characters, and never nothing', () => {
  assert.equal(topicSlug('Agenda Outlook et tâches planifiées'), 'agenda-outlook-et-taches-planifiees');
  assert.equal(topicSlug('  --Été 2026 : ÇA marche !! '), 'ete-2026-ca-marche');
  assert.equal(topicSlug('???'), 'topic');
  assert.equal(topicSlug(''), 'topic');
  const long = topicSlug('mot '.repeat(40));
  assert.ok(long.length <= 60 && !long.endsWith('-'), long);
});

test('a Slack source reference names a channel, or a channel and a thread', () => {
  assert.equal(slackSourceRef('C012', null), 'C012');
  assert.equal(slackSourceRef('C012', '1700000000.000100'), 'C012:1700000000.000100');
});

test('an item text is cut at 4 000 characters with an ellipsis, and kept whole below', () => {
  assert.equal(ITEM_TEXT_MAX, 4000);
  assert.equal(clipItemText('a'.repeat(4000)), 'a'.repeat(4000));
  const cut = clipItemText('a'.repeat(4001));
  assert.equal(cut.length, 4000);
  assert.ok(cut.endsWith('…'));
});

test('readSources keeps the vocabulary order and refuses anything else', () => {
  assert.deepEqual(readSources(['meeting', 'slack']), ['slack', 'meeting']);
  assert.deepEqual(readSources(['slack', 'slack']), ['slack']);
  assert.equal(readSources(['slack', 'branch']), null);
  assert.equal(readSources('slack'), null);
  assert.deepEqual(CLASSIFIED_SOURCES, ['slack', 'ci', 'prompt', 'turn', 'meeting']);
});
