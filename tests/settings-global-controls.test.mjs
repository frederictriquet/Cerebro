import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_AUTOMATION_SETTINGS,
  DEFAULT_COMMIT_SETTINGS,
  DEFAULT_RESOLUTION_SETTINGS,
  DEFAULT_SESSION_DEFAULTS,
} from '../shared/types.ts';
import { DEFAULT_PLANNING_SETTINGS } from '../shared/scheduler.ts';
import { appCss } from './fixtures/app-css.mjs';
import { createTree, expand, findAll, h, HelpStub, settle } from './fixtures/component-harness.mjs';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';
import { foldHelp, helpsOf } from './fixtures/help-markup.mjs';

// [SPEC-UI-9] Render and interaction tests for global project settings controls (`web/src/settings/global-controls.tsx`),
// `useGlobalSave` / `useGlobalDraft` (`web/src/settings/use-autosave.ts`), and absent-value support in `ChoiceGroup`,
// `ModeChoiceGroup` and `LlmSelector`.

const html = (element) => renderToStaticMarkup(element).replaceAll('<!-- -->', '');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function radios(markup, label) {
  const group = new RegExp(`role="radiogroup" aria-label="${escapeRegExp(label)}">(.*?)</div>`, 's').exec(markup);
  assert.ok(group, `groupe « ${label} » absent dans : ${markup}`);
  return [...group[1].matchAll(/<button[^>]*aria-checked="(true|false)"[^>]*>(.*?)<\/button>/gs)].map((match) => ({
    checked: match[1] === 'true',
    disabled: / disabled=""/.test(match[0]),
    text: match[2].replace(/<[^>]+>/g, ''),
  }));
}

const checkedText = (markup, label) =>
  radios(markup, label)
    .filter((item) => item.checked)
    .map((item) => item.text);

function checkbox(markup, label) {
  const match = new RegExp(`<input type="checkbox"([^>]*)/>${escapeRegExp(label)}`).exec(markup);
  assert.ok(match, `case « ${label} » absente dans : ${markup}`);
  return { checked: / checked=""/.test(match[1]), disabled: / disabled=""/.test(match[1]) };
}

const alerts = (markup) =>
  [...markup.matchAll(/<p class="form-error setting-error" role="alert">(.*?)<\/p>/g)].map((m) => m[1]);

const mixedNotes = (markup) => [...markup.matchAll(/<p class="state-note setting-mixed">(.*?)<\/p>/g)].map((m) => m[1]);

const selects = (markup) => [...markup.matchAll(/<select\b|<datalist\b/g)].length;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeProject(overrides = {}) {
  return {
    id: 'p1',
    name: 'Alpha',
    path: '/work/alpha',
    color: null,
    sessionDefaults: { ...DEFAULT_SESSION_DEFAULTS, ...(overrides.sessionDefaults ?? {}) },
    commitSettings: { ...DEFAULT_COMMIT_SETTINGS, ...(overrides.commitSettings ?? {}) },
    councilSettings: null,
    slackSettings: null,
    resolutionSettings: { ...DEFAULT_RESOLUTION_SETTINGS, ...(overrides.resolutionSettings ?? {}) },
    workspaceMode: 'isolated',
    autoPush: false,
    regenerablePaths: [],
    extensionIds: [],
    pinned: false,
    paused: false,
    automationSettings: {
      ...DEFAULT_AUTOMATION_SETTINGS,
      analysis: { ...DEFAULT_AUTOMATION_SETTINGS.analysis, ...(overrides.automationSettings?.analysis ?? {}) },
      split: { ...DEFAULT_AUTOMATION_SETTINGS.split, ...(overrides.automationSettings?.split ?? {}) },
    },
    planningSettings: { ...DEFAULT_PLANNING_SETTINGS, ...(overrides.planningSettings ?? {}) },
    createdAt: 1,
    ...Object.fromEntries(
      Object.entries(overrides).filter(
        ([key]) =>
          ![
            'sessionDefaults',
            'commitSettings',
            'resolutionSettings',
            'automationSettings',
            'planningSettings',
          ].includes(key),
      ),
    ),
  };
}

const DEFAULT_AGENTS = [
  {
    agent: 'claude',
    available: true,
    defaultModel: 'opus',
    efforts: ['low', 'medium', 'high', 'max'],
    models: [
      { value: 'opus', label: 'Opus', description: 'Le plus capable', efforts: ['low', 'medium', 'high', 'max'] },
      { value: 'sonnet', label: 'Sonnet', description: 'Rapide', efforts: ['low', 'medium', 'high'] },
      { value: 'haiku', label: 'Haiku', description: 'Léger', efforts: ['low', 'medium'] },
    ],
  },
  {
    agent: 'codex',
    available: true,
    defaultModel: null,
    efforts: ['low', 'medium', 'high'],
    models: [],
  },
];

