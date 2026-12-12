import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stdoutError } from '../server/headless.ts';

test('a failed Claude run reports the error it printed on stdout', () => {
  const stdout = JSON.stringify({
    type: 'result',
    is_error: true,
    api_error_status: 429,
    result: 'Fable 5.2 requires usage credits. Switch to another model to continue.',
  });
  assert.equal(stdoutError(stdout), 'Fable 5.2 requires usage credits. Switch to another model to continue.');
});

test('stdout without a result record yields no error text', () => {
  assert.equal(stdoutError(''), null);
  assert.equal(stdoutError('plain text\n{"type":"assistant"}'), null);
});
