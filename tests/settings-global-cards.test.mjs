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

// [SPEC-UI-9] One test per card of `web/src/settings/GlobalCards.tsx` across multiple projects (paused included),
// checking shared and mixed rendering, help tooltips, local validation before any save, and the exact partial PATCH
// sent to every project by each control.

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

const texts = (markup, label) => radios(markup, label).map((item) => item.text);
const checkedText = (markup, label) =>
  radios(markup, label)
    .filter((item) => item.checked)
    .map((item) => item.text);

function checkbox(markup, label) {
  const match = new RegExp(`<input type="checkbox"([^>]*)/>${escapeRegExp(label)}`).exec(markup);
  assert.ok(match, `case « ${label} » absente dans : ${markup}`);
  return { checked: / checked=""/.test(match[1]), disabled: / disabled=""/.test(match[1]) };
}

function extensionCheckbox(markup, name) {
  const match = new RegExp(
    `<input type="checkbox"([^>]*)/><span class="project-extension-body"><strong class="project-extension-name">${escapeRegExp(name)}`,
  ).exec(markup);
  assert.ok(match, `extension « ${name} » absente dans : ${markup}`);
  return { checked: / checked=""/.test(match[1]), disabled: / disabled=""/.test(match[1]) };
}

const alerts = (markup) =>
  [...markup.matchAll(/<p class="form-error setting-error" role="alert">(.*?)<\/p>/g)].map((m) => m[1]);

const mixedNotes = (markup) => [...markup.matchAll(/<p class="state-note setting-mixed">(.*?)<\/p>/g)].map((m) => m[1]);

const selects = (markup) => [...markup.matchAll(/<select\b|<datalist\b/g)].length;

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
      ...(overrides.automationSettings
        ? Object.fromEntries(
            Object.entries(overrides.automationSettings).filter(([key]) => key !== 'analysis' && key !== 'split'),
          )
        : {}),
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

function createHarness({
  projects = [],
  agents = DEFAULT_AGENTS,
  extensions = [],
  refreshExtensions = async () => {},
  updateProject,
  runEffects = false,
} = {}) {
  const patchCalls = [];
  const store = {
    projects,
    agents,
    extensions,
    refreshExtensions,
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
  const ranEffects = new Set();
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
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
    useEffect(fn) {
      const slot = effectCursor++;
      if (runEffects && !ranEffects.has(slot)) {
        ranEffects.add(slot);
        fn();
      }
    },
    useLayoutEffect: () => {},
    useInsertionEffect: () => {},
    useId: () => `id-${++idCursor}`,
  };

  const stubBox = (name) => () => h('div', { 'data-stub': name });
  const stubs = {
    'store.tsx': { useStore: () => store },
    'Help.tsx': { Help: HelpStub },
    'ErrorBoundary.tsx': { ErrorBoundary: ({ children }) => children },
    'MachineSwitcher.tsx': { useMachineInfo: () => ({ local: { name: 'atelier' }, remotes: [] }) },
    'frame/MachineSettings.tsx': {
      useMachineSettings: () => ({
        usage: { usage: [], failed: false, updates: [], replaceUpdate() {} },
        trustFolders: { enabled: true, setEnabled() {} },
        slack: null,
        slackFailure: null,
      }),
    },
    'route.ts': { href: (path) => path, go() {} },
    'AgentLabel.tsx': { AgentLabel: ({ agent }) => h('span', { 'data-agent': agent }, agent) },
    'ModeIcon.tsx': { ModeText: ({ mode, text }) => h('span', { 'data-mode': mode }, text) },
    'ExtensionsDialog.tsx': {
      ExtensionsDialog: ({ onClose }) =>
        h('div', { 'data-stub': 'extensions-dialog' }, h('button', { type: 'button', onClick: onClose }, 'Fermer')),
      extensionBadgeLabel: (ext) => (ext.kind === 'skill' ? 'Skill' : 'MCP · stdio'),
      extensionTargetSummary: (ext) => ext.target,
    },
    'settings/MachineCards.tsx': {
      AccountsCard: stubBox('accounts'),
      MachinesCard: stubBox('machines'),
      NotificationsCard: stubBox('notifications'),
      SlackMachineCard: stubBox('slack-machine'),
      TrustCard: stubBox('trust'),
    },
    'settings/SchedulerCard.tsx': { SchedulerCard: stubBox('scheduler') },
    'settings/TopicsCards.tsx': {
      TopicsMachineCard: stubBox('topics-machine'),
      TopicsProjectCard: stubBox('topics-project'),
    },
    'settings/AgendaCard.tsx': { AgendaCard: stubBox('agenda') },
    'settings/ProjectCards.tsx': {
      AutomationCard: stubBox('project-automation'),
      CommitCard: stubBox('project-commit'),
      CopiesCard: stubBox('project-copies'),
      CouncilCard: stubBox('project-council'),
      DeleteCard: stubBox('project-delete'),
      GeneralCard: stubBox('project-general'),
      ResolutionCard: stubBox('project-resolution'),
      SessionsCard: stubBox('project-sessions'),
    },
    'settings/PlanningCard.tsx': { PlanningCard: stubBox('project-planning') },
    'settings/ProjectSlackCard.tsx': { ProjectSlackCard: stubBox('project-slack') },
  };

  const moduleTree = createTree(stubs, statefulReact);

  const toElement = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.flatMap(toElement);
    if (typeof node.type === 'function') {
      const rendered = toElement(node.type(node.props));
      return node.key != null && react.isValidElement(rendered)
        ? react.cloneElement(rendered, { key: node.key })
        : rendered;
    }
    const children = node.props?.children;
    if (children === undefined) return node;
    if (node.type === react.Fragment) {
      return Array.isArray(children) ? children.flatMap(toElement) : toElement(children);
    }
    const mapped = Array.isArray(children) ? children.flatMap(toElement) : [toElement(children)];
    return react.cloneElement(node, undefined, ...mapped);
  };

  const resetCursors = () => {
    stateCursor = 0;
    refCursor = 0;
    effectCursor = 0;
  };

  const renderTree = (Component, props = {}) => {
    resetCursors();
    return expand(Component(props));
  };

  const renderHtml = (Component, props = {}) => {
    resetCursors();
    return html(toElement(Component(props)));
  };

  return { store, patchCalls, moduleTree, renderTree, renderHtml };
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