/**
 * Stateful hook harness without a DOM: runs real hooks (`useState`, `useRef`, `useCallback`, `useMemo`) across renders so
 * async saves (`useGlobalSave`, `useAsyncAction`, `enqueueSave`, `useGlobalDraft`) update `busy`, `error` and `draft` and
 * reflect immediately in the expanded tree and `renderToStaticMarkup`.
 */
function createHarness({ projects = [], agents = DEFAULT_AGENTS, updateProject } = {}) {
  const patchCalls = [];
  const store = {
    projects,
    agents,
    refreshAgents: async () => {},
    agentsRefreshing: false,
    agentsRefreshError: null,
    watchAgents: () => () => {},
    updateProject:
      updateProject ??
      (async (id, patch) => {
        patchCalls.push([id, patch]);
        return store.projects.find((p) => p.id === id);
      }),
  };

  const states = [];
  const refs = [];
  let stateCursor = 0;
  let refCursor = 0;
  let idCursor = 0;

  const statefulReact = {
    ...react,
    useState(initial) {
      const slot = stateCursor++;
      if (slot >= states.length) {
        states.push(typeof initial === 'function' ? initial() : initial);
      }
      return [
        states[slot],
        (next) => {
          states[slot] = typeof next === 'function' ? next(states[slot]) : next;
        },
      ];
    },
    useRef(initial) {
      const slot = refCursor++;
      if (slot >= refs.length) refs.push({ current: initial });
      return refs[slot];
    },
    useCallback: (fn) => fn,
    useMemo: (compute) => compute(),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useInsertionEffect: () => {},
    useId: () => `id-${++idCursor}`,
  };

  const stubs = {
    'store.tsx': { useStore: () => store },
    'Help.tsx': { Help: HelpStub },
    'AgentLabel.tsx': { AgentLabel: ({ agent }) => h('span', { 'data-agent': agent }, agent) },
    'ModeIcon.tsx': { ModeText: ({ mode, text }) => h('span', { 'data-mode': mode }, text) },
  };

  const moduleTree = createTree(stubs, statefulReact);

  const toElement = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(toElement);
    if (typeof node.type === 'function') {
      const rendered = toElement(node.type(node.props));
      return node.key != null && react.isValidElement(rendered)
        ? react.cloneElement(rendered, { key: node.key })
        : rendered;
    }
    const children = node.props?.children;
    if (children === undefined) return node;
    const mapped = Array.isArray(children) ? children.map(toElement) : [toElement(children)];
    return react.cloneElement(node, undefined, ...mapped);
  };

  const renderTree = (Component, props) => {
    stateCursor = 0;
    refCursor = 0;
    return expand(Component(props));
  };

  const renderHtml = (Component, props) => {
    stateCursor = 0;
    refCursor = 0;
    return html(toElement(Component(props)));
  };

  return { store, patchCalls, moduleTree, renderTree, renderHtml };
}

function radioButton(tree, groupLabel, text) {
  const [group] = findAll(
    tree,
    (node) => node.type === 'div' && node.props.role === 'radiogroup' && node.props['aria-label'] === groupLabel,
  );
  assert.ok(group, `radiogroup « ${groupLabel} » introuvable`);
  const [btn] = findAll(
    group,
    (node) => node.type === 'button' && node.props.role === 'radio' && textMatches(node, text),
  );
  assert.ok(btn, `bouton radio « ${text} » introuvable dans « ${groupLabel} »`);
  return btn;
}

function textMatches(node, expected) {
  const collect = (n) => {
    if (Array.isArray(n)) return n.map(collect).join('');
    if (typeof n === 'string' || typeof n === 'number') return String(n);
    if (n && typeof n === 'object' && 'props' in n) return collect(n.props.children);
    return '';
  };
  return collect(node) === expected;
}

