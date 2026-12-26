import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as sharedTypes from '../shared/types.ts';
import * as accountChoices from '../web/src/claude-account-choices.ts';
import * as format from '../web/src/format.ts';
import * as autosave from '../web/src/settings/autosave.ts';
import { HelpStub } from './fixtures/component-harness.mjs';
const helpModule = { Help: HelpStub };

// [SPEC-UI-10] The « Nouvelle session » window: the choice of the Claude account with its load, the form that saves
// its choices through the queue of the project (shared with Réglages) and waits for it before it launches, and the
// Sessions space that no longer carries a form. Components are rendered in memory with the Vite transformer: no DOM,
// no server.
async function compile(name) {
  const url = new URL(`../web/src/${name}.tsx`, import.meta.url);
  const source = await readFile(url, 'utf8');
  const { code } = await transformWithOxc(source, url.pathname, { jsx: { runtime: 'automatic' } });
  const transformed = await moduleRunnerTransform(code, null, url.pathname, source);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('__vite_ssr_import__', '__vite_ssr_exportName__', transformed.code);
  return async (modules) => {
    const exports = {};
    await execute(
      (id) => {
        assert.ok(Object.hasOwn(modules, id), `Import inattendu : ${id}`);
        return modules[id];
      },
      (exportName, get) => Object.defineProperty(exports, exportName, { get }),
    );
    return exports;
  };
}

const h = react.createElement;
const html = (element) => renderToStaticMarkup(element).replaceAll('<!-- -->', '');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** A component called as a plain function returns a tree: this expands it into host nodes, `keep` stays as it is. */
function expand(node, keep = []) {
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((child) => expand(child, keep));
  if (typeof node.type === 'function' && !keep.includes(node.type)) return expand(node.type(node.props), keep);
  return { ...node, props: { ...node.props, children: expand(node.props?.children, keep) } };
}
function find(node, predicate, found = []) {
  if (node === null || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const child of node) find(child, predicate, found);
    return found;
  }
  if (predicate(node)) found.push(node);
  find(node.props?.children, predicate, found);
  return found;
}

// ---- The account choice

// Far from the real clock, so that a load computed with Date.now() instead of the given date is noticed.
const NOW = Date.parse('2031-03-04T08:00:00Z');
const quota = (percent, resetsAt = null) => ({ label: 'fenêtre', percent, minutes: null, resetsAt });
const entry = (id, label, percents, error = null) => ({
  agent: 'claude',
  account: { id, label },
  windows: percents.map((percent) => quota(percent)),
  auth: null,
  updatedAt: null,
  error,
});
const accounts = [
  { id: null, label: 'principal' },
  { id: 'labo', label: 'labo@example.test' },
  { id: 'nuit', label: 'nuit' },
];
const usage = [
  // Another agent with the same account id must not be taken for the account.
  {
    agent: 'codex',
    account: { id: 'labo', label: 'x' },
    windows: [quota(99)],
    auth: null,
    updatedAt: null,
    error: null,
  },
  entry(null, 'principal', [15.4, 8]),
  entry('labo', 'labo@example.test', [30, 61.6, 18]),
  entry('nuit', 'nuit', [], 'jeton expiré'),
];

test('la charge d’un compte est la plus haute de ses fenêtres, arrondie, et reste inconnue sans quota lu', () => {
  assert.equal(accountChoices.claudeAccountLoad(usage, accounts[0], NOW), 15);
  assert.equal(accountChoices.claudeAccountLoad(usage, accounts[1], NOW), 62);
  assert.equal(accountChoices.claudeAccountLoad(usage, accounts[2], NOW), null, 'aucune fenêtre lue');
  assert.equal(accountChoices.claudeAccountLoad(usage, { id: 'absent', label: 'absent' }, NOW), null);
  assert.equal(accountChoices.claudeAccountLoad(null, accounts[0], NOW), null, 'quotas pas encore chargés');
  const idle = [entry(null, 'principal', [0])];
  assert.equal(accountChoices.claudeAccountLoad(idle, accounts[0], NOW), 0, 'zéro est une charge');
});

