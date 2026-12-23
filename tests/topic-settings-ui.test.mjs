import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, expand, fakeReact, findAll, h, settle, textOf } from './fixtures/component-harness.mjs';
import { foldHelp } from './fixtures/help-markup.mjs';
import { parseTopicLots, parseTopicSettingsView } from '../shared/topic-views.ts';
import { DEFAULT_TOPIC_MACHINE_SETTINGS } from '../shared/topic-settings.ts';
import { DEFAULT_TOPIC_PROJECT_SETTINGS } from '../shared/topics.ts';

// [SPEC-TP-8] The cards Projet › Topics du projet and Machine › Topics de la machine: what each field reads and refuses,
// the line « Lots retenus sur cette machine », what a click sends, and what the card says when the machine has no topics
// or cannot be read.
globalThis.window = { location: { hash: '' } };
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const calls = [];
const autosave = { saves: [], errors: [], draft: null };
const store = { agents: [{ agent: 'claude' }], connected: true, topicsVersion: 0 };
const machine = { view: null, missing: false, failure: null, reload: () => calls.push(['reload']) };
const refusal = { message: null, plain: false };
const LlmStub = (props) => h('div', { 'data-llm': JSON.stringify(props.value) });
const api = { settings: null, fail: null, saved: [] };
const stubs = {
  'store.tsx': { useStore: () => store },
  'api.ts': { ApiError },
  'LlmSelector.tsx': { LlmSelector: LlmStub },
  'settings/use-autosave.ts': {
    useProjectSave: (projectId) => ({
      run: async (patch) => {
        autosave.saves.push([projectId, patch]);
        return true;
      },
      busy: false,
      error: autosave.errors.at(-1) ?? null,
      setError: (message) => autosave.errors.push(message),
    }),
    // The text of the field is the one the test sets; leaving the field hands it to the save.
    useDraft: (stored) => ({
      draft: autosave.draft ?? stored,
      setDraft: () => {},
      leave: (save) => void save(autosave.draft ?? stored),
    }),
  },
  'topics/useTopicSettings.ts': {
    useTopicSettings: () => ({
      ...machine,
      save: async (patch) => {
        calls.push(['save', patch]);
        if (refusal.message !== null) throw refusal.plain ? refusal.message : new ApiError(400, refusal.message);
        return machine.view;
      },
    }),
  },
  'topics/topic-settings-api.ts': {
    loadTopicSettings: async () => {
      calls.push(['load']);
      if (api.fail !== null) throw api.fail;
      return api.settings;
    },
    saveTopicSettings: async (patch) => {
      api.saved.push(patch);
      return { ...api.settings, settings: { ...api.settings.settings, ...patch } };
    },
  },
};

const tools = await createTree({}).load('settings/topics-settings.ts');
const {
  BOUNDED_MESSAGE,
  PROJECT_SOURCE_LABELS,
  SCORE_MESSAGE,
  formatScore,
  holdLine,
  parseBounded,
  parseScoreText,
  pendingText,
  withSource,
} = tools;

const view = (over = {}, settings = {}) => ({
  settings: { ...DEFAULT_TOPIC_MACHINE_SETTINGS, ...settings },
  error: null,
  held: false,
  pending: 0,
  ...over,
});
const project = (settings = {}) => ({
  id: 'p1',
  topicSettings: {
    ...DEFAULT_TOPIC_PROJECT_SETTINGS,
    sources: [...DEFAULT_TOPIC_PROJECT_SETTINGS.sources],
    ...settings,
  },
});
const reset = () => {
  calls.length = 0;
  autosave.saves.length = 0;
  autosave.errors.length = 0;
  autosave.draft = null;
  machine.view = view();
  machine.missing = false;
  machine.failure = null;
  refusal.message = null;
  refusal.plain = false;
};
const markup = async (name, props) => {
  const tree = await createTree(stubs).load('settings/TopicsCards.tsx');
  return renderToStaticMarkup(h(tree[name], props)).replaceAll('<!-- -->', '');
};
const render = async (name, props, states = []) => {
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load('settings/TopicsCards.tsx');
  return { tree: expand(tree[name](props), [LlmStub]), updates: fake.updates };
};
const field = (tree, name) => findAll(tree, (node) => node.type === 'input' && node.props['data-field'] === name)[0];
const boxes = (tree) => findAll(tree, (node) => node.type === 'input' && node.props.type === 'checkbox');
// The switch of the hold comes first among the boxes of the card; the others are the rules.
const holdBox = (tree) => boxes(tree)[0];
const holdFree = (list) => list.slice(1);
const radio = (tree, label) =>
  findAll(tree, (node) => node.type === 'button' && node.props.role === 'radio' && textOf(node) === label)[0];

