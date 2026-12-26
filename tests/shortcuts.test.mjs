import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTree, fakeReact, h } from './fixtures/component-harness.mjs';
import { keyboardContext, resolveShortcut, SEQUENCE_MS } from '../web/src/frame/shortcuts.ts';

// [SPEC-UI-11] Shortcuts of the frame: ⌘K, ⌘1 to ⌘9, G then A, T, C or G. [SPEC-DP-4] C opens the map.

const key = (name, overrides = {}) => ({
  key: name,
  code: /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : name,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
});
const digit = (n, overrides = {}) => key(String(n), { code: `Digit${n}`, ...overrides });
const idle = { typing: false, terminal: false, modalOpen: false, armed: false };
const armed = { ...idle, armed: true };

test('⌘K ouvre la palette depuis n’importe quel écran, un champ de saisie compris', () => {
  const open = { shortcut: { kind: 'palette' }, armed: false };
  assert.deepEqual(resolveShortcut(key('k', { metaKey: true }), idle), open);
  assert.deepEqual(resolveShortcut(key('K', { metaKey: true }), idle), open);
  assert.deepEqual(resolveShortcut(key('k', { ctrlKey: true }), idle), open, 'Ctrl+K sur Windows et Linux');
  assert.deepEqual(resolveShortcut(key('k', { metaKey: true }), { ...idle, typing: true }), open);
});

test('⌘K ne prend ni Ctrl+K du terminal, ni une combinaison avec Alt ou Maj, ni une touche sous une fenêtre ouverte', () => {
  const terminal = { ...idle, typing: true, terminal: true };
  assert.equal(resolveShortcut(key('k', { ctrlKey: true }), terminal).shortcut, null, '^K appartient au shell');
  assert.deepEqual(resolveShortcut(key('k', { metaKey: true }), terminal).shortcut, { kind: 'palette' });
  assert.equal(resolveShortcut(key('k', { metaKey: true, altKey: true }), idle).shortcut, null);
  assert.equal(resolveShortcut(key('k', { metaKey: true, shiftKey: true }), idle).shortcut, null);
  assert.equal(resolveShortcut(key('k'), idle).shortcut, null, 'sans modificateur, k est une lettre');
  const modal = resolveShortcut(key('k', { metaKey: true }), { ...idle, modalOpen: true });
  assert.deepEqual(modal, { shortcut: null, armed: false });
});

test('⌘1 à ⌘9 ouvrent les onglets de projet 1 à 9 et gardent la touche pour la page', () => {
  for (let n = 1; n <= 9; n += 1) {
    assert.deepEqual(resolveShortcut(digit(n, { metaKey: true }), idle), {
      shortcut: { kind: 'project', index: n - 1 },
      armed: false,
    });
  }
  assert.deepEqual(resolveShortcut(digit(3, { ctrlKey: true }), idle).shortcut, { kind: 'project', index: 2 });
});

test('⌘1 à ⌘9 se lisent sur la touche, pas sur le caractère : un clavier AZERTY donne « & » pour 1', () => {
  const azerty = key('&', { code: 'Digit1', metaKey: true });
  assert.deepEqual(resolveShortcut(azerty, idle).shortcut, { kind: 'project', index: 0 });
  assert.equal(resolveShortcut(key('1', { code: 'Numpad1', metaKey: true }), idle).shortcut, null);
  assert.equal(resolveShortcut(digit(0, { metaKey: true }), idle).shortcut, null);
});

test('⌘1 à ⌘9 sont pris dans un champ de saisie et dans le terminal ; Ctrl+chiffre reste au terminal', () => {
  const field = { ...idle, typing: true };
  const terminal = { ...idle, typing: true, terminal: true };
  for (let n = 1; n <= 9; n += 1) {
    const open = { shortcut: { kind: 'project', index: n - 1 }, armed: false };
    assert.deepEqual(resolveShortcut(digit(n, { metaKey: true }), field), open, `⌘${n} dans un champ`);
    assert.deepEqual(resolveShortcut(digit(n, { metaKey: true }), terminal), open, `⌘${n} dans le terminal`);
    assert.deepEqual(resolveShortcut(digit(n, { ctrlKey: true }), field), open, `Ctrl+${n} dans un champ`);
    assert.deepEqual(
      resolveShortcut(digit(n, { ctrlKey: true }), terminal),
      { shortcut: null, armed: false },
      `Ctrl+${n} appartient au terminal`,
    );
  }
});