test('une fenêtre dont la réinitialisation est passée compte pour zéro, comme dans le choix automatique', () => {
  const hour = 3_600_000;
  const windows = (...list) => [{ ...entry(null, 'principal', []), windows: list }];
  const past = new Date(NOW - hour).toISOString();
  const future = new Date(NOW + hour).toISOString();
  assert.equal(accountChoices.claudeAccountLoad(windows(quota(90, past), quota(20, future)), accounts[0], NOW), 20);
  assert.equal(accountChoices.claudeAccountLoad(windows(quota(90, future), quota(20, past)), accounts[0], NOW), 90);
  const exactly = new Date(NOW).toISOString();
  assert.equal(accountChoices.claudeAccountLoad(windows(quota(90, exactly)), accounts[0], NOW), 0, 'à l’instant même');
  assert.equal(accountChoices.claudeAccountLoad(windows(quota(33, null)), accounts[0], NOW), 33, 'date inconnue');
});

test('« Auto » vient d’abord, puis chaque compte avec sa charge, ou son nom seul quand elle est inconnue', () => {
  const choices = accountChoices.claudeAccountChoices(accounts, usage, NOW);
  assert.deepEqual(
    choices.map((choice) => [choice.value, choice.label]),
    [
      ['auto', 'Auto'],
      ['main', 'principal · 15 %'],
      ['labo', 'labo · 62 %'],
      ['nuit', 'nuit'],
    ],
  );
  assert.equal(choices[0].title, 'Le compte le moins chargé (quotas 5 h et semaine)');
  assert.equal(choices[1].title, 'principal (compte principal)\ncharge 15 % (la plus haute de ses fenêtres)');
  assert.equal(choices[2].title, 'labo@example.test\ncharge 62 % (la plus haute de ses fenêtres)');
  assert.equal(choices[3].title, 'nuit\ncharge inconnue : jeton expiré');
  assert.deepEqual(
    choices.map((choice) => [choice.name, choice.load, choice.saturated]),
    [
      ['Auto', null, false],
      ['principal', 15, false],
      ['labo', 62, false],
      ['nuit', null, false],
    ],
  );

  const unread = accountChoices.claudeAccountChoices(accounts, null, NOW);
  assert.deepEqual(
    unread.map((choice) => choice.label),
    ['Auto', 'principal', 'labo', 'nuit'],
  );
  assert.equal(unread[2].title, 'labo@example.test\ncharge inconnue');
});

test('un compte est saturé à partir de 100 % de charge affichée, et son infobulle le dit', () => {
  const at = (...percents) =>
    accountChoices.claudeAccountChoices([accounts[0]], [entry(null, 'principal', percents)], NOW)[1];
  assert.equal(accountChoices.SATURATED_LOAD, 100);
  assert.equal(at(99).saturated, false);
  assert.equal(at(99.4).saturated, false, 'affichée 99 %');
  assert.equal(at(99.5).saturated, true, 'affichée 100 % : le rouge suit le nombre lu');
  assert.equal(at(100).saturated, true);
  assert.equal(at(30, 100).saturated, true, 'une seule fenêtre pleine suffit');
  assert.equal(at(99).title, 'principal (compte principal)\ncharge 99 % (la plus haute de ses fenêtres)');
  assert.equal(
    at(100).title,
    'principal (compte principal)\ncharge 100 % (la plus haute de ses fenêtres), compte saturé',
  );
  assert.equal(accountChoices.claudeAccountChoices([accounts[2]], usage, NOW)[1].saturated, false, 'charge inconnue');
});

// What a node shows: its strings in order.
const textOf = (node) =>
  node === null || node === undefined || typeof node === 'boolean'
    ? ''
    : typeof node === 'string' || typeof node === 'number'
      ? String(node)
      : Array.isArray(node)
        ? node.map(textOf).join('')
        : textOf(node.props?.children);
const choiceGroup = (props) => h('div', { 'data-group': props.label });
let machineUsage = usage;
const { ClaudeAccountChoice } = await (
  await compile('ClaudeAccountChoice')
)({
  'react/jsx-runtime': jsx,
  './ChoiceGroup.tsx': { ChoiceGroup: choiceGroup },
  './claude-account-choices.ts': accountChoices,
  './frame/MachineSettings.tsx': { useMachineSettings: () => ({ usage: { usage: machineUsage } }) },
  './polling.tsx': { useNow: () => NOW },
});