test('a score is typed with a comma or a point, more than 0 and at most 1, and the numbers stay inside their bounds', () => {
  assert.equal(parseScoreText('0,75'), 0.75);
  assert.equal(parseScoreText(' 0.9 '), 0.9);
  assert.equal(parseScoreText('1'), 1);
  assert.equal(parseScoreText('0,001'), 0.001);
  for (const refused of [
    '',
    '0',
    '0,0',
    '1,5',
    '1,001',
    '2',
    '-0,5',
    'beaucoup',
    '0,7512',
    '.5',
    '0,',
    '00,5',
    'x0,5',
    '10,5',
  ])
    assert.equal(parseScoreText(refused), null, refused);
  assert.equal(formatScore(0.75), '0,75');
  assert.equal(formatScore(1), '1');
  assert.equal(parseBounded('30', 1, 365), 30);
  assert.equal(parseBounded('1', 1, 365), 1);
  assert.equal(parseBounded(' 365 ', 1, 365), 365);
  for (const refused of ['0', '366', '', '2,5', '-3', 'x', '1e2', '12345'])
    assert.equal(parseBounded(refused, 1, 365), null, refused);
  assert.equal(BOUNDED_MESSAGE(1, 60, 'de minutes'), 'Un nombre entier de minutes, de 1 à 60');
  assert.match(SCORE_MESSAGE, /supérieur à 0 et au plus 1/);
});

test('a source ticked or cleared keeps the others and the order of the sources', () => {
  assert.deepEqual(withSource(['slack', 'turn'], 'ci', true), ['slack', 'ci', 'turn']);
  assert.deepEqual(withSource(['slack', 'ci', 'turn'], 'ci', false), ['slack', 'turn']);
  assert.deepEqual(withSource(['slack'], 'slack', true), ['slack'], 'a source already there is not doubled');
  assert.deepEqual(withSource([], 'meeting', true), ['meeting']);
  assert.deepEqual(
    withSource(['slack'], 'meeting', false),
    ['slack'],
    'clearing a source that is not there changes nothing',
  );
  assert.deepEqual(Object.keys(PROJECT_SOURCE_LABELS), ['slack', 'ci', 'prompt', 'turn', 'meeting']);
  assert.equal(PROJECT_SOURCE_LABELS.turn, 'Fins de tour');
});

test('the line of the batches says whether they are held, why, and what waits', () => {
  assert.equal(pendingText(0), 'aucun élément en attente');
  assert.equal(pendingText(1), '1 élément en attente');
  assert.equal(pendingText(12), '12 éléments en attente');
  assert.deepEqual(holdLine(view()), {
    held: false,
    label: 'Lots actifs sur cette machine',
    cause: null,
    pending: 'aucun élément en attente',
  });
  const held = holdLine(view({ held: true, pending: 4 }));
  assert.equal(held.held, true);
  assert.equal(held.label, 'Lots retenus sur cette machine');
  assert.match(held.cause, /clé held de topics\.json/);
  assert.match(held.cause, /rien n’est envoyé à un agent/);
  assert.equal(held.pending, '4 éléments en attente');
  const unreadable = holdLine(view({ held: true, error: 'topics.json : Unexpected token' }));
  assert.match(unreadable.cause, /^topics\.json : Unexpected token : /);
  assert.match(unreadable.cause, /tant que le fichier n’est pas lisible/);
});

