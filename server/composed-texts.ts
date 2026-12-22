// [SPEC-TP-2] The texts Cerebro itself types into a session (a Slack message, an answer, a launch message of a sub-task):
// the `UserPromptSubmit` hook of Claude reports them like any prompt, and they are not prompts of the user.

const TTL_MS = 10 * 60_000;
const MAX_PER_SESSION = 100;

const composed = new Map<string, { text: string; at: number }[]>();

/** Case and whitespace are what a terminal may change on the way. */
function normalized(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Remembers a text Cerebro typed (or passed as the first prompt) into this session. */
export function markComposed(sessionId: string, text: string, now = Date.now()): void {
  const key = normalized(text);
  if (key === '') return;
  const kept = (composed.get(sessionId) ?? []).filter((entry) => now - entry.at < TTL_MS);
  kept.push({ text: key, at: now });
  composed.set(sessionId, kept.slice(-MAX_PER_SESSION));
}

/** True, once, when Cerebro typed this text into the session a moment ago. */
export function takeComposed(sessionId: string, text: string, now = Date.now()): boolean {
  const key = normalized(text);
  const entries = (composed.get(sessionId) ?? []).filter((entry) => now - entry.at < TTL_MS);
  const index = entries.findIndex((entry) => entry.text === key);
  if (index >= 0) entries.splice(index, 1);
  if (entries.length === 0) composed.delete(sessionId);
  else composed.set(sessionId, entries);
  return index >= 0;
}

/** For the tests. */
export function forgetComposed(): void {
  composed.clear();
}