test('le choix du compte lit les quotas de la barre d’état et transmet le choix', () => {
  const picked = [];
  const row = ClaudeAccountChoice({
    accounts,
    value: 'labo',
    disabled: true,
    onChange: (next) => picked.push(next),
  });
  // A row of the form's grid: its own label, then the choice.
  assert.equal(row.type, 'div');
  assert.equal(row.props.className, 'tuning');
  const [label] = find(row, (node) => node.type === 'span');
  assert.deepEqual([label.props.className, label.props.children], ['field-label', 'Compte Claude']);
  const [element] = find(row, (node) => node.type === choiceGroup);
  assert.equal(element.props.label, 'Compte Claude');
  assert.equal(element.props.value, 'labo');
  assert.equal(element.props.disabled, true);
  assert.deepEqual(
    element.props.options.map((option) => textOf(option.label)),
    ['Auto', 'principal · 15 %', 'labo · 62 %', 'nuit'],
  );
  assert.deepEqual(
    element.props.options.map((option) => option.value),
    ['auto', 'main', 'labo', 'nuit'],
  );
  assert.equal(element.props.options[2].title, 'labo@example.test\ncharge 62 % (la plus haute de ses fenêtres)');
  element.props.onChange('main');
  assert.deepEqual(picked, ['main']);
});

test('le choix du compte compte une fenêtre réinitialisée pour zéro, à l’heure donnée par le cadre', () => {
  const hour = 3_600_000;
  const past = new Date(NOW - hour).toISOString();
  const future = new Date(NOW + hour).toISOString();
  const labo = { ...entry('labo', 'labo@example.test', []), windows: [quota(88, past), quota(10, future)] };
  machineUsage = [labo];
  try {
    const row = ClaudeAccountChoice({ accounts: [accounts[1]], value: 'auto', disabled: false, onChange() {} });
    const [group] = find(row, (node) => node.type === choiceGroup);
    assert.deepEqual(
      group.props.options.map((option) => textOf(option.label)),
      ['Auto', 'labo · 10 %'],
    );
  } finally {
    machineUsage = usage;
  }
});

test('le choix du compte met la charge en rouge à partir de 100 %, sans désactiver le compte', () => {
  const full = { ...entry('labo', 'labo@example.test', []), windows: [quota(100), quota(40)] };
  const busy = { ...entry('nuit', 'nuit', []), windows: [quota(99)] };
  machineUsage = [entry(null, 'principal', [15]), full, busy];
  try {
    const row = ClaudeAccountChoice({ accounts, value: 'auto', disabled: false, onChange() {} });
    const [group] = find(row, (node) => node.type === choiceGroup);
    const loadOf = (option) =>
      find(option.label, (node) => node.props?.className?.startsWith('account-load')).map(
        (node) => node.props.className,
      );
    const options = group.props.options;
    assert.deepEqual(
      options.map((option) => textOf(option.label)),
      ['Auto', 'principal · 15 %', 'labo · 100 %', 'nuit · 99 %'],
    );
    assert.deepEqual(options.map(loadOf), [[], ['account-load'], ['account-load saturated'], ['account-load']]);
    assert.deepEqual(
      options.map((option) => option.disabled ?? false),
      [false, false, false, false],
      'un compte à 100 % reste sélectionnable',
    );
    // One element holds the name and the load: the button lays its children out as flex items, and a flex item
    // made of the separator alone loses the space before the load.
    assert.deepEqual(
      options.map((option) => (typeof option.label === 'string' ? 'texte' : option.label.type)),
      ['texte', 'span', 'span', 'span'],
    );
  } finally {
    machineUsage = usage;
  }
});

// ---- The Extensions row

let catalog = [];
const { ExtensionLaunchPicker } = await (
  await compile('ExtensionControls')
)({
  'react/jsx-runtime': jsx,
  './ExtensionsDialog.tsx': { extensionTargetSummary: (ext) => `résumé ${ext.name}` },
  './Help.tsx': helpModule,
  './store.tsx': { useStore: () => ({ extensions: catalog }) },
  '../../shared/types.ts': sharedTypes,
});