function inputByLabel(tree, ariaLabel) {
  const [field] = findAll(tree, (node) => node.type === 'input' && node.props['aria-label'] === ariaLabel);
  assert.ok(field, `champ « ${ariaLabel} » introuvable`);
  return field;
}

test('« Sessions par défaut » globale : agent, modèle, effort, mode, prompt et dossier de travail sur plusieurs projets', async () => {
  const sharedProjects = [
    makeProject({
      id: 'p1',
      name: 'Alpha',
      workspaceMode: 'isolated',
      sessionDefaults: { agent: 'claude', model: 'opus', effort: 'high', mode: 'auto', prompt: 'Relire le diff' },
    }),
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      workspaceMode: 'isolated',
      // Legacy `default` normalizes to `auto`, so both projects agree on the session mode.
      sessionDefaults: { agent: 'claude', model: 'opus', effort: 'high', mode: 'default', prompt: 'Relire le diff' },
    }),
  ];

  const hShared = createHarness({ projects: sharedProjects });
  const { GlobalSessionsCard } = await hShared.moduleTree.load('settings/GlobalCards.tsx');
  const sharedMarkup = hShared.renderHtml(GlobalSessionsCard);

  assert.deepEqual(checkedText(sharedMarkup, 'Agent'), ['claude']);
  assert.deepEqual(checkedText(sharedMarkup, 'Modèle'), ['Opus']);
  assert.deepEqual(checkedText(sharedMarkup, 'Effort'), ['high']);
  assert.deepEqual(checkedText(sharedMarkup, 'Mode des sessions'), ['auto']);
  assert.match(sharedMarkup, /<textarea[^>]*>Relire le diff<\/textarea>/);
  assert.deepEqual(texts(sharedMarkup, 'Dossier'), ['Worktree Git par conversation', 'Dossier du projet']);
  assert.deepEqual(checkedText(sharedMarkup, 'Dossier'), ['Worktree Git par conversation']);
  assert.deepEqual(mixedNotes(sharedMarkup), []);
  assert.deepEqual(helpsOf(sharedMarkup), [
    { label: 'Prompt', text: 'Texte proposé au départ dans « Nouvelle session ».' },
    {
      label: 'Dossier',
      text: 'Dossier des nouveaux contextes de travail. Les epics déjà commencés conservent leur dossier d’origine, y compris pour les corrections de review.',
    },
  ]);
  assert.doesNotMatch(sharedMarkup, /class="hint"/);
  assert.equal(selects(sharedMarkup), 0);

  // Clicking an already-shared mode or workspace mode sends nothing.
  radioButton(hShared.renderTree(GlobalSessionsCard), 'Mode des sessions', 'auto').props.onClick();
  radioButton(hShared.renderTree(GlobalSessionsCard), 'Dossier', 'Worktree Git par conversation').props.onClick();
  await settle();
  assert.deepEqual(hShared.patchCalls, []);

  // Mixed projects (paused included): shared agent/effort stay checked; divergent model, mode, prompt and workspace are unselected with mention.
  const mixedProjects = [
    sharedProjects[0],
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      workspaceMode: 'shared',
      sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high', mode: 'plan', prompt: 'Autre prompt' },
    }),
  ];
  const harness = createHarness({ projects: mixedProjects });
  const cards = await harness.moduleTree.load('settings/GlobalCards.tsx');
  const mixedMarkup = harness.renderHtml(cards.GlobalSessionsCard);

  assert.deepEqual(checkedText(mixedMarkup, 'Agent'), ['claude']);
  assert.deepEqual(checkedText(mixedMarkup, 'Modèle'), []);
  assert.deepEqual(checkedText(mixedMarkup, 'Effort'), ['high']);
  assert.deepEqual(checkedText(mixedMarkup, 'Mode des sessions'), []);
  assert.match(foldHelp(mixedMarkup), /<textarea[^>]*><\/textarea>/);
  assert.deepEqual(checkedText(mixedMarkup, 'Dossier'), []);
  assert.deepEqual(mixedNotes(mixedMarkup), [
    'valeurs différentes selon les projets',
    'valeurs différentes selon les projets',
    'valeurs différentes selon les projets',
    'valeurs différentes selon les projets',
  ]);

  // 1. Effort click sends partial LLM selection (without overwriting mixed model) to every project.
  radioButton(harness.renderTree(cards.GlobalSessionsCard), 'Effort', 'medium').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { agent: 'claude', effort: 'medium' } }],
    ['p2', { sessionDefaults: { agent: 'claude', effort: 'medium' } }],
  ]);

  // 2. Modèle click updates model across all projects.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(cards.GlobalSessionsCard), 'Modèle', 'Sonnet').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high' } }],
    ['p2', { sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high' } }],
  ]);

  // 3. Agent click switches agent and resets model/effort across all projects.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(cards.GlobalSessionsCard), 'Agent', 'codex').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { agent: 'codex', model: null, effort: null } }],
    ['p2', { sessionDefaults: { agent: 'codex', model: null, effort: null } }],
  ]);

  // 4. Mode click sends `{ sessionDefaults: { mode } }` to every project.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(cards.GlobalSessionsCard), 'Mode des sessions', 'accept edits').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { mode: 'acceptEdits' } }],
    ['p2', { sessionDefaults: { mode: 'acceptEdits' } }],
  ]);

  // 5. Prompt: untouched mixed blur sends nothing; edited blur sends `{ sessionDefaults: { prompt } }` to all projects.
  harness.patchCalls.length = 0;
  const [untouchedPrompt] = findAll(harness.renderTree(cards.GlobalSessionsCard), (n) => n.type === 'textarea');
  untouchedPrompt.props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, []);

  const [promptArea] = findAll(harness.renderTree(cards.GlobalSessionsCard), (n) => n.type === 'textarea');
  promptArea.props.onChange({ target: { value: 'Nouveau prompt commun' } });
  findAll(harness.renderTree(cards.GlobalSessionsCard), (n) => n.type === 'textarea')[0].props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { sessionDefaults: { prompt: 'Nouveau prompt commun' } }],
    ['p2', { sessionDefaults: { prompt: 'Nouveau prompt commun' } }],
  ]);

  // 6. Dossier click sends `{ workspaceMode }` to every project.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(cards.GlobalSessionsCard), 'Dossier', 'Dossier du projet').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { workspaceMode: 'shared' }],
    ['p2', { workspaceMode: 'shared' }],
  ]);
});

