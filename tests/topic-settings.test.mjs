import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_TOPIC_MACHINE_SETTINGS } from '../shared/topic-settings.ts';
import { TOPICS_FILE, TopicSettingsStore, topicsHeld } from '../server/topic-settings.ts';

// [SPEC-TP-8] The machine settings of the topics: a file read again when it changes, merged by a patch, never
// silently replaced by the defaults when it cannot be read.
const root = mkdtempSync(join(tmpdir(), 'cerebro-topic-settings-'));
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
const directory = () => join(root, `d${counter++}`);

test('without a file the defaults apply and nothing is an error', () => {
  const store = new TopicSettingsStore(directory());
  assert.deepEqual(store.read(), { settings: DEFAULT_TOPIC_MACHINE_SETTINGS, error: null });
  assert.equal(TOPICS_FILE, 'topics.json');
  assert.ok(store.path.endsWith('/topics.json'));
});

test('a patch is written whole, merged into what the file says, and read back', () => {
  const dir = directory();
  const store = new TopicSettingsStore(dir);
  const first = store.update({ batchMinutes: 5, createAlone: true });
  assert.equal(first.error, null);
  assert.deepEqual(first.settings, { ...DEFAULT_TOPIC_MACHINE_SETTINGS, batchMinutes: 5, createAlone: true });
  const second = store.update({ model: null });
  assert.deepEqual(second.settings, { ...first.settings, model: null }, 'the first patch is kept');
  const written = JSON.parse(readFileSync(join(dir, 'topics.json'), 'utf8'));
  assert.deepEqual(written, second.settings);
  assert.equal(statSync(join(dir, 'topics.json')).mode & 0o777, 0o600);
  assert.deepEqual(new TopicSettingsStore(dir).read().settings, second.settings, 'another process reads the same');
});

test('a refused patch changes nothing and says why', () => {
  const dir = directory();
  const store = new TopicSettingsStore(dir);
  store.update({ batchMinutes: 7 });
  const refused = store.update({ batchMinutes: 0 });
  assert.ok('error' in refused && !('settings' in refused));
  assert.match(refused.error, /minutes/);
  assert.equal(store.read().settings.batchMinutes, 7);
});

test('a change made on disk by hand is read at the next call', () => {
  const dir = directory();
  const store = new TopicSettingsStore(dir);
  store.update({ archiveDays: 10 });
  assert.equal(store.read().settings.archiveDays, 10);
  const file = join(dir, 'topics.json');
  writeFileSync(file, JSON.stringify({ archiveDays: 45, unknown: 1 }));
  const later = new Date(Date.now() + 5000);
  utimesSync(file, later, later);
  const read = store.read();
  assert.equal(read.error, null);
  assert.equal(read.settings.archiveDays, 45);
  assert.equal(read.settings.batchMinutes, 2, 'a field the file lacks takes its default');
  assert.equal('unknown' in read.settings, false, 'a key this version does not know is left out');
});

test('a file that cannot be read gives the defaults with the reason, and no patch overwrites it', () => {
  const dir = directory();
  const store = new TopicSettingsStore(dir);
  store.update({ batchMinutes: 9 });
  const file = join(dir, 'topics.json');
  for (const content of ['{pas du json', '[1, 2]', '"texte"']) {
    writeFileSync(file, content);
    const later = new Date(Date.now() + 10_000 * (1 + counter++));
    utimesSync(file, later, later);
    const state = store.read();
    assert.deepEqual(state.settings, DEFAULT_TOPIC_MACHINE_SETTINGS, content);
    assert.match(state.error, /^topics\.json : /, content);
    const refused = store.update({ batchMinutes: 3 });
    assert.match(refused.error, /topics\.json est illisible/);
    assert.equal(readFileSync(file, 'utf8'), content, 'the file is left as it is');
  }
});

test('a folder that cannot be searched is reported, not taken for a missing file', () => {
  const blocker = join(directory(), 'not-a-folder');
  mkdirSync(dirname(blocker), { recursive: true });
  writeFileSync(blocker, 'x');
  const state = new TopicSettingsStore(blocker).read();
  assert.deepEqual(state.settings, DEFAULT_TOPIC_MACHINE_SETTINGS);
  assert.match(state.error ?? '', /^topics\.json : /);
});

