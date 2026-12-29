// A headless Chrome on a throwaway profile, driven through the DevTools protocol (Node's own WebSocket), for the tests
// that measure a layout: no window, one page, one script run in it.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

/** The Chrome this machine has (`CHROME_BIN` first), or null. */
export const chromePath = () => CANDIDATES.find((path) => path !== undefined && existsSync(path)) ?? null;

const ANSWER_TIMEOUT_MS = 20_000;

/**
 * Opens a page of the given size. `evaluate` runs an expression in it, `show` replaces the document, `open` loads an
 * address (again when it is the current one) and `resize` changes the size of the page. `args`: more switches for Chrome.
 */
export async function openPage({ width, height, args = [] }) {
  const binary = chromePath();
  if (binary === null) throw new Error('Chrome est introuvable : définir CHROME_BIN');
  const profile = mkdtempSync(join(tmpdir(), 'cerebro-chrome-'));
  const child = spawn(
    binary,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      // Without a keychain (throwaway HOME), Chrome makes macOS ask for one in a window.
      '--use-mock-keychain',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      ...args,
      'about:blank',
    ],
    // Its own process group: the helpers of Chrome write to the profile and must stop with the browser.
    { stdio: ['ignore', 'ignore', 'pipe'], detached: true },
  );
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      process.kill(-child.pid, 'SIGTERM');
      await gone;
    }
    // The helpers may still be flushing the profile a moment after the browser process exits.
    rmSync(profile, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  };
  try {
    const url = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(
        () => reject(new Error(`Chrome n'a pas annoncé son port : ${output.slice(-300)}`)),
        ANSWER_TIMEOUT_MS,
      );
      child.stderr.on('data', (chunk) => {
        output += chunk;
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once('exit', (code) => reject(new Error(`Chrome s'est arrêté (code ${code}) : ${output.slice(-300)}`)));
    });
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error(`connexion à Chrome impossible : ${url}`));
    });
    const pending = new Map();
    let next = 0;
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      const waiting = pending.get(message.id);
      if (waiting === undefined) return;
      pending.delete(message.id);
      if (message.error) waiting.reject(new Error(`${waiting.method} : ${message.error.message}`));
      else waiting.resolve(message.result);
    };
    const send = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = (next += 1);
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} : pas de réponse de Chrome en ${ANSWER_TIMEOUT_MS / 1000} s`));
        }, ANSWER_TIMEOUT_MS);
        pending.set(id, {
          method,
          resolve: (value) => (clearTimeout(timer), resolve(value)),
          reject: (error) => (clearTimeout(timer), reject(error)),
        });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
      });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    // The page has the focus whatever the other windows do: `focus()` then fires its events under load too.
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    const evaluate = async (expression) => {
      const answer = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (answer.exceptionDetails)
        throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
      return answer.result.value;
    };
    const load = async (url) => {
      const { errorText } = await send('Page.navigate', { url }, sessionId);
      if (errorText !== undefined) throw new Error(`${url} : ${errorText}`);
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (
          (await evaluate('document.readyState === "complete" && document.fonts.status === "loaded"').catch(
            () => false,
          )) === true
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('la page ne s’est pas chargée');
    };
    return {
      evaluate,
      show: (html) => load(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`),
      async open(url) {
        // Another hash alone would keep the document: the blank page makes it a new load.
        await load('about:blank');
        await load(url);
      },
      resize: (size) =>
        send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false }, sessionId),
      async close() {
        socket.close();
        await stop();
      },
    };
  } catch (cause) {
    await stop();
    throw cause;
  }
}