test('⌘1 à ⌘9 restent au navigateur avec Alt ou Maj et sous une fenêtre ouverte, terminal et champ compris', () => {
  assert.equal(resolveShortcut(digit(2, { metaKey: true, altKey: true }), idle).shortcut, null);
  assert.equal(resolveShortcut(digit(2, { metaKey: true, shiftKey: true }), idle).shortcut, null);
  for (const focus of [{}, { typing: true }, { typing: true, terminal: true }]) {
    const context = { ...idle, ...focus, modalOpen: true };
    assert.equal(resolveShortcut(digit(2, { metaKey: true }), context).shortcut, null);
  }
  assert.equal(resolveShortcut(digit(2), idle).shortcut, null, 'sans ⌘, un chiffre reste un chiffre');
});

test('G arme la séquence sans prendre la touche, puis A, T, C ou G ouvrent Agenda, Tâches, Carte ou Git', () => {
  assert.deepEqual(resolveShortcut(key('g'), idle), { shortcut: null, armed: true });
  assert.deepEqual(resolveShortcut(key('a'), armed), {
    shortcut: { kind: 'space', space: 'agenda' },
    armed: false,
  });
  assert.deepEqual(resolveShortcut(key('t'), armed).shortcut, { kind: 'space', space: 'tasks' });
  assert.deepEqual(resolveShortcut(key('c'), armed), { shortcut: { kind: 'space', space: 'map' }, armed: false });
  assert.deepEqual(resolveShortcut(key('g'), armed).shortcut, { kind: 'space', space: 'git' });
  assert.deepEqual(
    resolveShortcut(key('A'), armed).shortcut,
    { kind: 'space', space: 'agenda' },
    'verrouillage majuscule',
  );
  assert.deepEqual(
    resolveShortcut(key('C'), armed).shortcut,
    { kind: 'space', space: 'map' },
    'verrouillage majuscule',
  );
  assert.equal(resolveShortcut(key('c', { shiftKey: true }), armed).shortcut, null, 'Maj+C n’est pas C');
  assert.equal(resolveShortcut(key('c'), idle).shortcut, null, 'C seule ne fait rien');
});

test('une autre touche après G annule la séquence et n’est pas prise', () => {
  for (const other of ['x', 'b', 'Escape', 'Enter', 'ArrowDown']) {
    assert.deepEqual(resolveShortcut(key(other), armed), { shortcut: null, armed: false }, other);
  }
  assert.equal(resolveShortcut(key('t', { shiftKey: true }), armed).shortcut, null, 'Maj+T n’est pas T');
});

test('une touche de modificateur seule laisse la séquence armée, un raccourci ⌘ la défait', () => {
  for (const modifier of ['Shift', 'Control', 'Alt', 'Meta']) {
    assert.equal(resolveShortcut(key(modifier), armed).armed, true, modifier);
  }
  const palette = resolveShortcut(key('k', { metaKey: true }), armed);
  assert.deepEqual(palette.shortcut, { kind: 'palette' });
  assert.equal(palette.armed, false);
  assert.equal(resolveShortcut(digit(1, { metaKey: true }), armed).armed, false);
});

test('G ne démarre rien dans un champ, le terminal, une fenêtre, avec un modificateur, en majuscule ou en répétition', () => {
  for (const context of [
    { ...idle, typing: true },
    { ...idle, typing: true, terminal: true },
    { ...idle, modalOpen: true },
  ]) {
    assert.equal(resolveShortcut(key('g'), context).armed, false);
  }
  assert.equal(resolveShortcut(key('g', { metaKey: true }), idle).armed, false);
  assert.equal(resolveShortcut(key('g', { ctrlKey: true }), idle).armed, false);
  assert.equal(resolveShortcut(key('g', { altKey: true }), idle).armed, false);
  assert.equal(resolveShortcut(key('G', { shiftKey: true }), idle).armed, false);
  assert.equal(resolveShortcut(key('g', { repeat: true }), idle).armed, false);
  assert.equal(resolveShortcut(key('a'), idle).shortcut, null, 'A seule ne fait rien');
});

test('la séquence armée ne survit pas à un champ de saisie ni à une fenêtre qui s’ouvre', () => {
  assert.equal(resolveShortcut(key('a'), { ...armed, typing: true }).shortcut, null);
  assert.equal(resolveShortcut(key('a'), { ...armed, typing: true }).armed, false);
  assert.equal(resolveShortcut(key('a'), { ...armed, modalOpen: true }).shortcut, null);
  assert.equal(resolveShortcut(key('a'), { ...armed, modalOpen: true }).armed, false);
});

test('un événement en cours de composition ou déjà traité n’est pas un raccourci', () => {
  assert.deepEqual(resolveShortcut(key('k', { metaKey: true, isComposing: true }), armed), {
    shortcut: null,
    armed: false,
  });
  assert.equal(resolveShortcut(key('k', { metaKey: true, defaultPrevented: true }), idle).shortcut, null);
  assert.equal(resolveShortcut(key('g', { defaultPrevented: true }), idle).armed, false);
});

