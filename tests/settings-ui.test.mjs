import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as analysis from '../shared/analysis.ts';
import * as epicReview from '../shared/epic-review.ts';
import * as machineTypes from '../shared/machine.ts';
import * as sharedTypes from '../shared/types.ts';
import * as format from '../web/src/format.ts';
import * as catalog from '../web/src/settings/catalog.ts';
import * as general from '../web/src/settings/general.ts';
import * as slackSettings from '../web/src/settings/slack-settings.ts';

// [SPEC-UI-9] The Settings space rendered in memory with the Vite transformer: no DOM, no server. The stubs stand for
// what reads the server (store, machine settings, saves) or opens a window; what is checked is what each card shows
// from the project of the store, what a refused save looks like, and what a click asks the server for.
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
// React separates two adjacent texts with a comment: the assertions read the text as the user sees it.
const html = (element) => renderToStaticMarkup(element).replaceAll('<!-- -->', '');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const marker = (name) => (props) =>
  h('div', { 'data-stub': name, 'data-value': JSON.stringify(props.value ?? null) }, props.children);

/**
 * A component called as a plain function returns a tree of components that call plain functions too (their hooks are
 * stubbed): this expands it into host nodes (`div`, `button`, `input`...), whose handlers a test can call. `keep`:
 * components left as they are, to read their props.
 */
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
const byText = (tree, type, text) => {
  const [element] = find(tree, (node) => node.type === type && node.props.children === text);
  assert.ok(element, `${type} « ${text} » absent`);
  return element;
};
const radio = (tree, text) =>
  find(tree, (node) => node.type === 'button' && node.props.role === 'radio' && node.props.children === text)[0];
const inputs = (tree) => find(tree, (node) => node.type === 'input');
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** The radios of the group `label` in a markup: their text and whether each is checked. */
function radios(markup, label) {
  const group = new RegExp(`role="radiogroup" aria-label="${escapeRegExp(label)}">(.*?)</div>`, 's').exec(markup);
  assert.ok(group, `groupe « ${label} » absent`);
  return [...group[1].matchAll(/<button[^>]*aria-checked="(true|false)"[^>]*>(.*?)<\/button>/gs)].map((match) => ({
    checked: match[1] === 'true',
    text: match[2].replace(/<[^>]+>/g, ''),
  }));
}
const checkedText = (markup, label) =>
  radios(markup, label)
    .filter((item) => item.checked)
    .map((item) => item.text);
const texts = (markup, label) => radios(markup, label).map((item) => item.text);

/** State of the checkbox just before the text `label`. */
function checkbox(markup, label) {
  const match = new RegExp(`<input type="checkbox"([^>]*)/>${escapeRegExp(label)}`).exec(markup);
  assert.ok(match, `case « ${label} » absente`);
  return { checked: / checked=""/.test(match[1]), disabled: / disabled=""/.test(match[1]) };
}
const alerts = (markup) =>
  [...markup.matchAll(/<p class="form-error setting-error" role="alert">(.*?)<\/p>/g)].map((m) => m[1]);
/** What the stubbed selectors received: `{ agent, model, effort }` of each. */
const llmValues = (markup) =>
  [...markup.matchAll(/data-stub="llm" data-value="([^"]*)"/g)].map((m) => JSON.parse(m[1].replaceAll('&quot;', '"')));
const selects = (markup) => [...markup.matchAll(/<select|<datalist/g)].length;

// What the saves do: the stub of `use-autosave.ts` records what each control asked for, and reports the busy state and
// the error that a test sets.
const autosave = {
  saves: [],
  errors: [],
  setDrafts: [],
  draft: null,
  busy: false,
  error: null,
  reset() {
    this.saves.length = 0;
    this.errors.length = 0;
    this.setDrafts.length = 0;
    this.draft = null;
    this.busy = false;
    this.error = null;
  },
  useProjectSave(projectId) {
    return {
      run: async (patch) => {
        autosave.saves.push([projectId, patch]);
        return true;
      },
      busy: autosave.busy,
      error: autosave.error,
      setError: (message) => autosave.errors.push(message),
    };
  },
  useProjectAction(projectId, action) {
    return {
      run: async (...args) => {
        autosave.saves.push([projectId, ...args]);
        await action(...args);
        return true;
      },
      busy: autosave.busy,
      error: autosave.error,
      setError() {},
    };
  },
  useDraft(stored) {
    // What the field holds when it is left: the text a test « typed » in `autosave.draft`, else the stored one.
    // `settle` keeps the rule of the real one: a text that is the stored one is not sent, and counts as saved.
    return {
      draft: autosave.draft ?? stored,
      setDraft: (value) => autosave.setDrafts.push(value),
      leave: (save) => save(autosave.draft ?? stored),
      settle: async (save) => {
        const typed = autosave.draft ?? stored;
        return typed === stored ? true : save(typed);
      },
    };
  },
};
// What the cards that call `useAsyncAction` themselves (deletion, advisor) get from it.
const asyncAction = {
  runs: [],
  busy: false,
  error: null,
  // A save waits for `gate` and answers `outcome`: a test holds a save in flight, or has it refused.
  gate: Promise.resolve(),
  outcome: true,
  useAsyncAction(fn) {
    return {
      run: async (...args) => {
        asyncAction.runs.push(args);
        await asyncAction.gate;
        await fn(...args);
        return asyncAction.outcome;
      },
      busy: asyncAction.busy,
      error: asyncAction.error,
      setError() {},
    };
  },
};
const navigations = [];
const store = {
  agents: [{ agent: 'claude', models: [{ value: 'opus', label: 'Opus 5.5', description: 'Le plus capable' }] }],
  extensions: [],
  refreshExtensions: async () => {},
  sessions: [],
  projects: [],
  muted: false,
  setMuted() {},
  desktopNotif: true,
  setDesktopNotif() {},
  setProjectPinned: async () => {},
  setProjectPaused: async () => {},
  deleteProject: async () => {},
  tasks: [],
  analyzeOpenCalls: [],
  analyzeOpenTasks: async (projectId) => {
    store.analyzeOpenCalls.push(projectId);
    return 2;
  },
};
const useStore = () => store;
const posting = (overrides = {}) => ({
  waiting: true,
  idle: false,
  agentMessages: true,
  watchDeliveryLive: ['inject'],
  watchDeliveryEnded: ['dm'],
  ...overrides,
});
const advisorCalls = [];
const machineSettings = {};
function machine(overrides = {}) {
  for (const key of Object.keys(machineSettings)) delete machineSettings[key];
  Object.assign(
    machineSettings,
    {
      slack: { enabled: true, ...posting() },
      slackFailure: null,
      setSlack() {},
      reloadSlack() {},
      advisor: { model: 'opus', setModel: (model) => advisorCalls.push(model) },
      trustFolders: { enabled: true, setEnabled() {} },
      usage: { usage: [], failed: false, updates: [], replaceUpdate() {} },
    },
    overrides,
  );
}
const machineInfo = { value: null };

const { ChoiceGroup } = await (await compile('ChoiceGroup'))({ 'react/jsx-runtime': jsx });
const LlmSelector = (props) =>
  h(
    'div',
    { 'data-stub': 'llm', 'data-value': JSON.stringify(props.value), 'data-disabled': String(props.disabled === true) },
    props.children,
  );
const controls = await (
  await compile('settings/controls')
)({
  'react/jsx-runtime': jsx,
  '../async-action.ts': asyncAction,
  '../ChoiceGroup.tsx': { ChoiceGroup },
  '../LlmSelector.tsx': { LlmSelector },
  '../store.tsx': { useStore },
  './use-autosave.ts': autosave,
});
const { ModeChoiceGroup } = await (
  await compile('ModeChoiceGroup')
)({
  'react/jsx-runtime': jsx,
  './ChoiceGroup.tsx': { ChoiceGroup },
  './format.ts': format,
  './ModeIcon.tsx': { ModeText: ({ mode, text }) => h('span', { 'data-mode': mode }, text) },
  '../../shared/types.ts': sharedTypes,
});
// The state of the identity form (name, folder, last project seen) as a test scripts it.
const formState = { values: [] };
const projectCardModules = (reactModule) => ({
  react: reactModule,
  'react/jsx-runtime': jsx,
  '../async-action.ts': asyncAction,
  '../CouncilSettingsDialog.tsx': { CouncilSettingsDialog: marker('council-settings') },
  '../DelayedActionButton.tsx': {
    DelayedActionButton: ({ children, disabled, title, onAction }) =>
      h('button', { type: 'button', disabled, title, onClick: onAction }, children),
  },
  '../ModeChoiceGroup.tsx': {
    ModeChoiceGroup: ({ label, value, disabled }) =>
      h('div', {
        'data-stub': 'mode',
        'data-label': label,
        'data-value': value,
        'data-disabled': String(disabled === true),
      }),
  },
  '../PathInput.tsx': { PathInput: ({ value }) => h('div', { 'data-stub': 'path', 'data-value': value }) },
  '../PersonasDialog.tsx': { PersonasDialog: marker('personas') },
  '../route.ts': { go: (target) => navigations.push(target) },
  '../store.tsx': { useStore },
  '../WorkspaceModeControl.tsx': {
    WorkspaceModeControl: ({ project }) => h('div', { 'data-stub': 'workspace', 'data-project': project.id }),
  },
  './controls.tsx': controls,
  './general.ts': general,
  './use-autosave.ts': autosave,
  '../../../shared/analysis.ts': analysis,
  '../../../shared/types.ts': sharedTypes,
});
// `cards` renders with React; `direct` calls the cards as functions, with a form state that a test scripts.
const cards = await (await compile('settings/ProjectCards'))(projectCardModules(react));
const direct = await (
  await compile('settings/ProjectCards')
)(
  projectCardModules({
    ...react,
    useState: (initial) => [formState.values.length > 0 ? formState.values.shift() : initial, () => {}],
  }),
);

