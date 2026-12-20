import { connect } from 'node:net';

const LOOPBACKS = ['127.0.0.1', '::1'] as const;
// Serveur de dev Vite (web/vite.config.ts) : son origine est celle de l'interface en dev.
export const VITE_DEV_HOST = '127.0.0.1';
export const DEFAULT_VITE_DEV_PORT = 5173;

/**
 * Vite port: `CEREBRO_VITE_PORT` when set (a second instance, such as the test instance of `npm run dev:refonte`,
 * cannot share the port of the first one), 5173 otherwise. As strict as `parsePort` in config.ts: Number() would turn
 * '', '12abc' or '5173.5' into a 0, a NaN or a float. [SPEC-DEV-5]
 */
export function parseVitePort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_VITE_DEV_PORT;
  const port = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`CEREBRO_VITE_PORT invalide : « ${value} » (entier entre 1 et 65535 attendu)`);
  }
  return port;
}

// Read from the process environment; web/vite.config.ts and server/origin.ts reuse it. [SPEC-DEV-5]
export const VITE_DEV_PORT = (() => {
  try {
    return parseVitePort(process.env.CEREBRO_VITE_PORT);
  } catch (caught) {
    console.error(`[ports] ${(caught as Error).message}`);
    process.exit(1);
  }
})();
const PROBE_TIMEOUT_MS = 500;

function isListening(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host, port });
    let settled = false;
    // A timeout may be followed by an error (or the reverse): only the first outcome counts.
    const finish = (listening: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      done(listening);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/**
 * Refuses to start when another process listens on the same port on the other loopback address.
 * Binding 127.0.0.1 succeeds even if [::1] is taken, and a browser resolving `localhost` may then
 * reach the other server (page from one, websockets from the other) without any visible error.
 * Call before listening, so the probe cannot hit our own socket.
 */
export async function assertLoopbackPortFree(host: string, port: number, label: string): Promise<void> {
  // Only loopback binds are affected; `localhost` may resolve to either address, so check both.
  if (host !== 'localhost' && !(LOOPBACKS as readonly string[]).includes(host)) return;
  for (const other of LOOPBACKS) {
    if (other === host) continue;
    if (await isListening(other, port)) {
      const address = other.includes(':') ? `[${other}]:${port}` : `${other}:${port}`;
      throw new Error(
        `${label} : le port ${port} est déjà utilisé par un autre processus sur ${address}. ` +
          `Un navigateur ouvrant « localhost:${port} » pourrait joindre ce processus au lieu de Cerebro. ` +
          `Arrêtez-le (lsof -nP -iTCP:${port} -sTCP:LISTEN) ou changez de port.`,
      );
    }
  }
}
