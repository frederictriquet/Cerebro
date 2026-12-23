import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithOxc } from 'vite';
import { createTree, h, HelpStub } from './fixtures/component-harness.mjs';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-UI-1] The help of a label: what explains how a thing works opens as a tip when its label is hovered or focused,
// is read through `aria-describedby`, is not clipped by a column that scrolls nor hidden behind a window, and stays
// written under its label on the phone. Measured in Chrome with the application's style sheets, the real `Help`
// component (its markup) and the real listeners of `help-tips.ts`.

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

const { Help } = await createTree().load('Help.tsx');
const tipsSource = readFileSync(join(root, 'help-tips.ts'), 'utf8');
const { code } = await transformWithOxc(tipsSource, join(root, 'help-tips.ts'));
const listeners = code.replace('export function installHelpTips', 'window.installHelpTips = function installHelpTips');

const TEXT = 'Évite la demande « Trust this folder » au lancement ou à la reprise.';
const help = (label, text = TEXT) => renderToStaticMarkup(h(Help, { text }, label));

const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>
   <body style="margin:0;padding:8px"><script>${listeners}\nwindow.stop = installHelpTips();</script>${body}</body></html>`;

let browser = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skip === false) browser = await openPage({ width: 1000, height: 600 });
});
after(async () => {
  if (browser !== null) await browser.close();
});

const wait = (ms) => `new Promise((resolve) => setTimeout(resolve, ${ms}))`;
const OPEN = `(() => { const tip = document.querySelector('.help-tip'); return tip.matches(':popover-open'); })()`;
const mouse = (type, selector = '.help') =>
  `document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('${type}', { bubbles: true, relatedTarget: document.body }))`;

test(
  'the label carries the help cursor, a dotted underline, a tab stop and its text through aria-describedby',
  { skip },
  async () => {
    await browser.show(page(`<p>${help('Trust')}</p>`));
    const got = await browser.evaluate(`(() => {
    const host = document.querySelector('.help');
    const tip = document.querySelector('.help-tip');
    const style = getComputedStyle(host);
    return {
      cursor: style.cursor,
      line: style.textDecorationLine,
      shape: style.textDecorationStyle,
      tabIndex: host.tabIndex,
      describedby: host.getAttribute('aria-describedby') === tip.id && tip.id !== '',
      text: tip.textContent,
      role: tip.getAttribute('role'),
      shown: getComputedStyle(tip).display,
    };
  })()`);
    assert.equal(got.cursor, 'help');
    assert.equal(got.line, 'underline');
    assert.equal(got.shape, 'dotted');
    assert.equal(got.tabIndex, 0);
    assert.equal(got.describedby, true);
    assert.equal(got.text, TEXT, 'le texte reste dans la page, pour les lecteurs d’écran');
    assert.equal(got.role, 'tooltip');
    assert.equal(got.shown, 'none', 'fermée : rien n’est écrit sous le libellé');
  },
);

test(
  'hovering the label opens the tip after a moment, leaving it closes it, moving onto the tip keeps it',
  { skip },
  async () => {
    await browser.show(page(`<p>${help('Trust')}</p>`));
    await browser.evaluate(mouse('mouseover'));
    assert.equal(await browser.evaluate(OPEN), false, 'pas encore : un survol de passage n’ouvre rien');
    await browser.evaluate(wait(400));
    assert.equal(await browser.evaluate(OPEN), true);
    await browser.evaluate(mouse('mouseout'));
    await browser.evaluate(
      `document.querySelector('.help-tip').dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }))`,
    );
    await browser.evaluate(wait(200));
    assert.equal(await browser.evaluate(OPEN), true, 'la souris passe de l’étiquette à la bulle : elle reste');
    await browser.evaluate(mouse('mouseout', '.help-tip'));
    await browser.evaluate(wait(300));
    assert.equal(await browser.evaluate(OPEN), false);
  },
);

test(
  'keyboard focus opens the tip at once, Escape closes it without closing the window around it',
  { skip },
  async () => {
    await browser.show(page(`<dialog id="d"><p>${help('Trust')}</p><button>Autre</button></dialog>`));
    await browser.evaluate(
      `document.getElementById('d').showModal(); window.escapes = 0; document.getElementById('d').addEventListener('keydown', (event) => { if (event.key === 'Escape') window.escapes += 1; })`,
    );
    await browser.evaluate(`document.querySelector('.help').focus()`);
    assert.equal(await browser.evaluate(OPEN), true, 'ouverte dès le focus, sans délai');
    const prevented = await browser.evaluate(
      `(() => { const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); document.querySelector('.help').dispatchEvent(event); return event.defaultPrevented; })()`,
    );
    assert.equal(await browser.evaluate(OPEN), false);
    assert.equal(prevented, true, 'la touche est prise : le navigateur ne ferme pas la fenêtre avec elle');
    assert.equal(await browser.evaluate('window.escapes'), 0, 'et la fenêtre ne la reçoit pas');
    assert.equal(await browser.evaluate('document.getElementById("d").open'), true, 'la fenêtre reste ouverte');
    await browser.evaluate(`document.querySelector('.help').blur(); document.querySelector('.help').focus()`);
    assert.equal(await browser.evaluate(OPEN), true);
    await browser.evaluate(`document.querySelector('button').focus()`);
    assert.equal(await browser.evaluate(OPEN), false, 'le focus qui part ferme la bulle');
  },
);

test('the tip of the last row of a column that scrolls is not clipped, and sits in the window', { skip }, async () => {
  const rows = Array.from({ length: 12 }, (_, i) => `<p style="margin:0 0 14px">Ligne ${i}</p>`).join('');
  await browser.show(
    page(
      `<div id="col" style="height:160px;overflow-y:auto;width:200px;margin-left:700px;border:1px solid #444">${rows}<p id="last" style="margin:0">${help('Dernier réglage')}</p></div>`,
    ),
  );
  await browser.evaluate(`document.getElementById('col').scrollTop = 99999`);
  await browser.evaluate(`document.querySelector('.help').focus()`);
  // The scroll event of the column arrives a frame after the focus: the tip is read once it has settled.
  await browser.evaluate(wait(150));
  const got = await browser.evaluate(`(() => {
    const tip = document.querySelector('.help-tip');
    const col = document.getElementById('col').getBoundingClientRect();
    const r = tip.getBoundingClientRect();
    const probe = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      open: tip.matches(':popover-open'),
      inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      beyondColumn: r.left < col.left || r.right > col.right || r.top < col.top || r.bottom > col.bottom,
      visible: tip.contains(probe),
    };
  })()`);
  assert.equal(got.open, true);
  assert.equal(got.inWindow, true, 'la bulle tient dans la fenêtre du navigateur');
  assert.equal(got.beyondColumn, true, 'elle dépasse la colonne : elle n’est pas dans son défilement');
  assert.equal(got.visible, true, 'et rien ne la recouvre ni ne la coupe');
});

test('the tip opens above a label at the bottom of the window and keeps to its right edge', { skip }, async () => {
  await browser.show(page(`<div style="position:fixed;right:8px;bottom:8px">${help('Réglage en bas à droite')}</div>`));
  await browser.evaluate(`document.querySelector('.help').focus()`);
  const got = await browser.evaluate(`(() => {
    const tip = document.querySelector('.help-tip').getBoundingClientRect();
    const host = document.querySelector('.help').getBoundingClientRect();
    return { above: tip.bottom <= host.top, inside: tip.right <= innerWidth - 8 + 0.5 && tip.left >= 8 - 0.5, width: tip.width };
  })()`);
  assert.equal(got.above, true, 'en bas de page, la bulle passe au-dessus');
  assert.equal(got.inside, true, 'et reste dans la fenêtre à droite');
  assert.ok(got.width <= 320, 'au plus 320 px');
});

test('inside a modal window the tip shows above the window', { skip }, async () => {
  await browser.show(page(`<dialog id="d" style="width:300px"><p>${help('Trust')}</p></dialog>`));
  await browser.evaluate(`document.getElementById('d').showModal(); document.querySelector('.help').focus()`);
  const visible = await browser.evaluate(`(() => {
    const r = document.querySelector('.help-tip').getBoundingClientRect();
    const probe = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return document.querySelector('.help-tip').contains(probe);
  })()`);
  assert.equal(visible, true);
});

test('on the phone the help stays written under its label, with no underline', { skip }, async () => {
  await browser.show(page(`<div class="m-app"><p>${help('Trust')}</p></div>`));
  const got = await browser.evaluate(`(() => {
    const host = document.querySelector('.help');
    const tip = document.querySelector('.help-tip');
    const style = getComputedStyle(tip);
    const r = tip.getBoundingClientRect();
    return { line: getComputedStyle(host).textDecorationLine, display: style.display, position: style.position, drawn: r.width > 0 && r.height > 0 };
  })()`);
  assert.equal(got.line, 'none');
  assert.equal(got.display, 'block');
  assert.equal(got.position, 'static');
  assert.equal(got.drawn, true);
});

test('the component draws the label, then its tip, linked by the id the label points to; the stub of the tests draws the same', () => {
  const props = { text: 'Un texte', className: 'wide' };
  const ids = (markup) => markup.replace(/(aria-describedby|id)="[^"]*"/g, '$1="x"');
  const real = renderToStaticMarkup(h(Help, props, 'Libellé'));
  assert.equal(
    ids(real),
    '<span class="help wide" data-help="true" tabindex="0" aria-describedby="x">Libellé' +
      '<span id="x" class="help-tip" role="tooltip" popover="manual">Un texte</span></span>',
  );
  assert.equal(ids(renderToStaticMarkup(h(HelpStub, props, 'Libellé'))), ids(real));
  const link = /aria-describedby="([^"]*)".*<span id="([^"]*)"/.exec(real);
  assert.equal(link[1], link[2]);
});

test('two labels of a page do not share the id of their tip', () => {
  const markup = renderToStaticMarkup(h('div', null, h(Help, { text: 'A' }, 'un'), h(Help, { text: 'B' }, 'deux')));
  const found = [...markup.matchAll(/aria-describedby="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(found.length, 2);
  assert.notEqual(found[0], found[1]);
});

test('no explanation is written as a paragraph in the settings, the pipeline or the git screen: it opens from a label', () => {
  const source = (path) => readFileSync(join(root, path), 'utf8');
  const files = readdirSync(join(root, 'settings'))
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => `settings/${name}`);
  for (const file of files) assert.doesNotMatch(source(file), /className="hint"/, `${file}: a help is a Help`);
  assert.doesNotMatch(source('pipeline/PipelineBoard.tsx'), /className="pl-rule"/);
  assert.doesNotMatch(source('pipeline/Pipeline.tsx'), /pl-sub2|pl-foot/);
  assert.doesNotMatch(source('worktrees/Worktrees.tsx'), /<p className="worktrees-explanation">\s*\{/);
});

test(
  'scrolling closes the tip, and moving to the next label opens its tip without waiting again',
  { skip },
  async () => {
    await browser.show(
      page(
        `<div id="col" style="height:60px;overflow-y:auto"><p style="margin:0 0 80px">${help('Premier', 'Texte un')}</p><p style="margin:0 0 80px">${help('Second', 'Texte deux')}</p></div>`,
      ),
    );
    const open = (index) => `document.querySelectorAll('.help-tip')[${index}].matches(':popover-open')`;
    const over = (index, from) =>
      `document.querySelectorAll('.help')[${index}].dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: ${from} }))`;
    await browser.evaluate(over(0, 'document.body'));
    await browser.evaluate(wait(400));
    assert.equal(await browser.evaluate(open(0)), true);
    // From one label to the next: no new delay of 250 ms.
    await browser.evaluate(
      `document.querySelectorAll('.help')[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.querySelectorAll('.help')[1] }))`,
    );
    await browser.evaluate(over(1, "document.querySelectorAll('.help')[0]"));
    await browser.evaluate(wait(60));
    assert.equal(await browser.evaluate(open(1)), true, 'le second libellé ouvre sa bulle tout de suite');
    assert.equal(await browser.evaluate(open(0)), false, 'et la première est fermée');
    await browser.evaluate(`document.getElementById('col').scrollTop = 40`);
    await browser.evaluate(wait(100));
    assert.equal(await browser.evaluate(open(1)), false, 'le défilement ferme la bulle : le libellé a bougé');
  },
);

test(
  'a label that the keyboard focus scrolls into view keeps its tip, and the tip follows the label when the column scrolls again',
  { skip },
  async () => {
    const rows = Array.from({ length: 12 }, (_, i) => `<p style="margin:0 0 14px">Ligne ${i}</p>`).join('');
    await browser.show(
      page(
        `<div id="col" style="height:160px;overflow-y:auto;width:200px;margin-left:700px">${rows}<p style="margin:0">${help('Dernier réglage')}</p></div>`,
      ),
    );
    const read = `(() => {
      const tip = document.querySelector('.help-tip');
      const label = document.querySelector('.help').getBoundingClientRect();
      const r = tip.getBoundingClientRect();
      return {
        open: tip.matches(':popover-open'),
        scrolled: document.getElementById('col').scrollTop,
        // Against the label: 6 px under it, or 6 px above it when the bottom of the window is too close.
        against: Math.abs(r.top - (label.bottom + 6)) <= 3 || Math.abs(label.top - 6 - r.bottom) <= 3,
        inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      };
    })()`;
    // The focus scrolls the column to the label; the scroll event of the column comes a frame later.
    await browser.evaluate(`document.querySelector('.help').focus()`);
    await browser.evaluate(wait(150));
    const focused = await browser.evaluate(read);
    assert.ok(focused.scrolled > 0, 'le focus a fait défiler la colonne jusqu’au libellé');
    assert.equal(focused.open, true, 'la bulle de ce libellé reste ouverte après le défilement du focus');
    assert.equal(focused.against, true, 'elle est contre le libellé là où il est maintenant');
    assert.equal(focused.inWindow, true);
    // The column scrolls back: the label moves, its tip goes with it.
    await browser.evaluate(`document.getElementById('col').scrollTop = 0`);
    await browser.evaluate(wait(150));
    const moved = await browser.evaluate(read);
    assert.equal(moved.open, true, 'un libellé qui garde le focus garde sa bulle quand la colonne défile');
    assert.equal(moved.against, true, 'et la bulle suit le libellé');
    assert.equal(moved.inWindow, true);
  },
);

test('the tip keeps to the left edge of the window as well', { skip }, async () => {
  await browser.show(page(`<div style="position:fixed;left:0;top:20px">${help('Réglage tout à gauche')}</div>`));
  await browser.evaluate(`document.querySelector('.help').focus()`);
  const left = await browser.evaluate(`document.querySelector('.help-tip').getBoundingClientRect().left`);
  assert.ok(left >= 7.5, `la bulle commence à ${left} px du bord`);
});

test('the page installs the listeners of the tips before it draws', () => {
  const main = readFileSync(join(root, 'main.tsx'), 'utf8');
  assert.match(main, /installHelpTips\(\);\s*createRoot\(/);
});