test('« Commit et push » globale : découpage, message et push auto viennent de l’ensemble des projets et envoient leur part', async () => {
  const sharedProjects = [
    makeProject({
      id: 'p1',
      name: 'Alpha',
      autoPush: false,
      commitSettings: { agent: 'claude', model: 'sonnet', effort: 'medium', strategy: 'single' },
    }),
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      autoPush: false,
      commitSettings: { agent: 'claude', model: 'sonnet', effort: 'medium', strategy: 'single' },
    }),
  ];

  const hShared = createHarness({ projects: sharedProjects });
  const { GlobalCommitCard } = await hShared.moduleTree.load('settings/GlobalCards.tsx');
  const single = hShared.renderHtml(GlobalCommitCard);

  assert.deepEqual(texts(single, 'Découpage'), ['un seul commit', 'un par intention']);
  assert.deepEqual(checkedText(single, 'Découpage'), ['un seul commit']);
  assert.match(single, /title="Créer un commit par intention"/);
  assert.deepEqual(checkedText(single, 'Agent'), ['claude']);
  assert.deepEqual(checkedText(single, 'Modèle'), ['Sonnet']);
  assert.deepEqual(checkedText(single, 'Effort'), ['medium']);
  assert.match(single, /<span class="field-label">Push<\/span><div class="setting-control"><label/);
  assert.match(foldHelp(single), /<h4 class="settings-sub">Message<\/h4>/);
  assert.deepEqual(
    helpsOf(single).map((help) => help.label),
    ['Découpage', 'Message'],
  );
  assert.deepEqual(checkbox(single, 'dès qu’un commit arrive sur la branche du dossier du projet'), {
    checked: false,
    disabled: false,
  });
  assert.deepEqual(mixedNotes(single), []);
  assert.equal(selects(single), 0);

  // Mixed across three projects (including paused): nothing selected + mentions, and each click sends its slice to all three.
  const mixedProjects = [
    sharedProjects[0],
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      autoPush: true,
      commitSettings: { agent: 'codex', model: null, effort: 'low', strategy: 'atomic' },
    }),
    makeProject({
      id: 'p3',
      name: 'Gamma',
      autoPush: false,
      commitSettings: { agent: 'claude', model: 'haiku', effort: 'low', strategy: 'single' },
    }),
  ];

  const harness = createHarness({ projects: mixedProjects });
  const cards = await harness.moduleTree.load('settings/GlobalCards.tsx');
  const mixedMarkup = harness.renderHtml(cards.GlobalCommitCard);

  assert.deepEqual(checkedText(mixedMarkup, 'Découpage'), []);
  assert.deepEqual(checkedText(mixedMarkup, 'Agent'), []);
  assert.deepEqual(checkbox(mixedMarkup, 'dès qu’un commit arrive sur la branche du dossier du projet'), {
    checked: false,
    disabled: false,
  });
  assert.deepEqual(mixedNotes(mixedMarkup), [
    'valeurs différentes selon les projets',
    'valeurs différentes selon les projets',
    'valeurs différentes selon les projets',
  ]);

  // 1. Découpage click
  radioButton(harness.renderTree(cards.GlobalCommitCard), 'Découpage', 'un par intention').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { commitSettings: { strategy: 'atomic' } }],
    ['p2', { commitSettings: { strategy: 'atomic' } }],
    ['p3', { commitSettings: { strategy: 'atomic' } }],
  ]);

  // 2. Message LLM click
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(cards.GlobalCommitCard), 'Agent', 'claude').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { commitSettings: { agent: 'claude', model: null, effort: null } }],
    ['p2', { commitSettings: { agent: 'claude', model: null, effort: null } }],
    ['p3', { commitSettings: { agent: 'claude', model: null, effort: null } }],
  ]);

  // 3. Push auto switch
  harness.patchCalls.length = 0;
  const [pushBox] = findAll(
    harness.renderTree(cards.GlobalCommitCard),
    (node) => node.type === 'input' && node.props.type === 'checkbox',
  );
  pushBox.props.onChange({ target: { checked: true } });
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { autoPush: true }],
    ['p2', { autoPush: true }],
    ['p3', { autoPush: true }],
  ]);
});

test('« Résolution des conflits » globale : contrôles LLM et mode, avertissement affiché seulement si tous les projets sont en plan', async () => {
  const renderFor = async (projects) => {
    const harness = createHarness({ projects });
    const { GlobalResolutionCard } = await harness.moduleTree.load('settings/GlobalCards.tsx');
    return { harness, GlobalResolutionCard, markup: harness.renderHtml(GlobalResolutionCard) };
  };

  // All projects (paused included) in `plan`: warning is shown.
  const allPlan = await renderFor([
    makeProject({
      id: 'p1',
      resolutionSettings: { agent: 'claude', model: 'opus', effort: 'high', mode: 'plan' },
    }),
    makeProject({
      id: 'p2',
      paused: true,
      resolutionSettings: { agent: 'claude', model: 'opus', effort: 'high', mode: 'plan' },
    }),
  ]);
  assert.deepEqual(checkedText(allPlan.markup, 'Agent'), ['claude']);
  assert.deepEqual(checkedText(allPlan.markup, 'Modèle'), ['Opus']);
  assert.deepEqual(checkedText(allPlan.markup, 'Effort'), ['high']);
  assert.deepEqual(checkedText(allPlan.markup, 'Mode de la session de résolution'), ['plan']);
  assert.match(
    allPlan.markup,
    /<p class="settings-warning">En mode plan, la session ne peut pas modifier les fichiers : elle proposera seulement la résolution\.<\/p>/,
  );
  assert.deepEqual(mixedNotes(allPlan.markup), []);
  assert.equal(selects(allPlan.markup), 0);

  // One active project in `plan` and one paused project in `auto`: mode is mixed, NO plan warning!
  const partialPlan = await renderFor([
    makeProject({
      id: 'p1',
      resolutionSettings: { agent: 'claude', model: 'opus', effort: 'high', mode: 'plan' },
    }),
    makeProject({
      id: 'p2',
      paused: true,
      resolutionSettings: { agent: 'claude', model: 'sonnet', effort: 'high', mode: 'auto' },
    }),
  ]);
  assert.deepEqual(checkedText(partialPlan.markup, 'Mode de la session de résolution'), []);
  assert.doesNotMatch(partialPlan.markup, /En mode plan/);
  assert.deepEqual(mixedNotes(partialPlan.markup), [
    'valeurs différentes selon les projets',
    'valeurs différentes selon les projets',
  ]);

  // All projects in `auto` / `default` / `bypass`, or empty project list: NO plan warning.
  for (const mode of ['auto', 'default', 'acceptEdits', 'bypass']) {
    const sameOther = await renderFor([
      makeProject({ id: 'p1', resolutionSettings: { mode } }),
      makeProject({ id: 'p2', resolutionSettings: { mode } }),
    ]);
    assert.doesNotMatch(sameOther.markup, /En mode plan/, mode);
  }
  const empty = await renderFor([]);
  assert.doesNotMatch(empty.markup, /En mode plan/);

  // Clicking Modèle and Mode sends each partial patch to every project (paused included).
  radioButton(partialPlan.harness.renderTree(partialPlan.GlobalResolutionCard), 'Modèle', 'Haiku').props.onClick();
  await settle();
  assert.deepEqual(partialPlan.harness.patchCalls, [
    ['p1', { resolutionSettings: { agent: 'claude', model: 'haiku', effort: 'low' } }],
    ['p2', { resolutionSettings: { agent: 'claude', model: 'haiku', effort: 'low' } }],
  ]);

  partialPlan.harness.patchCalls.length = 0;
  radioButton(
    partialPlan.harness.renderTree(partialPlan.GlobalResolutionCard),
    'Mode de la session de résolution',
    'plan',
  ).props.onClick();
  await settle();
  assert.deepEqual(partialPlan.harness.patchCalls, [
    ['p1', { resolutionSettings: { mode: 'plan' } }],
    ['p2', { resolutionSettings: { mode: 'plan' } }],
  ]);
});

