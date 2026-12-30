import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';

// [SPEC-UI-1] The machine tabs at the head of the top bar: the local machine is always there, the machines of
// `remotes.json` follow it.
globalThis.window = { location: { hash: '' } };
let info = null;
let current = null;
let connected = true;
let delivered = false;
let sessions = [];
const stubs = {
  'api.ts': { getMachines: async () => info, wsUrl: () => 'ws://stub' },
  'notify.ts': {
    playAlert() {},
    readMuted: () => true,
    showAlertNotification() {},
    showFindingsNotification() {},
    showOwnerCallNotification() {},
  },
  'reconnectingSocket.ts': { openReconnectingSocket: () => ({ close() {} }) },
  'route.ts': { goMachine() {}, useMachine: () => current },
  'polling.tsx': {
    // Delivered once per render: the provider keeps it as its state, as after the first reading.
    usePolling: (_load, _every, { onData }) => {
      if (info !== null && !delivered) {
        delivered = true;
        onData(info);
      }
    },
  },
  'machine-data.ts': { applyEventsMessage: (data) => data, lastKnownData: () => null, rememberData() {} },
  'store.tsx': { useStore: () => ({ connected, sessions }) },
};
const { MachineSwitcher, MachineWatchProvider } = await createTree(stubs).load('MachineSwitcher.tsx');
const render = () => {
  delivered = false;
  return renderToStaticMarkup(h(MachineWatchProvider, null, h(MachineSwitcher)));
};
const version = { version: '1.0.0', commit: null };

test('the local machine is a tab of its own even when no other machine is known', () => {
  info = { local: { name: 'atelier', version }, remotes: [] };
  const html = render();
  assert.equal([...html.matchAll(/class="machine-pill/g)].length, 1);
  assert.match(html, /<nav class="machine-switcher" aria-label="Machines">/);
  assert.match(
    html,
    /<a class="machine-pill active" href="#\/" aria-current="page" title="atelier — en ligne — cette machine, Cerebro 1\.0\.0"><span class="machine-dot on" aria-hidden="true"><\/span><span class="machine-name">atelier<\/span><\/a>/,
  );
});

test('the machines of remotes.json follow the local one, and the shown one is marked', () => {
  info = {
    local: { name: 'atelier', version },
    remotes: [{ id: 'bureau', name: 'bureau', status: { compatibility: 'same', reachable: true, version } }],
  };
  const html = render();
  const names = [...html.matchAll(/<span class="machine-name">([^<]+)<\/span>/g)].map((match) => match[1]);
  assert.deepEqual(names, ['atelier', 'bureau']);
  assert.match(html, /<a class="machine-pill active" href="#\/"/);
  assert.match(html, /<a class="machine-pill" href="#\/m\/bureau\/"/);
  // Another machine that is not watched yet counts as offline; the shown one follows the connection.
  assert.match(html, /<span class="machine-dot" aria-hidden="true"><\/span><span class="machine-name">bureau/);
  connected = false;
  try {
    assert.match(render(), /<span class="machine-dot" aria-hidden="true"><\/span><span class="machine-name">atelier/);
  } finally {
    connected = true;
  }
  current = 'bureau';
  try {
    const remote = render();
    assert.match(remote, /<a class="machine-pill" href="#\/"/);
    assert.match(remote, /<a class="machine-pill active" href="#\/m\/bureau\/" aria-current="page"/);
  } finally {
    current = null;
  }
});

test('the shown machine carries no count of its own, the bell has it; its tooltip still tells it', () => {
  info = {
    local: { name: 'atelier', version },
    remotes: [{ id: 'bureau', name: 'bureau', status: { compatibility: 'same', reachable: true, version } }],
  };
  sessions = [{ status: 'waiting', attention: false, pendingFindings: 0 }];
  try {
    const local = render();
    assert.doesNotMatch(local, /machine-badge/);
    assert.match(local, /title="atelier — en ligne — cette machine, Cerebro 1\.0\.0 — 1 question, 1 à traiter"/);
    current = 'bureau';
    const remote = render();
    assert.doesNotMatch(remote, /machine-badge/);
    assert.match(remote, /title="bureau — en ligne — [^"]*— 1 question, 1 à traiter"/);
  } finally {
    sessions = [];
    current = null;
  }
});

test('nothing is drawn before the machines are known', () => {
  info = null;
  assert.equal(render(), '');
});

test('the top bar styles keep the machines in one group and drop the labels under 1700 px', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../web/src/frame/frame.css', import.meta.url), 'utf8');
  const group = css.match(/\.topbar \.machine-switcher \{[^}]*\}/s)?.[0] ?? '';
  assert.match(group, /border: 1px solid var\(--line\)/);
  assert.match(group, /overflow: hidden/);
  assert.match(css, /\.topbar \.machine-pill \+ \.machine-pill \{[^}]*border-left: 1px solid var\(--line\)/s);
  assert.match(css, /\.topbar \.machine-name \{\s*max-width: 18ch;/);
  assert.match(css, /@media \(max-width: 1680px\) \{\s*\.topbar-search-text \{\s*display: none;/);
  assert.match(
    css,
    /@media \(max-width: 1680px\) \{\s*\.statusbar \.planner:not\(\.failing\),\s*\.statusbar \.app-version \{\s*display: none;/,
  );
  assert.match(css, /\.gauge-bar\.high \.gauge-bar-value \{\s*color: var\(--danger\);/);
  assert.match(css, /\.gauge-bar\.warn \.gauge-bar-value \{\s*color: var\(--waiting\);/);
  assert.match(css, /@media \(max-width: 1680px\) \{\s*\.meeting-chip \.meeting-name \{\s*display: none;/);
  assert.match(css, /@media \(max-width: 1700px\) \{\s*\.topbar-label \{\s*display: none;/);
  assert.match(
    css,
    /@media \(max-width: 1700px\) \{\s*\.scope-tab:not\(\.active\):not\(\.scope-paused-button\) \.scope-tab-count \{\s*display: none;/,
  );
});
