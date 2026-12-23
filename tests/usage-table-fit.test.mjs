import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';
import { usageTableMarkup } from './fixtures/usage-table-markup.mjs';

// [SPEC-UI-9] The table « Comptes LLM » fits the card of the Machine column without a horizontal scroll bar, with
// accounts of the shape of real ones (two Claude accounts, a Codex that publishes its quotas while it runs, a Grok of a
// team login, a Gemini with groups). The state is one line, the rest is small grey text under the row. The style sheets
// are the application's, the markup the one of the component; the card widths are the ones measured in the settings
// at 1440 px (427), 1920 px (599), in the three panels of a 1280 px window (390) and on a 360 px phone (333).

const css = ['styles.css', 'settings/settings.css']
  .map((file) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8'))
  .join('\n');

let page = null;
let markup = '';
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  markup = await usageTableMarkup();
  if (skip === false) page = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (page !== null) await page.close();
});

const MEASURE = `(() => {
  const card = document.querySelector('section');
  const table = card.querySelector('table');
  const lines = [...card.querySelectorAll('.usage-state-line')];
  return {
    cardScrolls: card.scrollWidth > card.clientWidth,
    tableScrolls: table.scrollWidth > table.clientWidth,
    tableInside: table.getBoundingClientRect().right <= card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight) - 1 + 0.5,
    stateLines: lines.length,
    stateTall: lines.filter((line) => line.getBoundingClientRect().height > 20).length,
    extras: card.querySelectorAll('.usage-extras').length,
    said: card.querySelectorAll('.usage-said').length,
  };
})()`;

for (const [name, width, oneLine] of [
  ['1440 px', 427, true],
  ['1920 px', 599, true],
  ['the three panels of a 1280 px window', 390, true],
  ['a 360 px phone', 333, false],
]) {
  test(`« Comptes LLM » fits the card at ${name} without a horizontal scroll bar`, { skip }, async () => {
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0">
      <section class="card settings-card settings-card-wide" style="width:${width}px;margin:8px"><h3>Comptes LLM</h3>${markup}</section></body></html>`;
    await page.show(html);
    const measured = await page.evaluate(MEASURE);
    assert.equal(measured.cardScrolls, false, 'the card does not scroll sideways');
    assert.equal(measured.tableScrolls, false, 'the table does not scroll sideways');
    assert.equal(measured.tableInside, true, 'the table stays in the card');
    assert.equal(measured.stateLines, 4, 'a state line for the main account of each agent');
    if (oneLine) assert.equal(measured.stateTall, 0, 'the version and « à jour » share one line');
    assert.ok(measured.said >= 4 && measured.extras >= 2, 'the details sit under the rows');
  });
}
