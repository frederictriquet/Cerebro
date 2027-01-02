import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { WebSocketServer } from 'ws';
import { createTree } from './fixtures/component-harness.mjs';
import { MAX_IMAGE_BYTES } from '../shared/attachments.ts';
import { chromePath, openPage } from './fixtures/headless-chrome.mjs';

// [SPEC-BR-1] to [SPEC-BR-5] The floating widget in the real interface: web/src is built, served by
// a stand-in for the local machine that records what it receives, and driven in Chrome. The other machine, « autre », is
// the same server under `/m/autre`.

const root = mkdtempSync(join(tmpdir(), 'cerebro-bug-widget-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
mkdirSync(process.env.CEREBRO_DATA_DIR);
const { CerebroDatabase } = await import('../server/db.ts');
const db = new CerebroDatabase();
const project = db.createProject('Cerebro', root);
const session = db.createSession(
  {
    id: randomUUID(),
    projectId: project.id,
    agent: 'claude',
    mode: 'default',
    model: null,
    effort: null,
    prompt: 'Corriger',
    title: 'Signalements de bug',
    status: 'idle',
    agentSessionId: null,
  },
  'token',
);
const snapshot = JSON.stringify({
  type: 'snapshot',
  projects: [project],
  sessions: [session],
  tasks: [],
  epics: [],
  extensions: [],
  runEvents: true,
});

const TARGET = { project: { id: 'cerebro-local', name: 'Cerebro' }, error: null, sessionId: null, waiting: 0 };
const SENT = { sessionId: session.id, session: 'existing', delivered: true, resumeError: null };
/** What the stand-in answers to the routes of the widget, and what it received from the page. */
const machine = { target: null, reply: null, upload: null, received: [], targetReads: 0, held: null };
const reset = () => {
  machine.target = { ...TARGET, deliveryError: null };
  machine.reply = [201, SENT];
  machine.upload = null;
  machine.received = [];
  machine.targetReads = 0;
  machine.held = null;
};

const dist = join(root, 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const json = (status, value) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  const path = request.url.split('?')[0];
  if (request.method === 'POST')
    machine.received.push({ path: request.url, type: request.headers['content-type'], body });
  if (path === '/api/machines')
    return json(200, {
      local: { name: 'ici', version: null },
      remotes: [{ id: 'autre', name: 'autre', status: null }],
    });
  if (path === '/api/bug-reports') {
    if (request.method === 'POST') return json(...machine.reply);
    machine.targetReads += 1;
    await machine.held;
    return json(200, machine.target);
  }
  if (path === '/api/projects/cerebro-local/attachments') {
    if (machine.upload !== null) return json(...machine.upload);
    const count = machine.received.filter((entry) => entry.path === request.url).length;
    return json(201, { path: `/pieces/${count}.png` });
  }
  if (path.startsWith('/api/') || path.startsWith('/m/')) return json(404, { error: 'Route introuvable' });
  const file = extname(path) === '' ? 'index.html' : path.slice(1);
  try {
    const content = readFileSync(join(dist, file));
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    response.end(content);
  } catch {
    json(404, { error: file });
  }
});
const sockets = new WebSocketServer({ server });
sockets.on('connection', (socket, request) => {
  if (request.url.endsWith('/ws/events')) socket.send(snapshot);
});

const skip = chromePath() === null ? 'Chrome est introuvable' : false;
let browser = null;
let origin = '';
before(async () => {
  if (skip) return;
  await build({
    configFile: false,
    root: fileURLToPath(new URL('../web', import.meta.url)),
    plugins: [react()],
    define: { __CEREBRO_BUILD__: 'null' },
    build: { outDir: dist, emptyOutDir: true, minify: false },
    logLevel: 'error',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await openPage({
    width: 1440,
    height: 900,
    args: [
      // A name that is not a secure context.
      '--host-resolver-rules=MAP cerebro.test 127.0.0.1',
    ],
  });
});
after(async () => {
  await browser?.close();
  for (const socket of sockets.clients) socket.terminate();
  server.closeAllConnections();
  server.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const run = (expression) => browser.evaluate(expression);
async function until(expression, what, timeoutMs = 8_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await run(expression)) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`${what} — page : ${await run('document.body.innerText.slice(0, 1500)')}`);
}
const BUTTON = `document.querySelector('.bug-report-button')`;
const PANEL = `document.querySelector('.bug-report-panel')`;
const FIELD = `document.querySelector('.bug-report-panel textarea')`;
const button = (name) =>
  `[...document.querySelectorAll('.bug-report-panel button')].find((item) => item.textContent === ${JSON.stringify(name)})`;
const alerts = () =>
  run(`[...document.querySelectorAll('.bug-report-panel [role="alert"]')].map((item) => item.textContent)`);
const type = (text) => run(`(${FIELD}.focus(), document.execCommand('insertText', false, ${JSON.stringify(text)}))`);
const openPanel = async () => {
  await until(`${BUTTON} !== null`, 'the button is shown');
  await run(`${BUTTON}.click()`);
  await until(`document.activeElement === ${FIELD}`, 'the field takes the focus', 15_000);
};
const SHOT = `document.querySelector('.bug-report-shot')`;
const shotUploaded = () => until(`${SHOT}?.classList.contains('pending') === false`, 'the capture is uploaded');
const uploads = () => machine.received.filter(({ path }) => path.endsWith('/attachments'));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngSize = (body) => {
  assert.ok(body.subarray(0, 8).equals(PNG), 'a PNG');
  return [body.readUInt32BE(16), body.readUInt32BE(20)];
};
// A PNG of one pixel per call, handed to the page as a paste, a drop or a choice of files.
const FILES = `(names) => {
  const data = new DataTransfer();
  for (const name of names) data.items.add(new File([name], name, { type: name.endsWith('.txt') ? 'text/plain' : 'image/png' }));
  return data;
}`;
const paste = (name) =>
  run(
    `${FIELD}.dispatchEvent(new ClipboardEvent('paste', { clipboardData: (${FILES})(['${name}']), bubbles: true, cancelable: true }))`,
  );
const drop = (on, ...names) =>
  run(
    `${on}.dispatchEvent(new DragEvent('drop', { dataTransfer: (${FILES})(${JSON.stringify(names)}), bubbles: true, cancelable: true }))`,
  );
const pick = (...names) =>
  run(`(() => {
    const input = document.querySelector('.bug-report-panel input[type="file"]');
    input.files = (${FILES})(${JSON.stringify(names)}).files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
const uploaded = (count) =>
  until(
    `document.querySelectorAll('.bug-report-panel .attachment:not(.pending)').length === ${count}`,
    `${count} image(s) uploaded`,
  );
const reload = async () => browser.open(await run('location.href'));

test('[SPEC-BR-2] the switch shows and hides the button at once, and a reload keeps the choice', { skip }, async () => {
  reset();
  const SWITCH = `document.querySelector('#settings-machine-bugs input[type="checkbox"]')`;
  await browser.open(`${origin}/#/settings`);
  await until(`${SWITCH} !== null && ${BUTTON} !== null`, 'the card and, by default, the button');
  assert.equal(await run(`${SWITCH}.checked`), true);
  await openPanel();
  await run(`${SWITCH}.click()`);
  await until(`${BUTTON} === null && ${PANEL} === null`, 'the widget leaves at the click');
  await reload();
  await until(`${SWITCH}?.checked === false`, 'the switch is still off');
  assert.equal(await run(`${BUTTON} === null`), true, 'and the button still hidden');
  await run(`${SWITCH}.click()`);
  await until(`${BUTTON} !== null`, 'the widget is back at the click');
  assert.equal(await run(`${PANEL} === null`), true, 'with its panel closed');
  await reload();
  await until(`${SWITCH}?.checked === true && ${BUTTON} !== null`, 'and after a reload');
});

test('[SPEC-BR-1] the phone view has no widget', { skip }, async () => {
  reset();
  for (const path of ['/mobile', '/mobile/']) {
    await browser.open(origin + path);
    await until(`document.querySelector('#root').childElementCount > 0`, 'the phone view is drawn');
    assert.equal(await run(`${BUTTON} === null`), true, path);
  }
});

test(
  '[SPEC-BR-5] a report leaves for the local machine with its address, text and images while another is displayed',
  { skip },
  async () => {
    reset();
    await browser.open(`${origin}/?token=secret#/m/autre/git`);
    await openPanel();
    await shotUploaded();
    const address = `${origin}/#/m/autre/git`;
    assert.equal(await run(`document.querySelector('.bug-report-url').textContent`), address);
    assert.equal(await run(`${button('Envoyer')}.disabled`), true, 'nothing to send yet');
    await type('Bouton grisé');
    await paste('collee.png');
    await uploaded(1);
    await drop(`document.querySelector('.bug-report-panel h2')`, 'deposee.png', 'deposee-2.png');
    await uploaded(3);
    await pick('choisie.png');
    await uploaded(4);
    await run(
      `${FIELD}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))`,
    );
    await until(`${PANEL}.textContent.includes('Envoyé à la session')`, 'the panel says that the report left');

    const sent = machine.received.filter(({ path }) => /attachments|bug-reports/.test(path));
    assert.deepEqual(
      sent.map(({ path }) => path),
      [...Array(5).fill('/api/projects/cerebro-local/attachments'), '/api/bug-reports'],
    );
    assert.equal(sent[0].type, 'image/png');
    pngSize(sent[0].body);
    assert.deepEqual(
      sent.slice(1, 5).map(({ type, body }) => [type, body.toString()]),
      ['collee.png', 'deposee.png', 'deposee-2.png', 'choisie.png'].map((name) => ['image/png', name]),
    );
    const report = JSON.parse(sent[5].body);
    assert.equal(report.url, address);
    assert.equal(report.screenshot, '/pieces/1.png');
    assert.match(report.text, /^Bouton grisé \[Image #1\] /);
    assert.deepEqual(
      report.images.map(({ n }) => n),
      [1, 2, 3, 4],
    );
    for (const { n } of report.images) assert.ok(report.text.includes(`[Image #${n}]`), `token ${n} in the text`);
    assert.equal(new Set(report.images.map(({ path }) => path)).size, 4);
    assert.ok(!sent[5].body.includes('secret'), 'the token of the address stays out');

    assert.equal(await run(`${PANEL}.querySelector('a').getAttribute('href')`), `#/s/${session.id}`);
    await run(`${PANEL}.querySelector('a').click()`);
    await until(`location.hash === '#/s/${session.id}' && ${PANEL} === null`, 'the link opens the local session');
    // Not from the session: its terminal takes the focus when it connects.
    await run(`location.hash = '#/stats'`);
    await until(`document.querySelector('.session-screen') === null`, 'the session is left');
    await openPanel();
    assert.equal(await run(`${FIELD}.value`), '', 'the draft is gone');
    assert.equal(
      await run(`document.querySelector('.bug-report-url').textContent`),
      `${origin}/#/stats`,
      'and the next report has its own address',
    );
  },
);

test(
  '[SPEC-BR-4] a failure stays on screen and loses nothing: closed, reopened, on another machine, then sent',
  { skip },
  async () => {
    reset();
    machine.reply = [500, { error: 'Session de correction non ouverte : agent introuvable' }];
    await browser.open(`${origin}/#/git`);
    await openPanel();
    await shotUploaded();
    await type('Le diff est vide');
    await paste('capture.png');
    await uploaded(1);
    const draft = await run(`${FIELD}.value`);
    await run(`${button('Envoyer')}.click()`);
    const FAILURE = 'Rapport non envoyé : Session de correction non ouverte : agent introuvable';
    await until(`${PANEL}.textContent.includes(${JSON.stringify(FAILURE)})`, 'the failure is shown');
    const kept = async (when) => {
      assert.deepEqual(await alerts(), [FAILURE], when);
      assert.equal(await run(`${FIELD}.value`), draft, when);
      assert.equal(await run(`document.querySelectorAll('.bug-report-panel .attachment img').length`), 1, when);
      assert.equal(await run(`${SHOT} !== null`), true, when);
      assert.equal(uploads().length, 2, `${when}: no other capture`);
    };
    await kept('after the failure');

    await run(
      `${FIELD}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`,
    );
    await until(`${PANEL} === null && document.activeElement === ${BUTTON}`, 'Escape closes the panel');
    await run(`location.hash = '#/m/autre/stats'`);
    await until(`document.querySelector('.frame') !== null`, 'the other machine is displayed');
    await openPanel();
    await kept('reopened on another machine');
    assert.equal(
      await run(`document.querySelector('.bug-report-url').textContent`),
      `${origin}/#/git`,
      'the first address',
    );

    machine.reply = [201, { ...SENT, session: 'created', resumeError: 'conversation introuvable' }];
    await run(`${button('Envoyer')}.click()`);
    await until(`${PANEL}.textContent.includes('Nouvelle session ouverte')`, 'the second attempt leaves');
    assert.deepEqual(await alerts(), ['La session précédente n’a pas pu être reprise : conversation introuvable']);
    const last = JSON.parse(machine.received.at(-1).body);
    assert.deepEqual(last, {
      url: `${origin}/#/git`,
      text: draft,
      screenshot: '/pieces/1.png',
      images: [{ n: 1, path: '/pieces/2.png' }],
    });
  },
);

test(
  '[SPEC-BR-4] a refused image, a file that is no image and a text too long are told, the text stays',
  { skip },
  async () => {
    reset();
    await browser.open(`${origin}/#/git`);
    await openPanel();
    await shotUploaded();
    machine.upload = [413, { error: 'image de plus de 20 Mo' }];
    await type('Trop lourd');
    await paste('grosse.png');
    await until(`${PANEL}.textContent.includes('Image non envoyée : image de plus de 20 Mo')`, 'the refusal is shown');
    assert.equal((await run(`${FIELD}.value`)).trim(), 'Trop lourd');
    await drop(FIELD, 'notes.txt');
    await until(`${PANEL}.textContent.includes('Seules les images')`, 'the text file is refused');
    await type('x'.repeat(20_000));
    await until(`${PANEL}.textContent.includes('Texte trop long')`, 'the length is told');
    assert.equal(await run(`${button('Envoyer')}.disabled`), true);
    await run(`${button('Annuler')}.click()`);
    await until(`${PANEL} === null`, 'Annuler closes the panel');
    machine.upload = null;
    await openPanel();
    assert.deepEqual([await run(`${FIELD}.value`), await alerts()], ['', []], 'and drops the draft');
  },
);

test(
  '[SPEC-BR-6] without a Cerebro project the panel says so, captures nothing and cannot send',
  { skip },
  async () => {
    reset();
    machine.target = { ...TARGET, project: null, error: 'Aucun projet Cerebro sur cette machine', deliveryError: null };
    await browser.open(`${origin}/#/git`);
    while (machine.targetReads === 0) await new Promise((resolve) => setTimeout(resolve, 30));
    await run(`new Promise((resolve) => setTimeout(resolve, 100))`);
    await openPanel();
    assert.equal(await run(`${SHOT} === null`), true);
    await until(`${PANEL}.textContent.includes('Aucun projet Cerebro sur cette machine')`, 'the reason is shown');
    await type('Perdu');
    assert.equal(await run(`${button('Envoyer')}.disabled`), true);

    // Clicked before the machine has answered: the picture is taken, then has nowhere to go.
    let answer = () => {};
    machine.held = new Promise((resolve) => {
      answer = resolve;
    });
    await browser.open(`${origin}/#/stats`);
    await openPanel();
    assert.equal(await run(`${SHOT} !== null`), true, 'captured while the project is unknown');
    answer();
    await until(`${SHOT} === null`, 'the capture is not kept');
    await until(`${PANEL}.textContent.includes('Aucun projet Cerebro sur cette machine')`, 'the reason is shown');
    assert.deepEqual(await alerts(), ['Aucun projet Cerebro sur cette machine'], 'once');
    assert.equal(await run(`${button('Reprendre la capture')} === undefined`), true, 'nothing to capture for');
    assert.equal(uploads().length, 0);
  },
);

// The page in cyan, the widget in magenta, and a yellow mark in the corner beyond the widget, which proves that the
// picture reaches it.
const PAINT = `(() => {
  const under = document.createElement('div');
  under.style.cssText = 'position:fixed;inset:0;z-index:39;background:linear-gradient(rgb(255,255,0),rgb(255,255,0)) right bottom / 30px 30px no-repeat rgb(0,255,255)';
  const style = document.createElement('style');
  style.textContent = '.bug-report-button, .bug-report-panel { background: rgb(255,0,255) !important }';
  document.body.append(style);
  // Beside the widget, in the same stacking context: elsewhere it could cover the widget and hide it from the picture.
  document.querySelector('.bug-report').before(under);
})()`;
/** Share of the picture in cyan, and number of pixels in magenta and in yellow. */
const colours = () =>
  run(`(async () => {
    const image = await createImageBitmap(await (await fetch(${SHOT}.querySelector('img').src)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let cyan = 0;
    let magenta = 0;
    let yellow = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 60 && data[i + 1] > 200 && data[i + 2] > 200) cyan += 1;
      if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] > 200) magenta += 1;
      if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] < 60) yellow += 1;
    }
    return { cyan: cyan / (data.length / 4), magenta, yellow };
  })()`);
/** Counts the calls to the capture of the browser, the one that asks for a permission. */
const watchPermission = () =>
  run(`void (window.asked = 0, navigator.mediaDevices.getDisplayMedia = async () => {
    window.asked += 1;
    throw new DOMException('Permission denied', 'NotAllowedError');
  })`);
/** Makes the drawing of the page fail: its image is refused by the browser. */
const breakDrawing = () => run(`void (XMLSerializer.prototype.serializeToString = () => '<svg')`);

test(
  '[SPEC-BR-3] the capture asks for no permission, shows the page without the widget, is replaced, kept, then removed',
  { skip },
  async () => {
    reset();
    await browser.open(`${origin}/#/git`);
    await until(`${BUTTON} !== null`, 'the button is shown');
    await run(PAINT);
    await watchPermission();
    await run(`void (window.nativeSerialize = XMLSerializer.prototype.serializeToString)`);
    assert.equal(
      await run(`(() => {
        const box = ${BUTTON}.getBoundingClientRect();
        return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2).closest('.bug-report') !== null;
      })()`),
      true,
      'the widget is over the square',
    );
    await openPanel();
    await shotUploaded();
    assert.deepEqual(await alerts(), []);
    assert.deepEqual(pngSize(uploads()[0].body), [1440, 900], 'the whole page');
    const first = await colours();
    assert.equal(first.magenta, 0, 'no widget on the picture');
    assert.ok(first.yellow > 800, `the corner of the widget is on it: ${first.yellow}`);
    assert.ok(first.cyan > 0.99, `the page is on it, whole: ${first.cyan}`);

    await run(`location.hash = '#/stats'`);
    await run(`${button('Reprendre la capture')}.click()`);
    await until(`${SHOT}?.classList.contains('pending') === false`, 'the capture is uploaded');
    for (const end = Date.now() + 8_000; uploads().length < 2 && Date.now() < end;)
      await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(uploads().length, 2);
    await shotUploaded();
    const second = await colours();
    assert.ok(second.yellow > 800, `the corner again: ${second.yellow}`);
    assert.equal(second.magenta, 0, 'the open panel is not on the picture either');
    assert.equal(await run(`document.querySelectorAll('.bug-report-shot').length`), 1);
    assert.equal(await run(`document.querySelector('.bug-report-url').textContent`), `${origin}/#/git`);

    await breakDrawing();
    await run(`${button('Reprendre la capture')}.click()`);
    await until(`${PANEL}.textContent.includes('La précédente reste jointe.')`, 'the failure is told');
    await run(`void (XMLSerializer.prototype.serializeToString = window.nativeSerialize)`);
    await type('Avec capture');
    await run(`${button('Envoyer')}.click()`);
    await until(`${PANEL}.textContent.includes('Envoyé à la session')`, 'the report leaves');
    assert.equal(JSON.parse(machine.received.at(-1).body).screenshot, '/pieces/2.png');

    await run(`${button('Fermer')}.click()`);
    await until(`${PANEL} === null`, 'the panel is closed');
    await openPanel();
    await shotUploaded();
    await run(`${button('Retirer')}.click()`);
    await until(`${SHOT} === null`, 'the capture is removed');
    await type('Sans capture');
    await run(`${button('Envoyer')}.click()`);
    await until(`${PANEL}.textContent.includes('Envoyé à la session')`, 'the report leaves without it');
    assert.equal(JSON.parse(machine.received.at(-1).body).screenshot, null);
    assert.equal(await run('asked'), 0, 'the browser was never asked for a permission');
  },
);

// What a copy of the page loses unless it is carried over, each in its place and its colour.
const STATE = `(async () => {
  const style = document.createElement('style');
  style.textContent = '.state-edge { --edge: rgb(255,0,0); border: 1px solid var(--edge); border-bottom-width: 20px }';
  const page = document.createElement('div');
  page.style.cssText = 'position:fixed;inset:0;z-index:39;background:rgb(0,0,0);--accent:rgb(0,0,255)';
  const at = (left) => 'position:absolute;top:0;left:' + left + 'px;width:100px;height:100px;margin:0;';
  page.innerHTML =
    '<div id="scrolled" style="' + at(0) + 'overflow:auto"><p style="position:sticky;top:0;height:20px;margin:0;background:rgb(255,255,0)"></p>' +
    '<div style="height:300px;background:rgb(255,0,0)"></div><div style="height:300px;background:rgb(0,255,0)"></div></div>' +
    '<input id="ticked" type="checkbox" style="' + at(100) + '"><div class="state-edge" style="' + at(200) + '"></div>' +
    '<textarea id="typed" style="' + at(300) + 'border:0;padding:0;background:#000;color:rgb(0,255,255);font:100px/100px monospace"></textarea>' +
    '<img id="inside" style="' + at(400) + '"><iframe title="Éditeur" style="' + at(500) + 'border:0;background:#fff" srcdoc="<body>"></iframe>' +
    '<i style="' + at(600) + '"></i>';
  document.body.append(style);
  document.querySelector('.bug-report').before(page);
  document.querySelector('#scrolled').scrollTop = 400;
  document.querySelector('#ticked').checked = true;
  document.querySelector('#typed').value = '█';
  page.querySelector('i').textContent = 'a' + String.fromCharCode(27, 0xd800);
  const canvas = new OffscreenCanvas(10, 10);
  const context = canvas.getContext('2d');
  context.fillStyle = 'rgb(255,0,255)';
  context.fillRect(0, 0, 10, 10);
  const image = document.querySelector('#inside');
  image.src = URL.createObjectURL(await canvas.convertToBlob());
  await image.decode();
})()`;
const pixel = (x, y) =>
  run(`(async () => {
    const image = await createImageBitmap(await (await fetch(${SHOT}.querySelector('img').src)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(${x}, ${y}, 1, 1).data].slice(0, 3).join();
  })()`);

test('[SPEC-BR-3] the capture keeps what is scrolled, typed, ticked and shown', { skip }, async () => {
  reset();
  await browser.open(`${origin}/#/git`);
  await until(`${BUTTON} !== null`, 'the button is shown');
  await run(STATE);
  const before = await run(`document.querySelector('#scrolled').innerHTML`);
  await openPanel();
  await shotUploaded();
  assert.deepEqual(await alerts(), [], 'the characters that XML refuses are not fatal');
  const seen = {
    header: await pixel(40, 10),
    scrolled: await pixel(40, 60),
    ticked: await pixel(110, 90),
    edge: await pixel(250, 90),
    typed: await pixel(320, 50),
    image: await pixel(450, 50),
    frame: await pixel(590, 90),
  };
  assert.deepEqual(seen, {
    header: '255,255,0',
    scrolled: '0,255,0',
    ticked: '0,0,255',
    edge: '255,0,0',
    typed: '0,255,255',
    image: '255,0,255',
    // The content of a frame cannot be read: a sentence takes its place.
    frame: '0,0,0',
  });
  assert.equal(await run(`document.querySelector('#scrolled').innerHTML`), before, 'the page itself is left as it was');
  assert.equal(await run(`document.querySelector('#scrolled').scrollTop`), 400);
});

test('[SPEC-BR-3] a capture that failed is told, and the report leaves without it', { skip }, async () => {
  const cases = [
    {
      name: 'drawing',
      prepare: breakDrawing,
      message:
        'Capture échouée : le navigateur n’a pas pu dessiner la page. Reprends-la, ou colle ou choisis une image.',
    },
    {
      name: 'upload',
      prepare: () => (machine.upload = [500, { error: 'disque plein' }]),
      message: 'Capture échouée : disque plein. Reprends-la, ou colle ou choisis une image.',
    },
  ];
  for (const { name, prepare, message } of cases) {
    reset();
    await browser.open(`${origin}/#/git`);
    await until(`${BUTTON} !== null`, 'the button is shown');
    await prepare();
    await openPanel();
    await until(`${PANEL}.querySelector('[role="alert"]') !== null`, `${name}: a message`);
    assert.deepEqual(await alerts(), [message], name);
    assert.equal(await run(`${SHOT} === null`), true, name);
    assert.equal(await run(`${button('Reprendre la capture')} !== undefined`), true, name);
    await type('Sans capture');
    await run(`${button('Envoyer')}.click()`);
    await until(`${PANEL}.textContent.includes('Envoyé à la session')`, `${name}: the report leaves`);
    assert.equal(JSON.parse(machine.received.at(-1).body).screenshot, null, name);
  }
});

test('[SPEC-BR-3] a page served over HTTP under another name is captured too', { skip }, async () => {
  reset();
  await browser.open(`${origin.replace('127.0.0.1', 'cerebro.test')}/#/git`);
  await until(`${BUTTON} !== null`, 'the button is shown');
  assert.equal(await run('isSecureContext'), false);
  await openPanel();
  await shotUploaded();
  assert.deepEqual(await alerts(), []);
});

test('[SPEC-BR-3] a capture over the limit of the server is made smaller', { skip }, async () => {
  reset();
  await browser.open(`${origin}/#/git`);
  await until(`${BUTTON} !== null`, 'the button is shown');
  // A screen of 4320 × 2700 pixels covered with noise, which does not compress: about 3 bytes per pixel in PNG.
  await run(`(async () => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 3 });
    const canvas = new OffscreenCanvas(4320, 2700);
    const context = canvas.getContext('2d');
    const noise = context.createImageData(4320, 2700);
    for (let i = 0; i < noise.data.length; i += 65536) crypto.getRandomValues(noise.data.subarray(i, i + 65536));
    for (let i = 3; i < noise.data.length; i += 4) noise.data[i] = 255;
    context.putImageData(noise, 0, 0);
    const image = new Image();
    image.style.cssText = 'position:fixed;inset:0;z-index:39;width:1440px;height:900px';
    image.src = URL.createObjectURL(await canvas.convertToBlob());
    await image.decode();
    document.querySelector('.bug-report').before(image);
  })()`);
  await openPanel();
  await until(`${SHOT}?.classList.contains('pending') === false`, 'the capture is uploaded', 30_000);
  const [{ body }] = uploads();
  const [width, height] = pngSize(body);
  assert.ok(body.length <= MAX_IMAGE_BYTES, `${body.length} bytes`);
  assert.ok(body.length > MAX_IMAGE_BYTES / 4, `not smaller than needed: ${body.length} bytes`);
  assert.ok(width < 4320 && Math.abs(width / height - 1.6) < 0.01, `${width} × ${height}`);
});

test(
  '[SPEC-BR-8] a report that waits or fails to leave marks the button, and the panel says which',
  { skip },
  async () => {
    reset();
    const DOT = `document.querySelector('.bug-report-dot')`;
    await browser.open(`${origin}/#/git`);
    await openPanel();
    assert.equal(await run(`${DOT} === null`), true);
    await type('Plus tard');
    machine.reply = [201, { ...SENT, delivered: false }];
    machine.target = { ...machine.target, sessionId: session.id, waiting: 1 };
    await run(`${button('Envoyer')}.click()`);
    await until(`${PANEL}.textContent.includes('Session occupée : le rapport partira à la fin du tour')`, 'it waits');
    assert.equal(await run(`${DOT}.className`), 'bug-report-dot');
    machine.target = { ...machine.target, deliveryError: 'terminal hors d’atteinte' };
    await until(
      `${PANEL}.textContent.includes('Livraison en échec : terminal hors d’atteinte')`,
      'read again every 5 s',
    );
    assert.equal(await run(`${DOT}.className`), 'bug-report-dot failed');
    // Known from the load of the page, before the panel is opened.
    await reload();
    await until(`${DOT} !== null`, 'the dot is there after a reload');
    machine.target = { ...machine.target, waiting: 0, deliveryError: null };
    await until(`${DOT} === null`, 'and leaves with the report');
  },
);

test('[SPEC-BR-1] the button covers neither the status bar nor the message field of a session', { skip }, async () => {
  reset();
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1000, 700],
    [700, 700],
  ]) {
    await browser.resize({ width, height });
    await browser.open(`${origin}/#/s/${session.id}`);
    // The browser remembers the right panel: each width starts with it closed.
    await run(`localStorage.removeItem('cerebro.sessionInspectorOpen')`);
    await reload();
    await until(`${BUTTON} !== null && document.querySelector('.quick-send') !== null`, 'the session and the button');
    for (const inspector of ['closed', 'open']) {
      if (inspector === 'open') await run(`document.querySelector('.sv-inspector-btn').click()`);
      await until(
        `(document.querySelector('.session-screen').dataset.inspector === 'closed') === ${inspector === 'closed'}`,
        `the right panel is ${inspector}`,
      );
      const covered = await run(`(() => {
        const button = ${BUTTON}.getBoundingClientRect();
        return ['.statusbar', '.quick-send', '.quick-keys-hint', '.term-wrap'].filter((selector) => {
          const box = document.querySelector(selector).getBoundingClientRect();
          return button.left < box.right && button.right > box.left && button.top < box.bottom && button.bottom > box.top;
        });
      })()`);
      assert.deepEqual(covered, [], `${width} px, right panel ${inspector}`);
      if (inspector === 'closed')
        assert.equal(
          await run(`(() => {
            const box = ${BUTTON}.getBoundingClientRect();
            return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2).closest('.bug-report-button') !== null;
          })()`),
          true,
          'and nothing covers it',
        );
    }
  }
  await browser.resize({ width: 1440, height: 900 });
});

test('[SPEC-BR-5] the calls of the widget ignore the machine displayed, and a 401 of theirs asks for the token', async (t) => {
  const saved = { window: globalThis.window, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.window = { location: { hash: '#/m/autre/git' } };
  const calls = [];
  let reply = { path: '/pieces/1.png' };
  let status = 200;
  globalThis.fetch = async (url, init) => {
    calls.push([init?.method ?? 'GET', url]);
    return new Response(JSON.stringify(reply), { status });
  };
  const api = await createTree().load('api.ts');
  const image = new Blob(['png'], { type: 'image/png' });
  assert.equal(await api.uploadLocalProjectImage('p 1', image), '/pieces/1.png');
  assert.equal(await api.uploadProjectImage('p 1', image), '/pieces/1.png');
  reply = { ...TARGET, deliveryError: null };
  assert.deepEqual(await api.getBugReportTarget(), reply);
  reply = SENT;
  assert.deepEqual(await api.sendBugReport({ url: 'http://a/', text: 'x', screenshot: null, images: [] }), SENT);
  assert.deepEqual(calls, [
    ['POST', '/api/projects/p%201/attachments'],
    ['POST', '/m/autre/api/projects/p%201/attachments'],
    ['GET', '/api/bug-reports'],
    ['POST', '/api/bug-reports'],
  ]);
  let locked = 0;
  api.subscribeUnauthorized(() => (locked += 1));
  status = 401;
  reply = { error: 'Jeton requis' };
  await assert.rejects(api.getBugReportTarget(), /Jeton requis/);
  assert.equal(locked, 1);
});

test('[SPEC-BR-2] a choice the browser cannot keep applies anyway and says so', async (t) => {
  const saved = globalThis.localStorage;
  t.after(() =>
    Object.defineProperty(globalThis, 'localStorage', { value: saved, configurable: true, writable: true }),
  );
  t.mock.method(console, 'warn', () => {});
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota dépassé');
      },
    },
  });
  const { setBugReportShown } = await createTree().load('bug-report/shown.ts');
  assert.equal(setBugReportShown(false), 'quota dépassé');
});
