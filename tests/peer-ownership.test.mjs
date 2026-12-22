import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';

// [SPEC-SL-2] The Slack commands are gone. The lead of a project present on several machines only decides which
// machine sends the Slack results of its operations; the general responder and the announcement of a name conflict
// no longer exist, and what older machines or an older peers.json still carry about them is read and dropped.
const root = mkdtempSync(join(os.tmpdir(), 'cerebro-peer-ownership-'));
process.env.CEREBRO_DATA_DIR = join(root, 'data');
delete process.env.CEREBRO_BIND_TOKEN;
delete process.env.CEREBRO_SLACK_TOKEN;
delete process.env.CEREBRO_SLACK_USER;
mock.method(os, 'homedir', () => root);
syncBuiltinESMExports();

const { MACHINE_NAME } = await import('../server/config.ts');
const { CerebroDatabase } = await import('../server/db.ts');
const { UpdateManager } = await import('../server/updates.ts');
const { PeerSync, syncPayloadFrom } = await import('../server/peers.ts');
const { buildServer } = await import('../server/index.ts');

mock.method(UpdateManager.prototype, 'start', () => {});
mock.method(PeerSync.prototype, 'sync', async function () {
  this.markReady();
  this.markSynced();
});

const stateFile = join(root, 'data', 'peers.json');
mkdirSync(join(root, 'data'), { recursive: true });
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

// A second machine, by its instance id: an invented one.
const OTHER = '00000000-0000-4000-8000-000000000001';
const OTHER_NAME = 'Other machine';
const ORIGIN = 'github.com/acme/shared';
const claim = (owner, ownerName, at, auto = false) => ({ owner, ownerName, at, auto });

// A local project also present on OTHER, with the same git origin; PeerSync.sync is mocked, so the origin is set here.
function sharedProject() {
  rmSync(stateFile, { force: true });
  const db = new CerebroDatabase(':memory:');
  const project = db.createProject('Shared', root);
  const peers = new PeerSync(db, () => {});
  peers.origins.set(project.id, ORIGIN);
  const posted = [];
  peers.setSlackPoster(async (text) => {
    posted.push(text);
  });
  const payload = (fields) => ({
    instanceId: OTHER,
    machine: OTHER_NAME,
    projects: [{ name: 'Shared', origin: ORIGIN, appearedAt: project.createdAt }],
    claims: {},
    version: null,
    ...fields,
  });
  return { db, project, peers, posted, payload };
}

test('a peers.json written before the removal loads without error and loses the general claim and `announced` at its next write', () => {
  writeFileSync(
    stateFile,
    JSON.stringify({
      claims: { ' general': claim(OTHER, OTHER_NAME, 5), shared: claim(OTHER, OTHER_NAME, 6) },
      renamedAt: {},
      peers: {},
      notices: [],
      announced: ['project:other'],
    }),
  );
  const errors = mock.method(console, 'error', () => {});
  const db = new CerebroDatabase(':memory:');
  const project = db.createProject('Shared', root);
  const peers = new PeerSync(db, () => {});
  try {
    assert.deepEqual(errors.mock.calls, [], 'no error logged while loading');
    assert.deepEqual(Object.keys(peers.state.claims), ['shared'], 'the general claim is ignored, the other kept');
    assert.equal('announced' in peers.state, false);
    peers.renamed(project.id);
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
    assert.deepEqual(Object.keys(saved).sort(), ['claims', 'notices', 'peers', 'renamedAt']);
    assert.deepEqual(Object.keys(saved.claims), ['shared']);
  } finally {
    peers.stop();
    errors.mock.restore();
    db.close();
  }
});

test('a payload from an older machine that still carries the general claim is read without it and not sent back', () => {
  const body = {
    instanceId: OTHER,
    machine: OTHER_NAME,
    projects: [],
    claims: { ' general': claim(OTHER, OTHER_NAME, 5), shared: claim(OTHER, OTHER_NAME, 6) },
    version: null,
  };
  const payload = syncPayloadFrom(body);
  assert.deepEqual(Object.keys(payload.claims), ['shared']);

  rmSync(stateFile, { force: true });
  const db = new CerebroDatabase(':memory:');
  const peers = new PeerSync(db, () => {});
  try {
    const answer = peers.receive(payload);
    assert.deepEqual(Object.keys(answer.claims), ['shared']);
  } finally {
    peers.stop();
    db.close();
  }
});

