import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, h } from './fixtures/component-harness.mjs';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-UI-6] A label and its control share the line, whatever the form: the label in its column, the control at its
// right. The control goes under its label only when it does not fit in the width that is left. Measured in Chrome with
// the application's style sheets and the real components (the setting of a card, the selector of agent, model and
// effort, the Slack panel); the field of the editor of the Agenda is its markup (`Field` in agenda/AgendaEditor.tsx).

const root = new URL('../web/src/', import.meta.url).pathname;
const sheets = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sheets(join(dir, entry.name)) : entry.name.endsWith('.css') ? [join(dir, entry.name)] : [],
  );
const css = [
  join(root, 'styles.css'),
  ...sheets(root)
    .filter((file) => file !== join(root, 'styles.css'))
    .sort(),
]
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');

const agents = [
  {
    agent: 'claude',
    available: true,
    models: [
      { value: 'opus', label: 'Opus', description: '', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { value: 'haiku', label: 'Haiku', description: '', efforts: ['low', 'medium'] },
    ],
  },
  { agent: 'codex', available: true, models: [] },
  { agent: 'grok', available: true, models: [] },
  { agent: 'gemini', available: true, models: [] },
];
const stubs = {
  'store.tsx': {
    useStore: () => ({
      refreshAgents: async () => {},
      agentsRefreshing: false,
      agentsRefreshError: null,
      watchAgents: () => () => {},
      agents,
    }),
  },
  // The icons are files of the bundler: the name of the agent stands for its label.
  'AgentLabel.tsx': { AgentLabel: ({ agent }) => h('span', null, agent) },
  'async-action.ts': { useAsyncAction: () => ({ run: async () => {}, busy: false, error: null, setError() {} }) },
  'settings/use-autosave.ts': {
    useDraft: (stored) => ({ draft: stored, setDraft() {}, leave() {} }),
    useProjectSave() {},
  },
};
const tree = createTree(stubs);
const { Setting } = await tree.load('settings/controls.tsx');
const { ChoiceGroup } = await tree.load('ChoiceGroup.tsx');
const { LlmSelector } = await tree.load('LlmSelector.tsx');
const { SlackWatchSettings, ToggleField } = await tree.load('SlackWatchSettings.tsx');

const html = (element) => renderToStaticMarkup(element);
const noop = () => {};
const group = (label, options, value = options[0]) =>
  h(ChoiceGroup, {
    compact: true,
    label,
    value,
    options: options.map((o) => ({ value: o, label: o })),
    onChange: noop,
  });
const toggle = (text) =>
  h('label', { className: 'slack-toggle' }, h('input', { type: 'checkbox', defaultChecked: true }), text);
const input = (width) => h('input', { className: 'threshold-field', style: { width }, defaultValue: '1' });

const settings = [
  h(
    Setting,
    { label: 'Lancement', error: null, key: 'launch' },
    group('Lancement', ['automatique', 'après ma validation']),
  ),
  h(Setting, { label: 'Parallèle', unit: 'sessions au plus', hint: 'Aide.', error: null, key: 'parallel' }, input(56)),
  h(
    Setting,
    { label: 'Dossier', hint: 'Aide.', error: null, key: 'folder' },
    group('Dossier', ['Worktree Git par conversation', 'Dossier du projet']),
  ),
  h(
    Setting,
    { label: 'Analyse', hint: 'Aide.', error: null, key: 'analysis' },
    toggle('à la création'),
    toggle('quand une dépendance se termine'),
    toggle('quand sa description change'),
  ),
  h(Setting, { label: 'Onglet', error: null, key: 'tab' }, toggle('épinglé'), toggle('en pause')),
  h(
    Setting,
    { label: 'Échec', error: null, key: 'failure' },
    toggle('me notifier'),
    toggle('quota atteint : proposer une nouvelle session'),
  ),
];
const selector = h(LlmSelector, {
  agents,
  value: { agent: 'claude', model: 'opus', effort: 'high' },
  onChange: noop,
});
const slack = h(SlackWatchSettings, {
  status: {
    enabled: false,
    watchEnabled: true,
    watchDeliveryLive: ['inject'],
    watchDeliveryEnded: ['dm'],
    watchIntervalSec: 30,
    watchTtlDays: 7,
    watchAfterPost: true,
    watchIncludeSelf: false,
  },
  save: noop,
  onError: noop,
});
const alerts = h(
  ToggleField,
  { label: 'Alertes' },
  toggle('Confirmations'),
  toggle('Fins de tour'),
  toggle('Messages des agents'),
);

const card = (width, ...children) =>
  `<section class="card settings-card" style="width:${width}px"><h2>Carte</h2>${children.map(html).join('')}</section>`;
// The field of the editor of the Agenda: its markup, around the real group of buttons.
const aeField = (label, control, hint = '') =>
  `<div class="ae-field"><span class="field-label">${label}</span><div class="ae-control">${control}</div>${hint}</div>`;
const editor = (width) =>
  `<aside class="space-inspector agenda-editor" style="width:${width}px">
    ${aeField('Nom', '<input aria-label="Nom" />')}
    ${aeField('Machine', '<span class="ae-value">Atelier</span>', '<span class="meta ae-hint">Un élément vit dans la base de la machine affichée.</span>')}
    ${aeField('Récurrence', html(group('Récurrence', ['Une fois', 'Quotidienne', 'Jours ouvrés', 'Hebdomadaire', 'Cron'])))}
    ${aeField('Fenêtre', html(group('Fenêtre', ['toute la journée', 'de … à …'])))}
    ${aeField('Exécution', html(group('Exécution', ['Nouvelle session', 'Session imposée'])) + '<ul class="ae-cases"><li>Occupée : l’exécution attend la fin du tour, 30 min au plus, puis passe au créneau suivant.</li></ul>')}
  </aside>`;

const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0;padding:8px">${body}</body></html>`;

// For every label (a `.field-label`, a `.slack-field-label`, a `.slack-deliveries-label`) with controls in its row:
// where the first control sits against the label, and whether the controls would fit at its right.
const AUDIT = `(() => {
  const INTERACTIVE = 'button, input, select, textarea, [role=radiogroup]';
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const rows = [];
  for (const label of document.querySelectorAll('.field-label, .slack-field-label, .slack-deliveries-label')) {
    if (!visible(label)) continue;
    const holder = label.parentElement;
    let row = holder;
    while (getComputedStyle(row).display === 'contents') row = row.parentElement;
    const controls = [...holder.children].filter((c) => c !== label && visible(c) && (c.matches(INTERACTIVE) || c.querySelector(INTERACTIVE) || c.matches('.ae-control')));
    if (controls.length === 0) continue;
    const labelBox = label.getBoundingClientRect();
    const first = controls[0].getBoundingClientRect();
    const style = getComputedStyle(row);
    const inner = row.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    // The width a control takes on one line: what it would take if nothing held it.
    const saved = controls.map((c) => c.getAttribute('style'));
    controls.forEach((c) => { c.style.width = 'max-content'; c.style.maxWidth = 'none'; c.style.flex = 'none'; });
    const natural = Math.max(...controls.map((c) => c.getBoundingClientRect().width));
    controls.forEach((c, i) => (saved[i] === null ? c.removeAttribute('style') : c.setAttribute('style', saved[i])));
    // The labels have a column of 100 px at most: a label that takes the whole line is not a wider column.
    const column = Math.min(labelBox.width, 100) + parseFloat(style.columnGap || 8);
    rows.push({
      // The text as drawn: the closed tip of a label that carries help is not part of its name.
      label: label.innerText.trim(),
      below: first.top >= labelBox.bottom - 2,
      fits: natural <= inner - column,
      left: Math.round(first.left),
    });
  }
  return rows;
})()`;

let browser = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skip === false) browser = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (browser !== null) await browser.close();
});