test('la rangée Extensions du formulaire garde son étiquette dès que le catalogue a une extension', () => {
  const render = (value) => html(h(ExtensionLaunchPicker, { projectExtensionIds: ['e2'], value, onChange() {} }));
  catalog = [];
  assert.equal(render([]), '', 'catalogue vide : pas de rangée');

  catalog = [
    { id: 'e1', kind: 'mcp', name: 'carnet', description: 'Notes de démonstration' },
    { id: 'e2', kind: 'mcp', name: 'agenda', description: '' },
  ];
  const markup = render(['e1']);
  // A row of the grid of the form: the label in the first column, the choices in the second.
  assert.match(
    markup,
    /^<div class="tuning"><span class="field-label">Extensions<\/span><div class="choice-group compact" role="group" aria-label="Fonctionnalités supplémentaires pour cette session">/,
  );
  assert.match(markup, /aria-pressed="true"[^>]*class="choice checked"[^>]*title="Notes de démonstration">carnet</);
  assert.match(
    markup,
    /aria-pressed="false"[^>]*class="choice"[^>]*title="résumé agenda · activé par défaut sur ce projet">agenda</,
  );
  assert.doesNotMatch(markup, /Ext\./, 'l’ancienne étiquette « Ext. » a disparu');

  // [SPEC-MCP-1] An entry older than the reserved name says why it does nothing.
  catalog = [{ id: 'e3', kind: 'mcp', name: 'Cerebro', description: 'Ancien' }];
  assert.match(
    render([]),
    /class="choice ext-choice-missing"[^>]*title="Nom réservé au serveur MCP intégré de Cerebro/,
  );
  catalog = [];
});

// ---- The form

// The states of the form in the order it declares them: a test reads a setter by its name.
const STATE_NAMES = [
  'agent',
  'mode',
  'model',
  'effort',
  'extensionIds',
  'extensionsEdited',
  'codeMode',
  'chrome',
  'claudeAccounts',
  'accountChoice',
  'draft',
  'prompt',
  'promptEdited',
  'draftError',
  'choicesError',
  'promptSaveError',
  'savingDefaults',
  'error',
  'busy',
];
let session = null;
let store = null;
// States a test forces to a value (a state the handlers read but a static render never changes).
let forced = {};
const LlmSelector = (props) => h('div', { 'data-stub': 'llm' }, props.children);
const AccountChoice = () => null;
const { NewSessionForm } = await (
  await compile('NewSessionForm')
)({
  react: {
    ...react,
    useState: (initial) => {
      const name = STATE_NAMES[session.calls++];
      const natural = typeof initial === 'function' ? initial() : initial;
      session.initials[name] = natural;
      return [name in forced ? forced[name] : natural, (change) => session.sets.push([name, change])];
    },
    useRef: (initial) => ({ current: initial }),
    useCallback: (callback) => callback,
    useMemo: (compute) => compute(),
    useEffect() {},
  },
  'react/jsx-runtime': jsx,
  './ActivityStatus.tsx': { ActivityStatus: ({ children }) => children },
  './api.ts': { getClaudeAccounts: async () => [], uploadProjectImage: async () => ({}) },
  './attachments.tsx': {
    AttachmentStrip: () => null,
    restoredAttachment: () => ({}),
    useAttachedField: () => ({
      images: { expand: (text) => text, pending: false, items: [], reset() {} },
      fieldProps: {},
      stripProps: {},
    }),
  },
  './ChoiceGroup.tsx': { ChoiceGroup: choiceGroup },
  './ClaudeAccountChoice.tsx': { ClaudeAccountChoice: AccountChoice },
  './ExtensionControls.tsx': { ExtensionLaunchPicker: () => null },
  './LlmSelector.tsx': { LlmSelector, llmChoices: () => ({ info: undefined, models: [], efforts: [] }) },
  './drafts.ts': { readDraft: () => null, writeDraft: () => null },
  './format.ts': format,
  './ModeIcon.tsx': { ModeText: ({ text }) => text },
  './settings/autosave.ts': autosave,
  './Help.tsx': helpModule,
  './store.tsx': { useStore: () => store },
  '../../shared/types.ts': sharedTypes,
  './keys.ts': { isSubmitShortcut: () => false, SUBMIT_HINT: 'Ctrl+Entrée' },
});

