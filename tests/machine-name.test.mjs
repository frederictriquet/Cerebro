import assert from 'node:assert/strict';
import { test } from 'node:test';
import { machineNameOf } from '../web/src/machine-name.ts';

const info = {
  local: { name: 'Atelier', version: null },
  remotes: [{ id: 'm2', name: 'Cave', status: null }],
};

test('la machine affichée : celle-ci quand aucune autre n’est choisie, la distante par son nom, son identifiant faute de nom', () => {
  assert.equal(machineNameOf(null, info), 'Atelier');
  assert.equal(machineNameOf('m2', info), 'Cave');
  assert.equal(machineNameOf('m9', info), 'm9', 'une machine qui n’est pas listée : son identifiant');
  assert.equal(machineNameOf(null, null), 'Cette machine', 'avant la première lecture');
  assert.equal(machineNameOf('m2', null), 'm2');
});
