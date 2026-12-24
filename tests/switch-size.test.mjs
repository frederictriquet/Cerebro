import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { appCss as css } from './fixtures/app-css.mjs';
import { createTree, h } from './fixtures/component-harness.mjs';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-UI-1] A switch of Réglages (and of the Claude options of « Nouvelle session ») measures 26 × 15 px and sits on
// the first line of its text, which never runs under its knob. Measured in Chrome with the application's style sheets:
// no rule outside the switch's own may touch its width or its margin (the line of an extension did, and its box fell to
// its 2 px border, with the knob over the name). The line of an extension is the real component; the options of
// « Nouvelle session » are the markup of `NewSessionForm.tsx` (`.claude-launch-options`).

const extensions = [
  { id: 'e1', name: 'navigateur-test', kind: 'mcp', target: 'echo', description: '' },
  {
    id: 'e2',
    name: 'skills-redaction',
    kind: 'skill',
    target: '/chemin/très/long/vers/un/dossier/de/skills/dédié/à/la/relecture',
    description: 'Relire et resserrer un texte court, sans changer le fond.',
    missing: false,
  },
  { id: 'e3', name: 'skills-absents', kind: 'skill', target: '/dossier/disparu', description: '', missing: true },
];
const stubs = {
  'store.tsx': { useStore: () => ({ extensions, refreshExtensions: async () => {} }) },
  'ExtensionsDialog.tsx': {
    ExtensionsDialog: () => null,
    extensionBadgeLabel: (ext) => (ext.kind === 'skill' ? 'Skill' : 'MCP · stdio'),
    extensionTargetSummary: (ext) => ext.target,
  },
  // The icons are files of the bundler: the name of the agent stands for its label.
  'AgentLabel.tsx': { AgentLabel: ({ agent }) => h('span', null, agent) },
  'async-action.ts': { useAsyncAction: () => ({ run: async () => {}, busy: false, error: null, setError() {} }) },
  'settings/use-autosave.ts': { useProjectSave: () => ({ run: async () => {}, busy: false, error: null }) },
};
const tree = createTree(stubs);
const { ProjectExtensions } = await tree.load('settings/ProjectExtensions.tsx');
const { Setting } = await tree.load('settings/controls.tsx');

const html = (element) => renderToStaticMarkup(element);
const project = { id: 'p1', extensionIds: ['e2'] };
const toggle = (text, checked) =>
  h('label', { className: 'slack-toggle' }, h('input', { type: 'checkbox', defaultChecked: checked }), text);
const card = (width, ...children) =>
  `<section class="card settings-card" style="width:${width}px"><h2>Carte</h2>${children.join('')}</section>`;
const cards = (width) =>
  card(width, html(h(ProjectExtensions, { project }))) +
  card(
    width,
    html(
      h(
        Setting,
        { label: 'Analyse', error: null },
        toggle('à la création', true),
        toggle('quand une dépendance se termine', false),
      ),
    ),
  ) +
  `<div class="claude-launch-options" role="group" style="width:${width}px">
    <label><input type="checkbox" checked />Mode code</label>
    <label><input type="checkbox" />Claude in Chrome</label>
  </div>`;

const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0;padding:8px">${body}</body></html>`;

let browser = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skip === false) browser = await openPage({ width: 1000, height: 900 });
});
after(async () => {
  if (browser !== null) await browser.close();
});

// Every checkbox of the page: its size, and the text of its row that runs under it or under its knob.
const MEASURE = `(() => JSON.stringify([...document.querySelectorAll('input[type=checkbox]')].map((input) => {
  const box = input.getBoundingClientRect();
  const knobRight = box.left + (input.checked ? 13 : 2) + 11;
  const right = Math.max(box.right, knobRight);
  const holder = input.closest('label');
  const texts = [];
  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent.trim() === '') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.width > 0) texts.push(r);
  }
  const under = texts.some((r) => r.left < right - 0.5 && r.right > box.left + 0.5 && r.top < box.bottom && r.bottom > box.top);
  const first = texts[0];
  return {
    name: holder.textContent.trim().slice(0, 24),
    width: box.width,
    height: box.height,
    gap: first.left - box.right,
    off: (box.top + box.bottom) / 2 - (first.top + first.bottom) / 2,
    under,
  };
})))()`;

for (const width of [300, 360, 520]) {
  test(
    `every switch of a card measures 26 × 15 px and has its text at its right, in a card ${width} px wide`,
    { skip },
    async () => {
      await browser.show(page(cards(width)));
      const switches = JSON.parse(await browser.evaluate(MEASURE));
      assert.equal(switches.length, 3 + 2 + 2, 'three extensions, two analysis switches, two Claude options');
      for (const sw of switches) {
        assert.equal(sw.width, 26, `${sw.name} : largeur`);
        assert.equal(sw.height, 15, `${sw.name} : hauteur`);
        assert.equal(sw.under, false, `${sw.name} : le texte de la ligne ne passe pas sous l’interrupteur`);
        assert.ok(sw.gap >= 4, `${sw.name} : le texte commence à ${sw.gap} px de l’interrupteur`);
        assert.ok(
          Math.abs(sw.off) <= 2,
          `${sw.name} : l’interrupteur est à ${sw.off} px du milieu de la première ligne`,
        );
      }
    },
  );
}

test('the text of an extension that wraps stays in its column at the right of the switch', { skip }, async () => {
  await browser.show(page(card(300, html(h(ProjectExtensions, { project })))));
  const got = await browser.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.project-extension-toggle')];
    const row = rows[1];
    const box = row.querySelector('input').getBoundingClientRect();
    const target = row.querySelector('.project-extension-target').getBoundingClientRect();
    const name = row.querySelector('.project-extension-name').getBoundingClientRect();
    return { box: box.right, target: target.left, name: name.left, rowBottom: row.getBoundingClientRect().bottom, targetBottom: target.bottom, boxTop: box.top, nameTop: name.top };
  })()`);
  assert.ok(got.target >= got.box, 'la ligne qui passe à la suivante reste à droite de l’interrupteur');
  assert.ok(Math.abs(got.target - got.name) <= 1, 'sous le nom, pas sous l’interrupteur');
  assert.ok(got.targetBottom > got.nameTop + 20, 'le chemin passe bien sur une ligne en dessous du nom');
  assert.ok(Math.abs(got.boxTop + 7.5 - (got.nameTop + 9)) <= 4, 'et l’interrupteur reste sur la ligne du nom');
});