test('« Planification » globale : fenêtre horaire, parallèle, échec et quota, avec validation des heures et du parallèle avant tout envoi', async () => {
  // 1. Shared all-day settings across active + paused projects.
  const allDayProjects = [
    makeProject({
      id: 'p1',
      planningSettings: { window: null, parallel: 2, notifyOnFailure: true, proposeSessionOnQuota: false },
    }),
    makeProject({
      id: 'p2',
      paused: true,
      planningSettings: { window: null, parallel: 2, notifyOnFailure: true, proposeSessionOnQuota: false },
    }),
  ];
  const hDay = createHarness({ projects: allDayProjects });
  const { GlobalPlanningCard: DayCard } = await hDay.moduleTree.load('settings/GlobalCards.tsx');
  const dayMarkup = hDay.renderHtml(DayCard);

  assert.deepEqual(checkedText(dayMarkup, 'Fenêtre'), ['toute la journée']);
  assert.doesNotMatch(dayMarkup, /type="time"/);
  assert.match(
    dayMarkup,
    /aria-label="Sessions en parallèle"[^>]*value="2"\/><span class="unit">sessions au plus<\/span>/,
  );
  assert.deepEqual(checkbox(dayMarkup, 'me notifier'), { checked: true, disabled: false });
  assert.deepEqual(checkbox(dayMarkup, 'quota atteint : proposer une nouvelle session'), {
    checked: false,
    disabled: false,
  });
  assert.equal(
    helpsOf(dayMarkup).find((tip) => tip.label === 'Fenêtre')?.text,
    'Les tâches peuvent partir à toute heure.',
  );
  assert.match(helpsOf(dayMarkup).find((tip) => tip.label === 'Parallèle')?.text ?? '', /0 : rien ne part tout seul\./);
  assert.deepEqual(mixedNotes(dayMarkup), []);
  assert.equal(selects(dayMarkup), 0);

  // Clicking « de … à … » sends DEFAULT_WINDOW to every project; the two switches send their boolean slice.
  radioButton(hDay.renderTree(DayCard), 'Fenêtre', 'de … à …').props.onClick();
  await settle();
  assert.deepEqual(hDay.patchCalls, [
    ['p1', { planningSettings: { window: { start: '09:00', end: '18:00' } } }],
    ['p2', { planningSettings: { window: { start: '09:00', end: '18:00' } } }],
  ]);

  hDay.patchCalls.length = 0;
  const daySwitches = findAll(hDay.renderTree(DayCard), (n) => n.type === 'input' && n.props.type === 'checkbox');
  daySwitches[0].props.onChange({ target: { checked: false } });
  daySwitches[1].props.onChange({ target: { checked: true } });
  await settle();
  assert.deepEqual(hDay.patchCalls, [
    ['p1', { planningSettings: { notifyOnFailure: false } }],
    ['p2', { planningSettings: { notifyOnFailure: false } }],
    ['p1', { planningSettings: { proposeSessionOnQuota: true } }],
    ['p2', { planningSettings: { proposeSessionOnQuota: true } }],
  ]);

  // 2. Shared midnight-crossing window: both time fields and midnight hint render.
  const nightProjects = [
    makeProject({
      id: 'p1',
      planningSettings: {
        window: { start: '22:00', end: '06:00' },
        parallel: 3,
        notifyOnFailure: false,
        proposeSessionOnQuota: true,
      },
    }),
    makeProject({
      id: 'p2',
      paused: true,
      planningSettings: {
        window: { start: '22:00', end: '06:00' },
        parallel: 3,
        notifyOnFailure: false,
        proposeSessionOnQuota: true,
      },
    }),
  ];
  const hNight = createHarness({ projects: nightProjects });
  const { GlobalPlanningCard: NightCard } = await hNight.moduleTree.load('settings/GlobalCards.tsx');
  const nightMarkup = hNight.renderHtml(NightCard);
  assert.deepEqual(checkedText(nightMarkup, 'Fenêtre'), ['de … à …']);
  assert.match(nightMarkup, /aria-label="Début de la fenêtre" value="22:00"/);
  assert.match(nightMarkup, /aria-label="Fin de la fenêtre" value="06:00"/);
  assert.match(helpsOf(nightMarkup).find((tip) => tip.label === 'Fenêtre')?.text ?? '', /la fenêtre passe minuit/);
  assert.deepEqual(mixedNotes(nightMarkup), []);

  // Clicking « toute la journée » sends `{ planningSettings: { window: null } }` to all projects.
  radioButton(hNight.renderTree(NightCard), 'Fenêtre', 'toute la journée').props.onClick();
  await settle();
  assert.deepEqual(hNight.patchCalls, [
    ['p1', { planningSettings: { window: null } }],
    ['p2', { planningSettings: { window: null } }],
  ]);

  // 3. Mixed window choice (`null` vs `{ start, end }`): neither choice checked + mention, no hour fields.
  const hChoiceMixed = createHarness({ projects: [allDayProjects[0], nightProjects[1]] });
  const { GlobalPlanningCard: ChoiceMixedCard } = await hChoiceMixed.moduleTree.load('settings/GlobalCards.tsx');
  const choiceMixedMarkup = hChoiceMixed.renderHtml(ChoiceMixedCard);
  assert.deepEqual(checkedText(choiceMixedMarkup, 'Fenêtre'), []);
  assert.doesNotMatch(choiceMixedMarkup, /type="time"/);
  assert.equal(mixedNotes(choiceMixedMarkup).length, 4);

  // 4. Both projects in « de … à … » with different hours & different parallel: validates hours and parallel locally before sending.
  const windowDiffProjects = [
    makeProject({
      id: 'p1',
      planningSettings: {
        window: { start: '08:00', end: '17:00' },
        parallel: 2,
        notifyOnFailure: true,
        proposeSessionOnQuota: false,
      },
    }),
    makeProject({
      id: 'p2',
      paused: true,
      planningSettings: {
        window: { start: '09:00', end: '18:00' },
        parallel: 4,
        notifyOnFailure: true,
        proposeSessionOnQuota: false,
      },
    }),
  ];
  const harness = createHarness({ projects: windowDiffProjects });
  const { GlobalPlanningCard } = await harness.moduleTree.load('settings/GlobalCards.tsx');
  const diffMarkup = harness.renderHtml(GlobalPlanningCard);

  assert.deepEqual(checkedText(diffMarkup, 'Fenêtre'), ['de … à …']);
  assert.match(diffMarkup, /aria-label="Début de la fenêtre" value=""/);
  assert.match(diffMarkup, /aria-label="Fin de la fenêtre" value=""/);
  assert.match(diffMarkup, /aria-label="Sessions en parallèle"[^>]*value=""/);
  assert.deepEqual(mixedNotes(diffMarkup), [
    'valeurs différentes selon les projets',
    'valeurs différentes selon les projets',
  ]);

  // Untouched mixed hour and parallel fields send nothing on blur.
  inputByLabel(harness.renderTree(GlobalPlanningCard), 'Début de la fenêtre').props.onBlur();
  inputByLabel(harness.renderTree(GlobalPlanningCard), 'Fin de la fenêtre').props.onBlur();
  inputByLabel(harness.renderTree(GlobalPlanningCard), 'Sessions en parallèle').props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, []);
  assert.deepEqual(alerts(harness.renderHtml(GlobalPlanningCard)), []);

  // Invalid hours are refused locally before any request.
  for (const badClock of ['9:00', '24:00', '12:60', 'midi', '']) {
    const hBad = createHarness({ projects: windowDiffProjects });
    const { GlobalPlanningCard: Card } = await hBad.moduleTree.load('settings/GlobalCards.tsx');
    inputByLabel(hBad.renderTree(Card), 'Début de la fenêtre').props.onChange({ target: { value: badClock } });
    inputByLabel(hBad.renderTree(Card), 'Début de la fenêtre').props.onBlur();
    await settle();
    assert.deepEqual(hBad.patchCalls, [], `« ${badClock} » ne doit rien envoyer`);
    assert.deepEqual(alerts(hBad.renderHtml(Card)), ['Une heure, par exemple 09:00'], badClock);
  }

  // Valid start hour updates `start` across all projects while preserving each project's own `end`!
  inputByLabel(harness.renderTree(GlobalPlanningCard), 'Début de la fenêtre').props.onChange({
    target: { value: '08:30' },
  });
  inputByLabel(harness.renderTree(GlobalPlanningCard), 'Début de la fenêtre').props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { planningSettings: { window: { start: '08:30', end: '17:00' } } }],
    ['p2', { planningSettings: { window: { start: '08:30', end: '18:00' } } }],
  ]);

  // Valid end hour updates `end` across all projects while preserving each project's own `start`!
  harness.patchCalls.length = 0;
  inputByLabel(harness.renderTree(GlobalPlanningCard), 'Fin de la fenêtre').props.onChange({
    target: { value: '19:15' },
  });
  inputByLabel(harness.renderTree(GlobalPlanningCard), 'Fin de la fenêtre').props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { planningSettings: { window: { start: '08:00', end: '19:15' } } }],
    ['p2', { planningSettings: { window: { start: '09:00', end: '19:15' } } }],
  ]);

  // Invalid parallel values are refused locally before any request.
  for (const badParallel of ['deux', '-1', '2,5', '65', '']) {
    const hBad = createHarness({ projects: windowDiffProjects });
    const { GlobalPlanningCard: Card } = await hBad.moduleTree.load('settings/GlobalCards.tsx');
    inputByLabel(hBad.renderTree(Card), 'Sessions en parallèle').props.onChange({ target: { value: badParallel } });
    inputByLabel(hBad.renderTree(Card), 'Sessions en parallèle').props.onBlur();
    await settle();
    assert.deepEqual(hBad.patchCalls, [], `« ${badParallel} » ne doit rien envoyer`);
    assert.deepEqual(alerts(hBad.renderHtml(Card)), ['Un nombre entier de 0 à 64'], badParallel);
  }

  // Valid parallel values (0, 6, 64) send `{ planningSettings: { parallel } }` to all projects.
  for (const [typed, expected] of [
    ['0', 0],
    ['6', 6],
    ['64', 64],
  ]) {
    harness.patchCalls.length = 0;
    inputByLabel(harness.renderTree(GlobalPlanningCard), 'Sessions en parallèle').props.onChange({
      target: { value: typed },
    });
    inputByLabel(harness.renderTree(GlobalPlanningCard), 'Sessions en parallèle').props.onBlur();
    await settle();
    assert.deepEqual(harness.patchCalls, [
      ['p1', { planningSettings: { parallel: expected } }],
      ['p2', { planningSettings: { parallel: expected } }],
    ]);
  }
});