test('the answers of the settings and lots routes are read, and refused when they are not the expected ones', () => {
  const answer = {
    settings: { batchMinutes: 5, agent: 'codex', model: 'x', held: true },
    error: null,
    held: true,
    pending: 3,
  };
  const read = parseTopicSettingsView(answer);
  assert.equal(read.settings.batchMinutes, 5);
  assert.equal(read.settings.agent, 'codex');
  assert.equal(read.settings.ruleThread, true, 'a field the file does not have takes its default');
  assert.deepEqual([read.held, read.pending, read.error], [true, 3, null]);
  assert.equal(parseTopicSettingsView({ ...answer, error: 'topics.json : JSON' }).error, 'topics.json : JSON');
  assert.equal(parseTopicSettingsView({ ...answer, error: 4 }).error, null);
  assert.equal(parseTopicSettingsView({ ...answer, settings: { batchMinutes: 'x' } }).settings.batchMinutes, 2);
  for (const refused of [
    null,
    [],
    'x',
    {},
    { ...answer, held: 'oui' },
    { ...answer, pending: 'x' },
    { ...answer, settings: null },
    { held: true, pending: 1 },
  ])
    assert.equal(parseTopicSettingsView(refused), null, JSON.stringify(refused));

  const lot = {
    id: 3,
    startedAt: 10,
    finishedAt: 12,
    items: 5,
    byRule: 3,
    classified: 2,
    unclassified: 0,
    proposals: 1,
    error: null,
  };
  const lots = parseTopicLots({
    lots: [lot, { ...lot, id: 'x' }, { ...lot, id: 2, finishedAt: null, error: 'quota' }, null],
    status: { running: true, waitingQuota: false, nextPassAt: 99, failures: 2 },
    errors: [
      { source: 'slack', message: 'refusé', at: 7 },
      { source: 'slack', at: 7 },
      { message: 'sans source', at: 7 },
      { source: 'slack', message: 'sans date' },
    ],
  });
  assert.equal(lots.lots.length, 2, 'a lot that does not follow the contract is dropped');
  assert.deepEqual(lots.lots[0], lot);
  assert.deepEqual([lots.lots[1].finishedAt, lots.lots[1].error], [null, 'quota']);
  assert.deepEqual(lots.status, { running: true, waitingQuota: false, nextPassAt: 99, failures: 2 });
  assert.deepEqual(lots.errors, [{ source: 'slack', message: 'refusé', at: 7 }]);
  const idle = parseTopicLots({
    lots: [],
    status: { running: false, waitingQuota: true, nextPassAt: null, failures: 0 },
    errors: [],
  });
  assert.equal(idle.status.nextPassAt, null);
  assert.equal(idle.status.waitingQuota, true);
  assert.equal(
    parseTopicLots({ status: { running: true, waitingQuota: false, failures: 0 } }).status.nextPassAt,
    null,
    'no next batch announced is read as none',
  );
  for (const refused of [
    null,
    [],
    {},
    { lots: [] },
    { status: { running: 'oui', waitingQuota: false, nextPassAt: null, failures: 0 } },
    { status: { running: true, waitingQuota: 'oui', nextPassAt: null, failures: 0 } },
    { status: { running: true, nextPassAt: null, failures: 0 } },
    { status: { running: true, waitingQuota: false, nextPassAt: null } },
  ])
    assert.equal(parseTopicLots(refused), null, JSON.stringify(refused));
  assert.deepEqual(
    parseTopicLots({ status: { running: false, waitingQuota: false, nextPassAt: null, failures: 0 } }).lots,
    [],
  );
});

