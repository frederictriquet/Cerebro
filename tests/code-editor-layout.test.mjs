import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-UI-9] VS Code takes the place of a space: its frame fills all the room under its bar, at 1440 and 1920 px, with
// no margin around it (the frame had no height of its own and stayed at 150 px). Any other space keeps its margin. The
// style sheet is the application's, the markup the one of `ProjectView` and `CodeEditor`.

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');

let page = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skip === false) page = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (page !== null) await page.close();
});

const HEADER = 56;
const FOOTER = 24;

const frame = (width, height, content) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>
  <body style="margin:0"><div style="display:flex;flex-direction:column;width:${width}px;height:${height}px">
    <header style="flex:none;height:${HEADER}px">header</header>
    <div class="pane padded"><div class="view-tab-panel">${content}</div></div>
    <footer style="flex:none;height:${FOOTER}px">status</footer>
  </div></body></html>`;

const editor = `<div class="pane code-editor"><div class="code-editor-bar"><strong>Atelier</strong>
  <span class="meta path">/work/atelier</span><div class="row-actions"><button class="btn">Fermer</button></div></div>
  <iframe class="code-editor-frame" src="about:blank" title="VS Code"></iframe></div>`;

const MEASURE = `(() => {
  const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
  const pane = getComputedStyle(document.querySelector('.pane.padded'));
  const frame = document.querySelector('.code-editor-frame');
  return {
    frame: frame ? [rect('.code-editor-frame').width, rect('.code-editor-frame').height] : null,
    bar: document.querySelector('.code-editor-bar') ? rect('.code-editor-bar').height : null,
    padding: [pane.paddingTop, pane.paddingRight, pane.paddingBottom, pane.paddingLeft],
    scrolls: document.querySelector('.pane.padded').scrollHeight > document.querySelector('.pane.padded').clientHeight,
  };
})()`;

for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
]) {
  test(`VS Code fills all the room under its bar at ${width} px`, { skip }, async () => {
    await page.show(frame(width, height, editor));
    const measured = await page.evaluate(MEASURE);
    const room = height - HEADER - FOOTER - measured.bar;
    assert.ok(Math.abs(measured.frame[1] - room) <= 1, `frame ${measured.frame[1]} px high, ${room} px of room`);
    assert.ok(Math.abs(measured.frame[0] - width) <= 1, `frame ${measured.frame[0]} px wide, ${width} px of room`);
    assert.deepEqual(measured.padding, ['0px', '0px', '0px', '0px'], 'no margin around the editor');
    assert.equal(measured.scrolls, false, 'the space does not scroll');
  });
}

test('the other spaces keep their margin', { skip }, async () => {
  await page.show(frame(1440, 900, '<p>Tâches</p>'));
  const measured = await page.evaluate(MEASURE);
  assert.deepEqual(measured.padding, ['22px', '28px', '40px', '28px']);
});