test('ChoiceGroup, ModeChoiceGroup et LlmSelector acceptent une valeur absente sans cocher de bouton ni utiliser de liste déroulante', async () => {
  const harness = createHarness();
  const { ChoiceGroup } = await harness.moduleTree.load('ChoiceGroup.tsx');
  const { ModeChoiceGroup } = await harness.moduleTree.load('ModeChoiceGroup.tsx');
  const { LlmSelector } = await harness.moduleTree.load('LlmSelector.tsx');

  const options = [
    { value: 'single', label: 'un seul commit' },
    { value: 'atomic', label: 'un par intention' },
  ];
  const absentChoice = harness.renderHtml(ChoiceGroup, {
    compact: true,
    label: 'Découpage',
    value: null,
    options,
    onChange() {},
  });
  assert.deepEqual(checkedText(absentChoice, 'Découpage'), []);
  assert.equal(radios(absentChoice, 'Découpage').length, 2);
  assert.equal(selects(absentChoice), 0);

  const absentMode = harness.renderHtml(ModeChoiceGroup, {
    label: 'Mode des sessions',
    value: null,
    onChange() {},
  });
  assert.deepEqual(checkedText(absentMode, 'Mode des sessions'), []);
  assert.deepEqual(
    radios(absentMode, 'Mode des sessions').map((r) => r.text),
    ['auto', 'accept edits', 'plan', 'bypass'],
  );
  assert.equal(selects(absentMode), 0);

  // Legacy `default` still normalizes to `auto`.
  const legacyMode = harness.renderHtml(ModeChoiceGroup, {
    label: 'Mode des sessions',
    value: 'default',
    onChange() {},
  });
  assert.deepEqual(checkedText(legacyMode, 'Mode des sessions'), ['auto']);

  // LlmSelector with absent agent: Agent buttons shown, none checked, Model & Effort rows hidden.
  const noAgent = harness.renderHtml(LlmSelector, {
    agents: DEFAULT_AGENTS,
    value: {},
    onChange() {},
  });
  assert.deepEqual(checkedText(noAgent, 'Agent'), []);
  assert.doesNotMatch(noAgent, /aria-label="Modèle"/);
  assert.doesNotMatch(noAgent, /aria-label="Effort"/);
  assert.equal(selects(noAgent), 0);

  // LlmSelector with shared agent & effort, but absent model: agent and effort checked, model unchecked.
  const mixedModel = harness.renderHtml(LlmSelector, {
    agents: DEFAULT_AGENTS,
    value: { agent: 'claude', effort: 'high' },
    onChange() {},
  });
  assert.deepEqual(checkedText(mixedModel, 'Agent'), ['claude']);
  assert.deepEqual(checkedText(mixedModel, 'Modèle'), []);
  assert.deepEqual(
    radios(mixedModel, 'Modèle').map((r) => r.text),
    ['Opus', 'Sonnet', 'Haiku'],
  );
  assert.deepEqual(checkedText(mixedModel, 'Effort'), ['high']);
  assert.equal(selects(mixedModel), 0);
});

