import assert from 'node:assert/strict';
import { test } from 'node:test';

// Minimal sessionStorage, installed before the module reads it.
class MemoryStorage {
  #items = new Map();
  get length() {
    return this.#items.size;
  }
  key(index) {
    return [...this.#items.keys()][index] ?? null;
  }
  getItem(key) {
    return this.#items.has(key) ? this.#items.get(key) : null;
  }
  setItem(key, value) {
    this.#items.set(key, String(value));
  }
  removeItem(key) {
    this.#items.delete(key);
  }
}
globalThis.sessionStorage = new MemoryStorage();

const { cachedInventory, cacheInventory, forgetCachedCopies, GLOBAL_INVENTORY_PATH } =
  await import('../web/src/worktrees/inventory-cache.ts');
const { parseWorktreeInventory, withoutSharedTargets } = await import('../shared/worktrees.ts');
const { view: baseView } = await import('./fixtures/worktree-view.mjs');

const cleaned = (id, projectId) => ({
  id,
  path: `/tmp/${id}`,
  projectId,
  projectName: projectId ?? 'aucun',
  sessionId: null,
  sessionTitle: null,
  session: null,
  branch: null,
  removedAt: 1,
});
const inventory = (copies) => ({ worktrees: [], cleaned: copies, errors: [] });

test('un inventaire enregistré est relu depuis sessionStorage après un rechargement', async () => {
  cacheInventory('/m/reload', '/api/projects/p1/worktrees', inventory([cleaned('c1', 'p1')]));
  // A fresh module instance stands for the reloaded page: only sessionStorage survives.
  const reloaded = await import(`../web/src/worktrees/inventory-cache.ts?reload=${Date.now()}`);
  assert.deepEqual(reloaded.cachedInventory('/m/reload', '/api/projects/p1/worktrees', 'p1')?.cleaned, [
    cleaned('c1', 'p1'),
  ]);
});

test('un projet jamais visité part de sa part de l’inventaire global', () => {
  cacheInventory('/m/seed', GLOBAL_INVENTORY_PATH, inventory([cleaned('a', 'p1'), cleaned('b', 'p2')]));
  assert.deepEqual(cachedInventory('/m/seed', '/api/projects/p1/worktrees', 'p1')?.cleaned, [cleaned('a', 'p1')]);
  assert.deepEqual(cachedInventory('/m/seed', '/api/projects/p3/worktrees', 'p3'), {
    worktrees: [],
    cleaned: [],
    errors: [],
  });
  // Its own inventory, once known, takes precedence.
  cacheInventory('/m/seed', '/api/projects/p1/worktrees', inventory([]));
  assert.deepEqual(cachedInventory('/m/seed', '/api/projects/p1/worktrees', 'p1')?.cleaned, []);
});

test('sans inventaire connu, aucun contenu n’est inventé ; une autre machine ne partage rien', () => {
  assert.equal(cachedInventory('/m/empty', '/api/projects/p1/worktrees', 'p1'), null);
  cacheInventory('/m/one', GLOBAL_INVENTORY_PATH, inventory([cleaned('a', 'p1')]));
  assert.equal(cachedInventory('/m/two', '/api/projects/p1/worktrees', 'p1'), null);
});

test('oublier une copie la retire de toutes les portées de la machine, stockage compris', async () => {
  cacheInventory('/m/forget', GLOBAL_INVENTORY_PATH, inventory([cleaned('x', 'p1'), cleaned('y', 'p1')]));
  cacheInventory('/m/forget', '/api/projects/p1/worktrees', inventory([cleaned('x', 'p1')]));
  cacheInventory('/m/other', GLOBAL_INVENTORY_PATH, inventory([cleaned('x', 'p1')]));
  forgetCachedCopies('/m/forget', ['x']);
  assert.deepEqual(cachedInventory('/m/forget', GLOBAL_INVENTORY_PATH)?.cleaned, [cleaned('y', 'p1')]);
  assert.deepEqual(cachedInventory('/m/forget', '/api/projects/p1/worktrees', 'p1')?.cleaned, []);
  assert.equal(cachedInventory('/m/other', GLOBAL_INVENTORY_PATH)?.cleaned.length, 1);
  const reloaded = await import(`../web/src/worktrees/inventory-cache.ts?forget=${Date.now()}`);
  assert.deepEqual(reloaded.cachedInventory('/m/forget', '/api/projects/p1/worktrees', 'p1')?.cleaned, []);
});

test('un stockage indisponible ou corrompu retombe sur la mémoire', async () => {
  globalThis.sessionStorage.setItem('cerebro.worktrees:/m/bad|/api/worktrees', '{pas du json');
  assert.equal(cachedInventory('/m/bad', GLOBAL_INVENTORY_PATH), null);
  const saved = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    get length() {
      throw new Error('bloqué');
    },
    getItem() {
      throw new Error('bloqué');
    },
    setItem() {
      throw new Error('bloqué');
    },
  };
  try {
    cacheInventory('/m/blocked', GLOBAL_INVENTORY_PATH, inventory([cleaned('z', null)]));
    assert.equal(cachedInventory('/m/blocked', GLOBAL_INVENTORY_PATH)?.cleaned.length, 1);
    forgetCachedCopies('/m/blocked', ['z']);
    assert.equal(cachedInventory('/m/blocked', GLOBAL_INVENTORY_PATH)?.cleaned.length, 0);
  } finally {
    globalThis.sessionStorage = saved;
  }
});