let counter = 0;
function project(overrides = {}) {
  counter += 1;
  return {
    id: `p${counter}`,
    name: 'Fournil',
    path: '/work/fournil',
    color: '#46a758',
    pinned: false,
    paused: false,
    autoPush: false,
    regenerablePaths: ['web/dist', 'node_modules'],
    extensionIds: [],
    councilSettings: null,
    slackSettings: null,
    workspaceMode: 'worktree',
    sessionDefaults: { agent: 'claude', model: 'opus', effort: 'high', mode: 'auto', prompt: 'Relire le diff' },
    commitSettings: { agent: 'claude', model: 'sonnet', effort: 'medium', strategy: 'single' },
    resolutionSettings: { agent: 'claude', model: 'opus', effort: 'high', mode: 'auto' },
    automationSettings: structuredClone(sharedTypes.DEFAULT_AUTOMATION_SETTINGS),
    ...overrides,
  };
}
function withState(state, render) {
  autosave.reset();
  Object.assign(autosave, state);
  const result = render();
  autosave.reset();
  return result;
}

test('un choix, une case et un texte montrent la valeur du serveur, et l’échec d’un enregistrement sous le contrôle', () => {
  const choice = () =>
    html(
      h(controls.ProjectChoice, {
        projectId: 'p1',
        label: 'Découpage',
        hint: 'Appliqué par « Commit… ».',
        value: 'atomic',
        options: [
          { value: 'single', label: 'Un seul commit' },
          { value: 'atomic', label: 'Un commit par intention' },
        ],
        toPatch: (strategy) => ({ commitSettings: { strategy } }),
      }),
    );
  const quiet = withState({}, choice);
  assert.deepEqual(checkedText(quiet, 'Découpage'), ['Un commit par intention']);
  assert.deepEqual(alerts(quiet), []);
  assert.doesNotMatch(quiet, /disabled=""/);

  // A refused save: the message sits right under the control, which still shows the server's value.
  const refused = withState({ error: 'Paramètres de commits invalides' }, choice);
  assert.deepEqual(checkedText(refused, 'Découpage'), ['Un commit par intention']);
  assert.deepEqual(alerts(refused), ['Paramètres de commits invalides']);
  assert.match(
    refused,
    /<p class="hint">Appliqué par « Commit… »\.<\/p><p class="form-error setting-error" role="alert">/,
  );

  // While a save runs, the control is off.
  assert.equal([...withState({ busy: true }, choice).matchAll(/disabled=""/g)].length, 2);

  const toggle = (checked) =>
    html(
      h(controls.ProjectToggle, {
        projectId: 'p1',
        label: 'Push auto',
        checked,
        toPatch: (autoPush) => ({ autoPush }),
      }),
    );
  assert.deepEqual(
    checkbox(
      withState({}, () => toggle(true)),
      'Push auto',
    ),
    { checked: true, disabled: false },
  );
  assert.deepEqual(
    checkbox(
      withState({}, () => toggle(false)),
      'Push auto',
    ),
    { checked: false, disabled: false },
  );
  const busyToggle = withState({ busy: true, error: 'Refusé' }, () => toggle(true));
  assert.deepEqual(checkbox(busyToggle, 'Push auto'), { checked: true, disabled: true });
  assert.deepEqual(alerts(busyToggle), ['Refusé']);

  const text = withState({ error: 'Chemins invalides' }, () =>
    html(
      h(controls.ProjectText, {
        projectId: 'p1',
        label: 'Prompt',
        stored: 'Relire le diff',
        rows: 3,
        toPatch: (prompt) => ({ prompt }),
      }),
    ),
  );
  assert.match(text, /<textarea[^>]*>Relire le diff<\/textarea>/);
  assert.deepEqual(alerts(text), ['Chemins invalides']);
});

test('un réglage tient sur une ligne : libellé, contrôles avec leur unité, aide en petit dessous, puis l’erreur', () => {
  const line = html(
    h(controls.Setting, { label: 'Délai', unit: 's avant alerte', hint: 'Aide', error: 'Refusé' }, h('input')),
  );
  assert.equal(
    line,
    '<div class="setting"><span class="field-label">Délai</span><div class="setting-control"><input/>' +
      '<span class="unit">s avant alerte</span></div><p class="hint">Aide</p>' +
      '<p class="form-error setting-error" role="alert">Refusé</p></div>',
  );
  // Without a unit there is no empty span; a group of buttons that needs the whole width puts its label above.
  const bare = html(h(controls.Setting, { label: 'Agent', stacked: true, error: null }, h('input')));
  assert.equal(
    bare,
    '<div class="setting stacked"><span class="field-label">Agent</span><div class="setting-control"><input/></div></div>',
  );
  // A switch with a `field` takes a line of its own, the label of the line says what it sets.
  const lone = withState({}, () =>
    html(
      h(controls.ProjectToggle, {
        projectId: 'p1',
        field: 'Push',
        hint: 'Aide du push',
        label: 'dès qu’un commit arrive',
        checked: true,
        toPatch: (autoPush) => ({ autoPush }),
      }),
    ),
  );
  assert.match(lone, /^<div class="setting"><span class="field-label">Push<\/span><div class="setting-control"><label/);
  assert.match(lone, /<p class="hint">Aide du push<\/p><\/div>$/);
  assert.deepEqual(checkbox(lone, 'dès qu’un commit arrive'), { checked: true, disabled: false });
  // Without it the switch is bare, to sit with the others of a `Setting`.
  const bareToggle = withState({}, () =>
    html(h(controls.ProjectToggle, { projectId: 'p1', label: 'épinglé', checked: false, toPatch: (x) => ({ x }) })),
  );
  assert.match(bareToggle, /^<label class="slack-toggle"><input type="checkbox"\/>épinglé<\/label>$/);
});

test('un nombre court dit son unité à côté du champ', () => {
  const number = withState({}, () =>
    html(
      h(controls.NumberSetting, {
        label: 'Lots',
        field: 'batchMinutes',
        hint: 'Minutes entre deux lots.',
        unit: 'min',
        stored: '2',
        parse: (text) => Number(text),
        message: 'Refusé',
        save: async () => undefined,
      }),
    ),
  );
  assert.match(
    number,
    /data-field="batchMinutes"[^>]*value="2"\/><span class="unit">min<\/span><\/div><p class="hint">Minutes entre deux lots\./,
  );
});

test('les groupes d’un agent, d’un modèle et d’un effort ont un sous-titre, pas un libellé de ligne', () => {
  const group = withState({}, () =>
    html(
      h(controls.ProjectLlm, {
        projectId: 'p1',
        label: 'Message',
        hint: 'Aide du message',
        value: { agent: 'claude', model: 'opus', effort: 'high' },
        toPatch: (selection) => ({ x: selection }),
      }),
    ),
  );
  assert.match(group, /^<div class="setting-group"><h4 class="settings-sub">Message<\/h4>/);
  assert.match(group, /<p class="hint">Aide du message<\/p>/);
  const none = withState({}, () =>
    html(
      h(controls.ProjectLlm, {
        projectId: 'p1',
        value: { agent: 'claude', model: 'opus', effort: 'high' },
        toPatch: (selection) => ({ x: selection }),
      }),
    ),
  );
  assert.doesNotMatch(none, /settings-sub/);
});