const measure = async (body) => {
  await browser.show(page(body));
  return Object.fromEntries((await browser.evaluate(AUDIT)).map((row) => [row.label, row]));
};

for (const width of [335, 427]) {
  test(`in a card of ${width} px, no label is above a control that would fit at its right`, { skip }, async () => {
    const rows = await measure(card(width, ...settings, selector, slack, alerts));
    const bad = Object.values(rows).filter((row) => row.below && row.fits);
    assert.deepEqual(bad, [], 'a label above a control that fits at its right');
    // The labels this test is about are all there.
    for (const label of [
      'Lancement',
      'Parallèle',
      'Dossier',
      'Analyse',
      'Échec',
      'Agent',
      'Modèle',
      'Effort',
      'Session active',
      'Session terminée',
      'Alertes',
    ]) {
      assert.ok(rows[label] !== undefined, label);
    }
  });
}

test(
  'in a card of 335 px a group of buttons that fits stays on the line of its label, one that does not goes under it',
  { skip },
  async () => {
    const rows = await measure(card(335, ...settings, selector));
    for (const label of ['Lancement', 'Parallèle', 'Agent', 'Modèle', 'Effort']) {
      assert.equal(rows[label].below, false, `${label} is on the line of its control`);
    }
    assert.equal(rows['Dossier'].below, true, 'the group of the folder is wider than what is left');
    assert.equal(rows['Dossier'].fits, false);
    // The controls of the rows of a card start at the same pixel.
    assert.equal(
      new Set(['Lancement', 'Parallèle', 'Agent', 'Modèle', 'Effort', 'Analyse', 'Échec'].map((l) => rows[l].left))
        .size,
      1,
    );
  },
);