test('rendu des contrôles globaux : valeur commune affichée sélectionnée, valeurs différentes sans sélection avec la mention', async () => {
  const sharedProjects = [
    makeProject({
      id: 'p1',
      name: 'Alpha',
      autoPush: true,
      commitSettings: { agent: 'claude', model: 'sonnet', effort: 'medium', strategy: 'atomic' },
      sessionDefaults: { agent: 'claude', model: 'opus', effort: 'high', mode: 'auto', prompt: 'Relire le diff' },
    }),
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      autoPush: true,
      commitSettings: { agent: 'claude', model: 'sonnet', effort: 'medium', strategy: 'atomic' },
      sessionDefaults: { agent: 'claude', model: 'opus', effort: 'high', mode: 'default', prompt: 'Relire le diff' },
    }),
  ];

  {
    const hShared = createHarness({ projects: sharedProjects });
    const controls = await hShared.moduleTree.load('settings/global-controls.tsx');
    const { commonLlm, commonToggle, commonValue } = await hShared.moduleTree.load('settings/global-model.ts');

    const choiceHtml = hShared.renderHtml(controls.GlobalChoice, {
      label: 'Découpage',
      hint: 'Appliqué par « Commit… ».',
      value: commonValue(sharedProjects, (p) => p.commitSettings.strategy),
      options: [
        { value: 'single', label: 'un seul commit' },
        { value: 'atomic', label: 'un par intention' },
      ],
      toPatch: (strategy) => ({ commitSettings: { strategy } }),
    });
    assert.deepEqual(checkedText(choiceHtml, 'Découpage'), ['un par intention']);
    assert.deepEqual(mixedNotes(choiceHtml), []);
    assert.deepEqual(helpsOf(choiceHtml), [{ label: 'Découpage', text: 'Appliqué par « Commit… ».' }]);
    assert.doesNotMatch(choiceHtml, /class="hint"/);
    assert.equal(selects(choiceHtml), 0);

    const toggleHtml = hShared.renderHtml(controls.GlobalToggle, {
      field: 'Push',
      hint: 'Aide du push',
      label: 'dès qu’un commit arrive',
      checked: commonToggle(sharedProjects, (p) => p.autoPush),
      toPatch: (autoPush) => ({ autoPush }),
    });
    assert.deepEqual(checkbox(toggleHtml, 'dès qu’un commit arrive'), { checked: true, disabled: false });
    assert.deepEqual(mixedNotes(toggleHtml), []);
    assert.deepEqual(helpsOf(toggleHtml), [{ label: 'Push', text: 'Aide du push' }]);

    const llmHtml = hShared.renderHtml(controls.GlobalLlm, {
      label: 'Message',
      hint: 'Aide du message',
      value: commonLlm(sharedProjects, (p) => p.commitSettings),
      toPatch: (selection) => ({ commitSettings: selection }),
    });
    assert.deepEqual(checkedText(llmHtml, 'Agent'), ['claude']);
    assert.deepEqual(checkedText(llmHtml, 'Modèle'), ['Sonnet']);
    assert.deepEqual(checkedText(llmHtml, 'Effort'), ['medium']);
    assert.deepEqual(mixedNotes(llmHtml), []);
    assert.deepEqual(helpsOf(llmHtml), [{ label: 'Message', text: 'Aide du message' }]);

    const textHtml = hShared.renderHtml(controls.GlobalText, {
      label: 'Prompt',
      hint: 'Texte proposé au départ.',
      stored: commonValue(sharedProjects, (p) => p.sessionDefaults.prompt),
      rows: 3,
      toPatch: (prompt) => ({ sessionDefaults: { prompt } }),
    });
    assert.match(textHtml, /<textarea[^>]*>Relire le diff<\/textarea>/);
    assert.deepEqual(mixedNotes(textHtml), []);
    assert.deepEqual(helpsOf(textHtml), [{ label: 'Prompt', text: 'Texte proposé au départ.' }]);
  }

  // Now the paused project disagrees on every setting: nothing is selected and the mention appears everywhere.
  const mixedProjects = [
    sharedProjects[0],
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      autoPush: false,
      commitSettings: { agent: 'codex', model: null, effort: 'low', strategy: 'single' },
      sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high', mode: 'plan', prompt: 'Autre prompt' },
    }),
  ];

  {
    const hMixed = createHarness({ projects: mixedProjects });
    const controls = await hMixed.moduleTree.load('settings/global-controls.tsx');
    const { commonLlm, commonToggle, commonValue } = await hMixed.moduleTree.load('settings/global-model.ts');

    const choiceHtml = hMixed.renderHtml(controls.GlobalChoice, {
      label: 'Découpage',
      value: commonValue(mixedProjects, (p) => p.commitSettings.strategy),
      options: [
        { value: 'single', label: 'un seul commit' },
        { value: 'atomic', label: 'un par intention' },
      ],
      toPatch: (strategy) => ({ commitSettings: { strategy } }),
    });
    assert.deepEqual(checkedText(choiceHtml, 'Découpage'), []);
    assert.deepEqual(mixedNotes(choiceHtml), ['valeurs différentes selon les projets']);

    const toggleHtml = hMixed.renderHtml(controls.GlobalToggle, {
      field: 'Push',
      label: 'dès qu’un commit arrive',
      checked: commonToggle(mixedProjects, (p) => p.autoPush),
      toPatch: (autoPush) => ({ autoPush }),
    });
    assert.deepEqual(checkbox(toggleHtml, 'dès qu’un commit arrive'), { checked: false, disabled: false });
    assert.deepEqual(mixedNotes(toggleHtml), ['valeurs différentes selon les projets']);

    // Bare toggle (inside a multi-switch Setting) also stays unchecked with the mixed mention.
    const bareToggleHtml = hMixed.renderHtml(controls.GlobalToggle, {
      label: 'à la création',
      checked: commonToggle(mixedProjects, (p) => p.autoPush),
      toPatch: (onCreate) => ({ automationSettings: { analysis: { onCreate } } }),
    });
    assert.deepEqual(checkbox(bareToggleHtml, 'à la création'), { checked: false, disabled: false });
    assert.deepEqual(mixedNotes(bareToggleHtml), ['valeurs différentes selon les projets']);

    // Completely mixed LLM (claude vs codex): no agent checked + mention.
    const llmAllMixed = hMixed.renderHtml(controls.GlobalLlm, {
      label: 'Message',
      value: commonLlm(mixedProjects, (p) => p.commitSettings),
      toPatch: (selection) => ({ commitSettings: selection }),
    });
    assert.deepEqual(checkedText(llmAllMixed, 'Agent'), []);
    assert.deepEqual(mixedNotes(llmAllMixed), ['valeurs différentes selon les projets']);

    // Partially mixed LLM (both claude & high, opus vs sonnet): agent and effort checked, model unchecked + mention.
    const hPartialLlm = createHarness({ projects: mixedProjects });
    const partialControls = await hPartialLlm.moduleTree.load('settings/global-controls.tsx');
    const partialModel = await hPartialLlm.moduleTree.load('settings/global-model.ts');
    const llmPartial = hPartialLlm.renderHtml(partialControls.GlobalLlm, {
      value: partialModel.commonLlm(mixedProjects, (p) => p.sessionDefaults),
      toPatch: (selection) => ({ sessionDefaults: selection }),
    });
    assert.deepEqual(checkedText(llmPartial, 'Agent'), ['claude']);
    assert.deepEqual(checkedText(llmPartial, 'Modèle'), []);
    assert.deepEqual(checkedText(llmPartial, 'Effort'), ['high']);
    assert.deepEqual(mixedNotes(llmPartial), ['valeurs différentes selon les projets']);

    // Mixed free text: empty textarea + mention.
    const hText = createHarness({ projects: mixedProjects });
    const textControls = await hText.moduleTree.load('settings/global-controls.tsx');
    const textModel = await hText.moduleTree.load('settings/global-model.ts');
    const textHtml = hText.renderHtml(textControls.GlobalText, {
      label: 'Prompt',
      stored: textModel.commonValue(mixedProjects, (p) => p.sessionDefaults.prompt),
      rows: 3,
      toPatch: (prompt) => ({ sessionDefaults: { prompt } }),
    });
    assert.match(foldHelp(textHtml), /<textarea[^>]*><\/textarea>/);
    assert.deepEqual(mixedNotes(textHtml), ['valeurs différentes selon les projets']);

    // Empty project list (`NONE`): nothing selected and NO mixed mention.
    const hEmpty = createHarness({ projects: [] });
    const emptyControls = await hEmpty.moduleTree.load('settings/global-controls.tsx');
    const emptyModel = await hEmpty.moduleTree.load('settings/global-model.ts');
    const emptyChoice = hEmpty.renderHtml(emptyControls.GlobalChoice, {
      label: 'Découpage',
      value: emptyModel.commonValue([], (p) => p.commitSettings.strategy),
      options: [
        { value: 'single', label: 'un seul commit' },
        { value: 'atomic', label: 'un par intention' },
      ],
      toPatch: (strategy) => ({ commitSettings: { strategy } }),
    });
    assert.deepEqual(checkedText(emptyChoice, 'Découpage'), []);
    assert.deepEqual(mixedNotes(emptyChoice), []);
  }
});

