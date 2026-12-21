import type { Plugin } from 'vite';

/**
 * [SPEC-DEV-5] The dev server of the refonte test instance reloads the page for any change of a module, instead of
 * patching it. A deposit changes dozens of modules at once, many with exports Fast Refresh cannot take, and the pieces
 * that stay on the old module (a context created twice) then fail with « Store manquant » or « useTodos doit être appelé
 * sous TodosProvider ». The instance is told apart by `CEREBRO_VITE_PORT`, which `scripts/refonte-dev.mjs` always sets
 * and the development of the main branch does not. Changes that arrive within `quietMs` give one reload.
 */
export function fullReloadPlugin(env: NodeJS.ProcessEnv, quietMs = 150): Plugin | null {
  if (env.CEREBRO_VITE_PORT === undefined) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    name: 'cerebro-full-reload',
    handleHotUpdate({ modules, server }) {
      // A file no module reads is not served to the page: nothing to reload for.
      if (modules.length === 0) return undefined;
      clearTimeout(timer);
      timer = setTimeout(() => server.ws.send({ type: 'full-reload' }), quietMs);
      return [];
    },
  };
}
