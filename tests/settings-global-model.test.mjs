import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_AUTOMATION_SETTINGS,
  DEFAULT_COMMIT_SETTINGS,
  DEFAULT_RESOLUTION_SETTINGS,
  DEFAULT_SESSION_DEFAULTS,
} from '../shared/types.ts';
import { DEFAULT_PLANNING_SETTINGS } from '../shared/scheduler.ts';
import {
  commonExtension,
  commonLlm,
  commonMode,
  commonToggle,
  commonValue,
  extensionIdsFor,
  isSharedValue,
  MIXED,
  NONE,
} from '../web/src/settings/global-model.ts';

// [SPEC-UI-9] Unit tests for the pure global project settings model (`web/src/settings/global-model.ts`).

function makeProject(overrides = {}) {
  return {
    id: 'p1',
    name: 'Projet 1',
    path: '/work/p1',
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

test('commonValue : liste vide rend NONE sans appeler pick', () => {
  let called = false;
  const result = commonValue([], () => {
    called = true;
    return 'claude';
  });
  assert.equal(result, NONE);
  assert.equal(isSharedValue(result), false);
  assert.equal(called, false);
});

test('commonValue : tous les projets égaux (valeurs primitives, nulles, chaînes ou fenêtres horaires)', () => {
  const projects = [
    makeProject({
      id: 'p1',
      workspaceMode: 'shared',
      sessionDefaults: { model: null, prompt: 'none' },
      planningSettings: { window: { start: '09:00', end: '18:00' }, parallel: 3 },
    }),
    makeProject({
      id: 'p2',
      workspaceMode: 'shared',
      sessionDefaults: { model: null, prompt: 'none' },
      planningSettings: { window: { start: '09:00', end: '18:00' }, parallel: 3 },
    }),
    makeProject({
      id: 'p3',
      paused: true,
      workspaceMode: 'shared',
      sessionDefaults: { model: null, prompt: 'none' },
      planningSettings: { window: { start: '09:00', end: '18:00' }, parallel: 3 },
    }),
  ];

  assert.equal(
    commonValue(projects, (p) => p.workspaceMode),
    'shared',
  );
  assert.equal(
    commonValue(projects, (p) => p.sessionDefaults.model),
    null,
  );
  assert.equal(
    commonValue(projects, (p) => p.sessionDefaults.prompt),
    'none',
  );
  assert.notEqual(
    commonValue(projects, (p) => p.sessionDefaults.prompt),
    NONE,
  );
  assert.equal(
    commonValue(projects, (p) => p.planningSettings.parallel),
    3,
  );
  assert.deepEqual(
    commonValue(projects, (p) => p.planningSettings.window),
    { start: '09:00', end: '18:00' },
  );
  assert.equal(isSharedValue(commonValue(projects, (p) => p.sessionDefaults.model)), true);
});

test('commonValue : un seul projet différent suffit à rendre MIXED', () => {
  const projects = [
    makeProject({
      id: 'p1',
      commitSettings: { strategy: 'single' },
      planningSettings: { window: { start: '09:00', end: '18:00' } },
    }),
    makeProject({
      id: 'p2',
      commitSettings: { strategy: 'single' },
      planningSettings: { window: { start: '09:00', end: '18:00' } },
    }),
    makeProject({
      id: 'p3',
      commitSettings: { strategy: 'atomic' },
      planningSettings: { window: { start: '08:30', end: '18:00' } },
    }),
  ];

  const strategy = commonValue(projects, (p) => p.commitSettings.strategy);
  assert.equal(strategy, MIXED);
  assert.equal(isSharedValue(strategy), false);
  assert.equal(
    commonValue(projects, (p) => p.planningSettings.window),
    MIXED,
  );
});

test('commonValue : un projet en pause est inclus dans la comparaison', () => {
  const activeA = makeProject({ id: 'p1', paused: false, automationSettings: { launch: 'auto', threshold: 0.9 } });
  const activeB = makeProject({ id: 'p2', paused: false, automationSettings: { launch: 'auto', threshold: 0.9 } });
  const pausedDiff = makeProject({
    id: 'p3',
    paused: true,
    automationSettings: { launch: 'validated', threshold: 0.85 },
  });
  const pausedSame = makeProject({ id: 'p4', paused: true, automationSettings: { launch: 'auto', threshold: 0.9 } });

  assert.equal(
    commonValue([activeA, activeB, pausedDiff], (p) => p.automationSettings.launch),
    MIXED,
  );
  assert.equal(
    commonValue([activeA, activeB, pausedDiff], (p) => p.automationSettings.threshold),
    MIXED,
  );
  assert.equal(
    commonValue([activeA, activeB, pausedSame], (p) => p.automationSettings.launch),
    'auto',
  );
  assert.equal(
    commonValue([activeA, activeB, pausedSame], (p) => p.automationSettings.threshold),
    0.9,
  );
});

test('commonLlm et commonMode : chaque champ agent/modèle/effort peut être commun indépendamment des autres', () => {
  assert.deepEqual(
    commonLlm([], (p) => p.sessionDefaults),
    {
      agent: NONE,
      model: NONE,
      effort: NONE,
    },
  );
  assert.equal(
    commonMode([], (p) => p.sessionDefaults.mode),
    NONE,
  );

  const sameAgentAndEffort = [
    makeProject({ id: 'p1', sessionDefaults: { agent: 'claude', model: 'opus', effort: 'high', mode: 'default' } }),
    makeProject({
      id: 'p2',
      paused: true,
      sessionDefaults: { agent: 'claude', model: 'sonnet', effort: 'high', mode: 'auto' },
    }),
  ];
  assert.deepEqual(
    commonLlm(sameAgentAndEffort, (p) => p.sessionDefaults),
    {
      agent: 'claude',
      model: MIXED,
      effort: 'high',
    },
  );
  // Legacy `default` normalizes to `auto`, so both projects share `auto`.
  assert.equal(
    commonMode(sameAgentAndEffort, (p) => p.sessionDefaults.mode),
    'auto',
  );

  const onlyModelNullCommon = [
    makeProject({ id: 'p1', resolutionSettings: { agent: 'claude', model: null, effort: 'high', mode: 'auto' } }),
    makeProject({ id: 'p2', resolutionSettings: { agent: 'codex', model: null, effort: 'medium', mode: 'plan' } }),
  ];
  assert.deepEqual(
    commonLlm(onlyModelNullCommon, (p) => p.resolutionSettings),
    {
      agent: MIXED,
      model: null,
      effort: MIXED,
    },
  );
  assert.equal(
    commonMode(onlyModelNullCommon, (p) => p.resolutionSettings.mode),
    MIXED,
  );
});

test('commonToggle : vrai partout, faux partout, mixte (projet en pause compris) et liste vide', () => {
  assert.equal(
    commonToggle([], (p) => p.autoPush),
    NONE,
  );

  const allTrue = [makeProject({ id: 'p1', autoPush: true }), makeProject({ id: 'p2', paused: true, autoPush: true })];
  assert.equal(
    commonToggle(allTrue, (p) => p.autoPush),
    true,
  );

  const allFalse = [
    makeProject({ id: 'p1', autoPush: false }),
    makeProject({ id: 'p2', paused: true, autoPush: false }),
  ];
  assert.equal(
    commonToggle(allFalse, (p) => p.autoPush),
    false,
  );

  const pausedDisagrees = [
    makeProject({ id: 'p1', autoPush: true }),
    makeProject({ id: 'p2', autoPush: true }),
    makeProject({ id: 'p3', paused: true, autoPush: false }),
  ];
  assert.equal(
    commonToggle(pausedDisagrees, (p) => p.autoPush),
    MIXED,
  );
});

test('commonExtension : cochée partout, nulle part, chez une partie des projets, et liste vide', () => {
  assert.equal(commonExtension([], 'mcp-github'), NONE);

  const projects = [
    makeProject({ id: 'p1', extensionIds: ['mcp-github', 'skill-review'] }),
    makeProject({ id: 'p2', extensionIds: ['skill-doc', 'mcp-github'] }),
    makeProject({ id: 'p3', paused: true, extensionIds: ['mcp-github'] }),
  ];

  // Enabled in all three projects (paused included), even alongside different project-specific extensions.
  assert.equal(commonExtension(projects, 'mcp-github'), true);
  // Enabled in none of the projects.
  assert.equal(commonExtension(projects, 'mcp-linear'), false);
  // Enabled in only part of the projects.
  assert.equal(commonExtension(projects, 'skill-review'), MIXED);

  // If the paused project lacks an extension enabled on all active projects, the state is MIXED.
  const withoutOnPaused = [
    makeProject({ id: 'p1', extensionIds: ['mcp-github'] }),
    makeProject({ id: 'p2', extensionIds: ['mcp-github'] }),
    makeProject({ id: 'p3', paused: true, extensionIds: [] }),
  ];
  assert.equal(commonExtension(withoutOnPaused, 'mcp-github'), MIXED);
});

test('extensionIdsFor : active ou retire une extension par projet sans toucher aux autres ni muter le projet', () => {
  const original = ['mcp-github', 'skill-review'];
  const project = makeProject({ extensionIds: original });

  const added = extensionIdsFor(project, 'mcp-linear', true);
  assert.deepEqual(added, ['mcp-github', 'skill-review', 'mcp-linear']);
  assert.deepEqual(original, ['mcp-github', 'skill-review'], 'does not mutate project.extensionIds');

  const idempotentAdd = extensionIdsFor(project, 'mcp-github', true);
  assert.deepEqual(idempotentAdd, ['mcp-github', 'skill-review']);
  assert.notEqual(idempotentAdd, original, 'returns a fresh array');

  const removed = extensionIdsFor(project, 'mcp-github', false);
  assert.deepEqual(removed, ['skill-review']);
  assert.deepEqual(original, ['mcp-github', 'skill-review']);

  const idempotentRemove = extensionIdsFor(project, 'mcp-linear', false);
  assert.deepEqual(idempotentRemove, ['mcp-github', 'skill-review']);
  assert.notEqual(idempotentRemove, original);
});