test('the project card shows what a new topic of the project starts with', async () => {
  reset();
  const page = await markup('TopicsProjectCard', { project: project() });
  for (const label of ['Slack', 'Pipelines CI', 'Prompts', 'Fins de tour', 'Notes de réunion'])
    assert.match(page, new RegExp(`type="checkbox" checked=""[^>]*/>${label}`), label);
  assert.match(page, /data-field="threshold"[^>]*value="0,75"/);
  assert.match(page, /data-field="keepUnclassifiedDays"[^>]*value="30"/);
  assert.match(page, /type="checkbox" checked=""[^>]*\/>nouveautés au début du tour des sessions abonnées/);
  assert.match(page, /Sources d’un nouveau topic/);
  // The five sources share the line « Sources »; the numbers come with their unit.
  assert.match(
    foldHelp(page),
    /<span class="field-label">Sources<\/span><div class="setting-control">(<label[^>]*><input type="checkbox"[^>]*\/>[^<]*<\/label>){5}<\/div>/,
  );
  assert.match(foldHelp(page), /<span class="field-label">Injection<\/span><div class="setting-control"><label/);
  assert.doesNotMatch(page, /class="hint"/, 'what each setting does is the help of its label');
  assert.match(page, /data-field="threshold"[^>]*\/><span class="unit">de 0 à 1<\/span>/);
  assert.match(page, /data-field="keepUnclassifiedDays"[^>]*\/><span class="unit">j<\/span>/);
  assert.doesNotMatch(page, /<select/);
  const custom = await markup('TopicsProjectCard', {
    project: project({ sources: ['slack', 'turn'], threshold: 0.6, keepUnclassifiedDays: 7, injectNews: false }),
  });
  assert.match(custom, /type="checkbox" checked=""[^>]*\/>Slack/);
  assert.match(custom, /type="checkbox"[^>]*\/>Pipelines CI/);
  assert.doesNotMatch(custom, /checked=""[^>]*\/>Pipelines CI/);
  assert.doesNotMatch(custom, /checked=""[^>]*\/>Notes de réunion/);
  assert.doesNotMatch(custom, /checked=""[^>]*\/>Injecter/);
  assert.match(custom, /value="0,6"/);
  assert.match(custom, /value="7"/);
});

test('a box of the project card saves the sources in their order, and the injection by itself', async () => {
  reset();
  const { tree } = await render('TopicsProjectCard', { project: project({ sources: ['slack', 'turn'] }) });
  const all = boxes(tree);
  assert.equal(all.length, 6);
  all[1].props.onChange({ target: { checked: true } });
  all[0].props.onChange({ target: { checked: false } });
  all[5].props.onChange({ target: { checked: false } });
  await settle();
  assert.deepEqual(autosave.saves, [
    ['p1', { topicSettings: { sources: ['slack', 'ci', 'turn'] } }],
    ['p1', { topicSettings: { sources: ['turn'] } }],
    ['p1', { topicSettings: { injectNews: false } }],
  ]);
});

test('the threshold and the retention of the project are saved when the field is left, and a refused text sends nothing', async () => {
  const leave = async (name, text) => {
    reset();
    autosave.draft = text;
    const { tree } = await render('TopicsProjectCard', { project: project() });
    field(tree, name).props.onBlur();
    await settle();
    return { saves: [...autosave.saves], errors: [...autosave.errors] };
  };
  assert.deepEqual((await leave('threshold', '0,9')).saves, [['p1', { topicSettings: { threshold: 0.9 } }]]);
  assert.deepEqual((await leave('threshold', '1')).saves, [['p1', { topicSettings: { threshold: 1 } }]]);
  for (const text of ['0', '1,5', 'abc', '']) {
    const outcome = await leave('threshold', text);
    assert.deepEqual(outcome.saves, [], `« ${text} » is not sent`);
    assert.deepEqual(outcome.errors, [SCORE_MESSAGE], text);
  }
  assert.deepEqual((await leave('keepUnclassifiedDays', '14')).saves, [
    ['p1', { topicSettings: { keepUnclassifiedDays: 14 } }],
  ]);
  for (const text of ['0', '366', '2,5', 'x']) {
    const outcome = await leave('keepUnclassifiedDays', text);
    assert.deepEqual(outcome.saves, [], `« ${text} » is not sent`);
    assert.deepEqual(outcome.errors, ['Un nombre entier de jours, de 1 à 365'], text);
  }
});

test('a machine without topics says so in both cards, and offers nothing to change', async () => {
  reset();
  machine.missing = true;
  machine.view = null;
  const project_ = await markup('TopicsProjectCard', { project: project() });
  const machine_ = await markup('TopicsMachineCard', {});
  for (const page of [project_, machine_]) {
    assert.match(page, /Les topics ne sont pas disponibles sur cette machine/);
    assert.doesNotMatch(page, /<input/);
  }
  assert.doesNotMatch(machine_, /Réessayer/, 'a machine that is older does not become newer by trying again');
});