test('« Automatisation » globale : déclencheurs, découpage, seuil validé avant envoi et lancement sur tous les projets', async () => {
  const sharedProjects = [
    makeProject({ id: 'p1', name: 'Alpha' }),
    makeProject({ id: 'p2', name: 'Beta', paused: true }),
  ];
  const hShared = createHarness({ projects: sharedProjects });
  const { GlobalAutomationCard: SharedCard } = await hShared.moduleTree.load('settings/GlobalCards.tsx');
  const defaults = hShared.renderHtml(SharedCard);

  for (const label of ['à la création', 'quand une dépendance se termine', 'quand sa description change']) {
    assert.deepEqual(checkbox(defaults, label), { checked: true, disabled: false }, label);
  }
  assert.deepEqual(texts(defaults, 'Lancement'), ['automatique', 'après ma validation']);
  assert.deepEqual(checkedText(defaults, 'Lancement'), ['automatique']);
  assert.deepEqual(checkedText(defaults, 'Agent'), ['claude']);
  assert.deepEqual(checkedText(defaults, 'Modèle'), ['Sonnet']);
  assert.deepEqual(checkedText(defaults, 'Effort'), ['high']);
  assert.match(defaults, /aria-label="Seuil de confiance"[^>]*value="0,90"\/><span class="unit">de 0 à 1<\/span>/);
  assert.doesNotMatch(defaults, /<button[^>]*>[^<]*Analyser/);
  assert.match(
    helpsOf(defaults).find((help) => help.label === 'Analyse')?.text ?? '',
    /bouton « Analyser » de la colonne Analyse du Pipeline\./,
  );
  assert.match(
    helpsOf(defaults).find((help) => help.label === 'Lancement')?.text ?? '',
    /Une session par sous-tâche, à la suite, dans une copie isolée propre à la tâche/,
  );
  assert.doesNotMatch(defaults, /class="hint"/);
  assert.deepEqual(mixedNotes(defaults), []);
  assert.equal(selects(defaults), 0);

  // Mixed across active and paused projects.
  const mixedProjects = [
    sharedProjects[0],
    makeProject({
      id: 'p2',
      name: 'Beta',
      paused: true,
      automationSettings: {
        analysis: { onCreate: false, onDependencyDone: true, onDescriptionChange: false },
        split: { agent: 'codex', model: null, effort: null },
        threshold: 0.75,
        launch: 'validated',
      },
    }),
  ];
  const harness = createHarness({ projects: mixedProjects });
  const { GlobalAutomationCard } = await harness.moduleTree.load('settings/GlobalCards.tsx');
  const mixedMarkup = harness.renderHtml(GlobalAutomationCard);

  assert.deepEqual(checkbox(mixedMarkup, 'à la création'), { checked: false, disabled: false });
  assert.deepEqual(checkbox(mixedMarkup, 'quand une dépendance se termine'), { checked: true, disabled: false });
  assert.deepEqual(checkbox(mixedMarkup, 'quand sa description change'), { checked: false, disabled: false });
  assert.deepEqual(checkedText(mixedMarkup, 'Agent'), []);
  assert.match(mixedMarkup, /aria-label="Seuil de confiance"[^>]*value=""/);
  assert.deepEqual(checkedText(mixedMarkup, 'Lancement'), []);
  assert.equal(mixedNotes(mixedMarkup).length, 5);

  // 1. Each analysis trigger switch sends only its flag to all projects.
  const switches = findAll(
    harness.renderTree(GlobalAutomationCard),
    (node) => node.type === 'input' && node.props.type === 'checkbox',
  );
  switches[0].props.onChange({ target: { checked: true } });
  switches[1].props.onChange({ target: { checked: false } });
  switches[2].props.onChange({ target: { checked: true } });
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { automationSettings: { analysis: { onCreate: true } } }],
    ['p2', { automationSettings: { analysis: { onCreate: true } } }],
    ['p1', { automationSettings: { analysis: { onDependencyDone: false } } }],
    ['p2', { automationSettings: { analysis: { onDependencyDone: false } } }],
    ['p1', { automationSettings: { analysis: { onDescriptionChange: true } } }],
    ['p2', { automationSettings: { analysis: { onDescriptionChange: true } } }],
  ]);

  // 2. Découpage LLM click sends `{ automationSettings: { split } }` to all projects.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(GlobalAutomationCard), 'Agent', 'claude').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { automationSettings: { split: { agent: 'claude', model: null, effort: null } } }],
    ['p2', { automationSettings: { split: { agent: 'claude', model: null, effort: null } } }],
  ]);

  // 3. Seuil: untouched mixed blur sends nothing; out-of-range texts fail locally without any request; valid thresholds save everywhere.
  harness.patchCalls.length = 0;
  inputByLabel(harness.renderTree(GlobalAutomationCard), 'Seuil de confiance').props.onBlur();
  await settle();
  assert.deepEqual(harness.patchCalls, []);

  for (const badThreshold of ['1,5', '-0,1', 'abc', '']) {
    const hBad = createHarness({ projects: mixedProjects });
    const { GlobalAutomationCard: Card } = await hBad.moduleTree.load('settings/GlobalCards.tsx');
    inputByLabel(hBad.renderTree(Card), 'Seuil de confiance').props.onChange({ target: { value: badThreshold } });
    inputByLabel(hBad.renderTree(Card), 'Seuil de confiance').props.onBlur();
    await settle();
    assert.deepEqual(hBad.patchCalls, [], `« ${badThreshold} » n’est pas envoyé`);
    assert.deepEqual(
      alerts(hBad.renderHtml(Card)),
      ['Le seuil est un nombre de 0 à 1, par exemple 0,90'],
      badThreshold,
    );
  }

  for (const [typed, expected] of [
    ['0,8', 0.8],
    ['0.95', 0.95],
    ['1', 1],
    ['0', 0],
  ]) {
    harness.patchCalls.length = 0;
    inputByLabel(harness.renderTree(GlobalAutomationCard), 'Seuil de confiance').props.onChange({
      target: { value: typed },
    });
    inputByLabel(harness.renderTree(GlobalAutomationCard), 'Seuil de confiance').props.onBlur();
    await settle();
    assert.deepEqual(harness.patchCalls, [
      ['p1', { automationSettings: { threshold: expected } }],
      ['p2', { automationSettings: { threshold: expected } }],
    ]);
  }

  // 4. Lancement click sends `{ automationSettings: { launch } }` to all projects.
  harness.patchCalls.length = 0;
  radioButton(harness.renderTree(GlobalAutomationCard), 'Lancement', 'après ma validation').props.onClick();
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { automationSettings: { launch: 'validated' } }],
    ['p2', { automationSettings: { launch: 'validated' } }],
  ]);
});

