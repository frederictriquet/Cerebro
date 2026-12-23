import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import * as react from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// The clocks of this zone change on 29 March and 25 October: a day is then 23 or 25 hours long.
process.env.TZ = 'Europe/Paris';

import { createTree } from './fixtures/component-harness.mjs';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';
import { actionEntries, paletteEntries, paletteSections, queryTokens } from '../web/src/palette/palette-model.ts';

// [SPEC-UI-11] [SPEC-UI-10] The palette and the window « Nouvelle session » as the mockup draws them, measured in Chrome
// with the application's style sheets: the bar with the title, the state of a row as a pill at the right edge, the
// counts, the match marked in the accent, the width of the window; the bar of « Nouvelle session » with the project and
// the machine, and the Claude options as switches on the line of their text.

const h = react.createElement;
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

const now = new Date(2026, 11, 20, 10, 0, 0).getTime();
const at = (day, hour) => new Date(2026, 11, day, hour, 0, 0).getTime();
const projects = [{ id: 'fournil', name: 'Fournil' }];
const session = (id, title, overrides = {}) => ({
  id,
  projectId: 'fournil',
  agent: 'claude',
  title,
  prompt: '',
  status: 'idle',
  attention: false,
  pendingFindings: 0,
  updatedAt: now - 60_000,
  ...overrides,
});
const task = (id, text, overrides = {}) => ({
  id,
  projectId: 'fournil',
  text,
  status: 'todo',
  epicId: 'saison',
  updatedAt: now - 60_000,
  ...overrides,
});
const input = {
  sessions: [
    session('a1b2', 'Étape 2 · Récurrence : règles et date de fin', {
      status: 'waiting',
      subtasks: { done: 2, total: 5 },
    }),
    session('c3d4', 'Récupérer les commandes du jour', { status: 'running' }),
  ],
  tasks: [
    task('d41f9', 'Récurrence : règles quotidienne et hebdomadaire', {
      status: 'started',
      triage: { subtasksDone: 2, subtasksTotal: 5 },
    }),
  ],
  epics: [{ id: 'saison', title: 'Agenda et tâches planifiées', projectId: 'fournil' }],
  projects,
  globalTasks: [],
  globalEpics: [],
  topics: [
    {
      id: 'tp1',
      title: 'Agenda et tâches planifiées',
      description: 'récurrence',
      keywords: [],
      status: 'active',
      projectId: 'fournil',
      followed: true,
      unseen: 0,
      items: 38,
      synthesis: JSON.stringify({
        text: 'Résumé',
        decisions: [
          {
            id: 'D6',
            date: '2026-12-10',
            statement: 'La session d’une tâche récurrente se choisit dans l’éditeur',
            itemIds: [],
          },
        ],
        questions: [],
        facts: [],
        actions: [],
      }),
      lastContributionAt: now - 3_600_000,
      updatedAt: now - 7_200_000,
    },
  ],
  events: [{ title: 'Revue des récurrences', start: at(21, 15), end: at(21, 16) }],
  now,
};

const tree = createTree();
const { PaletteView } = await tree.load('palette/PaletteView.tsx');
const palette = (query) => {
  const entries = paletteEntries(input);
  const actions = actionEntries(query, { projectId: 'fournil', projectName: 'Fournil' });
  const sections = paletteSections(entries, actions, query, 'all');
  return renderToStaticMarkup(
    h(PaletteView, {
      listId: 'p',
      query,
      filter: 'all',
      allTotal: sections.reduce((sum, section) => sum + section.total, 0),
      sections,
      tokens: queryTokens(query),
      active: 0,
      busy: false,
      feedback: null,
      notes: [],
      onQuery() {},
      onKeyDown() {},
      onFilter() {},
      onHover() {},
      onPick() {},
    }),
  );
};

// The markup of the window of « Nouvelle session » around the Claude options: the bar of `Modal` (agenda: `head`), the
// bar of NewSessionWindow, and the row of NewSessionForm (copied: the form needs the whole store).
const newSession = `<dialog class="modal" open style="position:static;margin:0">
  <div class="modal-body">
    <div class="modal-head"><h2>Nouvelle session</h2>
      <span class="window-head-project"><span class="window-head-swatch" style="background:#e5484d"></span>Fournil</span>
      <span class="window-head-machine">Atelier</span><kbd class="window-head-key">Échap</kbd></div>
    <form class="card new-session bare">
      <div class="tuning"><span class="field-label">Claude</span>
        <div class="claude-launch-options" role="group" aria-label="Options Claude pour cette session">
          <label><input type="checkbox" checked />Mode code</label>
          <label><input type="checkbox" />Claude in Chrome</label>
        </div>
      </div>
      <label class="block">Prompt<textarea rows="5"></textarea></label>
    </form>
  </div>
</dialog>`;

