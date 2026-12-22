import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createTree, expand, fakeReact, findAll } from './fixtures/component-harness.mjs';

// [SPEC-TP-2] The text the user writes in « Envoyer un message » and in the instruction of the mobile view is told to
// the server as a prompt, for the topics to collect it; the Enter that follows and the keys of the terminal are not.
globalThis.window = { setTimeout, location: { hash: '' } };

const { inputPayload } = await createTree({}).load('session-input.ts');

test('the payload carries prompt only when the text is a message of the user', () => {
  assert.deepEqual(inputPayload('bonjour'), { data: 'bonjour' });
  assert.deepEqual(inputPayload('bonjour', {}), { data: 'bonjour' });
  assert.deepEqual(inputPayload('bonjour', { prompt: false }), { data: 'bonjour' });
  assert.deepEqual(inputPayload('bonjour', { prompt: true }), { data: 'bonjour', prompt: true });
  assert.ok(!('prompt' in inputPayload('\r', { prompt: false })), 'no key at all');
});

// What the field and the instruction ask of the form of images, the part they do not own.
const imageState = { pending: false };
const attachments = {
  AttachmentStrip: () => null,
  PhotoButtons: () => null,
  useAttachedField: () => ({
    images: {
      get pending() {
        return imageState.pending;
      },
      expand: (text) => text.replace('[Image #1]', '/tmp/a.png'),
      reset: () => {
        resets.count += 1;
      },
    },
    attach: () => {},
    fieldProps: {},
    stripProps: {},
  }),
};
const resets = { count: 0 };
const stubs = { 'api.ts': { uploadImage: async () => ({}) }, 'attachments.tsx': attachments };

// The form does not return the promise of its handler: wait for the Enter, sent after a short pause.
const submit = async (rendered) => {
  findAll(rendered, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  await new Promise((resolve) => setTimeout(resolve, 300));
};

const mountQuickReply = async ({ states = ['bonjour [Image #1]'], disabled = false, sends = [true, true] } = {}) => {
  const fake = fakeReact(states);
  const tree = await createTree(stubs, fake.react).load('QuickReply.tsx');
  const calls = [];
  const send = (...args) => {
    calls.push(args);
    return sends[calls.length - 1] ?? true;
  };
  const rendered = expand(
    tree.QuickReply({ sessionId: 's1', disabled, send, insert: null, onInserted: () => {}, refusal: null }),
  );
  return { rendered, calls, updates: fake.updates };
};
// The states, in the order the component asks for them: the text, the note, whether it is sending.
const TEXT = 0;
const NOTE = 1;
const SENDING = 2;

test('« Envoyer un message » tells the server the text is a prompt, and not the Enter that follows', async () => {
  imageState.pending = false;
  resets.count = 0;
  const { rendered, calls, updates } = await mountQuickReply();
  await submit(rendered);
  assert.deepEqual(calls, [['bonjour /tmp/a.png', { prompt: true }], ['\r']]);
  assert.equal(calls[1].length, 1, 'the Enter carries no option');
  assert.deepEqual(
    updates.filter((update) => update.index === TEXT),
    [{ index: TEXT, value: '' }],
  );
  assert.equal(resets.count, 1);
  assert.deepEqual(
    updates.filter((update) => update.index === SENDING).map((update) => update.value),
    [true, false],
  );
});

test('a message that cannot be sent is kept and says why, and nothing is sent when the field cannot send', async () => {
  imageState.pending = false;
  resets.count = 0;
  const failed = await mountQuickReply({ sends: [false] });
  await submit(failed.rendered);
  assert.equal(failed.calls.length, 1, 'no Enter without the text');
  assert.deepEqual(
    failed.updates.filter((update) => update.index === NOTE).map((update) => update.value),
    [null, 'Terminal non connecté'],
  );
  assert.deepEqual(
    failed.updates.filter((update) => update.index === TEXT),
    [],
    'the text stays',
  );
  assert.equal(resets.count, 0);

  const noEnter = await mountQuickReply({ sends: [true, false] });
  await submit(noEnter.rendered);
  assert.equal(noEnter.updates.filter((update) => update.index === NOTE).at(-1).value, 'Entrée non envoyée');

  for (const options of [{ disabled: true }, { states: ['   '] }, { states: ['x', null, true] }]) {
    const idle = await mountQuickReply(options);
    await submit(idle.rendered);
    assert.deepEqual([idle.calls, idle.updates], [[], []], JSON.stringify(options));
  }
  imageState.pending = true;
  const waiting = await mountQuickReply();
  await submit(waiting.rendered);
  assert.deepEqual(waiting.calls, [], 'images still being sent');
  imageState.pending = false;
});

const mountInstruction = async ({ text = 'bonjour [Image #1]  ', sends = [true, true] } = {}) => {
  const fake = fakeReact([]);
  const tree = await createTree(stubs, fake.react).load('mobile/InstructionForm.tsx');
  const calls = [];
  const events = [];
  const send = async (...args) => {
    calls.push(args);
    return sends[calls.length - 1] ?? true;
  };
  const rendered = expand(
    tree.InstructionForm({
      sessionId: 's1',
      send,
      text,
      setText: (change) => events.push(['setText', change('x')]),
      fieldRef: { current: null },
      onSent: () => events.push(['sent']),
    }),
  );
  return { rendered, calls, events, updates: fake.updates };
};

test('the instruction of the mobile view tells the server it is a prompt, and not the Enter that follows', async () => {
  imageState.pending = false;
  const { rendered, calls, events } = await mountInstruction();
  await submit(rendered);
  assert.deepEqual(calls, [
    ['bonjour /tmp/a.png', 'Envoi impossible', { prompt: true }],
    ['\r', 'Texte envoyé, mais Entrée non envoyée'],
  ]);
  assert.equal(calls[1].length, 2, 'the Enter carries no option');
  assert.deepEqual(events, [['setText', ''], ['sent']]);
});

test('an instruction that cannot be sent is kept, without the Enter', async () => {
  imageState.pending = false;
  const failed = await mountInstruction({ sends: [false] });
  await submit(failed.rendered);
  assert.equal(failed.calls.length, 1);
  assert.deepEqual(failed.events, []);
  const empty = await mountInstruction({ text: '  \n' });
  await submit(empty.rendered);
  assert.deepEqual(empty.calls, []);
});

// The call sites that the pieces above are given: Term, the store, the screens and the bars that hand the options on.
const source = (path) => readFileSync(new URL(`../web/src/${path}`, import.meta.url), 'utf8');

test('the options reach the socket of the terminal and the route of the server, and the keys of the terminal carry none', () => {
  const term = source('Term.tsx');
  assert.match(
    term,
    /sendInput\(data: string, options\?: InputOptions\): boolean \{\s+claim\(\);\s+return send\(current\(\), \{ type: 'input', \.\.\.inputPayload\(data, options\) \}\);/,
  );
  assert.equal([...term.matchAll(/inputPayload\(/g)].length, 1, 'the keyboard is not a prompt');
  assert.match(source('store.tsx'), /body: JSON\.stringify\(inputPayload\(data, options\)\)/);
  assert.match(source('SessionView.tsx'), /return api\.sendInput\(data, options\);/);
  const screen = source('mobile/SessionScreen.tsx');
  assert.match(screen, /await sendSessionInput\(id, data, options\);/);
  assert.match(screen, /void send\(data, 'Envoi impossible'\);/, 'the keys of the mobile view are not prompts');
});