test('a file that cannot be opened is reported, not taken for a missing one', () => {
  const dir = directory();
  const store = new TopicSettingsStore(dir);
  store.update({ batchMinutes: 4 });
  const file = join(dir, 'topics.json');
  chmodSync(file, 0o000);
  try {
    const state = new TopicSettingsStore(dir).read();
    assert.deepEqual(state.settings, DEFAULT_TOPIC_MACHINE_SETTINGS);
    assert.match(state.error ?? '', /topics\.json : /);
  } finally {
    chmodSync(file, 0o600);
  }
});

test('the batches are held when the file says so, when it cannot be read, and not otherwise', () => {
  const missing = new TopicSettingsStore(directory());
  assert.equal(topicsHeld(missing.read()), false, 'no file: nothing is held');
  const open = directory();
  mkdirSync(open, { recursive: true });
  writeFileSync(join(open, 'topics.json'), JSON.stringify({ held: false }));
  assert.equal(topicsHeld(new TopicSettingsStore(open).read()), false);
  const held = directory();
  mkdirSync(held, { recursive: true });
  writeFileSync(join(held, 'topics.json'), JSON.stringify({ held: true, batchMinutes: 7 }));
  const state = new TopicSettingsStore(held).read();
  assert.equal(topicsHeld(state), true);
  assert.equal(state.settings.batchMinutes, 7);
  const broken = directory();
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, 'topics.json'), '{ not json');
  const unreadable = new TopicSettingsStore(broken).read();
  assert.equal(unreadable.settings.held, false, 'the defaults say nothing of a hold');
  assert.notEqual(unreadable.error, null);
  assert.equal(topicsHeld(unreadable), true, 'a file nobody can read holds the batches');
  const wrong = directory();
  mkdirSync(wrong, { recursive: true });
  writeFileSync(join(wrong, 'topics.json'), '[]');
  assert.equal(topicsHeld(new TopicSettingsStore(wrong).read()), true);
});

test('saving the settings keeps the hold, and a patch of held lifts it and puts it back', () => {
  const dir = directory();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'topics.json'), JSON.stringify({ held: true, model: 'sonnet' }));
  const store = new TopicSettingsStore(dir);
  const saved = store.update({ batchMinutes: 9 });
  assert.equal(saved.error, null);
  assert.equal(saved.settings.held, true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'topics.json'), 'utf8')).held, true, 'the file still says it');
  assert.equal(topicsHeld(store.read()), true);
  // The hold is a setting like the others: lifted, it leaves the rest of the file as it was.
  const lifted = store.update({ held: false });
  assert.equal(lifted.error, null);
  assert.equal(lifted.settings.held, false);
  const written = JSON.parse(readFileSync(join(dir, 'topics.json'), 'utf8'));
  assert.deepEqual([written.held, written.batchMinutes, written.model], [false, 9, 'sonnet'], 'the other keys stay');
  assert.equal(statSync(join(dir, 'topics.json')).mode & 0o777, 0o600);
  assert.equal(topicsHeld(store.read()), false);
  const held = store.update({ held: true });
  assert.equal(held.settings.held, true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'topics.json'), 'utf8')).held, true);
  assert.equal(topicsHeld(new TopicSettingsStore(dir).read()), true, 'another reader of the file sees it');
  // Only a boolean says it, and a refused patch writes nothing.
  const before = readFileSync(join(dir, 'topics.json'), 'utf8');
  assert.match(store.update({ held: 'false' }).error, /held attend vrai ou faux/);
  assert.equal(readFileSync(join(dir, 'topics.json'), 'utf8'), before);
});

test('the hold is not lifted in a file that cannot be read: the write is refused with the cause, the file is left as it is', () => {
  const dir = directory();
  mkdirSync(dir, { recursive: true });
  const broken = '{ "held": true,';
  writeFileSync(join(dir, 'topics.json'), broken);
  const store = new TopicSettingsStore(dir);
  const refused = store.update({ held: false });
  assert.match(refused.error, /topics\.json est illisible/);
  assert.equal(readFileSync(join(dir, 'topics.json'), 'utf8'), broken, 'nothing was written');
  assert.equal(topicsHeld(store.read()), true, 'the batches stay held');
});

test('a hold put back in a folder without a file creates it with the other settings at their defaults', () => {
  const dir = directory();
  const store = new TopicSettingsStore(dir);
  assert.equal(store.update({ held: true }).settings.held, true);
  const written = JSON.parse(readFileSync(join(dir, 'topics.json'), 'utf8'));
  assert.deepEqual(written, { ...DEFAULT_TOPIC_MACHINE_SETTINGS, held: true });
  assert.equal(statSync(join(dir, 'topics.json')).mode & 0o777, 0o600);
});