const claudeInfo = { agent: 'claude', available: true, models: [], efforts: [] };
function storeWith(overrides = {}) {
  return {
    agents: [claudeInfo],
    extensions: [],
    projects: [
      {
        id: 'p1',
        name: 'Atelier',
        workspaceMode: 'isolated',
        extensionIds: [],
        sessionDefaults: { agent: 'claude', model: null, effort: null, mode: 'auto', prompt: 'reprendre' },
      },
    ],
    updateProject: async () => {},
    ...overrides,
  };
}

/** Renders the form once with the states recorded: what the handlers set is read in `sets`. */
function render(props, nextStore = storeWith(), states = {}) {
  session = { calls: 0, initials: {}, sets: [] };
  store = nextStore;
  forced = states;
  const tree = expand(NewSessionForm({ projectId: 'p1', onLaunch: async () => {}, ...props }), [
    LlmSelector,
    AccountChoice,
  ]);
  assert.equal(session.calls, STATE_NAMES.length, 'les états sont déclarés dans l’ordre du test');
  assert.equal(session.initials.savingDefaults, 0);
  assert.equal(session.initials.busy, false);
  assert.equal(session.initials.choicesError, null);
  assert.equal(session.initials.promptSaveError, null);
  return { tree, sets: session.sets, initials: session.initials };
}
const selector = (tree) => find(tree, (node) => node.type === LlmSelector)[0];
const setsOf = (sets, name) => sets.filter(([key]) => key === name).map(([, change]) => change);
const count = (sets) => setsOf(sets, 'savingDefaults').reduce((total, change) => change(total), 0);

test('un choix du formulaire s’enregistre par la file du projet, derrière un enregistrement de Réglages en cours', async () => {
  const calls = [];
  const { tree } = render({}, storeWith({ updateProject: async (id, patch) => void calls.push([id, patch]) }));
  const gate = deferred();
  // A card of Réglages is saving the same project.
  const settingsSave = autosave.enqueueSave('p1', () => gate.promise);
  selector(tree).props.onChange({ agent: 'codex', model: null, effort: 'high' });
  await tick();
  assert.deepEqual(calls, [], 'la réponse de Réglages d’abord');
  gate.resolve();
  await settingsSave;
  await tick();
  assert.deepEqual(calls, [['p1', { sessionDefaults: { agent: 'codex', model: null, effort: 'high' } }]]);
});

test('deux choix rapides partent l’un après l’autre, dans l’ordre', async () => {
  const calls = [];
  const gate = deferred();
  const { tree } = render(
    {},
    storeWith({
      updateProject: async (id, patch) => {
        calls.push(patch.sessionDefaults);
        if (calls.length === 1) await gate.promise;
      },
    }),
  );
  selector(tree).props.onChange({ agent: 'claude', model: 'opus', effort: null });
  selector(tree).props.onChange({ agent: 'claude', model: 'sonnet', effort: null });
  await tick();
  assert.equal(calls.length, 1, 'le second attend la réponse du premier');
  gate.resolve();
  await tick();
  assert.deepEqual(
    calls.map((call) => call.model),
    ['opus', 'sonnet'],
  );
});

test('un choix refusé se dit sous la rangée Mode, et le compte des enregistrements en cours revient à zéro', async () => {
  let refuse = true;
  const { tree, sets } = render(
    {},
    storeWith({
      updateProject: async () => {
        if (refuse) throw new Error('Paramètres de session invalides');
      },
    }),
  );
  selector(tree).props.onChange({ agent: 'claude', model: null, effort: null });
  await tick();
  assert.deepEqual(setsOf(sets, 'choicesError'), ['Paramètres de session invalides']);
  assert.deepEqual(setsOf(sets, 'promptSaveError'), [], 'le prompt n’y est pour rien');
  assert.equal(count(sets), 0);

  refuse = false;
  selector(tree).props.onChange({ agent: 'claude', model: null, effort: null });
  await tick();
  assert.deepEqual(setsOf(sets, 'choicesError'), ['Paramètres de session invalides', null]);
  assert.equal(count(sets), 0);
});

