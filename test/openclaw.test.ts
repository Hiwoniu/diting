// OpenClaw：各 agent 库里的会话列表（B 档）
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('openclaw');
after(() => dropHome(home));
const O = await import('../src/sources/openclaw.ts');
const { defaults } = await import('../src/config.ts');
const st = path.join(home, '.openclaw');

test('没装、没建 agent：没有发现，不抛错', async () => {
  assert.equal((await O.scanOpenclaw(defaults(), path.join(home, 'nope'))).ok, false);
  fs.mkdirSync(st, { recursive: true });
  const r = await O.scanOpenclaw(defaults(), st);
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
});

test('列出会话：标题、未读、在跑；子 agent、内部、归档的不列', async () => {
  const now = Date.now(), t = now - 3600000;
  const db = path.join(st, 'agents', 'main', 'agent', 'openclaw-agent.sqlite');
  fs.mkdirSync(path.dirname(db), { recursive: true });
  execFileSync('/usr/bin/sqlite3', [db, `create table session_nodes (session_key text primary key, current_session_id text, entry_json text, updated_at integer, status text, created_via text, created_at integer, parent_session_key text, spawned_by text, label text, display_name text, archived_at integer, last_read_at integer, last_interaction_at integer, last_activity_at integer);
    insert into session_nodes values
      ('agent:main:main','a','{}',${t},'done','operator',${t - 1000},null,null,null,null,null,${t - 500},null,${t}),
      ('agent:main:telegram:dm:1','b','{"displayName":"和小王的私聊"}',${now - 60000},'running','channel',${t},null,null,null,null,null,null,null,${now - 60000}),
      ('agent:main:sub','c','{}',${t},'done','spawn',${t},'agent:main:main',null,null,null,null,null,null,${t}),
      ('agent:main:old','d','{}',${t},'done','operator',${t},null,null,'归档了',null,${t},null,null,${t});`]);
  const r = await O.scanOpenclaw(defaults(), st, now);
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.sessions.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(by).sort(), ['agent:main:main', 'agent:main:telegram:dm:1']);
  assert.equal(by['agent:main:main'].title, 'main:main'); assert.equal(by['agent:main:main'].state, 'waiting'); assert.equal(by['agent:main:main'].hint, '有新回复还没看');
  assert.equal(by['agent:main:telegram:dm:1'].title, '和小王的私聊'); assert.equal(by['agent:main:telegram:dm:1'].state, 'running');
  assert.equal(O.default.bodyless, true);
  assert.equal(O.default.open!.resume!('agent:main:main'), 'openclaw tui --session agent:main:main');
});