test('« Extensions » globale : un interrupteur par extension, état mixte partiel, préservation des autres extensions et gestion du catalogue', async () => {
  const catalogExtensions = [
    { id: 'e1', name: 'Fichiers', kind: 'mcp', target: 'npx fichiers', description: '' },
    { id: 'e2', name: 'Outils', kind: 'skill', target: '~/skills', description: 'Skills maison', missing: true },
    { id: 'e3', name: 'Agenda', kind: 'mcp', target: 'npx agenda', description: '' },
  ];
  const projects = [
    // e1 enabled everywhere, e2 enabled only on p1, e3 enabled nowhere, plus custom-p3 kept untouched on p3.
    makeProject({ id: 'p1', name: 'Alpha', extensionIds: ['e1', 'e2'] }),
    makeProject({ id: 'p2', name: 'Beta', paused: true, extensionIds: ['e1'] }),
    makeProject({ id: 'p3', name: 'Gamma', extensionIds: ['custom-p3', 'e1'] }),
  ];

  const harness = createHarness({ projects, extensions: catalogExtensions });
  const { GlobalExtensionsCard } = await harness.moduleTree.load('settings/GlobalCards.tsx');
  const markup = harness.renderHtml(GlobalExtensionsCard);

  assert.deepEqual(extensionCheckbox(markup, 'Fichiers'), { checked: true, disabled: false });
  assert.deepEqual(extensionCheckbox(markup, 'Outils'), { checked: false, disabled: false });
  assert.deepEqual(extensionCheckbox(markup, 'Agenda'), { checked: false, disabled: false });
  assert.match(markup, /Dossier introuvable/);
  assert.match(markup, />Gérer le catalogue…</);
  // Only `e2` (Outils) is mixed across projects.
  assert.deepEqual(mixedNotes(markup), ['valeurs différentes selon les projets']);
  assert.doesNotMatch(markup, /data-stub="extensions-dialog"/);

  // Toggling mixed `e2` ON adds `e2` to every project without removing `e1` or `custom-p3`.
  const boxes = findAll(
    harness.renderTree(GlobalExtensionsCard),
    (node) => node.type === 'input' && node.props.type === 'checkbox',
  );
  boxes[1].props.onChange({ target: { checked: true } });
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { extensionIds: ['e1', 'e2'] }],
    ['p2', { extensionIds: ['e1', 'e2'] }],
    ['p3', { extensionIds: ['custom-p3', 'e1', 'e2'] }],
  ]);

  // Toggling shared `e1` OFF removes `e1` from every project while keeping each project's other extensions.
  harness.patchCalls.length = 0;
  findAll(
    harness.renderTree(GlobalExtensionsCard),
    (node) => node.type === 'input' && node.props.type === 'checkbox',
  )[0].props.onChange({ target: { checked: false } });
  await settle();
  assert.deepEqual(harness.patchCalls, [
    ['p1', { extensionIds: ['e2'] }],
    ['p2', { extensionIds: [] }],
    ['p3', { extensionIds: ['custom-p3'] }],
  ]);

  // Clicking « Gérer le catalogue… » opens ExtensionsDialog, and closing it hides it again.
  const [manageBtn] = findAll(
    harness.renderTree(GlobalExtensionsCard),
    (node) => node.type === 'button' && textMatches(node, 'Gérer le catalogue…'),
  );
  manageBtn.props.onClick();
  assert.match(harness.renderHtml(GlobalExtensionsCard), /data-stub="extensions-dialog"/);
  const [closeBtn] = findAll(
    harness.renderTree(GlobalExtensionsCard),
    (node) => node.type === 'button' && textMatches(node, 'Fermer'),
  );
  closeBtn.props.onClick();
  assert.doesNotMatch(harness.renderHtml(GlobalExtensionsCard), /data-stub="extensions-dialog"/);

  // Empty catalog shows the empty hint and « Configurer le catalogue… »; failed catalog refresh shows the error.
  const hEmpty = createHarness({
    projects,
    extensions: [],
    runEffects: true,
    refreshExtensions: async () => {
      throw new Error('Catalogue des extensions indisponible');
    },
  });
  const { GlobalExtensionsCard: EmptyCard } = await hEmpty.moduleTree.load('settings/GlobalCards.tsx');
  hEmpty.renderHtml(EmptyCard);
  await settle();
  const emptyMarkup = hEmpty.renderHtml(EmptyCard);
  assert.match(emptyMarkup, /Aucune fonctionnalité supplémentaire/);
  assert.match(emptyMarkup, />Configurer le catalogue…</);
  assert.deepEqual(alerts(emptyMarkup), ['Catalogue des extensions indisponible']);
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
  'à 1440 px, l’espace Réglages de « Tous les projets » affiche les trois panneaux, les six cartes globales et les mentions mixtes sans débordement',
  { skip: skipChrome },
  async () => {
    const harness = createHarness({
      projects: [
        makeProject({
          id: 'p1',
          name: 'Alpha',
          workspaceMode: 'isolated',
          autoPush: true,
          extensionIds: ['e1', 'e2'],
          planningSettings: {
            window: { start: '09:00', end: '18:00' },
            parallel: 2,
            notifyOnFailure: true,
            proposeSessionOnQuota: false,
          },
          automationSettings: {
            analysis: { onCreate: true, onDependencyDone: true, onDescriptionChange: false },
            threshold: 0.9,
            launch: 'auto',
          },
        }),
        makeProject({
          id: 'p2',
          name: 'Beta',
          paused: true,
          workspaceMode: 'shared',
          autoPush: false,
          extensionIds: ['e1'],
          sessionDefaults: { model: 'sonnet', mode: 'plan' },
          planningSettings: {
            window: { start: '08:30', end: '18:00' },
            parallel: 4,
            notifyOnFailure: false,
            proposeSessionOnQuota: false,
          },
          automationSettings: {
            analysis: { onCreate: false, onDependencyDone: true, onDescriptionChange: false },
            threshold: 0.85,
            launch: 'validated',
          },
        }),
      ],
      extensions: [
        { id: 'e1', name: 'fichiers', kind: 'mcp', target: 'npx fichiers', description: '' },
        { id: 'e2', name: 'skills-maison', kind: 'skill', target: '~/skills', description: 'Relecture' },
      ],
    });
    const { SettingsSpace } = await harness.moduleTree.load('settings/SettingsSpace.tsx');
    const markup = harness.renderHtml(SettingsSpace, { project: null });

    await browser.show(
      `<!doctype html><html><head><meta charset="utf-8"><style>${appCss}</style></head><body style="margin:0">` +
        `<div class="pane padded" style="height:900px;display:flex;flex-direction:column">` +
        `<div class="view-tab-panel">${markup}</div></div></body></html>`,
    );

    const layout = await browser.evaluate(`(() => {
      const side = document.querySelector('.settings-side').getBoundingClientRect();
      const globalCol = document.querySelector('.settings-column[aria-label="Réglages de tous les projets"]').getBoundingClientRect();
      const machineCol = document.querySelector('.settings-column[aria-label="Réglages de la machine"]').getBoundingClientRect();
      const globalIds = [
        'settings-global-sessions',
        'settings-global-commit',
        'settings-global-resolution',
        'settings-global-planning',
        'settings-global-automation',
        'settings-global-extensions',
      ];
      const cards = globalIds.map((id) => {
        const el = document.getElementById(id);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { id, left: Math.round(r.left), width: r.width, right: r.right };
      });
      const menuSections = [...document.querySelectorAll('.settings-menu-section')];
      const globalMenuTitle = menuSections[0]?.querySelector('h3')?.textContent;
      const globalMenuItems = [...(menuSections[0]?.querySelectorAll('.settings-menu-item') ?? [])].map((b) =>
        b.textContent.trim(),
      );
      const mixedStyles = [...document.querySelectorAll('.setting-mixed')].map((el) => getComputedStyle(el).fontStyle);
      // Multi-toggle mixed mention (in « Échec » and « Analyse »): aligned with toggle label text and not vertically stretched.
      const multiToggleControl = [...document.querySelectorAll('.setting-control')].find(
        (el) => el.querySelectorAll('.slack-toggle').length > 1 && el.querySelector('.setting-mixed'),
      );
      const firstToggle = multiToggleControl.querySelector('.slack-toggle');
      const toggleBox = firstToggle.querySelector('input[type="checkbox"]').getBoundingClientRect();
      const note = multiToggleControl.querySelector('.setting-mixed');
      const range = document.createRange();
      range.selectNodeContents(note);
      const noteTextRect = range.getClientRects()[0];
      return {
        threePanelsSideBySide:
          side.right <= globalCol.left + 0.5 &&
          globalCol.right <= machineCol.left + 0.5 &&
          Math.abs(side.top - globalCol.top) <= 0.5 &&
          Math.abs(globalCol.height - machineCol.height) <= 0.5,
        noHorizontalOverflow:
          document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth &&
          cards.every((c) => c !== null && c.right <= globalCol.right + 0.5 && c.width >= 300),
        cardCount: cards.filter(Boolean).length,
        masonryColumns: new Set(cards.filter(Boolean).map((c) => c.left)).size,
        globalMenuTitle,
        globalMenuItems,
        mixedCount: mixedStyles.length,
        allMixedItalic: mixedStyles.every((s) => s === 'italic'),
        multiToggleNoteAligned: Math.abs(noteTextRect.left - (toggleBox.right + 6)) <= 2,
        multiToggleNoteCompact: note.getBoundingClientRect().height < 24,
      };
    })()`);

    assert.equal(layout.threePanelsSideBySide, true, 'trois panneaux côte à côte à 1440 px');
    assert.equal(layout.noHorizontalOverflow, true, 'aucun débordement horizontal et cartes >= 300 px');
    assert.equal(layout.cardCount, 6);
    assert.equal(layout.masonryColumns, 2, 'les six cartes globales tiennent sur deux colonnes à 1440 px');
    assert.equal(layout.globalMenuTitle, 'Tous les projets');
    assert.deepEqual(layout.globalMenuItems, [
      'Sessions par défaut',
      'Commit et push',
      'Résolution des conflits',
      'Planification',
      'Automatisation',
      'Extensions',
    ]);
    assert.ok(layout.mixedCount >= 5);
    assert.equal(layout.allMixedItalic, true);
    assert.equal(
      layout.multiToggleNoteAligned,
      true,
      'la mention mixte d’un interrupteur groupé s’aligne sous son texte',
    );
    assert.equal(layout.multiToggleNoteCompact, true);
  },
);

