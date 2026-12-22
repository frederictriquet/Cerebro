import { existsSync, readFileSync } from 'node:fs';

/**
 * What a fake agent wrote in `path`, once it has written it. The agent is started by a detached holder: on a loaded
 * or slower machine (macOS) it runs after the call that asked for it has returned, so the file is read when it is
 * there and not empty (a shell redirection creates the file before it writes into it), and an error names the file
 * when it never comes.
 */
export async function writtenBy(path, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8');
      if (text.trim() !== '') return text;
    }
    if (Date.now() > deadline) throw new Error(`The fake agent wrote nothing in ${path} within ${timeoutMs} ms.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