test('the machine card says it is reading, and shows why it could not, with a way to try again', async () => {
  reset();
  machine.view = null;
  const reading = await markup('TopicsMachineCard', {});
  assert.match(reading, /Lecture des réglages des topics…/);
  assert.doesNotMatch(reading, /form-error|Réessayer/);
  machine.failure = 'Délai dépassé';
  assert.match(await markup('TopicsMachineCard', {}), /class="form-error" role="alert">Délai dépassé/);
  const failed = await render('TopicsMachineCard', {});
  assert.match(textOf(failed.tree), /Délai dépassé/);
  const retry = findAll(failed.tree, (node) => node.type === 'button' && textOf(node) === 'Réessayer')[0];
  retry.props.onClick();
  assert.deepEqual(calls, [['reload']]);
});

test('a read that fails after a good one is said next to the values it leaves in place', async () => {
  reset();
  machine.view = view({ pending: 3 });
  machine.failure = 'Délai dépassé';
  const page = await markup('TopicsMachineCard', {});
  assert.match(page, /role="alert"[^>]*>Délai dépassé : les valeurs affichées sont celles de la dernière lecture/);
  assert.match(page, /3 éléments en attente/);
  machine.failure = null;
  assert.doesNotMatch(await markup('TopicsMachineCard', {}), /dernière lecture/);
  machine.failure = 'Délai dépassé';
  machine.missing = true;
  const older = await markup('TopicsMachineCard', {});
  assert.match(older, /Les topics ne sont pas disponibles/);
  assert.doesNotMatch(older, /Lots actifs/, 'a machine that answers 404 shows no settings, whatever was read before');
});

test('the machine card opens with the line of the batches: active, held by the file, or held because the file cannot be read', async () => {
  reset();
  const active = await markup('TopicsMachineCard', {});
  assert.match(active, /data-held="false"/);
  assert.match(active, /Lots actifs sur cette machine/);
  assert.match(active, /aucun élément en attente/);
  assert.doesNotMatch(
    active,
    /Lots retenus sur cette machine/,
    'the line says active, the switch is the one place that says « retenus »',
  );
  machine.view = view({ held: true, pending: 7 });
  const held = await markup('TopicsMachineCard', {});
  assert.match(held, /data-held="true"/);
  assert.match(held, /Lots retenus sur cette machine/);
  assert.match(held, /clé held de topics\.json/);
  assert.match(held, /7 éléments en attente/);
  assert.doesNotMatch(held, /role="alert"/, 'a hold the owner wrote is not an error');
  assert.match(held, /class="settings-warning">clé held/);
  assert.doesNotMatch(held, /form-error/);
  machine.view = view({ held: true, error: 'topics.json : Unexpected token }', pending: 1 });
  const broken = await markup('TopicsMachineCard', {});
  assert.match(broken, /class="form-error" role="alert">topics\.json : Unexpected token \} : les lots restent retenus/);
  assert.match(broken, /1 élément en attente/);
});

test('the line of the batches carries the switch « Lots retenus », ticked when they are held, with the cause and what waits', async () => {
  reset();
  const open = await markup('TopicsMachineCard', {});
  const row = (page) => page.match(/<div class="setting topics-hold"[\s\S]*?<\/div><\/div>/)[0];
  assert.match(row(open), /<input type="checkbox"[^>]*\/>Lots retenus<\/label>/);
  assert.match(row(open), /title="Retenir les lots et les synthèses : rien n’est envoyé à un agent/);
  assert.doesNotMatch(row(open), /checked=""/, 'the batches are active: the switch is off');
  machine.view = view({ held: true, pending: 7 });
  const held = row(await markup('TopicsMachineCard', {}));
  assert.match(held, /<input type="checkbox" checked=""[^>]*\/>Lots retenus<\/label>/);
  assert.match(held, /clé held de topics\.json/, 'the cause stays');
  assert.match(held, /7 éléments en attente/, 'what waits stays');
  machine.view = view({ held: true, error: 'topics.json : Unexpected token }', pending: 1 });
  const broken = row(await markup('TopicsMachineCard', {}));
  assert.match(broken, /<input type="checkbox" checked=""[^>]*\/>Lots retenus/);
  assert.match(broken, /topics\.json : Unexpected token \} : les lots restent retenus/);
  assert.match(broken, /1 élément en attente/);
  assert.doesNotMatch(open, /<select/);
});