test('in a narrow card the groups of the selector go under their label, and nothing overflows', { skip }, async () => {
  const rows = await measure(card(260, selector));
  assert.equal(rows['Agent'].below, true, 'four agents do not fit in what is left of 260 px');
  assert.equal(rows['Agent'].fits, false);
  assert.deepEqual(
    Object.values(rows).filter((row) => row.below && row.fits),
    [],
  );
});

test(
  'switches that go together are one under the other, beside the label whatever the length of their text',
  { skip },
  async () => {
    await browser.show(page(card(335, ...settings)));
    const boxes = await browser.evaluate(`(() => {
    const lines = [...document.querySelectorAll('.setting')];
    const of = (name) => lines.find((l) => l.querySelector('.field-label').innerText.trim() === name);
    return ['Analyse', 'Échec', 'Onglet'].map((name) => {
      const label = of(name).querySelector('.field-label').getBoundingClientRect();
      const toggles = [...of(name).querySelectorAll('.slack-toggle')].map((t) => t.getBoundingClientRect());
      return { name, labelTop: label.top, labelBottom: label.bottom, lefts: toggles.map((t) => Math.round(t.left)), tops: toggles.map((t) => t.top) };
    });
  })()`);
    for (const line of boxes) {
      assert.ok(line.tops[0] < line.labelBottom, `${line.name}: the first switch is on the line of the label`);
      assert.equal(new Set(line.lefts).size, 1, `${line.name}: the switches start at the same pixel`);
      assert.ok(line.tops[1] > line.tops[0], `${line.name}: the second switch is under the first`);
    }
  },
);

test(
  'in the editor of the Agenda, a field is a line, and a group that does not fit goes under its caption',
  { skip },
  async () => {
    const rows = await measure(editor(364));
    for (const label of ['Nom', 'Machine', 'Fenêtre', 'Exécution'])
      assert.equal(rows[label].below, false, `${label} is on its line`);
    assert.equal(rows['Récurrence'].below, true, 'five buttons do not fit in what is left of 364 px');
    assert.equal(rows['Récurrence'].fits, false);
    assert.deepEqual(
      Object.values(rows).filter((row) => row.below && row.fits),
      [],
    );
  },
);