// A stand-in for the element that has the focus: what keyboardContext reads of it, and the terminal when `inTerminal`.
const element = (properties, { inTerminal = false } = {}) => ({
  closest: (selector) => (inTerminal && selector.includes('.xterm') && selector.includes('.term-host') ? {} : null),
  ...properties,
});

test('le terminal est un champ de saisie : keyboardContext le dit et lit la cible, sans la supposer', () => {
  assert.deepEqual(keyboardContext(null), { typing: false, terminal: false });
  assert.deepEqual(keyboardContext({}), { typing: false, terminal: false }, 'une cible sans closest (window)');
  assert.deepEqual(keyboardContext(element({ tagName: 'DIV' })), { typing: false, terminal: false });
  assert.deepEqual(keyboardContext(element({ tagName: 'DIV' }, { inTerminal: true })), {
    typing: true,
    terminal: true,
  });
  assert.deepEqual(
    keyboardContext(element({ tagName: 'TEXTAREA' }, { inTerminal: true })),
    { typing: true, terminal: true },
    'le champ caché de xterm est une zone de texte du terminal',
  );
  assert.deepEqual(keyboardContext(element({ tagName: 'TEXTAREA' })), { typing: true, terminal: false });
});

test('on tape du texte dans une zone de texte, une liste, un champ de texte ou un élément éditable, pas dans un bouton', () => {
  const typing = (properties) => keyboardContext(element(properties)).typing;
  for (const type of [
    'text',
    'search',
    'email',
    'url',
    'tel',
    'password',
    'number',
    'date',
    'time',
    'datetime-local',
  ]) {
    assert.equal(typing({ tagName: 'INPUT', type }), true, `input ${type}`);
  }
  for (const type of ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']) {
    assert.equal(typing({ tagName: 'INPUT', type }), false, `input ${type}`);
  }
  assert.equal(typing({ tagName: 'INPUT' }), true, 'sans type, un champ de texte');
  assert.equal(typing({ tagName: 'input', type: 'text' }), true, 'casse de la balise');
  assert.equal(typing({ tagName: 'TEXTAREA' }), true);
  assert.equal(typing({ tagName: 'SELECT' }), true, 'une liste de choix reconnaît la frappe');
  assert.equal(typing({ tagName: 'DIV', isContentEditable: true }), true, 'contenteditable, hérité compris');
  assert.equal(typing({ tagName: 'SPAN', isContentEditable: false }), false);
  for (const tagName of ['BUTTON', 'A', 'DIV', 'BODY', undefined]) assert.equal(typing({ tagName }), false, tagName);
});

// The hook: one listener on the window, G armed for SEQUENCE_MS, the key kept for the page only when something happened.
async function mountHook({ modalOpen = false } = {}) {
  const listeners = new Map();
  const timers = [];
  const calls = [];
  const fake = fakeReact([], { effects: true });
  const { updates } = fake;
  let cleanup;
  // The effect runs at once, and its cleanup is kept to unmount the hook.
  const react = {
    ...fake.react,
    useEffect: (effect) => {
      cleanup = effect();
    },
  };
  const previous = { window: globalThis.window, document: globalThis.document };
  globalThis.window = {
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
  };
  globalThis.document = { querySelector: () => (modalOpen ? {} : null) };
  const tree = createTree({}, react);
  const { useShortcuts } = await tree.load('frame/useShortcuts.ts');
  let projectTabs = 3;
  const result = useShortcuts({
    onPalette: () => calls.push(['palette']),
    onProject: (index) => {
      calls.push(['project', index]);
      return index < projectTabs;
    },
    onSpace: (space) => calls.push(['space', space]),
  });
  const press = (event, target = null) => {
    const state = { prevented: false };
    listeners.get('keydown')({ ...event, target, preventDefault: () => (state.prevented = true) });
    return state.prevented;
  };
  return {
    result,
    press,
    calls,
    timers,
    updates,
    listeners,
    setProjectTabs: (n) => (projectTabs = n),
    unmount: () => cleanup(),
    restore: () => {
      globalThis.window = previous.window;
      globalThis.document = previous.document;
    },
  };
}

test('le hook installe une écoute de touches, lance l’action et ne garde la touche que si elle a servi', async () => {
  const hook = await mountHook();
  try {
    assert.ok(hook.listeners.has('keydown'));
    assert.equal(hook.press(key('k', { metaKey: true })), true);
    assert.deepEqual(hook.calls, [['palette']]);
    assert.equal(hook.press(digit(2, { metaKey: true })), true);
    assert.deepEqual(hook.calls.at(-1), ['project', 1]);
    // No fifth tab: the browser keeps ⌘5 (it switches its own tab).
    assert.equal(hook.press(digit(5, { metaKey: true })), false);
    assert.deepEqual(hook.calls.at(-1), ['project', 4]);
    assert.equal(hook.press(key('x')), false);
    assert.equal(hook.calls.length, 3);
  } finally {
    hook.restore();
  }
});

