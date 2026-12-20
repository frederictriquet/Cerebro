import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attentionCounts, needsAttention } from '../web/src/format.ts';
import { scopeAttention } from '../web/src/frame/scope.ts';
import { updateAttentionFromSessions } from '../web/src/notify.ts';

// [SPEC-UI-3] One count for the favicon, the tab title, the bell, the badge of the rail, the scope tabs, the machines and
// the epic groups. A session counts while it waits for an answer, read or not; a finished turn counts until its alert
// is read; findings count until they are imported.
const link = { rel: '', type: '', href: '' };
const fakeDocument = {
  title: 'Cerebro',
  querySelector: () => link,
  createElement: () => link,
  head: { appendChild: () => {} },
};
globalThis.document = fakeDocument;

function session(id, projectId, status, attention, pendingFindings = 0) {
  return { id, projectId, status, attention, pendingFindings };
}

// Each line says what it stands for.
const sessions = [
  session('permission-seen', 'p1', 'waiting', false),
  session('question-unread', 'p1', 'waiting', true),
  session('turn-unread', 'p1', 'idle', true),
  session('turn-read', 'p1', 'idle', false),
  session('findings', 'p2', 'exited', false, 3),
  session('running', 'p2', 'running', false),
  session('quiet', 'p2', 'exited', false),
];

const titleCount = () => Number(/\((\d+)\)/.exec(fakeDocument.title)?.[1] ?? 0);
const faviconKind = () => {
  const svg = decodeURIComponent(link.href.replace('data:image/svg+xml,', ''));
  return svg.includes('>?<') ? 'waiting' : svg.includes("r='6'") ? 'idle' : 'none';
};

test('a session that waits for an answer is counted and listed whether or not its alert was read', () => {
  assert.equal(needsAttention(sessions[0]), true, 'a permission looked at and left unanswered');
  assert.equal(needsAttention(sessions[1]), true);
  assert.equal(needsAttention(sessions[3]), false, 'a finished turn that was read is not');
  assert.equal(needsAttention(sessions[2]), true, 'a finished turn not read yet is');
  assert.equal(needsAttention(sessions[4]), true, 'findings to import');
  assert.equal(needsAttention(sessions[5]), false);
  assert.equal(needsAttention(sessions[6]), false);
});

test('the title, the favicon, the bell and the rail give the same number', () => {
  const counts = attentionCounts(sessions);
  assert.deepEqual(counts, { total: 4, waiting: 2, pendingFindings: 3 });

  updateAttentionFromSessions(sessions);
  const bell = sessions.filter(needsAttention).length;
  assert.equal(titleCount(), counts.total, 'tab title');
  assert.equal(bell, counts.total, 'bell');
  assert.equal(scopeAttention(sessions, null).total, counts.total, 'rail, every project');
  assert.equal(
    scopeAttention(sessions, 'p1').total + scopeAttention(sessions, 'p2').total,
    counts.total,
    'scope tabs add up to the whole',
  );
  assert.equal(faviconKind(), 'waiting', 'a waiting session lights the favicon');
  assert.match(fakeDocument.title, /3 findings à traiter/);
});

test('a waiting session leaves the count when it gets its answer, and a read turn never enters it', () => {
  const answered = sessions.map((item) =>
    item.status === 'waiting' ? { ...item, status: 'running', attention: false } : item,
  );
  updateAttentionFromSessions(answered);
  assert.equal(titleCount(), 2, 'the unread turn and the findings remain');
  assert.equal(attentionCounts(answered).waiting, 0);
  assert.equal(faviconKind(), 'idle', 'no question left: the favicon only says something is done');
  updateAttentionFromSessions([sessions[3], sessions[6]]);
  assert.equal(fakeDocument.title, 'Cerebro');
  assert.equal(faviconKind(), 'none');
});
