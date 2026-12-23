import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-UI-9] A long machine name is cut with « … » in the header of the Machine column and in the menu of the
// settings, the whole name stays in the tooltip, and the « enregistré automatiquement » pill stays whole: no
// horizontal scroll. The style sheets are the application's, the markup the one of SettingsSpace.

const css = ['styles.css', 'settings/settings.css']
  .map((file) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8'))
  .join('\n');
const settingsSpace = readFileSync(new URL('../web/src/settings/SettingsSpace.tsx', import.meta.url), 'utf8');

const NAME = 'Poste-atelier-boulangerie-principal-01.local';
const document_ = (
  title,
  width = 1300,
) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0">
  <div class="settings-space" style="width:${width}px">
    <div class="settings-grid">
      <div class="settings-side"><div class="settings-side-body"><nav class="settings-menu">
        <div class="settings-menu-section" style="width:200px"><h3 id="menu" title="${title}">${title}</h3></div></nav></div></div>
      <section class="settings-column"></section>
      <section class="settings-column"><header class="settings-column-head" id="head">
        <h2 id="title" title="${title}">${title}</h2>
        <p class="meta">S’applique à toutes les sessions de cette machine, quel que soit le projet.</p>
        <span class="pill ok settings-autosave" id="pill">enregistré automatiquement</span></header></section>
    </div>
  </div></body></html>`;

let page = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skip === false) page = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (page !== null) await page.close();
});

const MEASURE = `(() => {
  const box = (id) => document.getElementById(id).getBoundingClientRect();
  const el = (id) => document.getElementById(id);
  const head = box('head');
  const pill = el('pill');
  return {
    pillInside: box('pill').right <= head.right + 0.5,
    pillWhole: pill.scrollWidth <= pill.clientWidth + 0.5 && box('pill').height < 30,
    titleCut: el('title').scrollWidth > el('title').clientWidth,
    titleEllipsis: getComputedStyle(el('title')).textOverflow,
    titleOneLine: box('title').height < 24,
    menuCut: el('menu').scrollWidth > el('menu').clientWidth,
    scrolls: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth,
  };
})()`;

test('long machine name: cut with an ellipsis, the pill stays whole, nothing scrolls sideways', { skip }, async () => {
  await page.show(document_(`Machine · ${NAME}`));
  const measured = await page.evaluate(MEASURE);
  assert.equal(measured.titleCut, true, 'the title must be cut for the case to count');
  assert.equal(measured.titleEllipsis, 'ellipsis');
  assert.equal(measured.titleOneLine, true);
  assert.equal(measured.pillInside, true);
  assert.equal(measured.pillWhole, true);
  assert.equal(measured.menuCut, true);
  assert.equal(measured.scrolls, false);
});

test(
  'long machine name in a narrow column (stacked panels): cut, pill whole, nothing scrolls sideways',
  { skip },
  async () => {
    await page.show(document_(`Machine · ${NAME}`, 330));
    const measured = await page.evaluate(MEASURE);
    assert.equal(measured.titleCut, true, 'the title must be cut for the case to count');
    assert.equal(measured.titleOneLine, true);
    assert.equal(measured.pillInside, true);
    assert.equal(measured.pillWhole, true);
    assert.equal(measured.scrolls, false);
  },
);

test('short machine name: nothing is cut', { skip }, async () => {
  await page.show(document_('Machine · Atelier'));
  const measured = await page.evaluate(MEASURE);
  assert.equal(measured.titleCut, false);
  assert.equal(measured.menuCut, false);
  assert.equal(measured.pillWhole, true);
});

test('the headings of the settings carry the whole title as a tooltip', () => {
  // The columns open their help with the whole title first; the menu keeps the title as a `title`.
  for (const heading of [
    '<strong>{`Machine · ${machine}`}</strong>',
    '<strong>{projectTitle}</strong>',
    '<h3 title={title}>',
  ]) {
    assert.ok(settingsSpace.includes(heading), `${heading} is missing`);
  }
});