test('the switch lifts the hold and puts it back at the click, with no confirmation and no other setting', async () => {
  reset();
  machine.view = view({ held: true, pending: 4 });
  const { tree } = await render('TopicsMachineCard', {});
  assert.equal(holdBox(tree).props.checked, true);
  holdBox(tree).props.onChange({ target: { checked: false } });
  await settle();
  assert.deepEqual(calls, [['save', { held: false }]], 'one request, the hold alone, nothing asked first');
  calls.length = 0;
  machine.view = view({ held: false });
  const lifted = await render('TopicsMachineCard', {});
  assert.equal(holdBox(lifted.tree).props.checked, false);
  holdBox(lifted.tree).props.onChange({ target: { checked: true } });
  await settle();
  assert.deepEqual(calls, [['save', { held: true }]]);
});

test('the switch is off while its save runs, and a refused write is told under the line', async () => {
  reset();
  machine.view = view({ held: true, error: 'topics.json : Unexpected token }', pending: 2 });
  const idle = await render('TopicsMachineCard', {});
  assert.ok(!holdBox(idle.tree).props.disabled);
  const busy = await render('TopicsMachineCard', {}, [true]);
  assert.equal(holdBox(busy.tree).props.disabled, true);
  // The file cannot be read: the write is refused with its message, which shows under the cause and the count.
  const message = 'Le fichier topics.json est illisible (Unexpected token) : corrige-le ou supprime-le';
  refusal.message = message;
  const fake = fakeReact();
  const loaded = await createTree(stubs, fake.react).load('settings/TopicsCards.tsx');
  const refused = expand(loaded.TopicsMachineCard({}), [LlmStub]);
  holdBox(refused).props.onChange({ target: { checked: false } });
  await settle();
  assert.deepEqual(
    fake.updates.filter((update) => update.value === message).map((update) => update.index),
    [1],
    'the message is the error of the switch, not of another control',
  );
  // A failure that carries no message says that the save did not happen.
  refusal.plain = true;
  const bare = fakeReact();
  const bareTree = await createTree(stubs, bare.react).load('settings/TopicsCards.tsx');
  holdBox(expand(bareTree.TopicsMachineCard({}), [LlmStub])).props.onChange({ target: { checked: false } });
  await settle();
  assert.deepEqual(
    bare.updates.filter((update) => update.value === 'Enregistrement impossible').map((update) => update.index),
    [1],
  );
  const shown = await render('TopicsMachineCard', {}, [false, message]);
  const text = textOf(shown.tree);
  assert.ok(text.indexOf(message) > text.indexOf('2 éléments en attente'), 'it comes after the count, under the line');
  assert.ok(text.indexOf(message) < text.indexOf('réponse dans un fil rattaché'), 'and before the next setting');
  assert.equal(text.split(message).length, 2, 'once');
});

test('the machine card shows the rules, the rhythm, the creation and the archiving of the machine', async () => {
  reset();
  machine.view = view({}, { ruleBranch: false, batchMinutes: 5, proposeItems: 4, proposeSources: 3, archiveDays: 60 });
  const page = await markup('TopicsMachineCard', {});
  assert.match(page, /type="checkbox" checked=""[^>]*\/>réponse dans un fil rattaché/);
  assert.doesNotMatch(page, /checked=""[^>]*\/>pipeline d’une branche liée/);
  assert.match(page, /data-field="batchMinutes"[^>]*value="5"/);
  assert.match(page, /data-field="proposeItems"[^>]*value="4"/);
  assert.match(page, /data-field="proposeSources"[^>]*value="3"/);
  assert.match(page, /data-field="archiveDays"[^>]*value="60"/);
  assert.doesNotMatch(page, /Collecte/, 'the rhythm of the collection is the help of the card, not a line of it');
  assert.match(page, /aria-checked="true"[^>]*>proposer/);
  assert.doesNotMatch(page, /data-field="createScore"/, 'no score to set while topics are only proposed');
  assert.match(
    page,
    /data-llm="\{&quot;agent&quot;:&quot;claude&quot;,&quot;model&quot;:&quot;haiku&quot;,&quot;effort&quot;:&quot;low&quot;\}"/,
  );
  assert.doesNotMatch(page, /<select/);
  machine.view = view({}, { createAlone: true, createScore: 0.85 });
  const alone = await markup('TopicsMachineCard', {});
  assert.match(alone, /aria-checked="true"[^>]*>créer seule/);
  assert.match(alone, /data-field="createScore"[^>]*value="0,85"/);
});

