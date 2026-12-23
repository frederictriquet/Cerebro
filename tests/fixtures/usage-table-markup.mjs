import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import { moduleRunnerTransform, transformWithOxc } from 'vite';
import * as format from '../../web/src/format.ts';
import * as quotaCeiling from '../../web/src/frame/quota-ceiling.ts';
import * as rowOverflow from '../../web/src/frame/row-overflow.ts';
import * as usageSummaryModule from '../../web/src/frame/usage-summary.ts';
import { createTree } from './component-harness.mjs';

// The table « Comptes LLM » of the settings rendered in memory from the real component, for the tests that measure it
// in a browser. The accounts are invented, with the shape of real ones: two Claude accounts (the second with a longer
// identifier), a Codex that publishes its quotas only while it runs, a Grok of a team login, a Gemini with groups.

const NOW = Date.parse('2026-12-20T12:00:00Z');
const h = react.createElement;
const helpModule = await createTree().load('Help.tsx');

async function compile(name) {
  const url = new URL(`../../web/src/${name}.tsx`, import.meta.url);
  const source = await readFile(url, 'utf8');
  const { code } = await transformWithOxc(source, url.pathname, { jsx: { runtime: 'automatic' } });
  const transformed = await moduleRunnerTransform(code, null, url.pathname, source);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('__vite_ssr_import__', '__vite_ssr_exportName__', transformed.code);
  const exports = {};
  await execute(
    (id) => {
      const modules = {
        react,
        'react/jsx-runtime': jsx,
        './AgentLabel.tsx': {
          AgentLabel: ({ agent }) =>
            h('span', { className: 'agent-label' }, h('i', { className: 'agent-logo' }), agent),
          AgentLogo: () => h('i', { className: 'agent-logo' }),
        },
        './api.ts': {
          ApiError: class ApiError extends Error {},
          getUpdates: async () => [],
          getUsage: async () => [],
          setAutoUpdate: async () => ({}),
          startUpdate: async () => ({}),
        },
        './format.ts': format,
        './Help.tsx': helpModule,
        './frame/quota-ceiling.ts': quotaCeiling,
        './frame/row-overflow.ts': rowOverflow,
        './frame/usage-summary.ts': usageSummaryModule,
        './polling.tsx': { useNow: () => NOW, usePolling() {} },
        './settings/scheduler-api.ts': { loadScheduler: async () => ({ quotaPercent: 90 }) },
        './store.tsx': { useStore: () => ({ pipelineVersion: 0, connected: true }) },
      };
      assert.ok(Object.hasOwn(modules, id), `Import inattendu : ${id}`);
      return modules[id];
    },
    (exportName, get) => Object.defineProperty(exports, exportName, { get }),
  );
  return exports;
}

const at = (hours) => new Date(NOW + hours * 3_600_000).toISOString();
const windowOf = (label, percent, extra = {}) => ({ label, percent, resetsAt: null, minutes: null, ...extra });
const idle = { updating: false, checkedAt: null, lastRun: null, error: null };

export const sampleUsage = () => [
  {
    agent: 'claude',
    account: { id: null, label: 'camille.durand@example.test' },
    windows: [
      windowOf('5 h', 0, { minutes: 300, resetsAt: at(3) }),
      windowOf('Semaine', 78, { minutes: 10080, resetsAt: at(111) }),
      windowOf('Semaine Fable', 39, { minutes: 10080 }),
    ],
    error: null,
    auth: { loginExpiresAt: at(22 * 24 - 3), accessExpiresAt: null, renewedAt: null, error: null },
    updatedAt: null,
  },
  {
    agent: 'claude',
    account: { id: 'b', label: 'camille.durand.travail@example.test' },
    windows: [
      windowOf('5 h', 15, { minutes: 300, resetsAt: at(2) }),
      windowOf('Semaine', 80, { minutes: 10080, resetsAt: at(98) }),
    ],
    error: null,
    auth: { loginExpiresAt: at(17 * 24 + 21), accessExpiresAt: null, renewedAt: null, error: null },
    updatedAt: null,
  },
  {
    agent: 'codex',
    windows: [windowOf('Semaine', 0, { minutes: 10080 })],
    error: null,
    auth: { loginExpiresAt: null, accessExpiresAt: null, renewedAt: at(-150), error: null },
    updatedAt: at(-17 * 24),
  },
  {
    agent: 'grok',
    windows: [],
    error: "Compte d'équipe xAI : aucun quota publié (même /usage dans grok n'en affiche pas)",
    auth: { loginExpiresAt: null, accessExpiresAt: null, renewedAt: at(-4), error: null },
    updatedAt: null,
  },
  {
    agent: 'gemini',
    windows: [
      windowOf('Gemini 5 h', 0, { minutes: 300 }),
      windowOf('Gemini Semaine', 2, { minutes: 10080, resetsAt: at(5 * 24 + 21) }),
      windowOf('Claude/GPT 5 h', 0, { minutes: 300 }),
      windowOf('Claude/GPT Semaine', 0, { minutes: 10080 }),
    ],
    error: null,
    auth: null,
    updatedAt: null,
  },
];

export const sampleUpdates = () => [
  { agent: 'claude', installed: '2.1.357', latest: '2.1.357', available: false, auto: true, ...idle },
  { agent: 'codex', installed: '0.180.0', latest: '0.180.0', available: false, auto: false, ...idle },
  { agent: 'grok', installed: '1.0.116', latest: '1.0.116', available: false, auto: false, ...idle },
  { agent: 'gemini', installed: '1.6.3', latest: '1.6.3', available: false, auto: false, ...idle },
];

/** The markup of the table for the given accounts (the shape of the samples by default). */
export async function usageTableMarkup(usage = sampleUsage(), updates = sampleUpdates()) {
  const { UsageTable } = await compile('UsageGauges');
  const state = { usage, failed: false, ceiling: { percent: null, error: null }, updates, replaceUpdate() {} };
  return renderToStaticMarkup(h(UsageTable, { state }));
}