test('le panneau Slack met ses cases dans un champ à libellé, que la barre d’état ne montre pas', async () => {
  const watch = await (
    await compile('SlackWatchSettings')
  )({ react, 'react/jsx-runtime': jsx, '../../shared/machine.ts': machineTypes });
  const field = html(h(watch.ToggleField, { label: 'Alertes' }, h('i', null, 'x')));
  assert.equal(
    field,
    '<div class="slack-field"><span class="slack-field-label">Alertes</span><div class="slack-field-body"><i>x</i></div></div>',
  );
  const css = await readFile(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.slack-field,\s*\.slack-field-body \{\s*display: contents;/);
  assert.match(css, /\.slack-field-label \{\s*display: none;/);
  const card = await readFile(new URL('../web/src/settings/settings.css', import.meta.url), 'utf8');
  assert.match(card, /\.settings-card \.slack-field \{\s*display: grid;\s*grid-template-columns: 82px/);
  assert.match(card, /\.settings-card \.slack-field-label \{\s*display: inline;/);
});

test('un clic enregistre la valeur choisie, sauf si elle est déjà celle du serveur', () => {
  autosave.reset();
  const group = expand(
    controls.ProjectChoice({
      projectId: 'p1',
      label: 'Découpage',
      value: 'single',
      options: [
        { value: 'single', label: 'Un seul commit' },
        { value: 'atomic', label: 'Un commit par intention' },
      ],
      toPatch: (strategy) => ({ commitSettings: { strategy } }),
    }),
  );
  radio(group, 'Un seul commit').props.onClick();
  assert.deepEqual(autosave.saves, [], 'the value the server already has is not sent again');
  radio(group, 'Un commit par intention').props.onClick();
  assert.deepEqual(autosave.saves, [['p1', { commitSettings: { strategy: 'atomic' } }]]);

  autosave.reset();
  const [box] = inputs(
    expand(
      controls.ProjectToggle({
        projectId: 'p2',
        label: 'Push auto',
        checked: false,
        toPatch: (autoPush) => ({ autoPush }),
      }),
    ),
  );
  box.props.onChange({ target: { checked: true } });
  assert.deepEqual(autosave.saves, [['p2', { autoPush: true }]]);

  // A text leaves the field: what was typed goes through `toPatch`.
  autosave.reset();
  autosave.draft = 'Premier\nSecond';
  const [area] = find(
    expand(
      controls.ProjectText({
        projectId: 'p3',
        label: 'Prompt',
        stored: '',
        rows: 2,
        toPatch: (prompt) => ({ prompt }),
      }),
    ),
    (node) => node.type === 'textarea',
  );
  assert.equal(area.props.value, 'Premier\nSecond');
  area.props.onBlur();
  assert.deepEqual(autosave.saves, [['p3', { prompt: 'Premier\nSecond' }]]);

  // Agent, model and effort: only these three keys reach the selector, and its choice comes back through `toPatch`.
  autosave.reset();
  const [selector] = find(
    expand(
      controls.ProjectLlm({
        projectId: 'p4',
        value: { agent: 'claude', model: 'opus', effort: 'high', mode: 'plan', prompt: 'x' },
        toPatch: (selection) => ({ sessionDefaults: selection }),
      }),
      [LlmSelector],
    ),
    (node) => node.type === LlmSelector,
  );
  assert.deepEqual(selector.props.value, { agent: 'claude', model: 'opus', effort: 'high' });
  assert.equal(selector.props.agents, store.agents);
  selector.props.onChange({ agent: 'codex', model: 'gpt', effort: 'low' });
  assert.deepEqual(autosave.saves, [['p4', { sessionDefaults: { agent: 'codex', model: 'gpt', effort: 'low' } }]]);
  autosave.reset();
});

test('le mode par défaut s’affiche « auto » quand le projet garde « default »', () => {
  const render = (value) => html(h(ModeChoiceGroup, { label: 'Mode des sessions', value, onChange() {} }));
  assert.deepEqual(texts(render('auto'), 'Mode des sessions'), ['auto', 'accept edits', 'plan', 'bypass']);
  assert.deepEqual(checkedText(render('default'), 'Mode des sessions'), ['auto']);
  assert.deepEqual(checkedText(render('plan'), 'Mode des sessions'), ['plan']);
  assert.match(render('auto'), /class="choice danger"[^>]*><span data-mode="bypass">/);
  // A click gives the mode back to the caller.
  const picked = [];
  const tree = expand(ModeChoiceGroup({ label: 'Mode', value: 'default', onChange: (mode) => picked.push(mode) }));
  find(tree, (node) => node.type === 'button' && node.props.role === 'radio')[2].props.onClick();
  assert.deepEqual(picked, ['plan']);
});

test('« Général » montre le projet tel que le serveur le garde, et ne déplace rien sans le bouton « Enregistrer »', async () => {
  autosave.reset();
  const render = (overrides) => html(h(cards.GeneralCard, { project: project(overrides), onOpenCode() {} }));
  const green = render({});
  assert.match(green, /<input required="" value="Fournil"\/>/);
  assert.match(green, /data-stub="path" data-value="\/work\/fournil"/);
  // Nothing changed: « Enregistrer » is off.
  assert.match(green, /<button type="submit" class="btn primary" disabled="">Enregistrer<\/button>/);
  assert.equal([...green.matchAll(/class="color-swatch[ "]/g)].length, 9, 'eight colours and « Aucune couleur »');
  assert.match(green, /class="color-swatch selected" style="background:#46a758" title="#46a758"/);
  assert.match(render({ color: null }), /class="color-swatch none selected"/);
  assert.doesNotMatch(render({ color: null }), /class="color-swatch selected"/);
  assert.deepEqual(checkbox(green, 'épinglé'), { checked: false, disabled: false });
  assert.deepEqual(checkbox(render({ pinned: true }), 'épinglé'), {
    checked: true,
    disabled: false,
  });
  assert.deepEqual(checkbox(render({ paused: true }), 'en pause'), { checked: true, disabled: false });
  assert.match(green, /<button type="button" class="btn" title="Ouvrir le projet dans VS Code">VS Code<\/button>/);
  // The two switches share the line « Onglet », with the help under it, as in the mockup.
  assert.match(
    green,
    /<span class="field-label">Onglet<\/span><div class="setting-control"><label[^>]*><input type="checkbox"[^>]*\/>épinglé<\/label><label[^>]*><input type="checkbox"[^>]*\/>en pause<\/label><\/div><p class="hint">Épinglé : projet ouvert/,
  );
  assert.match(green, /<div class="row-actions indent"><button type="button" class="btn"[^>]*>VS Code/);

  // A swatch saves at the click, « Aucune couleur » clears the colour, the custom field saves when it is left.
  const opened = [];
  const tree = expand(direct.GeneralCard({ project: project({ id: 'pg' }), onOpenCode: () => opened.push(true) }));
  const swatch = (label) => find(tree, (node) => node.type === 'button' && node.props['aria-label'] === label)[0];
  swatch('Couleur #e5484d').props.onClick();
  swatch('Aucune couleur').props.onClick();
  assert.deepEqual(autosave.saves, [
    ['pg', { color: '#e5484d' }],
    ['pg', { color: null }],
  ]);
  autosave.reset();
  autosave.draft = '#123456';
  find(tree, (node) => node.type === 'input' && node.props.type === 'color')[0].props.onBlur();
  assert.deepEqual(autosave.saves, [['pg', { color: '#123456' }]]);
  byText(tree, 'button', 'VS Code').props.onClick();
  assert.deepEqual(opened, [true]);

  // The pin and the pause go through the store; pausing brings back to the home.
  autosave.reset();
  const calls = [];
  store.setProjectPinned = async (...args) => calls.push(['pin', ...args]);
  store.setProjectPaused = async (...args) => calls.push(['pause', ...args]);
  navigations.length = 0;
  // The card reads the store functions when it is built: build it after they are replaced.
  const stored = expand(direct.GeneralCard({ project: project({ id: 'pg' }), onOpenCode() {} }));
  const [pin, pause] = inputs(stored).filter((box) => box.props.type === 'checkbox');
  pin.props.onChange({ target: { checked: true } });
  pause.props.onChange({ target: { checked: true } });
  await tick();
  assert.deepEqual(calls, [
    ['pin', 'pg', true],
    ['pause', 'pg', true],
  ]);
  assert.deepEqual(navigations, ['#/'], 'pausing leaves the project');
  pause.props.onChange({ target: { checked: false } });
  await tick();
  assert.deepEqual(navigations, ['#/'], 'resuming stays on the page');
  store.setProjectPinned = async () => {};
  store.setProjectPaused = async () => {};
  autosave.reset();
});

test('le nom et le dossier ne s’enregistrent qu’au bouton : taper ou parcourir n’envoie rien', () => {
  autosave.reset();
  const identity = (values, overrides = {}) => {
    formState.values = values;
    return expand(direct.GeneralCard({ project: project({ id: 'pi', ...overrides }), onOpenCode() {} }));
  };
  const form = (tree) => find(tree, (node) => node.type === 'form')[0];
  // Typing in a field only changes the form, and a submit with nothing changed sends nothing.
  const quiet = identity([]);
  find(quiet, (node) => node.type === 'input' && node.props.required === true)[0].props.onChange({
    target: { value: 'Autre' },
  });
  form(quiet).props.onSubmit({ preventDefault() {} });
  assert.deepEqual(autosave.saves, []);

  // A changed name and folder: one save with both, trimmed.
  const changed = identity(['  Boulangerie ', '/work/pain']);
  let prevented = 0;
  form(changed).props.onSubmit({ preventDefault: () => prevented++ });
  assert.equal(prevented, 1);
  assert.deepEqual(autosave.saves, [['pi', { name: 'Boulangerie', path: '/work/pain' }]]);

  // An empty name is refused in the form, before any request.
  autosave.reset();
  form(identity(['', '/work/fournil'])).props.onSubmit({ preventDefault() {} });
  assert.deepEqual(autosave.saves, []);
  assert.deepEqual(autosave.errors, ['Le nom et le dossier sont requis']);

  // « Enregistrer » is on as soon as something differs, off while a save runs.
  const enabled = html(h(cards.GeneralCard, { project: project(), onOpenCode() {} }));
  assert.match(enabled, /disabled="">Enregistrer/);
  formState.values = [];
});

test('« Sessions par défaut » reprend les valeurs du projet, et le prompt n’enregistre qu’à la sortie du champ', () => {
  autosave.reset();
  const sessions = (overrides) => html(h(cards.SessionsCard, { project: project(overrides) }));
  const markup = sessions({});
  assert.deepEqual(llmValues(markup), [{ agent: 'claude', model: 'opus', effort: 'high' }]);
  assert.match(markup, /data-stub="mode" data-label="Mode des sessions" data-value="auto"/);
  assert.match(markup, /<textarea[^>]*>Relire le diff<\/textarea>/);
  assert.match(markup, /data-stub="workspace" data-project="p\d+"/);
  // The folder choice is a group of buttons that needs the width: its label sits above.
  assert.match(markup, /<div class="setting stacked"><span class="field-label">Dossier<\/span>/);
  assert.match(markup, /<span class="field-label">Prompt<\/span><div class="setting-control"><textarea/);
  assert.match(markup, /les deux écrans partagent ces valeurs/);
  assert.match(
    sessions({ sessionDefaults: { agent: 'codex', model: 'gpt', effort: 'low', mode: 'plan', prompt: '' } }),
    /data-value="plan"/,
  );

  // The mode and the prompt go to `sessionDefaults` one key at a time: the server merges them.
  autosave.draft = 'Nouveau prompt';
  const tree = expand(direct.SessionsCard({ project: project({ id: 'ps' }) }));
  assert.equal(selects(markup), 0);
  find(tree, (node) => node.type === 'textarea')[0].props.onBlur();
  assert.deepEqual(autosave.saves, [['ps', { sessionDefaults: { prompt: 'Nouveau prompt' } }]]);
  autosave.reset();
});

test('« Commit et push » : découpage, message et push auto viennent du projet', () => {
  autosave.reset();
  const commit = (overrides) => html(h(cards.CommitCard, { project: project(overrides) }));
  const single = commit({});
  assert.deepEqual(texts(single, 'Découpage'), ['un seul commit', 'un par intention']);
  assert.deepEqual(checkedText(single, 'Découpage'), ['un seul commit']);
  assert.match(single, /title="Créer un commit par intention"/);
  const atomic = commit({ commitSettings: { agent: 'claude', model: 'sonnet', effort: 'medium', strategy: 'atomic' } });
  assert.deepEqual(checkedText(atomic, 'Découpage'), ['un par intention']);
  // The selector gets the agent, the model and the effort of the commit settings, not the split.
  assert.deepEqual(llmValues(single), [{ agent: 'claude', model: 'sonnet', effort: 'medium' }]);
  assert.match(single, /<span class="field-label">Push<\/span><div class="setting-control"><label/);
  assert.match(single, /<h4 class="settings-sub">Message<\/h4>/);
  assert.deepEqual(checkbox(single, 'dès qu’un commit arrive sur la branche du dossier du projet'), {
    checked: false,
    disabled: false,
  });
  assert.deepEqual(
    checkbox(commit({ autoPush: true }), 'dès qu’un commit arrive sur la branche du dossier du projet'),
    { checked: true, disabled: false },
  );

  // Clicking the other split saves `commitSettings.strategy` alone: the server merges it with the rest.
  const tree = expand(direct.CommitCard({ project: project({ id: 'pc' }) }));
  radio(tree, 'un par intention').props.onClick();
  inputs(tree)[0].props.onChange({ target: { checked: true } });
  assert.deepEqual(autosave.saves, [
    ['pc', { commitSettings: { strategy: 'atomic' } }],
    ['pc', { autoPush: true }],
  ]);
  autosave.reset();
});

test('« Automatisation » : déclencheurs, découpage, seuil et lancement viennent du projet, et chaque clic envoie sa part', () => {
  autosave.reset();
  const card = (overrides) => html(h(cards.AutomationCard, { project: project(overrides) }));
  const defaults = card({});
  for (const label of ['à la création', 'quand une dépendance se termine', 'quand sa description change'])
    assert.deepEqual(checkbox(defaults, label), { checked: true, disabled: false }, label);
  assert.deepEqual(texts(defaults, 'Lancement'), ['automatique', 'après ma validation']);
  assert.deepEqual(checkedText(defaults, 'Lancement'), ['automatique']);
  assert.deepEqual(llmValues(defaults), [{ agent: 'claude', model: 'sonnet', effort: 'high' }]);
  assert.match(defaults, /value="0,90"/);
  assert.match(defaults, /Une session par sous-tâche, à la suite, dans une copie isolée propre à la tâche/);
  assert.match(defaults, /Les questions sont toutes posées dès l’analyse/);
  assert.equal(selects(defaults), 0, 'aucune liste déroulante');

  const own = card({
    automationSettings: {
      analysis: { onCreate: false, onDependencyDone: true, onDescriptionChange: false },
      split: { agent: 'codex', model: null, effort: null },
      threshold: 0.75,
      launch: 'validated',
    },
  });
  // Three switches on the line « Analyse », the launch as a group of buttons with its label above.
  assert.match(
    own,
    /<span class="field-label">Analyse<\/span><div class="setting-control">(<label[^>]*><input type="checkbox"[^>]*\/>[^<]*<\/label>){3}<\/div><p class="hint">Quand une tâche est analysée/,
  );
  assert.match(own, /<div class="setting stacked"><span class="field-label">Lancement<\/span>/);
  assert.match(
    own,
    /<span class="field-label">Seuil<\/span><div class="setting-control"><input[^>]*\/><span class="unit">de 0 à 1<\/span>/,
  );
  assert.deepEqual(checkbox(own, 'à la création'), { checked: false, disabled: false });
  assert.deepEqual(checkbox(own, 'quand sa description change'), { checked: false, disabled: false });
  assert.deepEqual(checkedText(own, 'Lancement'), ['après ma validation']);
  assert.deepEqual(llmValues(own), [{ agent: 'codex', model: null, effort: null }]);
  assert.match(own, /value="0,75"/);

  const tree = expand(direct.AutomationCard({ project: project({ id: 'pa' }) }));
  const boxes = inputs(tree).filter((node) => node.props.type === 'checkbox');
  boxes[0].props.onChange({ target: { checked: false } });
  boxes[1].props.onChange({ target: { checked: false } });
  boxes[2].props.onChange({ target: { checked: false } });
  radio(tree, 'après ma validation').props.onClick();
  assert.deepEqual(autosave.saves, [
    ['pa', { automationSettings: { analysis: { onCreate: false } } }],
    ['pa', { automationSettings: { analysis: { onDependencyDone: false } } }],
    ['pa', { automationSettings: { analysis: { onDescriptionChange: false } } }],
    ['pa', { automationSettings: { launch: 'validated' } }],
  ]);
  autosave.reset();
});

test('« Automatisation » : le seuil s’enregistre à la sortie du champ, et un texte hors de 0 à 1 est refusé sans rien envoyer', async () => {
  const leaveWith = async (text) => {
    autosave.reset();
    autosave.draft = text;
    const tree = expand(direct.AutomationCard({ project: project({ id: 'pt' }) }));
    const field = find(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Seuil de confiance')[0];
    assert.ok(field, 'champ du seuil absent');
    field.props.onBlur();
    await tick();
    const outcome = { saves: [...autosave.saves], errors: [...autosave.errors] };
    autosave.reset();
    return outcome;
  };
  assert.deepEqual((await leaveWith('0,8')).saves, [['pt', { automationSettings: { threshold: 0.8 } }]]);
  assert.deepEqual((await leaveWith('0.95')).saves, [['pt', { automationSettings: { threshold: 0.95 } }]]);
  assert.deepEqual((await leaveWith('1')).saves, [['pt', { automationSettings: { threshold: 1 } }]]);
  for (const text of ['1,5', '-0,1', 'abc', '']) {
    const outcome = await leaveWith(text);
    assert.deepEqual(outcome.saves, [], `« ${text} » n’est pas envoyé`);
    assert.deepEqual(outcome.errors, ['Le seuil est un nombre de 0 à 1, par exemple 0,90'], text);
  }
});

test('« Automatisation » propose d’analyser les tâches ouvertes jamais analysées, avec leur nombre, et dit l’échec', async () => {
  const llmTask = (id, overrides = {}) => ({
    id,
    projectId: 'pn',
    text: `Tâche ${id}`,
    status: 'todo',
    execution: { type: 'llm' },
    triage: null,
    originTaskId: null,
    ...overrides,
  });
  const analyzed = { verdict: 'autonomous', confidence: 0.95 };
  const before = store.tasks;
  store.tasks = [
    llmTask('t1'),
    llmTask('t2'),
    llmTask('t3', { triage: analyzed }),
    llmTask('t4', { status: 'done' }),
    llmTask('t5', { execution: { type: 'command' } }),
    llmTask('t6', { text: epicReview.REVIEW_TASK_TITLE }),
    llmTask('t7', { projectId: 'other' }),
    llmTask('t8', { originTaskId: 't1' }),
  ];
  try {
    const waiting = html(h(cards.AutomationCard, { project: project({ id: 'pn' }) }));
    assert.match(waiting, /Analyser les 2 tâches ouvertes jamais analysées/);
    store.tasks = [llmTask('t1')];
    assert.match(
      html(h(cards.AutomationCard, { project: project({ id: 'pn' }) })),
      /Analyser la tâche ouverte jamais analysée/,
    );
    store.tasks = [llmTask('t3', { triage: analyzed })];
    assert.doesNotMatch(html(h(cards.AutomationCard, { project: project({ id: 'pn' }) })), /jamais analysée/);

    store.tasks = [llmTask('t1')];
    autosave.reset();
    store.analyzeOpenCalls.length = 0;
    const tree = expand(direct.AutomationCard({ project: project({ id: 'pn' }) }));
    byText(tree, 'button', 'Analyser la tâche ouverte jamais analysée').props.onClick();
    await tick();
    assert.deepEqual(store.analyzeOpenCalls, ['pn']);
    autosave.reset();
    autosave.error = 'Analyse impossible';
    assert.deepEqual(
      alerts(html(h(cards.AutomationCard, { project: project({ id: 'pn' }) }))).includes('Analyse impossible'),
      true,
    );
  } finally {
    store.tasks = before;
    autosave.reset();
  }
});

test('« Résolution des conflits » avertit en mode plan seulement', () => {
  autosave.reset();
  const resolution = (mode) =>
    html(
      h(cards.ResolutionCard, {
        project: project({ resolutionSettings: { agent: 'claude', model: 'opus', effort: 'high', mode } }),
      }),
    );
  assert.match(resolution('plan'), /En mode plan, la session ne peut pas modifier les fichiers/);
  for (const mode of ['auto', 'default', 'bypass']) assert.doesNotMatch(resolution(mode), /En mode plan/, mode);
  assert.match(resolution('default'), /data-label="Mode de la session de résolution" data-value="default"/);
});

test('« Copies de travail » liste les chemins régénérables un par ligne et enregistre la liste à la sortie du champ', () => {
  autosave.reset();
  const copies = (regenerablePaths) => html(h(cards.CopiesCard, { project: project({ regenerablePaths }) }));
  assert.match(copies(['web/dist', 'node_modules']), />web\/dist\nnode_modules<\/textarea>/);
  assert.match(copies([]), /placeholder="web\/dist"[^>]*><\/textarea>/);
  autosave.draft = ' web/dist \n\n.cache\n';
  const [area] = find(
    expand(direct.CopiesCard({ project: project({ id: 'p9', regenerablePaths: ['web/dist'] }) })),
    (node) => node.type === 'textarea',
  );
  area.props.onBlur();
  assert.deepEqual(autosave.saves, [['p9', { regenerablePaths: ['web/dist', '.cache'] }]]);
  autosave.reset();
});

test('« Council » dit si le projet suit les réglages globaux, et ne propose le retour qu’avec ses propres réglages', () => {
  autosave.reset();
  const council = (councilSettings) => html(h(cards.CouncilCard, { project: project({ councilSettings }) }));
  const global = council(null);
  assert.match(global, /Ce projet suit les réglages globaux du council\./);
  assert.match(global, />Réglages du council…</);
  assert.match(global, />Personas…</);
  assert.doesNotMatch(global, /Revenir aux réglages globaux/);
  const own = council({ chairman: 'a', advisors: [] });
  assert.match(own, /Ce projet a ses propres réglages du council\./);
  assert.match(own, />Revenir aux réglages globaux</);
  // The way back saves « follow the global settings ».
  const tree = expand(
    direct.CouncilCard({ project: project({ id: 'p8', councilSettings: { chairman: 'a', advisors: [] } }) }),
  );
  byText(tree, 'button', 'Revenir aux réglages globaux').props.onClick();
  assert.deepEqual(autosave.saves, [['p8', { councilSettings: null }]]);
  autosave.reset();
});

test('« Supprimer le projet » est coupé avec sa raison tant qu’une session protégée existe, et dit l’échec', () => {
  asyncAction.error = null;
  const remove = (hasProtectedSessions) => html(h(cards.DeleteCard, { project: project(), hasProtectedSessions }));
  const free = remove(false);
  assert.match(free, /<button type="button" title="Supprime le projet et ses conversations/);
  assert.doesNotMatch(free, /disabled=""/);
  const guarded = remove(true);
  assert.match(
    guarded,
    /<button type="button" disabled="" title="Décochez la protection des sessions de ce projet avant de le supprimer\.">Supprimer<\/button>/,
  );
  assert.match(guarded, /<span class="hint">Décochez la protection/);
  asyncAction.error = 'Suppression impossible';
  assert.deepEqual(alerts(remove(false)), ['Suppression impossible']);
  asyncAction.error = null;
});

const slackCard = await (
  await compile('settings/ProjectSlackCard')
)({
  'react/jsx-runtime': jsx,
  '../frame/MachineSettings.tsx': { useMachineSettings: () => machineSettings },
  '../ChoiceGroup.tsx': { ChoiceGroup },
  '../SlackWatchSettings.tsx': await (
    await compile('SlackWatchSettings')
  )({ react, 'react/jsx-runtime': jsx, '../../shared/machine.ts': machineTypes }),
  './controls.tsx': controls,
  './SlackLead.tsx': { SlackLead: ({ projectId }) => h('div', { 'data-stub': 'lead', 'data-project': projectId }) },
  './slack-settings.ts': slackSettings,
  './use-autosave.ts': autosave,
  '../../../shared/types.ts': sharedTypes,
});

test('« Slack du projet » : réglages de la machine, aucun envoi, ou réglages propres, avec la prise de main dessous', () => {
  autosave.reset();
  machine();
  const render = (slack) => html(h(slackCard.ProjectSlackCard, { project: project({ slackSettings: slack }) }));
  const follow = render(null);
  assert.deepEqual(checkedText(follow, 'Envois Slack du projet'), ['Réglages généraux']);
  assert.match(follow, /Le projet suit les réglages Slack de la machine/);
  assert.doesNotMatch(follow, /<fieldset/);
  assert.match(follow, /data-stub="lead"/);

  const off = render({ mode: 'off', ...posting() });
  assert.deepEqual(checkedText(off, 'Envois Slack du projet'), ['Aucun envoi']);
  assert.match(off, /<code>cerebro-notify<\/code> est refusé/);
  assert.doesNotMatch(off, /<fieldset/);

  const own = render({
    mode: 'custom',
    ...posting({ idle: true, watchDeliveryLive: ['inject', 'dm'], watchDeliveryEnded: [] }),
  });
  assert.deepEqual(checkedText(own, 'Envois Slack du projet'), ['Personnalisé']);
  assert.equal([...own.matchAll(/<fieldset/g)].length, 3);
  assert.deepEqual(checkbox(own, 'Confirmations'), { checked: true, disabled: false });
  assert.deepEqual(checkbox(own, 'Fins de tour'), { checked: true, disabled: false });
  assert.deepEqual(checkbox(own, 'Messages des agents'), { checked: true, disabled: false });
  assert.match(own, /Aucun : les messages sont ignorés\./);
  assert.doesNotMatch(own, /jeton du bot requis/, 'the machine status says the bot token is there');

  // A running session keeps one way to receive a watched message: the last one cannot be switched off.
  const lastLive = render({ mode: 'custom', ...posting({ watchDeliveryLive: ['inject'] }) });
  assert.deepEqual(checkbox(lastLive, 'Injecter'), { checked: true, disabled: true });
  assert.deepEqual(checkbox(lastLive, 'DM'), { checked: false, disabled: false });

  // The bot token is named once the machine's status says it is missing.
  machine({ slack: { enabled: false, ...posting() } });
  assert.match(render({ mode: 'custom', ...posting() }), /DM \(jeton du bot requis\)/);

  // The machine status is unknown: the card says so and still lets the project follow it.
  machine({ slack: null, slackFailure: 'Serveur injoignable' });
  assert.match(render(null), /Statut Slack de la machine indisponible \(Serveur injoignable\)/);

  // A refused save shows under the card.
  machine();
  assert.deepEqual(alerts(withState({ error: 'Slack refusé' }, () => render(null))), ['Slack refusé']);
});

test('un clic sur « Slack du projet » enregistre le réglage suivant, jamais un réglage vide ni le même', () => {
  autosave.reset();
  machine();
  const card = (slack) => expand(slackCard.ProjectSlackCard({ project: project({ id: 'p5', slackSettings: slack }) }));
  radio(card(null), 'Réglages généraux').props.onClick();
  assert.deepEqual(autosave.saves, [], 'already the machine settings');
  // The choice already made is not saved again, whichever it is.
  radio(card({ mode: 'off', ...posting() }), 'Aucun envoi').props.onClick();
  radio(card({ mode: 'custom', ...posting() }), 'Personnalisé').props.onClick();
  assert.deepEqual(autosave.saves, [], 'already off, already custom');
  radio(card(null), 'Aucun envoi').props.onClick();
  assert.deepEqual(autosave.saves, [['p5', { slackSettings: { mode: 'off', ...posting() } }]]);
  autosave.reset();
  radio(card({ mode: 'custom', ...posting() }), 'Réglages généraux').props.onClick();
  assert.deepEqual(autosave.saves, [['p5', { slackSettings: null }]]);

  autosave.reset();
  const boxes = inputs(card({ mode: 'custom', ...posting({ watchDeliveryLive: ['inject'] }) }));
  // In order: three alerts, three deliveries to a running session, two to a session that has ended.
  assert.equal(boxes.length, 8);
  boxes[1].props.onChange({ target: { checked: true } });
  assert.deepEqual(autosave.saves, [['p5', { slackSettings: { mode: 'custom', ...posting({ idle: true }) } }]]);
  autosave.reset();
  boxes[3].props.onChange({ target: { checked: false } });
  assert.deepEqual(autosave.saves, [], 'the last delivery to a running session cannot be switched off');
  boxes[7].props.onChange({ target: { checked: true } });
  assert.deepEqual(autosave.saves, [
    ['p5', { slackSettings: { mode: 'custom', ...posting({ watchDeliveryEnded: ['dm', 'notify'] }) } }],
  ]);
  autosave.reset();
});

const extensionsState = { listError: null };

test('« Extensions » enregistre la liste du catalogue avec la case cliquée, et dit l’échec', async () => {
  autosave.reset();
  const extensions = await (
    await compile('settings/ProjectExtensions')
  )({
    // The catalogue error is the only text state of the card: a test sets it in `extensionsState`.
    react: {
      ...react,
      useState: (initial) => [initial === null ? extensionsState.listError : initial, () => {}],
      useEffect() {},
    },
    'react/jsx-runtime': jsx,
    '../ExtensionsDialog.tsx': {
      ExtensionsDialog: marker('catalog'),
      extensionBadgeLabel: (ext) => ext.kind.toUpperCase(),
      extensionTargetSummary: (ext) => ext.target,
    },
    '../format.ts': format,
    '../store.tsx': { useStore },
    './controls.tsx': controls,
    './use-autosave.ts': autosave,
  });
  store.extensions = [
    { id: 'e1', name: 'Fichiers', kind: 'mcp', target: 'npx fichiers', description: '' },
    { id: 'e2', name: 'Outils', kind: 'skill', target: '~/skills', description: 'Skills maison', missing: true },
    { id: 'e3', name: 'Agenda', kind: 'mcp', target: 'npx agenda', description: '' },
  ];
  const render = (overrides) => html(h(extensions.ProjectExtensions, { project: project(overrides) }));
  const markup = render({ extensionIds: ['e2'] });
  const checked = ['Fichiers', 'Outils', 'Agenda'].map((name) => {
    const match = new RegExp(`<input type="checkbox"([^>]*)/><strong class="project-extension-name">${name}`).exec(
      markup,
    );
    assert.ok(match, name);
    return match[1].includes('checked');
  });
  assert.deepEqual(checked, [false, true, false]);
  assert.match(markup, /Dossier introuvable/);
  assert.match(markup, />Gérer le catalogue…</);

  // A click keeps the catalog order and drops nothing else the project had enabled.
  autosave.reset();
  const boxes = inputs(expand(extensions.ProjectExtensions({ project: project({ id: 'p6', extensionIds: ['e3'] }) })));
  boxes[0].props.onChange({ target: { checked: true } });
  boxes[2].props.onChange({ target: { checked: false } });
  assert.deepEqual(autosave.saves, [
    ['p6', { extensionIds: ['e1', 'e3'] }],
    ['p6', { extensionIds: [] }],
  ]);
  assert.deepEqual(alerts(withState({ error: 'Enregistrement impossible' }, () => render({}))), [
    'Enregistrement impossible',
  ]);

  // A catalogue that cannot be read is told next to the list.
  extensionsState.listError = 'Catalogue des extensions indisponible';
  assert.deepEqual(alerts(render({})), ['Catalogue des extensions indisponible']);
  extensionsState.listError = null;

  store.extensions = [];
  assert.match(render({}), /Aucune fonctionnalité supplémentaire/);
  assert.match(render({}), />Configurer le catalogue…</);
  autosave.reset();
});

// The advisor control is the one of the status bar too (`AdvisorPanel`): the card only reads the state of the machine.
// The window of the status bar asks the panel before it closes: the panel registers its `settle` with the Popover.
const closeGuard = {
  registered: [],
  useSettleBeforeClose(settle) {
    closeGuard.registered.push(settle);
  },
};
const advisorSettings = await (
  await compile('AdvisorSettings')
)({
  // The panel is called as a plain function here: its ref is a plain object.
  react: { ...react, useRef: (initial) => ({ current: initial }) },
  'react/jsx-runtime': jsx,
  './api.ts': { getAdvisor: async () => ({ model: null }), setAdvisor: async (model) => ({ model }) },
  './async-action.ts': asyncAction,
  './ChoiceGroup.tsx': { ChoiceGroup },
  './frame/close-guard.ts': closeGuard,
  './settings/controls.tsx': controls,
  './settings/use-autosave.ts': autosave,
  './store.tsx': { useStore },
});

// [SPEC-AG-4] « Silence pendant les réunions Outlook »: the browser keeps the box, the test says what it keeps.
const meetingState = {
  on: false,
  readMeetingSilence: () => meetingState.on,
  writeMeetingSilence: (value) => {
    meetingState.on = value;
    return null;
  },
};
const machineCards = await (
  await compile('settings/MachineCards')
)({
  react,
  'react/jsx-runtime': jsx,
  '../AdvisorSettings.tsx': advisorSettings,
  '../frame/MachineSettings.tsx': { useMachineSettings: () => machineSettings },
  '../meeting-state.ts': meetingState,
  './controls.tsx': controls,
  '../frame/SlackPanel.tsx': {
    SlackPanel: ({ status }) => h('div', { 'data-stub': 'slack-panel', 'data-enabled': String(status.enabled) }),
  },
  '../MachineSwitcher.tsx': {
    compatibilityText: (status) => `compat ${status}`,
    useMachineInfo: () => machineInfo.value,
    versionLabel: (version) => `v${version}`,
  },
  '../store.tsx': { useStore },
  '../TrustFoldersSettings.tsx': {
    TrustFoldersPanel: ({ enabled }) => h('div', { 'data-stub': 'trust', 'data-enabled': String(enabled) }),
  },
  '../UsageGauges.tsx': { UsageTable: () => h('div', { 'data-stub': 'usage' }) },
});

test('les cartes de la machine lisent les réglages que la barre d’état lit', () => {
  autosave.reset();
  machine();
  assert.match(html(h(machineCards.AccountsCard)), /data-stub="usage"/);
  assert.match(html(h(machineCards.SlackMachineCard)), /data-stub="slack-panel" data-enabled="true"/);

  machine({ slack: null, slackFailure: 'Statut illisible' });
  const failed = html(h(machineCards.SlackMachineCard));
  assert.match(failed, /role="alert">Statut illisible</);
  assert.match(failed, />Réessayer</);
  machine({ slack: null });
  assert.match(html(h(machineCards.SlackMachineCard)), /Chargement du statut Slack…/);
  machine();

  store.muted = true;
  store.desktopNotif = false;
  const quiet = html(h(machineCards.NotificationsCard));
  // The browser's two boxes share the line « Navigateur », the silence has its own line.
  assert.match(
    html(h(machineCards.NotificationsCard)),
    /<span class="field-label">Navigateur<\/span><div class="setting-control"><label[^>]*><input type="checkbox"[^>]*\/>notifications<\/label><label[^>]*><input type="checkbox"[^>]*\/>son<\/label><\/div>/,
  );
  assert.match(html(h(machineCards.NotificationsCard)), /<span class="field-label">Silence<\/span>/);
  assert.deepEqual(checkbox(quiet, 'son'), { checked: false, disabled: false });
  assert.deepEqual(checkbox(quiet, 'notifications'), { checked: false, disabled: false });
  assert.match(quiet, /valent pour ce navigateur/);
  assert.deepEqual(checkbox(quiet, 'pendant les réunions Outlook'), { checked: false, disabled: false });
  meetingState.on = true;
  assert.equal(checkbox(html(h(machineCards.NotificationsCard)), 'pendant les réunions Outlook').checked, true);
  meetingState.on = false;
  store.muted = false;
  store.desktopNotif = true;
  const loud = html(h(machineCards.NotificationsCard));
  assert.deepEqual(checkbox(loud, 'son').checked, true);
  assert.deepEqual(checkbox(loud, 'notifications').checked, true);
});

test('« Advisor et Trust » : le modèle se choisit au clic ou se tape, sans liste déroulante', async () => {
  autosave.reset();
  asyncAction.error = null;
  asyncAction.runs.length = 0;
  advisorCalls.length = 0;
  machine();
  const render = () => html(h(machineCards.AdvisorTrustCard));
  const known = render();
  assert.deepEqual(texts(known, 'Modèle de l’advisor'), ['Désactivé', 'Opus 5.5']);
  assert.deepEqual(checkedText(known, 'Modèle de l’advisor'), ['Opus 5.5']);
  assert.match(known, /aria-label="Autre modèle de l’advisor"[^>]*value="opus"/);
  assert.match(known, /data-stub="trust" data-enabled="true"/);
  assert.equal(selects(known), 0);
  // The models stay on one line (a narrow window scrolls them), each with its description as a tooltip.
  assert.match(known, /class="choice-group compact"/);
  assert.equal(radio(expand(machineCards.AdvisorTrustCard()), 'Opus 5.5').props.title, 'Le plus capable');

  // A model outside the catalog shows in the free field, with nothing checked among the models.
  machine({ advisor: { model: 'modèle-maison', setModel() {} } });
  const custom = render();
  assert.deepEqual(checkedText(custom, 'Modèle de l’advisor'), []);
  assert.match(custom, /value="modèle-maison"/);
  machine({ advisor: { model: null, setModel() {} } });
  assert.deepEqual(checkedText(render(), 'Modèle de l’advisor'), ['Désactivé']);
  machine({ advisor: { model: undefined, setModel() {} } });
  assert.match(render(), /Chargement…/);

  // A refused save is told under the control.
  machine();
  asyncAction.error = 'Enregistrement impossible';
  assert.deepEqual(alerts(render()), ['Enregistrement impossible']);
  asyncAction.error = null;

  // While a save runs, the models and the free field are frozen.
  asyncAction.busy = true;
  const busy = expand(machineCards.AdvisorTrustCard());
  assert.equal(radio(busy, 'Opus 5.5').props.disabled, true);
  assert.equal(radio(busy, 'Désactivé').props.disabled, true);
  assert.equal(find(busy, (node) => node.type === 'input' && node.props.type === 'text')[0].props.disabled, true);
  asyncAction.busy = false;
  const idle = expand(machineCards.AdvisorTrustCard());
  assert.ok(!radio(idle, 'Opus 5.5').props.disabled);
  assert.equal(find(idle, (node) => node.type === 'input' && node.props.type === 'text')[0].props.disabled, false);

  // The current model is not saved again; « Désactivé » saves the empty value; the free field saves a trimmed text.
  const tree = expand(machineCards.AdvisorTrustCard());
  radio(tree, 'Opus 5.5').props.onClick();
  await tick();
  assert.deepEqual(asyncAction.runs, []);
  radio(tree, 'Désactivé').props.onClick();
  await tick();
  assert.deepEqual(asyncAction.runs, [['']]);
  assert.deepEqual(advisorCalls, [null], 'an empty model disables the advisor');
  autosave.draft = '  modèle-maison ';
  const [field] = find(tree, (node) => node.type === 'input' && node.props.type === 'text');
  field.props.onBlur();
  await tick();
  assert.deepEqual(advisorCalls, [null, 'modèle-maison']);
  // Enter leaves the field, which saves it.
  const blurredBy = [];
  for (const key of ['Enter', 'a', 'Tab'])
    field.props.onKeyDown({ key, currentTarget: { blur: () => blurredBy.push(key) } });
  assert.deepEqual(blurredBy, ['Enter']);
  autosave.reset();
});

// [SPEC-UI-9] The window of the status bar and the card share one control: a click on a model after a text that was
// typed and not saved, a click outside the window (which asks the panel before it closes) and Escape.
const textField = (tree) => find(tree, (node) => node.type === 'input' && node.props.type === 'text')[0];
function resetAdvisor() {
  autosave.reset();
  asyncAction.runs.length = 0;
  asyncAction.gate = Promise.resolve();
  asyncAction.outcome = true;
  asyncAction.busy = false;
  asyncAction.error = null;
  advisorCalls.length = 0;
  closeGuard.registered.length = 0;
  machine();
}

test('[SPEC-UI-9] « Advisor » : un clic sur un modèle l’emporte sur le texte non enregistré, une seule requête part', async () => {
  resetAdvisor();
  autosave.draft = 'modèle-maison'; // typed, not saved: the stored model is « opus »
  radio(expand(machineCards.AdvisorTrustCard()), 'Désactivé').props.onClick();
  await tick();
  assert.deepEqual(asyncAction.runs, [['']], 'one request, the one of the model clicked, not the text');
  assert.deepEqual(advisorCalls, [null]);
  assert.deepEqual(autosave.setDrafts, ['opus'], 'the text is dropped: the field shows the stored model again');

  // The model that is already stored: nothing is sent, and the text is dropped all the same.
  resetAdvisor();
  autosave.draft = 'modèle-maison';
  radio(expand(machineCards.AdvisorTrustCard()), 'Opus 5.5').props.onClick();
  await tick();
  assert.deepEqual(asyncAction.runs, []);
  assert.deepEqual(autosave.setDrafts, ['opus']);
  resetAdvisor();
});

test('[SPEC-UI-9] « Advisor » : appuyer sur un modèle ne prend pas le focus du champ, qui serait quitté et enregistré avant le clic', () => {
  resetAdvisor();
  const tree = expand(machineCards.AdvisorTrustCard());
  for (const name of ['Désactivé', 'Opus 5.5']) {
    const prevented = [];
    radio(tree, name).props.onMouseDown({ preventDefault: () => prevented.push(name) });
    assert.deepEqual(prevented, [name]);
  }
  // The other groups of buttons keep the focus they take on a press.
  const plain = expand(
    h(ChoiceGroup, { label: 'Autre', value: 'a', options: [{ value: 'a', label: 'A' }], onChange() {} }),
  );
  assert.equal(radio(plain, 'A').props.onMouseDown, undefined);
  resetAdvisor();
});

test('[SPEC-UI-9] « Advisor » : un clic hors de la fenêtre quitte le champ, une seule requête part, la fenêtre attend la fin', async () => {
  resetAdvisor();
  autosave.draft = 'modèle-maison';
  let release;
  asyncAction.gate = new Promise((resolve) => (release = resolve));
  const tree = expand(machineCards.AdvisorTrustCard());
  const settleBeforeClose = closeGuard.registered.at(-1);
  assert.equal(typeof settleBeforeClose, 'function', 'the panel registered with the Popover that holds it');
  const answer = settleBeforeClose(); // the click outside the window...
  textField(tree).props.onBlur(); // ...and the blur of the field that follows it
  await tick();
  assert.deepEqual(asyncAction.runs, [['modèle-maison']], 'one request for the two events');
  let answered = false;
  void answer.then(() => (answered = true));
  await tick();
  assert.equal(answered, false, 'the window stays open while the save runs');
  release();
  assert.equal(await answer, true, 'saved: the window may close');
  assert.deepEqual(advisorCalls, ['modèle-maison']);

  // A refused save: the window is told to stay, the error is the one of the control.
  resetAdvisor();
  autosave.draft = 'modèle-maison';
  asyncAction.outcome = false;
  expand(machineCards.AdvisorTrustCard());
  assert.equal(await closeGuard.registered.at(-1)(), false);
  resetAdvisor();
});

test('[SPEC-UI-9] « Advisor » : sans texte à enregistrer la fenêtre se ferme aussitôt, et pendant un enregistrement elle attend son résultat', async () => {
  resetAdvisor();
  expand(machineCards.AdvisorTrustCard());
  assert.equal(await closeGuard.registered.at(-1)(), true);
  assert.deepEqual(asyncAction.runs, [], 'nothing typed: nothing sent');

  // A model was just clicked and its save is under way: a click outside waits for that save, without sending another.
  resetAdvisor();
  let release;
  asyncAction.gate = new Promise((resolve) => (release = resolve));
  const tree = expand(machineCards.AdvisorTrustCard());
  radio(tree, 'Désactivé').props.onClick();
  const answer = closeGuard.registered.at(-1)();
  let answered = false;
  void answer.then(() => (answered = true));
  await tick();
  assert.deepEqual(asyncAction.runs, [['']]);
  assert.equal(answered, false, 'the window waits for the save of the model, which is under way');
  release();
  assert.equal(await answer, true);
  resetAdvisor();
});

test('[SPEC-UI-9] « Advisor » : Échap abandonne le texte tapé, sans rien envoyer', () => {
  resetAdvisor();
  autosave.draft = 'modèle-maison';
  const tree = expand(machineCards.AdvisorTrustCard());
  textField(tree).props.onKeyDown({
    key: 'Escape',
    currentTarget: { blur: () => assert.fail('Escape does not leave the field') },
  });
  assert.deepEqual(autosave.setDrafts, ['opus'], 'the field shows the stored model again');
  assert.deepEqual(asyncAction.runs, []);
  resetAdvisor();
});

test('le modèle de l’advisor a un seul contrôle : la fenêtre de la barre d’état et la carte le partagent', async () => {
  const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
  const [bar, card, shared] = await Promise.all(
    ['frame/StatusBar.tsx', 'settings/MachineCards.tsx', 'AdvisorSettings.tsx'].map(read),
  );
  assert.match(bar, /import \{ AdvisorPanel \} from '\.\.\/AdvisorSettings\.tsx'/);
  assert.match(bar, /<AdvisorPanel model=\{advisor\.model\} onChange=\{advisor\.setModel\} \/>/);
  assert.match(card, /import \{ AdvisorPanel \} from '\.\.\/AdvisorSettings\.tsx'/);
  assert.match(card, /<AdvisorPanel model=\{advisor\.model\} onChange=\{advisor\.setModel\} \/>/);
  // Neither draws a choice of its own, and the suggestions are no longer a list attached to a text field.
  for (const [name, text] of [
    ['la barre', bar],
    ['la carte', card],
  ])
    assert.doesNotMatch(text, /ChoiceGroup|type="text"/, name);
  assert.doesNotMatch(shared, /<datalist|\blist=/);
  assert.match(shared, /<ChoiceGroup/);
});

test('« Machines » liste la machine et ses pairs avec leur version et leur compatibilité', () => {
  machineInfo.value = null;
  assert.match(html(h(machineCards.MachinesCard)), /Chargement…/);
  machineInfo.value = { local: { name: 'atelier', version: '1.0.0+abc' }, remotes: [] };
  const alone = html(h(machineCards.MachinesCard));
  assert.match(alone, /<strong>atelier<\/strong> <span class="pill">cette machine<\/span>/);
  assert.match(alone, /Cerebro v1\.0\.0\+abc/);
  assert.match(alone, /Aucune autre machine n’est reliée à celle-ci\./);
  machineInfo.value = {
    local: { name: 'atelier', version: null },
    remotes: [{ id: 'm2', name: 'labo', status: 'compatible' }],
  };
  const paired = html(h(machineCards.MachinesCard));
  assert.match(paired, /version inconnue/);
  assert.match(paired, /<strong>labo<\/strong> <span class="meta">compat compatible<\/span>/);
  assert.doesNotMatch(paired, /Aucune autre machine/);
});

// The space itself: every card is a marker, so what is checked is the menu, the columns and the invitation.
const spaceState = { projects: [{ id: 'p1' }], query: '', opened: null, sets: [], usage: [] };
const cardMarker = (name) => (props) => h('div', { 'data-card': name, 'data-project': props.project?.id ?? '' });
const space = await (
  await compile('settings/SettingsSpace')
)({
  // The query is the only text state of the component.
  react: {
    ...react,
    useState: (initial) => [
      typeof initial === 'string' ? spaceState.query : initial === null ? spaceState.opened : initial,
      (value) => spaceState.sets.push(value),
    ],
  },
  'react/jsx-runtime': jsx,
  '../CodeEditor.tsx': { CodeEditor: marker('code'), projectEditor: (item) => ({ key: item.id }) },
  '../ErrorBoundary.tsx': { ErrorBoundary: ({ children }) => children },
  '../MachineSwitcher.tsx': { useMachineInfo: () => ({ local: { name: 'atelier' } }) },
  '../frame/MachineSettings.tsx': { useMachineSettings: () => ({ usage: { usage: spaceState.usage } }) },
  '../route.ts': { href: (path) => path },
  '../store.tsx': {
    useStore: () => ({
      projects: spaceState.projects,
      // A protected session of another project does not stop the deletion of this one.
      sessions: [
        { projectId: 'p1', protected: false },
        { projectId: 'other', protected: true },
        { projectId: 'p-guarded', protected: true },
      ],
    }),
  },
  './catalog.ts': catalog,
  './MachineCards.tsx': {
    AccountsCard: cardMarker('accounts'),
    AdvisorTrustCard: cardMarker('advisor'),
    MachinesCard: cardMarker('machines'),
    NotificationsCard: cardMarker('notifications'),
    SlackMachineCard: cardMarker('slack-machine'),
  },
  './ProjectCards.tsx': {
    AutomationCard: cardMarker('automation'),
    CommitCard: cardMarker('commit'),
    CopiesCard: cardMarker('copies'),
    CouncilCard: cardMarker('council'),
    DeleteCard: (props) => h('div', { 'data-card': 'delete', 'data-protected': String(props.hasProtectedSessions) }),
    GeneralCard: cardMarker('general'),
    ResolutionCard: cardMarker('resolution'),
    SessionsCard: cardMarker('sessions'),
  },
  './PlanningCard.tsx': { PlanningCard: cardMarker('planning') },
  './SchedulerCard.tsx': { SchedulerCard: cardMarker('scheduler') },
  './TopicsCards.tsx': {
    TopicsProjectCard: cardMarker('topics-project'),
    TopicsMachineCard: cardMarker('topics-machine'),
  },
  './ProjectExtensions.tsx': { ProjectExtensions: cardMarker('extensions') },
  './ProjectSlackCard.tsx': { ProjectSlackCard: cardMarker('slack-project') },
  './AgendaCard.tsx': { AgendaCard: cardMarker('agenda') },
  './settings.css': {},
});
const cardsOf = (markup) =>
  [...markup.matchAll(/<h3 id="settings-(project|machine)-[a-z]+-title">([^<]*)<\/h3>/g)].map((m) => `${m[1]}:${m[2]}`);

test('l’espace Réglages pose le projet et la machine côte à côte, sans les cartes d’un lot suivant', () => {
  spaceState.query = '';
  spaceState.projects = [{ id: 'p1' }];
  const markup = html(h(space.SettingsSpace, { project: project({ id: 'p1' }) }));
  assert.deepEqual(cardsOf(markup), [
    'project:Général',
    'project:Sessions par défaut',
    'project:Commit et push',
    'project:Résolution des conflits',
    'project:Copies de travail',
    'project:Planification',
    'project:Topics du projet',
    'project:Automatisation',
    'project:Council',
    'project:Slack du projet',
    'project:Extensions',
    'project:Supprimer le projet',
    'machine:Comptes LLM',
    'machine:Slack',
    'machine:Notifications et son',
    'machine:Agenda Outlook',
    'machine:Advisor et Trust',
    'machine:Planificateur',
    'machine:Topics de la machine',
    'machine:Machines',
  ]);
  // Only the table of the accounts takes the whole width of its column.
  assert.deepEqual(
    [...markup.matchAll(/<section id="([^"]+)" class="card settings-card settings-card-wide"/g)].map((m) => m[1]),
    ['settings-machine-accounts'],
  );
  assert.match(markup, /data-card="topics-project"/);
  assert.match(markup, /data-card="topics-machine"/);
  assert.match(markup, /data-card="agenda"/, 'the card of the agenda is the one of its body');
  assert.match(markup, /<h1 class="sr-only">Réglages<\/h1>/);
  assert.match(markup, /placeholder="Chercher un réglage…"/);
  assert.match(markup, /<h2 title="Projet · Fournil">Projet · Fournil<\/h2>/);
  assert.match(markup, /<h2 title="Machine · atelier">Machine · atelier<\/h2>/);
  assert.equal([...markup.matchAll(/enregistré automatiquement/g)].length, 2);
  assert.match(markup, /data-card="delete" data-protected="false"/);
  const guarded = html(h(space.SettingsSpace, { project: project({ id: 'p-guarded' }) }));
  assert.match(guarded, /data-card="delete" data-protected="true"/);
  // The two boxes of the menu.
  assert.match(markup, /aria-label="Portée"/);
  assert.match(markup, /<dt>Lancement<\/dt><dd>compte et options Claude, jamais mémorisés<\/dd>/);
  assert.match(markup, /Réglages LLM <span aria-hidden="true">→<\/span> Commit et push · Résolution des conflits/);
  assert.equal(selects(markup), 0);
});

test('avec la portée « Tous », la colonne Projet invite à choisir un projet, et la machine reste complète', () => {
  spaceState.query = '';
  spaceState.projects = [{ id: 'p1' }];
  const all = html(h(space.SettingsSpace, { project: null }));
  assert.deepEqual(cardsOf(all), [
    'machine:Comptes LLM',
    'machine:Slack',
    'machine:Notifications et son',
    'machine:Agenda Outlook',
    'machine:Advisor et Trust',
    'machine:Planificateur',
    'machine:Topics de la machine',
    'machine:Machines',
  ]);
  assert.match(all, /Choisissez un projet dans la barre du haut pour régler ses sessions par défaut/);
  assert.match(all, /<p class="meta">Choisissez un projet dans la barre du haut\.<\/p>/);
  assert.match(all, /<h2 title="Projet">Projet<\/h2>/);
  assert.equal([...all.matchAll(/enregistré automatiquement/g)].length, 1, 'only the machine column saves by itself');

  spaceState.projects = [];
  const none = html(h(space.SettingsSpace, { project: null }));
  assert.match(none, /Aucun projet pour le moment : créez-en un depuis <a href="#\/">l’accueil<\/a>\./);
  assert.doesNotMatch(none, /Choisissez un projet dans la barre du haut pour régler/);
  spaceState.projects = [{ id: 'p1' }];
});

test('la recherche garde les cartes concernées dans le menu et les colonnes, et dit quand il n’y en a aucune', () => {
  spaceState.projects = [{ id: 'p1' }];
  spaceState.query = 'slack';
  const found = html(h(space.SettingsSpace, { project: project({ id: 'p1' }) }));
  assert.deepEqual(cardsOf(found), [
    'project:Topics du projet',
    'project:Slack du projet',
    'machine:Slack',
    'machine:Agenda Outlook',
  ]);
  // The menu follows the search: one entry per card that stays.
  assert.equal([...found.matchAll(/class="settings-menu-item( current)?"/g)].length, 4);
  assert.doesNotMatch(found, /Aucun réglage ne correspond/);

  spaceState.query = 'introuvable';
  const nothing = html(h(space.SettingsSpace, { project: project({ id: 'p1' }) }));
  assert.deepEqual(cardsOf(nothing), []);
  assert.match(nothing, /Aucun réglage ne correspond à « introuvable »\./);

  // A word that only a project card knows keeps that card, and says nothing about the machine column.
  spaceState.query = 'couleur';
  const projectOnly = html(h(space.SettingsSpace, { project: project({ id: 'p1' }) }));
  assert.deepEqual(cardsOf(projectOnly), ['project:Général']);
  assert.doesNotMatch(projectOnly, /Aucun réglage ne correspond/);

  // With « Tous » the project column is empty anyway: only the machine cards decide.
  spaceState.query = 'quota';
  const machineOnly = html(h(space.SettingsSpace, { project: null }));
  assert.deepEqual(cardsOf(machineOnly), ['machine:Comptes LLM', 'machine:Planificateur']);
  spaceState.query = '';
});

test('le menu marque la première carte au départ, puis la dernière ouverte, et la perd quand la recherche l’écarte', () => {
  spaceState.query = '';
  spaceState.projects = [{ id: 'p1' }];
  const current = (markup) =>
    [...markup.matchAll(/<button[^>]*class="settings-menu-item current"[^>]*>([^<]*)/g)].map((m) => m[1]);
  assert.deepEqual(current(html(h(space.SettingsSpace, { project: project({ id: 'p1' }) }))), ['Général']);
  assert.match(
    html(h(space.SettingsSpace, { project: project({ id: 'p1' }) })),
    /<button type="button" class="settings-menu-item current" aria-current="location">Général/,
  );
  // With « Tous » there is no project card: the first card of the machine is the one.
  assert.deepEqual(current(html(h(space.SettingsSpace, { project: null }))), ['Comptes LLM']);

  spaceState.opened = 'settings-machine-slack';
  assert.deepEqual(current(html(h(space.SettingsSpace, { project: project({ id: 'p1' }) }))), ['Slack']);
  // The card opened last is gone once the search leaves it out: the first one that stays takes its place.
  spaceState.query = 'quota';
  assert.deepEqual(current(html(h(space.SettingsSpace, { project: null }))), ['Comptes LLM']);
  spaceState.opened = null;
  spaceState.query = '';
});

test('le menu dit en rouge combien de comptes sont en alerte, à droite de « Comptes LLM » seulement', () => {
  spaceState.query = '';
  spaceState.projects = [{ id: 'p1' }];
  const failing = (agent) => ({ agent, windows: [], error: 'hors ligne', auth: null, updatedAt: null });
  assert.doesNotMatch(html(h(space.SettingsSpace, { project: null })), /settings-menu-note/);
  spaceState.usage = [failing('claude'), failing('codex')];
  try {
    const markup = html(h(space.SettingsSpace, { project: null }));
    assert.deepEqual(
      [...markup.matchAll(/<span class="settings-menu-note">([^<]*)<\/span>/g)].map((m) => m[1]),
      ['2 alertes'],
    );
    assert.match(markup, /Comptes LLM<span class="settings-menu-note">2 alertes<\/span>/);
  } finally {
    spaceState.usage = [];
  }
});

test('un clic sur une ligne du menu fait défiler jusqu’à la carte, la met au point et la marque', () => {
  spaceState.query = '';
  spaceState.sets.length = 0;
  const calls = [];
  const element = {
    scrollIntoView: (options) => calls.push(['scroll', options.block]),
    focus: (options) => calls.push(['focus', options.preventScroll]),
  };
  const ids = [];
  globalThis.document = { getElementById: (id) => (ids.push(id), id === 'settings-machine-slack' ? element : null) };
  try {
    const tree = expand(space.SettingsSpace({ project: null }));
    const rows = find(tree, (node) => node.type === 'button' && node.props.className?.startsWith('settings-menu-item'));
    const labelOf = (row) => [row.props.children].flat()[0];
    const slack = rows.find((row) => labelOf(row) === 'Slack');
    slack.props.onClick();
    assert.deepEqual(spaceState.sets, ['settings-machine-slack']);
    assert.deepEqual(calls, [
      ['scroll', 'start'],
      ['focus', true],
    ]);
    // A card the page does not hold (the search left it out meanwhile) is only marked, nothing throws.
    rows.find((row) => labelOf(row) === 'Machines').props.onClick();
    assert.deepEqual(ids, ['settings-machine-slack', 'settings-machine-machines']);
  } finally {
    delete globalThis.document;
  }
});

test('la feuille de style range les cartes en colonnes de 300 px, « Comptes LLM » sur toute la largeur, et trois panneaux dès 1180 px', async () => {
  const css = await readFile(new URL('../web/src/settings/settings.css', import.meta.url), 'utf8');
  assert.match(css, /\.settings-masonry \{[^}]*column-width: 300px;/);
  assert.match(css, /\.settings-card-wide \{[^}]*column-span: all;/);
  assert.match(
    css,
    /@container settings \(min-width: 1180px\) \{[\s\S]*grid-template-columns: clamp\(190px, 13vw, 230px\) minmax\(0, 1\.55fr\) minmax\(0, 1fr\);/,
  );
  // One setting per line: label column, then the controls ; the help under the line, small and gray.
  assert.match(css, /\.settings-card \.setting \{[^}]*grid-template-columns: 82px minmax\(0, 1fr\);/);
  assert.match(css, /\.settings-card \.setting\.stacked \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.settings-card \.hint \{[^}]*grid-column: 1 \/ -1;[^}]*font-size: 11px;/);
  assert.match(css, /\.setting-control \{[^}]*flex-wrap: wrap;/);
  assert.match(css, /\.settings-card \.threshold-field \{[^}]*width: 56px;/);
  // The boxes of the cards are drawn as switches: 26 by 15 pixels, the knob at the right once checked.
  assert.match(
    css,
    /\.settings-card input\[type='checkbox'\] \{[^}]*appearance: none;[^}]*width: 26px;[^}]*height: 15px;/,
  );
  assert.match(css, /\.settings-card input\[type='checkbox'\]:checked::after \{[^}]*left: 13px;/);
  // The card wins over the global `.card` (16px of padding, 24px under it).
  assert.match(css, /\.card\.settings-card \{[^}]*padding: 2px 10px 8px;/);
  // The three panels fill the height of the pane, and each one scrolls on its own.
  assert.match(css, /\.pane\.padded:has\(\.settings-space\) \{[^}]*overflow: hidden;/);
  assert.match(css, /\.settings-column-body \{[^}]*overflow-y: auto;/);
  assert.match(css, /\.settings-side-body \{[^}]*overflow-y: auto;/);
});

test('le champ de recherche transmet ce qu’on tape, et Échap l’efface', () => {
  spaceState.query = 'slack';
  spaceState.sets.length = 0;
  const tree = expand(space.SettingsSpace({ project: null }));
  const [field] = find(tree, (node) => node.type === 'input' && node.props.type === 'search');
  field.props.onChange({ target: { value: 'quo' } });
  field.props.onKeyDown({ key: 'a' });
  field.props.onKeyDown({ key: 'Escape' });
  assert.deepEqual(spaceState.sets, ['quo', '']);
  spaceState.query = '';
});

// The provider of the machine settings: one state for the status bar and the cards.
const sharedSettings = {
  advisor: { model: 'opus', setModel() {} },
  trustFolders: { enabled: true, setEnabled() {} },
  usage: { usage: [], failed: false, updates: [], replaceUpdate() {} },
};
const provided = await (
  await compile('frame/MachineSettings')
)({
  react,
  'react/jsx-runtime': jsx,
  '../AdvisorSettings.tsx': { useAdvisor: () => sharedSettings.advisor },
  '../api.ts': { getSlackStatus: async () => ({ enabled: true }) },
  '../format.ts': format,
  '../store.tsx': { useStore: () => ({ connected: true }) },
  '../TrustFoldersSettings.tsx': { useTrustFolders: () => sharedSettings.trustFolders },
  '../UsageGauges.tsx': { useUsage: () => sharedSettings.usage },
});

test('le cadre fournit une seule fois l’état de la machine aux cartes et à la barre d’état, et refuse de s’en passer', () => {
  const Reader = () => {
    const settings = provided.useMachineSettings();
    return h('p', {
      'data-same': [
        settings.advisor === sharedSettings.advisor,
        settings.trustFolders === sharedSettings.trustFolders,
        settings.usage === sharedSettings.usage,
      ].join(','),
      'data-slack': String(settings.slack),
      'data-failure': String(settings.slackFailure),
    });
  };
  const markup = html(h(provided.MachineSettingsProvider, null, h(Reader)));
  assert.match(markup, /data-same="true,true,true" data-slack="null" data-failure="null"/);
  assert.throws(() => html(h(Reader)), /hors du MachineSettingsProvider/);
});
