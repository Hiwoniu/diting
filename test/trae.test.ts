// Trae：C 档，只看装没装、库是不是加密，声明通知旁听
import { makeHome, dropHome } from './_home.ts';
const HOME = makeHome('trae');
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { probeTrae, dbKind } from '../src/sources/trae.ts';
import source from '../src/sources/trae.ts';

after(() => dropHome(HOME));

test('Trae：认出 CN 版、库加密；国际版没装不列；声明 notice.only', () => {
  const home = path.join(HOME, 'h');
  const db = path.join(home, 'Library', 'Application Support', 'Trae CN', 'ModularData', 'ai-agent', 'database.db');
  fs.mkdirSync(path.dirname(db), { recursive: true });
  fs.writeFileSync(db, Buffer.from('37b9231997bd47af25b63fa13192e127e509044a40ddffe0', 'hex'));
  assert.deepEqual(probeTrae(home), [{ label: 'Trae CN', db: 'encrypted' }]);
  const plain = path.join(HOME, 'plain.db');
  fs.writeFileSync(plain, Buffer.concat([Buffer.from('SQLite format 3\0', 'latin1'), Buffer.alloc(84)]));
  assert.equal(dbKind(plain), 'plain');
  assert.equal(dbKind(path.join(HOME, 'none.db')), 'none');
  fs.mkdirSync(path.join(home, '.trae'));
  assert.deepEqual(probeTrae(home).map((f) => f.label), ['Trae', 'Trae CN']);
  assert.deepEqual(probeTrae(path.join(HOME, 'empty')), []);
  assert.equal(source.notice?.only, true);
  assert.ok(source.notice?.names.includes('Trae CN'));
  assert.equal(source.open?.app?.({ agentLabel: 'Trae CN' } as any), 'Trae CN');
  assert.equal(source.open?.app?.({ agentLabel: 'Trae' } as any), 'Trae');
});