test('un clic envoie immédiatement un PATCH à chacun des projets, pause comprise, via enqueueSave(project.id, …)', async () => {
  const projects = [
    makeProject({ id: 'p1', name: 'Alpha', paused: false, extensionIds: ['skill-a'] }),
    makeProject({ id: 'p2', name: 'Beta (en pause)', paused: true, extensionIds: [] }),
    makeProject({ id: 'p3', name: 'Gamma', paused: false, extensionIds: ['mcp-github', 'skill-b'] }),
  ];

  // Record actual HTTP-like PATCH calls and verify enqueueSave serialization on p2.
  const patchRequests = [];
  const harness = createHarness({
    projects,
    updateProject: async (id, body) => {
      patchRequests.push({ method: 'PATCH', url: `/api/projects/${id}`, body });
      return projects.find((p) => p.id === id);
    },
  });

  const autosave = await harness.moduleTree.load('settings/autosave.ts');
  const controls = await harness.moduleTree.load('settings/global-controls.tsx');
  const { MIXED, extensionIdsFor } = await harness.moduleTree.load('settings/global-model.ts');

  // Hold p2's save queue with an earlier in-flight operation on p2.
  const p2Gate = deferred();
  const earlierSave = autosave.enqueueSave('p2', () => p2Gate.promise);

  const props = {
    label: 'Découpage',
    value: MIXED,
    options: [
      { value: 'single', label: 'un seul commit' },
      { value: 'atomic', label: 'un par intention' },
    ],
    toPatch: (strategy) => ({ commitSettings: { strategy } }),
  };

  const tree = harness.renderTree(controls.GlobalChoice, props);
  radioButton(tree, 'Découpage', 'un par intention').props.onClick();
  await settle();

  // p1 and p3 received their PATCH immediately; p2 (paused) is queued behind its in-flight save, and the control is busy.
  assert.deepEqual(patchRequests, [
    { method: 'PATCH', url: '/api/projects/p1', body: { commitSettings: { strategy: 'atomic' } } },
    { method: 'PATCH', url: '/api/projects/p3', body: { commitSettings: { strategy: 'atomic' } } },
  ]);
  const whileBusy = harness.renderHtml(controls.GlobalChoice, props);
  assert.equal(
    radios(whileBusy, 'Découpage').every((r) => r.disabled),
    true,
    'le contrôle est désactivé tant que tous les projets n’ont pas répondu',
  );

  p2Gate.resolve();
  await earlierSave;
  await settle();

  // Once p2's queue frees up, p2 (paused) receives its PATCH too, and the control re-enables without error.
  assert.deepEqual(patchRequests, [
    { method: 'PATCH', url: '/api/projects/p1', body: { commitSettings: { strategy: 'atomic' } } },
    { method: 'PATCH', url: '/api/projects/p3', body: { commitSettings: { strategy: 'atomic' } } },
    { method: 'PATCH', url: '/api/projects/p2', body: { commitSettings: { strategy: 'atomic' } } },
  ]);
  const afterSave = harness.renderHtml(controls.GlobalChoice, props);
  assert.equal(
    radios(afterSave, 'Découpage').some((r) => r.disabled),
    false,
  );
  assert.deepEqual(alerts(afterSave), []);

  // Per-project computed patch on GlobalToggle (e.g. enabling an extension without touching each project's other extensions).
  patchRequests.length = 0;
  const toggleHarness = createHarness({
    projects,
    updateProject: async (id, body) => {
      patchRequests.push({ method: 'PATCH', url: `/api/projects/${id}`, body });
      return projects.find((p) => p.id === id);
    },
  });
  const toggleControls = await toggleHarness.moduleTree.load('settings/global-controls.tsx');
  const toggleTree = toggleHarness.renderTree(toggleControls.GlobalToggle, {
    label: 'GitHub MCP',
    checked: MIXED,
    toPatch: (checked, project) => ({ extensionIds: extensionIdsFor(project, 'mcp-github', checked) }),
  });
  const [box] = findAll(toggleTree, (node) => node.type === 'input' && node.props.type === 'checkbox');
  box.props.onChange({ target: { checked: true } });
  await settle();

  assert.deepEqual(patchRequests, [
    { method: 'PATCH', url: '/api/projects/p1', body: { extensionIds: ['skill-a', 'mcp-github'] } },
    { method: 'PATCH', url: '/api/projects/p2', body: { extensionIds: ['mcp-github'] } },
    { method: 'PATCH', url: '/api/projects/p3', body: { extensionIds: ['mcp-github', 'skill-b'] } },
  ]);
});

