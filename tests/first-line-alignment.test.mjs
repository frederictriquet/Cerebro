import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-UI-1] « Alignement des premières lignes » : rien ne se centre sur un groupe ou un bloc de plusieurs lignes.
// Un nom s'aligne sur son premier élément, une case, un interrupteur, une icône ou une pastille sur la première ligne
// d'un texte qui passe à la ligne. Les feuilles de style sont celles de l'application, le balisage celui de ses
// composants ; la mesure se fait dans Chrome sans fenêtre : l'écart entre les milieux des premières lignes.

const CSS_FILES = [
  'styles.css',
  'settings/settings.css',
  'backlog/backlog.css',
  'backlog/inspector.css',
  'backlog/carte.css',
  'home/home.css',
  'mobile/mobile.css',
  'council.css',
];
const css = CSS_FILES.map((file) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8')).join('\n');

const LONG = 'et un texte assez long pour passer sur plusieurs lignes dans une colonne étroite de réglages';

// The vertical middle of the first line of text of an element, or of its box for a switch, a box, an icon or a dot.
const MEASURE = `(() => {
  const mark = (el) => /^(INPUT|SVG|IMG|I)$/i.test(el.tagName) || el.classList.contains('dot');
  const firstText = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim() !== '') return node;
    return null;
  };
  window.centre = (selector) => {
    const el = document.querySelector(selector);
    if (el === null) throw new Error('absent : ' + selector);
    if (mark(el)) {
      const box = el.getBoundingClientRect();
      return (box.top + box.bottom) / 2;
    }
    const node = firstText(el);
    if (node === null) throw new Error('sans texte : ' + selector);
    const start = node.textContent.search(/\\S/);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + 1);
    const rect = range.getClientRects()[0];
    return (rect.top + rect.bottom) / 2;
  };
  window.lines = (selector) => {
    const el = document.querySelector(selector);
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  };
  return true;
})()`;

// Each fixture lists the pairs of nodes whose first lines must be level, within 1.5 px.
const CASES = [
  {
    name: 'a setting: its label meets the first switch, and a switch meets the first line of its text',
    width: 360,
    html: `<section class="card settings-card" style="width:330px">
      <div class="setting" id="row"><span class="field-label" id="name">Analyse</span>
        <div class="setting-control">
          <label class="slack-toggle" id="first"><input type="checkbox" checked id="box1" />à la création</label>
          <label class="slack-toggle" id="second"><input type="checkbox" checked id="box2" />quand une dépendance se termine ${LONG}</label>
        </div></div></section>`,
    pairs: [
      ['#name', '#first'],
      ['#box1', '#first'],
      ['#box2', '#second'],
    ],
    wraps: ['#second'],
  },
  {
    name: 'a setting with a group of buttons: the label stays at the height of the text of the buttons',
    width: 360,
    html: `<section class="card settings-card" style="width:330px">
      <div class="setting"><span class="field-label" id="name">Création</span>
        <div class="setting-control"><div class="choice-group compact" role="radiogroup">
          <button type="button" role="radio" aria-checked="true" class="choice checked" id="button">proposer</button>
          <button type="button" role="radio" aria-checked="false" class="choice">créer seule</button>
        </div></div></div></section>`,
    pairs: [['#name', '#button']],
  },
  {
    name: 'a setting with a field and its unit: the label, the field and the unit share a baseline',
    width: 360,
    html: `<section class="card settings-card" style="width:330px">
      <div class="setting"><span class="field-label" id="name">Seuil</span>
        <div class="setting-control"><input class="threshold-field" value="0,90" id="field" /><span class="unit" id="unit">de 0 à 1</span></div></div></section>`,
    pairs: [
      ['#name', '#unit'],
      ['#unit', '#field'],
    ],
  },
  {
    name: 'a short text before a switch that wraps, in the same line of a setting: they meet on the first line',
    width: 360,
    html: `<section class="card settings-card" style="width:330px">
      <div class="setting"><span class="field-label">Délai</span>
        <div class="setting-control"><span class="unit" id="short">minutes</span>
          <label class="slack-toggle" style="flex:1 1 110px" id="toggle"><input type="checkbox" checked id="box" />puis ${LONG}</label></div></div></section>`,
    pairs: [
      ['#short', '#toggle'],
      ['#box', '#toggle'],
    ],
    wraps: ['#toggle'],
  },
  {
    name: 'a value of the inspector and the button that changes it share their first line',
    width: 360,
    html: `<dl class="insp-kv" style="width:330px"><dt id="key">Échéance</dt><dd><span id="value" style="flex:1 1 120px">sam. 9 janv. 2027 ${LONG}</span><button type="button" class="insp-link" id="edit">modifier</button></dd></dl>`,
    pairs: [
      ['#key', '#value'],
      ['#value', '#edit'],
    ],
    wraps: ['#value'],
  },
  {
    name: 'a key and its value in the inspector: the key meets the first line of a value that wraps',
    width: 360,
    html: `<dl class="insp-kv" style="width:330px"><dt id="key">Mode</dt><dd id="value">nouvelle session ${LONG}</dd></dl>`,
    pairs: [['#key', '#value']],
    wraps: ['#value'],
  },
  {
    name: 'the icon of a verdict meets the first line of its text',
    width: 360,
    html: `<div class="insp-vh" style="width:300px"><svg viewBox="0 0 15 15" id="icon"><circle cx="7.5" cy="7.5" r="6" fill="currentColor" /></svg>
      <span id="text">Décision humaine : 2 questions ${LONG}</span></div>`,
    pairs: [['#icon', '#text']],
    wraps: ['#text'],
  },
  {
    name: 'the cells of a table row meet on their first line',
    width: 360,
    html: `<table style="width:300px"><tr><td id="a">Page de paiement</td><td id="b">2 fichiers, 1 commit ${LONG}</td></tr></table>`,
    pairs: [['#a', '#b']],
    wraps: ['#b'],
  },
  {
    name: 'the badge of a watch of the home page meets the first line of its two-line text',
    width: 400,
    html: `<ul style="width:340px;padding:0;list-style:none"><li class="home-mini">
      <a class="home-watch-main"><span class="home-mini-text" id="title">Cartographier les sources</span><span class="meta">calendrier-outlook</span></a>
      <span class="pill status idle" id="badge">à intégrer</span></li></ul>`,
    pairs: [['#title', '#badge']],
  },
  {
    name: 'the legend of the map: the summary at the right meets the first line of the legend that wraps',
    width: 360,
    html: `<footer class="carte-legend" style="width:330px"><ul>
      <li id="item">autonome</li><li>humain</li><li>prérequis</li><li>en cours</li><li>en analyse</li><li>en attente</li><li>à valider</li><li>bloquante</li>
      </ul><span class="carte-summary" id="summary">Chemin critique : 8fa2 → 119f → 0425</span></footer>`,
    pairs: [['#item', '#summary']],
  },
  {
    name: 'the name of a lane meets the title of its first card (the lead is computed from the first card)',
    width: 600,
    html: `<div style="position:relative;width:560px;height:130px">
      <div class="carte-lane-head" style="top:0;left:0;width:130px;height:120px;--lead:13px"><span class="carte-lane-title" id="lane">Commandes en ligne</span></div>
      <button type="button" class="carte-card" style="left:140px;top:6px;width:300px;height:46px"><span class="carte-card-code">8fa2</span><span class="carte-card-title" id="card">Page de paiement</span><span class="carte-card-meta">en cours</span></button></div>`,
    pairs: [['#lane', '#card']],
  },
  {
    name: 'the box of the Council reading choice meets the first line of its text',
    width: 360,
    html: `<label class="council-read-project" style="width:300px"><input type="checkbox" id="box" /><span id="text">Laisser les conseillers lire le projet ${LONG}</span></label>`,
    pairs: [['#box', '#text']],
    wraps: ['#text'],
  },
  {
    name: 'a box of the phone view meets the first line of its text',
    width: 390,
    html: `<div style="width:330px"><label class="m-check"><input type="checkbox" id="box" /><span id="text">Push automatique ${LONG}</span></label></div>`,
    pairs: [['#box', '#text']],
    wraps: ['#text'],
  },
];

const CONTROL = {
  name: 'the measure sees a box centered on a text of several lines',
  width: 360,
  html: `<section class="card settings-card" style="width:330px"><label class="slack-toggle" style="align-items:center">
    <input type="checkbox" checked id="box" /><span id="text">quand une dépendance se termine ${LONG}</span></label></section>`,
};

let page = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;

before(async () => {
  if (skip === false) page = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (page !== null) await page.close();
});

const document_ = (html) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:8px">${html}</body></html>`;

for (const { name, html, pairs, wraps = [] } of CASES) {
  test(`first lines: ${name}`, { skip }, async () => {
    await page.show(document_(html));
    await page.evaluate(MEASURE);
    for (const selector of wraps) {
      assert.ok(
        (await page.evaluate(`lines(${JSON.stringify(selector)})`)) >= 2,
        `${selector} must wrap for the case to count`,
      );
    }
    for (const [a, b] of pairs) {
      const [first, second] = await page.evaluate(`[centre(${JSON.stringify(a)}), centre(${JSON.stringify(b)})]`);
      assert.ok(Math.abs(first - second) <= 1.5, `${a} and ${b}: ${Math.abs(first - second).toFixed(1)} px apart`);
    }
  });
}

test(`first lines: ${CONTROL.name}`, { skip }, async () => {
  await page.show(document_(CONTROL.html));
  await page.evaluate(MEASURE);
  assert.ok((await page.evaluate('lines("#text")')) >= 2);
  const [box, text] = await page.evaluate('[centre("#box"), centre("#text")]');
  assert.ok(
    Math.abs(box - text) > 5,
    `a centered box is ${Math.abs(box - text).toFixed(1)} px from the first line: the test would see it`,
  );
});
