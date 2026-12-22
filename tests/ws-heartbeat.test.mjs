import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
const { startHeartbeat } = await import('../server/ws-heartbeat.ts');

// Un intervalle de 40 ms coupait aussi la connexion vivante quand la machine, chargée par d'autres tests, restait
// arrêtée plus longtemps entre le ping et la lecture du pong : l'intervalle doit dépasser ce que la machine
// d'un test peut perdre, et le test lui impose une pause pour le vérifier.
const INTERVAL_MS = 400;
const STALL_MS = 150;

test('le heartbeat coupe une connexion qui ne répond plus aux pings et garde les autres', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const heartbeat = startHeartbeat(INTERVAL_MS);
  server.on('connection', (socket) => heartbeat.watch(socket));
  const url = `ws://127.0.0.1:${server.address().port}`;
  // Sans pong automatique, le client simule une machine en veille.
  const dead = new WebSocket(url, { autoPong: false });
  const live = new WebSocket(url);
  // La machine reste arrêtée un moment alors que le pong est en route.
  live.once('ping', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, STALL_MS));
  try {
    await Promise.all([once(dead, 'open'), once(live, 'open')]);
    const [code] = await Promise.race([
      once(dead, 'close'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('connexion morte jamais coupée')), 5 * INTERVAL_MS)),
    ]);
    assert.equal(code, 1006, 'terminate() coupe sans poignée de fermeture');
    await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
    assert.equal(live.readyState, WebSocket.OPEN, 'une connexion qui répond reste ouverte');
  } finally {
    heartbeat.stop();
    dead.terminate();
    live.terminate();
    server.close();
  }
});
