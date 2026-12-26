#!/usr/bin/env node

const sessionId = process.env.CEREBRO_SESSION_ID;
const baseUrl = process.env.CEREBRO_URL;

if (sessionId && baseUrl) {
  const [, , agent = '', event = '', ...args] = process.argv;
  let payload = {};

  try {
    let raw = '';
    if (agent === 'codex') {
      // Codex appends the JSON payload as the last argument.
      raw = args.at(-1) ?? '';
    } else {
      for await (const chunk of process.stdin) raw += chunk;
    }
    if (raw.trim() !== '') {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed;
    }
  } catch {
    payload = {};
  }

  try {
    const response = await fetch(`${baseUrl}/api/hook/${encodeURIComponent(sessionId)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-cerebro-token': process.env.CEREBRO_TOKEN ?? '',
      },
      body: JSON.stringify({ agent, event, payload }),
      signal: AbortSignal.timeout(2_000),
    });
    // [SPEC-TP-5] The news of the topics the session follows: the server answers 200 with the text to add to the turn,
    // and only Claude's UserPromptSubmit reads it. The output is rebuilt from the two fields used, never copied.
    if (agent === 'claude' && event === 'UserPromptSubmit' && response.status === 200) {
      const output = (await response.json())?.hookSpecificOutput;
      if (output?.hookEventName === 'UserPromptSubmit' && typeof output.additionalContext === 'string') {
        process.stdout.write(
          `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: output.additionalContext } })}\n`,
        );
      }
    }
    // [SPEC-MCP-1] The first turn of an agy process, ended before the model so that the next one has the MCP tools.
    if (agent === 'gemini' && event === 'PreInvocation' && response.status === 200) {
      if ((await response.json())?.terminationBehavior === 'terminate')
        process.stdout.write(`${JSON.stringify({ terminationBehavior: 'terminate' })}\n`);
    }
  } catch {
    // Hooks must never interfere with the agent: no answer, an unreadable one or a late one add nothing.
  }
}