test('un prompt refusé se dit sous le champ, sans toucher à l’erreur des choix', async () => {
  const { tree, sets } = render(
    {},
    storeWith({
      updateProject: async () => {
        throw new Error('Prompt trop long');
      },
    }),
    { promptEdited: true, prompt: 'consigne' },
  );
  find(tree, (node) => node.type === 'textarea')[0].props.onBlur();
  await tick();
  assert.deepEqual(setsOf(sets, 'promptSaveError'), ['Prompt trop long']);
  assert.deepEqual(setsOf(sets, 'choicesError'), []);
  assert.equal(count(sets), 0);
});

test('l’erreur d’un enregistrement refusé s’affiche à côté de son réglage : sous Mode pour les choix, sous le champ pour le prompt', () => {
  const alerts = (tree) => find(tree, (node) => node.props?.role === 'alert');
  assert.equal(alerts(render({}).tree).length, 0, 'rien à dire tant que tout s’enregistre');

  const choices = render({}, storeWith(), { choicesError: 'Mode inconnu' });
  const [alert] = alerts(choices.tree);
  assert.equal(alert.props.className, 'form-error tuning-error');
  assert.deepEqual(alert.props.children, ['Réglages non sauvegardés : ', 'Mode inconnu']);
  // It follows the row of the mode inside the selector, the last of the remembered choices.
  const siblings = [selector(choices.tree).props.children].flat();
  const modeRow = siblings.findIndex((node) => find(node, (item) => item.props?.['data-group'] === 'Mode').length > 0);
  assert.equal(siblings[modeRow + 1], alert);

  const prompt = render({}, storeWith(), { promptSaveError: 'Prompt trop long' });
  const [promptAlert] = alerts(prompt.tree);
  assert.deepEqual(promptAlert.props.children, ['Prompt non mémorisé : ', 'Prompt trop long']);
  const [form] = find(prompt.tree, (node) => node.type === 'form');
  const parts = [form.props.children].flat();
  const field = parts.findIndex((node) => find(node, (item) => item.type === 'textarea').length > 0);
  assert.equal(parts[field + 1], promptAlert, 'juste sous le champ du prompt');
});

test('le lancement attend les enregistrements en cours, puis envoie les choix du formulaire', async () => {
  const launched = [];
  const { tree } = render({ onLaunch: async (spec) => void launched.push(spec) });
  const gate = deferred();
  const pending = autosave.enqueueSave('p1', () => gate.promise);
  const [form] = find(tree, (node) => node.type === 'form');
  form.props.onSubmit({ preventDefault() {} });
  await tick();
  assert.deepEqual(launched, [], 'un enregistrement est encore en cours');
  gate.resolve();
  await pending;
  await tick();
  assert.equal(launched.length, 1);
  assert.deepEqual(launched[0], {
    agent: 'claude',
    mode: 'auto',
    model: null,
    effort: null,
    prompt: 'reprendre',
    extensionIds: [],
    claudeOptions: { codeMode: true, chrome: false },
  });
});

