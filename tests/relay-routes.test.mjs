import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

// [SPEC-UI-15] The screen of a remote machine reads its data through `/m/<machine>/api/…`. The relay only forwards the
// routes of its list (`RELAYED_API_ROUTES`, server/remotes.ts); any other answers « Route non relayée ». This test reads
// the `/api/<route>` that `web/src` calls and fails when one is neither in that list nor declared local here with its
// reason, so that a route added to the interface cannot be forgotten.

const root = mkdtempSync(join(tmpdir(), 'cerebro-relay-routes-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
mkdirSync(process.env.CEREBRO_DATA_DIR);
const { relayableApiPath } = await import('../server/remotes.ts');
after(() => rmSync(root, { recursive: true, force: true }));

// Called by the interface but answered by this machine, whichever machine is displayed.
const LOCAL = new Map([
  ['machines', 'the list of the machines is read on the local machine (getMachines, web/src/api.ts)'],
  ['bug-reports', 'a report goes to the machine that serves the interface ([SPEC-BR-5])'],
  ['auth', 'the token of the local machine (web/src/App.tsx); a relayed 401 must not open the token screen'],
]);
// `/api/${kind}/…`: the first segment is a variable, so each file that builds one lists the values it can take.
const DYNAMIC_FIRST_SEGMENT = new Map([['api.ts', ['tasks', 'epics']]]);

const WEB = fileURLToPath(new URL('../web/src', import.meta.url));
const SOURCES = readdirSync(WEB, { recursive: true })
  .filter((file) => /\.tsx?$/.test(file))
  .sort();
// A string that starts with `/api/` (a comment that names a route is not a call).
const CALL = /(['"`])\/api\/([^'"`\s$?]*)/g;

const calls = [];
for (const file of SOURCES) {
  readFileSync(join(WEB, file), 'utf8')
    .split('\n')
    .forEach((text, index) => {
      for (const match of text.matchAll(CALL)) calls.push({ file, line: index + 1, rest: match[2] });
    });
}
const where = ({ file, line, rest }) => `web/src/${file}:${line} /api/${rest}`;
const dynamic = calls.filter((call) => call.rest === '');
const fixed = calls.filter((call) => call.rest !== '');
const firstSegment = (rest) => rest.split('/')[0];

test('the scan finds the calls of the interface', () => {
  const routes = new Set(fixed.map((call) => firstSegment(call.rest)));
  for (const route of ['sessions', 'projects', 'tasks', 'machines', 'auth', 'global-backlog'])
    assert.ok(routes.has(route), `no call to /api/${route} found: the scan no longer reads web/src`);
  assert.ok(fixed.length > 100, `${fixed.length} calls found`);
});

test('every route the interface calls is relayed to a remote machine or declared local', () => {
  const missing = fixed
    .filter((call) => !relayableApiPath(call.rest) && !LOCAL.has(firstSegment(call.rest)))
    .map(where);
  assert.deepEqual(
    missing,
    [],
    'Add the route to RELAYED_API_ROUTES (server/remotes.ts), or to LOCAL in this test with the reason it stays local',
  );
});

test('[SPEC-AG-7] the routes of the agenda are relayed, the id of an occurrence with its @ and its encoded form', () => {
  const paths = [
    'agenda',
    'scheduled-items',
    'scheduled-items/6f1c',
    'scheduled-items/6f1c/run-now',
    'scheduled-runs/6f1c',
    'scheduled-runs/6f1c@1804750200000',
    'scheduled-runs/6f1c%401804750200000',
  ];
  for (const path of paths) assert.equal(relayableApiPath(path), true, path);
  for (const path of ['scheduled', 'scheduled-run', 'agendas', 'scheduled-items%2Frun-now'])
    assert.equal(relayableApiPath(path), false, path);
});

test('a route declared local is not relayed', () => {
  for (const route of LOCAL.keys()) assert.equal(relayableApiPath(route), false, route);
});

test('a path whose first segment is a variable is listed with the values it takes, all relayed', () => {
  const unlisted = dynamic.filter((call) => !DYNAMIC_FIRST_SEGMENT.has(call.file)).map(where);
  assert.deepEqual(unlisted, [], 'List the values of the variable in DYNAMIC_FIRST_SEGMENT');
  for (const [file, values] of DYNAMIC_FIRST_SEGMENT) {
    assert.ok(
      dynamic.some((call) => call.file === file),
      `${file} no longer builds such a path`,
    );
    for (const value of values) assert.equal(relayableApiPath(value), true, `${file} : ${value}`);
  }
});