test('a click or a field of the machine card sends that setting and nothing else, the hold apart', async () => {
  reset();
  const { tree } = await render('TopicsMachineCard', {});
  const all = holdFree(boxes(tree));
  all[0].props.onChange({ target: { checked: false } });
  all[1].props.onChange({ target: { checked: false } });
  radio(tree, 'créer seule').props.onClick();
  radio(tree, 'proposer').props.onClick();
  await settle();
  assert.deepEqual(calls, [
    ['save', { ruleThread: false }],
    ['save', { ruleBranch: false }],
    ['save', { createAlone: true }],
  ]);
  const llm = findAll(tree, (node) => node.type === LlmStub)[0];
  assert.deepEqual(llm.props.value, { agent: 'claude', model: 'haiku', effort: 'low' });
  calls.length = 0;
  llm.props.onChange({ agent: 'codex', model: 'gpt', effort: 'medium', extra: 'ignored' });
  await settle();
  assert.deepEqual(calls, [['save', { agent: 'codex', model: 'gpt', effort: 'medium' }]]);
  for (const [, patch] of calls) assert.equal('held' in patch, false);
});

test('the creation choice is off while its save runs', async () => {
  reset();
  // The states of the tree in the order its components run: the hold, two boxes, the lots field, the agent, then the choice.
  const busy = Array.from({ length: 14 }, () => false);
  busy[10] = true;
  const { tree } = await render('TopicsMachineCard', {}, busy);
  assert.equal(radio(tree, 'créer seule').props.disabled, true);
  assert.equal(radio(tree, 'proposer').props.disabled, true);
  const idle = await render('TopicsMachineCard', {});
  assert.ok(!radio(idle.tree, 'créer seule').props.disabled);
});

test('the numbers of the machine card are checked before they are sent', async () => {
  const leave = async (name, text, settings = {}) => {
    reset();
    machine.view = view({}, settings);
    autosave.draft = text;
    const { tree, updates } = await render('TopicsMachineCard', {});
    field(tree, name).props.onBlur();
    await settle();
    return { sent: calls.filter(([kind]) => kind === 'save').map(([, patch]) => patch), updates };
  };
  assert.deepEqual((await leave('batchMinutes', '10')).sent, [{ batchMinutes: 10 }]);
  assert.deepEqual((await leave('proposeItems', '5')).sent, [{ proposeItems: 5 }]);
  assert.deepEqual((await leave('proposeSources', '2')).sent, [{ proposeSources: 2 }]);
  assert.deepEqual((await leave('archiveDays', '45')).sent, [{ archiveDays: 45 }]);
  assert.deepEqual((await leave('createScore', '0,92', { createAlone: true })).sent, [{ createScore: 0.92 }]);
  const refusals = [
    ['batchMinutes', '0', 'Un nombre entier de minutes, de 1 à 60'],
    ['batchMinutes', '61', 'Un nombre entier de minutes, de 1 à 60'],
    ['proposeItems', '21', 'Un nombre entier d’éléments, de 1 à 20'],
    ['proposeSources', '11', 'Un nombre entier de fils ou sources, de 1 à 10'],
    ['archiveDays', '366', 'Un nombre entier de jours, de 1 à 365'],
  ];
  for (const [name, text, message] of refusals) {
    const outcome = await leave(name, text);
    assert.deepEqual(outcome.sent, [], `${name} « ${text} » is not sent`);
    assert.ok(
      outcome.updates.some((update) => update.value === message),
      `${name}: ${message}`,
    );
  }
  const score = await leave('createScore', '1,5', { createAlone: true });
  assert.deepEqual(score.sent, []);
  assert.ok(score.updates.some((update) => update.value === SCORE_MESSAGE));
});