test('the notices of a shared project say which machine sends the Slack results of the operations it runs', async () => {
  const { db, project, peers, posted, payload } = sharedProject();
  try {
    // The project appeared here after it did on the other machine: Cerebro leaves the lead to the other one.
    peers.receive(payload({ projects: [{ name: 'Shared', origin: ORIGIN, appearedAt: project.createdAt + 10_000 }] }));
    assert.equal(peers.owns('Shared'), false);
    assert.deepEqual(
      peers.notices().map((notice) => notice.text),
      [
        `« Shared » existe aussi sur ${OTHER_NAME} (même dépôt) : Cerebro lui a donné la main. Les résultats des opérations lancées sur cette machine ne sont pas envoyés sur Slack.`,
      ],
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(posted, [], 'the machine without the lead posts nothing');
  } finally {
    peers.stop();
    db.close();
  }

  const local = sharedProject();
  try {
    // The project appeared here before: this machine keeps the lead and says so in the DM.
    local.peers.receive(
      local.payload({ projects: [{ name: 'Shared', origin: ORIGIN, appearedAt: local.project.createdAt - 10_000 }] }),
    );
    assert.equal(local.peers.owns('Shared'), true);
    const text = `« Shared » existe aussi sur ${OTHER_NAME} (même dépôt) : Cerebro a donné la main à ${MACHINE_NAME}. Les résultats des opérations lancées sur ${MACHINE_NAME} sont envoyés sur Slack ; ceux des opérations lancées sur ${OTHER_NAME} ne le sont pas.`;
    assert.deepEqual(
      local.peers.notices().map((notice) => notice.text),
      [text],
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(local.posted, [`:twisted_rightwards_arrows: ${text}`]);

    // The other machine then takes the lead by hand.
    local.peers.receive(
      local.payload({
        projects: [{ name: 'Shared', origin: ORIGIN, appearedAt: local.project.createdAt - 10_000 }],
        claims: { shared: claim(OTHER, OTHER_NAME, Date.now() + 60_000) },
      }),
    );
    assert.equal(local.peers.owns('Shared'), false);
    assert.equal(
      local.peers.notices()[0].text,
      `${OTHER_NAME} a pris la main sur « Shared » : les résultats des opérations lancées sur cette machine ne sont plus envoyés sur Slack.`,
    );
  } finally {
    local.peers.stop();
    local.db.close();
  }
});

test('[SPEC-SL-2] onLead is called when this machine sends the results of a project again after another one held the lead', () => {
  const { db, project, peers, payload } = sharedProject();
  const taken = [];
  peers.onLead = (id) => taken.push(id);
  const earlier = [{ name: 'Shared', origin: ORIGIN, appearedAt: project.createdAt - 10_000 }];
  const claimedByOther = (at) => ({ shared: claim(OTHER, OTHER_NAME, at) });
  try {
    // The lead comes to this machine from nobody: no result was set aside, nothing to send.
    peers.receive(payload({ projects: earlier }));
    assert.equal(peers.owns('Shared'), true);
    assert.deepEqual(taken, []);

    // The other machine takes it by hand: it is that machine that sends now.
    peers.receive(payload({ projects: earlier, claims: claimedByOther(Date.now() + 60_000) }));
    assert.equal(peers.owns('Shared'), false);
    assert.deepEqual(taken, []);

    // This machine takes it back by hand: what was set aside goes out. Taking it again changes nothing.
    assert.equal(peers.acquire(project)?.owner, 'local');
    assert.deepEqual(taken, [project.id]);
    peers.acquire(project);
    assert.deepEqual(taken, [project.id]);

    // The other one takes it again, then no longer has the project: nobody holds the lead, this machine sends.
    peers.receive(payload({ projects: earlier, claims: claimedByOther(Date.now() + 120_000) }));
    assert.equal(peers.owns('Shared'), false);
    assert.deepEqual(taken, [project.id]);
    peers.receive(payload({ projects: [], claims: claimedByOther(Date.now() + 120_000) }));
    assert.equal(peers.owns('Shared'), true);
    assert.deepEqual(taken, [project.id, project.id]);
  } finally {
    peers.stop();
    db.close();
  }
});

test('a project with the same name but another repository raises no announcement and leaves each machine sending its own results', async () => {
  const { db, project, peers, posted, payload } = sharedProject();
  try {
    peers.receive(payload({ projects: [{ name: 'Shared', origin: 'github.com/acme/elsewhere', appearedAt: 1 }] }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(peers.notices(), []);
    assert.deepEqual(posted, []);
    assert.equal(peers.owns('Shared'), true, 'no lead is held: this machine sends the results of its own project');
    // The status keeps reporting the conflict, for the interface of an older machine.
    assert.deepEqual(peers.projectStatus(project), {
      shared: false,
      conflict: true,
      peerMachine: OTHER_NAME,
      owner: null,
      ownerMachine: null,
    });
    assert.equal(peers.acquire(project), null, 'the lead cannot be taken while the names conflict');
    assert.equal('announced' in JSON.parse(readFileSync(stateFile, 'utf8')), false);
  } finally {
    peers.stop();
    db.close();
  }
});

test('the routes of the general Slack responder no longer exist, the lead of a project is still served', async () => {
  rmSync(stateFile, { force: true });
  const app = await buildServer();
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/api/slack/general' })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: '/api/slack/general/acquire' })).statusCode, 404);
    const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Route', path: root } });
    assert.equal(created.statusCode, 201, created.body);
    const status = await app.inject({ method: 'GET', url: `/api/projects/${created.json().id}/slack` });
    assert.equal(status.statusCode, 200, status.body);
    assert.deepEqual(Object.keys(status.json()).sort(), ['conflict', 'owner', 'ownerMachine', 'peerMachine', 'shared']);
  } finally {
    await app.close();
  }
});