test('GlobalLlm : un clic sur agent, modèle ou effort envoie un PATCH à tous les projets sans écraser les champs mixtes non touchés', async () => {
  const projects = [
    makeProject({
      id: 'p1',
      name: 'Alpha',
      sessionDefaults: { agent: 'claude', model: 'opus', effort: 'high', mode: 'auto', prompt: '' },
    }),
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'low', mode: 'auto', prompt: '' },
    }),
  ];

  const harness = createHarness({ projects });
  const controls = await harness.moduleTree.load('settings/global-controls.tsx');
  const { commonLlm } = await harness.moduleTree.load('settings/global-model.ts');

  const props = {
    label: 'Sessions',
    value: commonLlm(projects, (p) => p.sessionDefaults),
    toPatch: (selection) => ({ sessionDefaults: selection }),
  };

  // Clicking Effort (« medium ») while Modèle is MIXED updates effort across all projects without overwriting model.
  const tree = harness.renderTree(controls.GlobalLlm, props);
  radioButton(tree, 'Effort', 'medium').props.onClick();
  await settle();

  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { agent: 'claude', effort: 'medium' } }],
    ['p2', { sessionDefaults: { agent: 'claude', effort: 'medium' } }],
  ]);

  // Clicking Modèle (« Sonnet ») while Effort is MIXED updates model across all projects without overwriting effort.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(controls.GlobalLlm, props), 'Modèle', 'Sonnet').props.onClick();
  await settle();

  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { agent: 'claude', model: 'sonnet' } }],
    ['p2', { sessionDefaults: { agent: 'claude', model: 'sonnet' } }],
  ]);

  // Clicking another Agent (« codex ») resets model and effort to null across all projects.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(controls.GlobalLlm, props), 'Agent', 'codex').props.onClick();
  await settle();

  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { agent: 'codex', model: null, effort: null } }],
    ['p2', { sessionDefaults: { agent: 'codex', model: null, effort: null } }],
  ]);
});

test('GlobalText : un texte libre mixte n’envoie rien tant qu’il n’est pas modifié, puis écrit dans tous les projets à la sortie', async () => {
  const projects = [
    makeProject({ id: 'p1', name: 'Alpha', sessionDefaults: { prompt: 'Relire le diff' } }),
    makeProject({ id: 'p2', name: 'Beta', paused: true, sessionDefaults: { prompt: 'Vérifier les tests' } }),
  ];

  const harness = createHarness({ projects });
  const controls = await harness.moduleTree.load('settings/global-controls.tsx');
  const { MIXED } = await harness.moduleTree.load('settings/global-model.ts');

  const props = {
    label: 'Prompt',
    stored: MIXED,
    rows: 3,
    toPatch: (prompt) => ({ sessionDefaults: { prompt } }),
  };

  // Initial render: empty field + mixed mention.
  const initialHtml = harness.renderHtml(controls.GlobalText, props);
  assert.match(initialHtml, /<textarea[^>]*><\/textarea>/);
  assert.deepEqual(mixedNotes(initialHtml), ['valeurs différentes selon les projets']);

  // Leaving the untouched mixed field sends nothing at all.
  const [untouchedArea] = findAll(harness.renderTree(controls.GlobalText, props), (n) => n.type === 'textarea');
  untouchedArea.props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, []);

  // Typing a new prompt and leaving the field writes immediately to every project (paused included).
  const [editedArea] = findAll(harness.renderTree(controls.GlobalText, props), (n) => n.type === 'textarea');
  editedArea.props.onChange({ target: { value: 'Toujours lancer les tests' } });
  const [afterType] = findAll(harness.renderTree(controls.GlobalText, props), (n) => n.type === 'textarea');
  assert.equal(afterType.props.value, 'Toujours lancer les tests');
  afterType.props.onBlur();
  await settle();

  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { prompt: 'Toujours lancer les tests' } }],
    ['p2', { sessionDefaults: { prompt: 'Toujours lancer les tests' } }],
  ]);

  // Typing and clearing back to empty string explicitly modifies the mixed field and writes '' to every project.
  harness.patchCalls.length = 0;
  const [toClear] = findAll(harness.renderTree(controls.GlobalText, props), (n) => n.type === 'textarea');
  toClear.props.onChange({ target: { value: 'x' } });
  harness.renderTree(controls.GlobalText, props);
  const [cleared] = findAll(harness.renderTree(controls.GlobalText, props), (n) => n.type === 'textarea');
  cleared.props.onChange({ target: { value: '' } });
  const [readyToBlur] = findAll(harness.renderTree(controls.GlobalText, props), (n) => n.type === 'textarea');
  readyToBlur.props.onBlur();
  await settle();

  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { prompt: '' } }],
    ['p2', { sessionDefaults: { prompt: '' } }],
  ]);
});