test('a refused save is told under the control that asked for it', async () => {
  reset();
  const failing = {
    ...stubs,
    'topics/useTopicSettings.ts': {
      useTopicSettings: () => ({
        ...machine,
        save: async () => {
          throw new ApiError(400, 'Les lots sont espacés d’un nombre entier de minutes, de 1 à 60');
        },
      }),
    },
  };
  const fake = fakeReact();
  const tree = await createTree(failing, fake.react).load('settings/TopicsCards.tsx');
  const expanded = expand(tree.TopicsMachineCard({}), [LlmStub]);
  holdFree(boxes(expanded))[0].props.onChange({ target: { checked: false } });
  await settle();
  assert.ok(
    fake.updates.some((update) => update.value === 'Les lots sont espacés d’un nombre entier de minutes, de 1 à 60'),
    'the message of the server is the one shown',
  );
});

const readHook = async ({ connected = true, unmount = false } = {}) => {
  calls.length = 0;
  store.connected = connected;
  const fake = fakeReact([], { effects: true });
  let cleanup = () => {};
  // The effect runs at once, and the clean-up it returns is kept: it is what the page does when it goes away.
  const react = {
    ...fake.react,
    useEffect: (effect) => {
      cleanup = effect() ?? cleanup;
    },
  };
  const { useTopicSettings } = await createTree(stubs, react).load('topics/useTopicSettings.ts');
  const state = useTopicSettings();
  if (unmount) cleanup();
  await settle();
  store.connected = true;
  return { state, updates: fake.updates, calls: [...calls] };
};

test('the hook reads the settings once connected, says a machine without topics, and shows a failure', async () => {
  api.fail = null;
  api.settings = view({ pending: 2 });
  let read = await readHook();
  assert.deepEqual(read.calls, [['load']]);
  assert.deepEqual(
    read.updates.map((update) => [update.index, update.value]),
    [
      [0, api.settings],
      [1, false],
      [2, null],
    ],
  );
  read = await readHook({ connected: false });
  assert.deepEqual([read.calls, read.updates], [[], []], 'nothing is read while the machine is not connected');
  api.fail = new ApiError(404, 'Route introuvable');
  read = await readHook();
  assert.deepEqual(
    read.updates.map((update) => [update.index, update.value]),
    [[1, true]],
  );
  api.fail = new ApiError(500, 'Base illisible');
  read = await readHook();
  assert.deepEqual(
    read.updates.map((update) => [update.index, update.value]),
    [[2, 'Base illisible']],
  );
  api.fail = Object.assign(new Error('Pas le serveur'), { status: 404 });
  read = await readHook();
  assert.deepEqual(
    read.updates.map((update) => [update.index, update.value]),
    [[2, 'Pas le serveur']],
    'an error that only looks like a 404 is a failure like another',
  );
  const again = await readHook();
  again.updates.length = 0;
  again.state.reload();
  assert.deepEqual(
    again.updates.map((update) => [update.index, update.value]),
    [[3, 1]],
    'trying again counts one more attempt, which reads the settings again',
  );
  api.fail = new ApiError(500, 'Base illisible');
  const gone = await readHook({ unmount: true });
  assert.deepEqual(gone.updates, [], 'the answer of a page that is gone is dropped');
  api.fail = null;
  const goneRead = await readHook({ unmount: true });
  assert.deepEqual(goneRead.updates, []);
});

test('a save puts the answer of the server in place, and the hold is not part of what is sent', async () => {
  api.fail = null;
  api.settings = view({ held: true });
  api.saved.length = 0;
  const { state, updates } = await readHook();
  updates.length = 0;
  const saved = await state.save({ batchMinutes: 9 });
  assert.deepEqual(api.saved, [{ batchMinutes: 9 }]);
  assert.equal(saved.settings.batchMinutes, 9);
  assert.equal(saved.held, true, 'the hold comes back as the file says it');
  assert.deepEqual(
    updates.map((update) => update.index),
    [0],
  );
  assert.equal(updates[0].value.settings.batchMinutes, 9);
});