const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0;padding:8px">${body}</body></html>`;
const paletteWindow = (query) =>
  `<dialog class="modal palette" open style="position:static;margin:0">
     <div class="modal-body"><h2 class="sr-only">Palette de commandes</h2>${palette(query)}</div>
   </dialog>`;

const MEASURE_PALETTE = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const win = document.querySelector('dialog.palette');
  const head = win.querySelector('.palette-head');
  const rows = [...win.querySelectorAll('.palette-row')];
  const pills = [...win.querySelectorAll('.palette-tail.pill')];
  const mark = win.querySelector('.palette-title mark');
  const markStyle = getComputedStyle(mark);
  return {
    window: box(win),
    head: box(head),
    headTitle: head.querySelector('.palette-head-title').textContent,
    headNoteRight: box(head.querySelector('.palette-head-note')).right,
    headKbd: head.querySelector('kbd').textContent,
    sections: [...win.querySelectorAll('.palette-section')].map((s) => s.firstChild.textContent),
    counts: [...win.querySelectorAll('.palette-section .palette-count')].map((s) => s.textContent),
    filterCount: win.querySelector('.choice .palette-count')?.textContent,
    rowHeights: rows.map((r) => Math.round(r.getBoundingClientRect().height)),
    pills: pills.map((p) => ({ text: p.textContent, ...box(p), color: getComputedStyle(p).color })),
    markColor: markStyle.color,
    markWeight: markStyle.fontWeight,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    rowRight: rows.map((r) => box(r).right),
    metas: [...win.querySelectorAll('.palette-meta')].map((m) => m.textContent),
  };
})()`;

const MEASURE_WINDOW = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const textBottom = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.textContent.trim() === '') continue;
      const range = document.createRange(); range.selectNodeContents(n);
      return range.getBoundingClientRect().bottom;
    }
    return null;
  };
  const win = document.querySelector('dialog.modal');
  const head = win.querySelector('.modal-head');
  const labels = [...win.querySelectorAll('.claude-launch-options label')];
  const boxes = [...win.querySelectorAll('.claude-launch-options input')];
  const field = win.querySelector('.tuning > .field-label');
  return {
    window: box(win),
    head: box(head),
    headKey: box(head.querySelector('.window-head-key')),
    swatch: box(head.querySelector('.window-head-swatch')),
    headKids: [...head.children].map((c) => c.className || c.tagName),
    switches: boxes.map((b) => ({ ...box(b), appearance: getComputedStyle(b).appearance })),
    labels: labels.map((l) => ({ ...box(l), text: l.textContent.trim() })),
    centers: labels.map((label, i) => {
      const range = document.createRange();
      range.selectNodeContents(label.lastChild);
      const text = range.getBoundingClientRect();
      const mark = boxes[i].getBoundingClientRect();
      return { text: (text.top + text.bottom) / 2, mark: (mark.top + mark.bottom) / 2 };
    }),
    firstLineDelta: Math.round((textBottom(field) - textBottom(labels[0])) * 10) / 10,
    textarea: box(win.querySelector('textarea')),
  };
})()`;

let browser = null;
const skip = chromePath() === null ? 'Chrome est introuvable (définir CHROME_BIN)' : false;
before(async () => {
  if (skip === false) browser = await openPage({ width: 1440, height: 900 });
});
after(async () => {
  if (browser !== null) await browser.close();
});

test(
  'la palette : une barre « Palette ⌘K », les cinq groupes avec leur nombre, la fenêtre de 680 px',
  { skip },
  async () => {
    await browser.show(page(paletteWindow('récu')));
    const got = await browser.evaluate(MEASURE_PALETTE);
    assert.equal(got.window.width, 680, 'la fenêtre de la maquette : 676 px, arrondie à 680');
    assert.equal(got.headTitle, 'Palette');
    assert.match(got.headKbd, /^(⌘K|Ctrl\+K)$/);
    assert.equal(Math.round(got.head.height), 32, 'la barre : 32 px, filet compris');
    assert.equal(Math.round(got.head.width), 680 - 2, 'la barre prend toute la largeur de la fenêtre');
    assert.ok(
      Math.abs(got.headNoteRight - (got.window.right - 1 - 10)) <= 1,
      'la phrase à droite, au bord de la barre',
    );
    assert.deepEqual(got.sections, ['Sessions', 'Tâches', 'Topics', 'Agenda', 'Actions']);
    assert.deepEqual(got.counts, ['2', '1', '1', '1', '3']);
    assert.equal(got.filterCount, '8', '« Tout » porte le nombre de résultats');
  },
);