test('le hook arme G pendant SEQUENCE_MS, signale l’attente, puis ouvre l’espace', async () => {
  assert.equal(SEQUENCE_MS, 1500, 'une seconde et demie pour taper la lettre');
  const hook = await mountHook();
  try {
    assert.equal(hook.press(key('g')), false);
    assert.deepEqual(hook.updates.at(-1), { index: 0, value: true }, 'l’interface montre l’attente de la lettre');
    assert.equal(hook.timers.length, 1);
    assert.equal(hook.timers[0].ms, SEQUENCE_MS);
    assert.equal(hook.press(key('t')), true);
    assert.deepEqual(hook.calls, [['space', 'tasks']]);
    assert.deepEqual(hook.updates.at(-1), { index: 0, value: false });
    assert.equal(hook.timers.length, 0, 'le délai est défait quand la lettre arrive');
    // The second letter does nothing once the sequence is over.
    assert.equal(hook.press(key('t')), false);
    assert.equal(hook.calls.length, 1);
  } finally {
    hook.restore();
  }
});

test('le hook ouvre la carte avec G puis C, et l’indication de la séquence liste la lettre', async () => {
  const hook = await mountHook();
  try {
    hook.press(key('g'));
    assert.equal(hook.press(key('c')), true);
    assert.deepEqual(hook.calls, [['space', 'map']]);
  } finally {
    hook.restore();
  }
  const { ShortcutHint } = await createTree({}).load('frame/ShortcutHint.tsx');
  const text = renderToStaticMarkup(h(ShortcutHint)).replace(/<[^>]*>/g, '');
  assert.equal(text, 'G puis A Agenda · T Tâches · C Carte · G Git');
});

test('le hook retire son écoute de touches et son délai quand il est démonté', async () => {
  const hook = await mountHook();
  try {
    hook.press(key('g'));
    assert.equal(hook.timers.length, 1);
    assert.equal(hook.listeners.has('keydown'), true);
    hook.unmount();
    assert.equal(hook.listeners.has('keydown'), false, 'plus d’écoute sur la fenêtre');
    assert.equal(hook.timers.length, 0, 'plus de délai en attente');
  } finally {
    hook.restore();
  }
});

test('le hook désarme G quand le délai passe', async () => {
  const hook = await mountHook();
  try {
    hook.press(key('g'));
    hook.timers[0].fn();
    assert.deepEqual(hook.updates.at(-1), { index: 0, value: false });
    hook.press(key('a'));
    assert.deepEqual(hook.calls, [], 'A arrive trop tard');
  } finally {
    hook.restore();
  }
});

test('le hook lit la cible de l’événement et l’état des fenêtres', async () => {
  const field = element({ tagName: 'TEXTAREA' });
  const terminal = element({ tagName: 'TEXTAREA' }, { inTerminal: true });
  const hook = await mountHook();
  try {
    assert.equal(hook.press(digit(1, { metaKey: true }), field), true, '⌘1 marche depuis un champ');
    assert.equal(hook.press(digit(2, { metaKey: true }), terminal), true, '⌘2 marche depuis le terminal');
    assert.deepEqual(hook.calls, [
      ['project', 0],
      ['project', 1],
    ]);
    assert.equal(hook.press(digit(1, { ctrlKey: true }), terminal), false, 'Ctrl+1 reste au terminal');
    assert.equal(hook.calls.length, 2);
    // No fifth tab: the browser keeps ⌘5, wherever the focus is.
    assert.equal(hook.press(digit(5, { metaKey: true }), field), false);
    assert.equal(hook.press(digit(5, { metaKey: true }), terminal), false);
    assert.equal(hook.press(key('g'), field), false);
    assert.equal(hook.updates.length, 0, 'G dans un champ ne signale rien');
    assert.equal(hook.press(key('k', { metaKey: true }), field), true, '⌘K marche depuis un champ');
  } finally {
    hook.restore();
  }
  const modal = await mountHook({ modalOpen: true });
  try {
    assert.equal(modal.press(key('k', { metaKey: true })), false);
    assert.equal(modal.press(digit(1, { metaKey: true })), false);
    assert.equal(modal.press(digit(1, { metaKey: true }), field), false);
    assert.equal(modal.press(digit(1, { metaKey: true }), terminal), false);
    assert.deepEqual(modal.calls, []);
  } finally {
    modal.restore();
  }
});