test(
  'les interrupteurs de la carte « Extensions » globale gardent leur taille 26 × 15 px avec leur mention mixte à droite',
  { skip: skipChrome },
  async () => {
    const harness = createHarness({
      projects: [
        makeProject({ id: 'p1', extensionIds: ['e1', 'e2'] }),
        makeProject({ id: 'p2', paused: true, extensionIds: ['e1'] }),
      ],
      extensions: [
        { id: 'e1', name: 'navigateur-test', kind: 'mcp', target: 'echo', description: '' },
        {
          id: 'e2',
          name: 'skills-redaction',
          kind: 'skill',
          target: '/chemin/très/long/vers/un/dossier/de/skills/dédié/à/la/relecture',
          description: 'Relire et resserrer un texte court.',
          missing: false,
        },
      ],
    });
    const { GlobalExtensionsCard } = await harness.moduleTree.load('settings/GlobalCards.tsx');
    const cardMarkup = harness.renderHtml(GlobalExtensionsCard);

    await browser.show(
      `<!doctype html><html><head><meta charset="utf-8"><style>${appCss}</style></head><body style="margin:8px">` +
        `<section class="card settings-card" style="width:320px"><h3>Extensions</h3>${cardMarkup}</section></body></html>`,
    );

    const measured = await browser.evaluate(`(() => {
      const boxes = [...document.querySelectorAll('input[type=checkbox]')].map((input) => {
        const rect = input.getBoundingClientRect();
        return { width: rect.width, height: rect.height, right: rect.right };
      });
      const item = document.querySelectorAll('.project-extension-item')[1];
      const nameRect = item.querySelector('.project-extension-name').getBoundingClientRect();
      const note = item.querySelector('.setting-mixed');
      const range = document.createRange();
      range.selectNodeContents(note);
      const noteTextRect = range.getClientRects()[0];
      return {
        boxes,
        noteAlignedWithName: Math.abs(noteTextRect.left - nameRect.left) <= 1.5,
        noteBelowToggle: noteTextRect.top >= nameRect.bottom - 1,
      };
    })()`);

    assert.equal(measured.boxes.length, 2);
    for (const box of measured.boxes) {
      assert.equal(box.width, 26);
      assert.equal(box.height, 15);
    }
    assert.equal(measured.noteAlignedWithName, true, 'la mention mixte s’aligne sous le nom de l’extension');
    assert.equal(measured.noteBelowToggle, true, 'la mention mixte est sous la ligne de l’extension');
  },
);