test('GlobalNumberSetting : mixte vide non envoyé sans modification, refus local si invalide, sinon PATCH à tous les projets', async () => {
  const projects = [makeProject({ id: 'p1', name: 'Alpha' }), makeProject({ id: 'p2', name: 'Beta', paused: true })];

  const harness = createHarness({ projects });
  const controls = await harness.moduleTree.load('settings/global-controls.tsx');
  const { MIXED } = await harness.moduleTree.load('settings/global-model.ts');

  const props = {
    label: 'Parallèle',
    field: 'parallel',
    hint: 'Sessions au travail en même temps.',
    unit: 'sessions au plus',
    stored: MIXED,
    parse: (text) => (/^\d+$/.test(text) ? Number(text) : null),
    message: 'Un entier positif est attendu',
    toPatch: (parallel) => ({ planningSettings: { parallel } }),
  };

  const initialMarkup = harness.renderHtml(controls.GlobalNumberSetting, props);
  assert.match(initialMarkup, /value=""/);
  assert.deepEqual(mixedNotes(initialMarkup), ['valeurs différentes selon les projets']);

  // Blur without edit sends nothing.
  const [untouched] = findAll(harness.renderTree(controls.GlobalNumberSetting, props), (n) => n.type === 'input');
  untouched.props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, []);
  assert.deepEqual(alerts(harness.renderHtml(controls.GlobalNumberSetting, props)), []);

  // Invalid text sets the validation error locally without sending any PATCH.
  const [bad] = findAll(harness.renderTree(controls.GlobalNumberSetting, props), (n) => n.type === 'input');
  bad.props.onChange({ target: { value: 'abc' } });
  const [badReady] = findAll(harness.renderTree(controls.GlobalNumberSetting, props), (n) => n.type === 'input');
  badReady.props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, []);
  assert.deepEqual(alerts(harness.renderHtml(controls.GlobalNumberSetting, props)), ['Un entier positif est attendu']);

  // Valid number writes to all projects (paused included) and clears the error.
  const [good] = findAll(harness.renderTree(controls.GlobalNumberSetting, props), (n) => n.type === 'input');
  good.props.onChange({ target: { value: '4' } });
  const [goodReady] = findAll(harness.renderTree(controls.GlobalNumberSetting, props), (n) => n.type === 'input');
  goodReady.props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { planningSettings: { parallel: 4 } }],
    ['p2', { planningSettings: { parallel: 4 } }],
  ]);
  assert.deepEqual(alerts(harness.renderHtml(controls.GlobalNumberSetting, props)), []);
});

test('échec partiel ou complet : « N projets sur M enregistrés » reste visible sous le contrôle avec les projets refusés et le message du serveur', async () => {
  const projects = [
    makeProject({ id: 'p1', name: 'Alpha', paused: false }),
    makeProject({ id: 'p2', name: 'Beta', paused: true }),
    makeProject({ id: 'p3', name: 'Gamma', paused: false }),
  ];

  // Case 1: 2 out of 3 projects succeed, Gamma fails with a server message.
  {
    const harness = createHarness({
      projects,
      updateProject: async (id) => {
        if (id === 'p3') throw new Error('Paramètres de commits invalides');
        return projects.find((p) => p.id === id);
      },
    });
    const controls = await harness.moduleTree.load('settings/global-controls.tsx');
    const props = {
      label: 'Découpage',
      value: 'single',
      options: [
        { value: 'single', label: 'un seul commit' },
        { value: 'atomic', label: 'un par intention' },
      ],
      toPatch: (strategy) => ({ commitSettings: { strategy } }),
    };

    const tree = harness.renderTree(controls.GlobalChoice, props);
    radioButton(tree, 'Découpage', 'un par intention').props.onClick();
    await settle();

    const markup = harness.renderHtml(controls.GlobalChoice, props);
    assert.deepEqual(alerts(markup), ['2 projets sur 3 enregistrés — Gamma : Paramètres de commits invalides']);
    assert.match(markup, /<\/div><p class="form-error setting-error" role="alert">/);
  }

  // Case 2: 1 out of 3 projects succeeds, Beta (paused) and Gamma fail with distinct server messages — neither is swallowed.
  {
    const harness = createHarness({
      projects,
      updateProject: async (id) => {
        if (id === 'p2') throw new Error('Modèle ou effort invalide pour cet agent');
        if (id === 'p3') throw new Error('Projet introuvable');
        return projects.find((p) => p.id === id);
      },
    });
    const controls = await harness.moduleTree.load('settings/global-controls.tsx');
    const { MIXED } = await harness.moduleTree.load('settings/global-model.ts');
    const props = {
      field: 'Push',
      label: 'dès qu’un commit arrive',
      checked: MIXED,
      toPatch: (autoPush) => ({ autoPush }),
    };

    const tree = harness.renderTree(controls.GlobalToggle, props);
    const [box] = findAll(tree, (node) => node.type === 'input' && node.props.type === 'checkbox');
    box.props.onChange({ target: { checked: true } });
    await settle();

    const markup = harness.renderHtml(controls.GlobalToggle, props);
    assert.deepEqual(alerts(markup), [
      '1 projet sur 3 enregistré — Beta : Modèle ou effort invalide pour cet agent ; Gamma : Projet introuvable',
    ]);
  }
});