test('un échec du lancement se dit dans le formulaire, qui reste utilisable', async () => {
  const { tree, sets } = render({
    onLaunch: async () => {
      throw new Error('Dossier introuvable');
    },
  });
  find(tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await tick();
  assert.deepEqual(setsOf(sets, 'error'), [null, 'Dossier introuvable']);
  assert.deepEqual(setsOf(sets, 'busy'), [true, false]);
});

test('le choix du compte n’apparaît qu’avec plusieurs comptes, se bloque pendant un lancement et part avec lui', async () => {
  const choiceOf = (tree) => find(tree, (node) => node.type === AccountChoice);
  assert.equal(choiceOf(render({}).tree).length, 0, 'aucun compte lu');
  assert.equal(choiceOf(render({}, storeWith(), { claudeAccounts: [accounts[0]] }).tree).length, 0, 'un seul compte');

  const many = render({}, storeWith(), { claudeAccounts: accounts, accountChoice: 'labo' });
  const [choice] = choiceOf(many.tree);
  assert.deepEqual(choice.props.accounts, accounts);
  assert.equal(choice.props.value, 'labo');
  assert.equal(choice.props.disabled, false);
  choice.props.onChange('nuit');
  assert.deepEqual(setsOf(many.sets, 'accountChoice'), ['nuit']);
  const busy = render({}, storeWith(), { claudeAccounts: accounts, busy: true });
  assert.equal(choiceOf(busy.tree)[0].props.disabled, true);

  // « Auto » sends no account, the main account is null, another account is sent by name.
  const launchWith = async (accountChoice) => {
    const launched = [];
    const { tree } = render({ onLaunch: async (spec) => void launched.push(spec) }, storeWith(), {
      claudeAccounts: accounts,
      accountChoice,
    });
    find(tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    await tick();
    await tick();
    return launched[0];
  };
  assert.equal(Object.hasOwn(await launchWith('auto'), 'claudeAccount'), false);
  assert.equal((await launchWith('main')).claudeAccount, null);
  assert.equal((await launchWith('labo')).claudeAccount, 'labo');
});

test('un projet en dossier partagé le dit en tête du formulaire', () => {
  const note = (tree) => find(tree, (node) => node.type === 'p' && node.props.className?.includes('new-session-note'));
  assert.equal(note(render({}).tree).length, 0);
  const shared = storeWith();
  shared.projects[0].workspaceMode = 'shared';
  assert.deepEqual(
    note(render({}, shared).tree).map((node) => node.props.children),
    ['Travail dans le dossier du projet, sur sa branche courante.'],
  );
});

test('quitter le champ mémorise le prompt du formulaire du projet, mais pas celui d’une fenêtre à prompt prérempli', async () => {
  const saved = [];
  const updateProject = async (id, patch) => void saved.push(patch.sessionDefaults);
  // The prompt of the window « + Session » is the one the project remembers.
  const own = render({}, storeWith({ updateProject }), { promptEdited: true, prompt: 'prochaine consigne' });
  find(own.tree, (node) => node.type === 'textarea')[0].props.onBlur();
  await tick();
  assert.deepEqual(saved, [{ prompt: 'prochaine consigne' }]);

  // A task, a selection or a review gives its own text: the remembered prompt is neither replaced nor cleared.
  saved.length = 0;
  const given = render({ initialPrompt: 'Traiter cette tâche' }, storeWith({ updateProject }), { promptEdited: true });
  const [field] = find(given.tree, (node) => node.type === 'textarea');
  assert.equal(field.props.value, 'Traiter cette tâche');
  field.props.onBlur();
  await tick();
  assert.deepEqual(saved, []);
});

// ---- The Sessions space

const { SessionsSpace } = await (
  await compile('sessions/SessionsSpace')
)({
  react,
  'react/jsx-runtime': jsx,
  '../ErrorBoundary.tsx': { ErrorBoundary: ({ children }) => children },
  '../format.ts': format,
  '../polling.tsx': { useNow: () => 0 },
  '../Help.tsx': helpModule,
  '../store.tsx': {
    useStore: () => ({
      sessions: [
        { id: 's1', projectId: 'p1' },
        { id: 's2', projectId: 'p2' },
        { id: 's3', projectId: 'p1' },
      ],
    }),
  },
  './SessionTable.tsx': {
    SessionTable: (props) => h('i', { 'data-part': 'table', 'data-count': props.sessions.length }),
  },
});

test('l’espace Sessions liste les sessions de la portée et ne porte plus de formulaire de lancement', () => {
  const one = html(h(SessionsSpace, { project: { id: 'p1', name: 'Atelier' } }));
  assert.match(one, /<h1>Sessions<\/h1>/);
  assert.match(one, /2 sessions/);
  assert.match(one, /data-part="table" data-count="2"/);
  // The Slack threads that the sessions watch are in the Topics space ([SPEC-UI-7]).
  assert.doesNotMatch(one, /slack|<form|<button|Nouvelle session/);

  const all = html(h(SessionsSpace, {}));
  assert.match(all, /3 sessions/);
  assert.match(all, /data-count="3"/);
  assert.doesNotMatch(all, /slack|<form|<button/);
});