test(
  'la palette : l’état est une pastille de 18 px au bord droit, la frappe est marquée dans la couleur d’accent',
  { skip },
  async () => {
    await browser.show(page(paletteWindow('récu')));
    const got = await browser.evaluate(MEASURE_PALETTE);
    assert.deepEqual(
      got.pills.map((p) => p.text),
      ['en cours', 'à traiter', 'en cours', 'action'],
    );
    for (const pill of got.pills) assert.equal(Math.round(pill.height), 18, pill.text);
    const edge = got.rowRight[0] - 8;
    for (const pill of got.pills) assert.ok(Math.abs(pill.right - edge) <= 1, `${pill.text} au bord droit des lignes`);
    assert.notEqual(
      got.pills[0].color,
      got.pills[1].color,
      'l’attente et le travail en cours n’ont pas la même couleur',
    );
    assert.equal(got.markWeight, '650');
    assert.equal(got.markColor, 'rgb(122, 162, 247)', 'la couleur d’accent');
    assert.equal(got.accent, '#7aa2f7');
    assert.ok(
      got.rowHeights.every((height) => height >= 38 && height <= 48),
      got.rowHeights.join(' '),
    );
  },
);

test(
  'la palette : la seconde ligne dit le projet, l’agent et les étapes ; le code et l’epic ; la dernière décision',
  { skip },
  async () => {
    await browser.show(page(paletteWindow('récu')));
    const got = await browser.evaluate(MEASURE_PALETTE);
    assert.deepEqual(got.metas.slice(0, 5), [
      'Fournil · claude',
      'Fournil · claude · 2 sur 5 étapes',
      'd41f · Fournil · Agenda et tâches planifiées · 2 sur 5 étapes',
      'Fournil · décision D6 : La session d’une tâche récurrente se choisit dans l’éditeur',
      'Demain · 15:00–16:00',
    ]);
  },
);

test(
  '« Nouvelle session » : une barre de 36 px avec le projet, la machine et Échap au bord droit',
  { skip },
  async () => {
    await browser.show(page(newSession));
    const got = await browser.evaluate(MEASURE_WINDOW);
    assert.equal(Math.round(got.head.height), 36, 'la barre : 36 px, filet compris');
    assert.equal(Math.round(got.head.width), Math.round(got.window.width) - 2, 'toute la largeur de la fenêtre');
    assert.deepEqual(got.headKids, ['H2', 'window-head-project', 'window-head-machine', 'window-head-key']);
    assert.ok(
      Math.abs(got.headKey.right - (got.window.right - 1 - 16)) <= 1,
      'Échap au bord droit, dans la marge de 16 px',
    );
    assert.equal(Math.round(got.swatch.width), 7);
    assert.equal(Math.round(got.swatch.height), 7);
    assert.equal(Math.round(got.textarea.height), 112, 'le champ du prompt : 112 px');
  },
);

test(
  '« Nouvelle session » : les options Claude sont deux interrupteurs de 26 sur 15 px, l’un sous l’autre, le premier sur la ligne du libellé',
  { skip },
  async () => {
    await browser.show(page(newSession));
    const got = await browser.evaluate(MEASURE_WINDOW);
    for (const mark of got.switches) {
      assert.equal(mark.appearance, 'none', 'une case dessinée en interrupteur');
      assert.equal(Math.round(mark.width), 26);
      assert.equal(Math.round(mark.height), 15);
    }
    assert.ok(got.switches[1].top > got.switches[0].bottom - 1, 'le second sous le premier');
    assert.equal(Math.round(got.switches[1].left), Math.round(got.switches[0].left), 'au même bord gauche');
    assert.deepEqual(
      got.labels.map((label) => label.text),
      ['Mode code', 'Claude in Chrome'],
    );
    for (const { text, mark } of got.centers)
      assert.ok(Math.abs(text - mark) <= 1.5, `l’interrupteur au niveau de son texte : ${text} contre ${mark}`);
    assert.ok(
      Math.abs(got.firstLineDelta) <= 0.5,
      `le libellé « Claude » et « Mode code » sur la même ligne : ${got.firstLineDelta}`,
    );
  },
);