let browser = null;
const skipChrome = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skipChrome === false) browser = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (browser !== null) await browser.close();
});

test(
  'alignement de la première ligne conservé sur les contrôles globaux en état mixte et en erreur',
  { skip: skipChrome },
  async () => {
    const harness = createHarness({
      projects: [makeProject({ id: 'p1' }), makeProject({ id: 'p2', paused: true })],
      updateProject: async (id) => {
        if (id === 'p2') throw new Error('Refus du serveur');
      },
    });
    const controls = await harness.moduleTree.load('settings/global-controls.tsx');
    const { MIXED } = await harness.moduleTree.load('settings/global-model.ts');

    const choiceProps = {
      label: 'Découpage',
      hint: 'Aide.',
      value: MIXED,
      options: [
        { value: 'single', label: 'un seul commit' },
        { value: 'atomic', label: 'un par intention' },
      ],
      toPatch: (strategy) => ({ commitSettings: { strategy } }),
    };

    // Trigger a partial failure so both the mixed note AND the SaveError sit under the control.
    const tree = harness.renderTree(controls.GlobalChoice, choiceProps);
    radioButton(tree, 'Découpage', 'un par intention').props.onClick();
    await settle();

    const choiceMarkup = harness.renderHtml(controls.GlobalChoice, choiceProps);
    const toggleMarkup = harness.renderHtml(controls.GlobalToggle, {
      field: 'Push',
      label: 'dès qu’un commit arrive sur la branche du dossier du projet',
      checked: MIXED,
      toPatch: (autoPush) => ({ autoPush }),
    });

    await browser.show(
      `<!doctype html><html><head><meta charset="utf-8"><style>${appCss}</style></head><body style="margin:8px">` +
        `<section class="card settings-card" style="width:360px">${choiceMarkup}${toggleMarkup}</section></body></html>`,
    );

    const alignment = await browser.evaluate(`(() => {
      const centre = (el) => {
        if (/^(INPUT)$/i.test(el.tagName)) {
          const box = el.getBoundingClientRect();
          return (box.top + box.bottom) / 2;
        }
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node = null;
        while ((node = walker.nextNode())) if (node.textContent.trim() !== '') break;
        const start = node.textContent.search(/\\S/);
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + 1);
        const rect = range.getClientRects()[0];
        return (rect.top + rect.bottom) / 2;
      };
      const rows = [...document.querySelectorAll('.setting')];
      const choiceLabel = rows[0].querySelector('.field-label');
      const choiceBtn = rows[0].querySelector('.choice');
      const noteBox = rows[0].querySelector('.setting-mixed').getBoundingClientRect();
      const errBox = rows[0].querySelector('.setting-error').getBoundingClientRect();
      const btnBox = choiceBtn.getBoundingClientRect();
      const toggleLabel = rows[1].querySelector('.field-label');
      const toggleText = rows[1].querySelector('.slack-toggle');
      const toggleInput = rows[1].querySelector('input[type="checkbox"]');
      return {
        choiceDelta: Math.abs(centre(choiceLabel) - centre(choiceBtn)),
        toggleLabelDelta: Math.abs(centre(toggleLabel) - centre(toggleText)),
        toggleBoxDelta: Math.abs(centre(toggleInput) - centre(toggleText)),
        noteBelowControl: noteBox.top >= btnBox.bottom - 1,
        errorBelowNote: errBox.top >= noteBox.bottom - 1,
      };
    })()`);

    assert.ok(alignment.choiceDelta <= 1.5, `écart libellé/bouton : ${alignment.choiceDelta}`);
    assert.ok(alignment.toggleLabelDelta <= 1.5, `écart libellé/interrupteur : ${alignment.toggleLabelDelta}`);
    assert.ok(alignment.toggleBoxDelta <= 1.5, `écart case/texte : ${alignment.toggleBoxDelta}`);
    assert.equal(alignment.noteBelowControl, true, 'la mention mixte est sous le contrôle');
    assert.equal(alignment.errorBelowNote, true, 'l’erreur est sous le contrôle et la mention');
  },
);
