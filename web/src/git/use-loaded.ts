import { useEffect, useState } from 'react';
import type { Parser } from '../../../shared/parse.ts';
import { apiParsed } from '../api.ts';
import { errorMessage } from '../format.ts';
import { resultFor, type Loaded } from './copy-changes.ts';

export type { Loaded };

/**
 * Reads `path` from the server (the machine being looked at) and parses it. A new `path` starts from « loading »; a new
 * `refreshKey` reads again and keeps what was shown until the answer comes. A failure is a message, never a blank.
 * A null `path` reads nothing.
 */
export function useLoaded<T>(path: string | null, parse: Parser<T>, refreshKey: string | null): Loaded<T> {
  const [state, setState] = useState<{ path: string; result: Loaded<T> } | null>(null);
  useEffect(() => {
    if (path === null) return;
    let live = true;
    apiParsed(path, parse).then(
      (value) => live && setState({ path, result: { status: 'ready', value } }),
      (cause) => live && setState({ path, result: { status: 'error', message: errorMessage(cause) } }),
    );
    return () => {
      live = false;
    };
  }, [path, parse, refreshKey]);
  return path === null ? { status: 'loading' } : resultFor(state, path);
}