// [SPEC-WS-2] The branches a repository offers as targets are listed once for all its copies (`repositories`), not in
// each view: 200 copies of one repository made an inventory of 4.6 MB, 4.5 of them these lists.
const COMMON = '/depot/.git';
const wireView = (n, over = {}) =>
  baseView({
    id: `copy-${n}`,
    path: `/copies/c${n}`,
    commonDir: COMMON,
    source: '/depot',
    targets: [],
    ignoredFiles: [],
    disposableIgnored: [],
    targetPath: '/depot',
    fingerprint: null,
    targetDirty: null,
    integrationNote: null,
    ...over,
  });
const TARGETS = [
  { branch: 'refs/heads/main', path: '/depot' },
  { branch: 'refs/heads/cerebro/c1', path: '/copies/c1' },
  { branch: 'refs/heads/cerebro/c2', path: '/copies/c2' },
];
const wire = (views, repositories) => ({
  worktrees: views,
  ...(repositories ? { repositories } : {}),
  cleaned: [],
  errors: [],
});

test('le validateur rend à chaque vue ses cibles, celles de son dépôt sans son propre dossier', () => {
  const parsed = parseWorktreeInventory(wire([wireView(1), wireView(2)], { [COMMON]: TARGETS }));
  assert.ok(parsed, 'inventaire valide');
  assert.deepEqual(
    parsed.worktrees.map((view) => view.targets.map((target) => target.path)),
    [
      ['/depot', '/copies/c2'],
      ['/depot', '/copies/c1'],
    ],
  );
});

test('une vue d’un autre dépôt, ou d’un ancien serveur sans `repositories`, garde ce qu’elle porte', () => {
  const own = [{ branch: 'refs/heads/x', path: '/x' }];
  const parsed = parseWorktreeInventory(
    wire(
      [
        wireView(1, { commonDir: '/ailleurs/.git', targets: own }),
        wireView(2, { commonDir: '/autre/.git' }),
        wireView(3, { targets: own }),
      ],
      {
        [COMMON]: TARGETS,
      },
    ),
  );
  assert.deepEqual(parsed.worktrees[0].targets, own, 'ses cibles en ligne priment');
  assert.deepEqual(parsed.worktrees[1].targets, [], 'dépôt absent de la liste : rien à ajouter');
  assert.deepEqual(parsed.worktrees[2].targets, own, 'vue du dépôt listé mais déjà munie de cibles : inchangée');
  const old = parseWorktreeInventory(wire([wireView(1, { targets: own })]));
  assert.deepEqual(old.worktrees[0].targets, own);
  assert.equal('repositories' in old, false);
});

test('le validateur refuse une liste de dépôts mal formée', () => {
  assert.equal(parseWorktreeInventory(wire([wireView(1)], { [COMMON]: [{ branch: 'refs/heads/main' }] })), null);
  assert.equal(parseWorktreeInventory(wire([wireView(1)], { [COMMON]: 'main' })), null);
});

test('withoutSharedTargets retire des vues les cibles que `repositories` porte, et le validateur les rend', () => {
  const parsed = parseWorktreeInventory(wire([wireView(1), wireView(2)], { [COMMON]: TARGETS }));
  const light = withoutSharedTargets(parsed);
  assert.deepEqual(
    light.worktrees.map((view) => view.targets),
    [[], []],
  );
  assert.equal(light.repositories, parsed.repositories);
  assert.deepEqual(parseWorktreeInventory(JSON.parse(JSON.stringify(light))), parsed);
  // Without the list, nothing is left out: a view would lose its targets for good.
  const own = [{ branch: 'refs/heads/x', path: '/x' }];
  const kept = withoutSharedTargets(parseWorktreeInventory(wire([wireView(1, { targets: own })])));
  assert.deepEqual(kept.worktrees[0].targets, own);
  const elsewhere = withoutSharedTargets({
    ...parsed,
    worktrees: [wireView(9, { commonDir: '/ailleurs/.git', targets: own })],
  });
  assert.deepEqual(elsewhere.worktrees[0].targets, own, 'a repository the list does not hold keeps its targets');
});

test('sessionStorage garde les cibles d’un dépôt une fois, et la page rechargée les retrouve', async () => {
  const views = Array.from({ length: 30 }, (_, i) => wireView(i + 1));
  const targets = views.map((view) => ({ branch: `refs/heads/${view.id}`, path: view.path }));
  const parsed = parseWorktreeInventory(wire(views, { [COMMON]: targets }));
  assert.equal(parsed.worktrees[0].targets.length, 29);
  cacheInventory('/m/size', GLOBAL_INVENTORY_PATH, parsed);
  const stored = sessionStorage.getItem('cerebro.worktrees:/m/size|/api/worktrees');
  // The path of a copy appears in its own view and in the list of its repository, not in the 29 other views.
  assert.equal(stored.split('"/copies/c7"').length - 1, 2);
  assert.equal(
    JSON.stringify(parsed).split('"/copies/c7"').length - 1,
    31,
    'the page holds it in the 29 other views too',
  );
  const reloaded = await import(`../web/src/worktrees/inventory-cache.ts?targets=${Date.now()}`);
  assert.deepEqual(
    reloaded.cachedInventory('/m/size', GLOBAL_INVENTORY_PATH)?.worktrees[0].targets,
    parsed.worktrees[0].targets,
  );
  // The share of one project keeps the list its views are rebuilt from.
  const share = cachedInventory('/m/size', '/api/projects/p1/worktrees', 'p1');
  assert.deepEqual(share.repositories, parsed.repositories);
});
