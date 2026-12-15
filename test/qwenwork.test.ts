// QwenWork：从应用库 chats 表读出对话列表；秒转毫秒、归档 / 删除跳过、没名字用第一句话、默认工作区归虚拟项目
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('qwenwork');
const support = path.join(ROOT, '.tmp', `test-qwenwork-${process.pid}`, 'QwenWork');
fs.mkdirSync(path.join(support, 'data'), { recursive: true });
const W = await import('../src/sources/qwenwork.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(path.dirname(support)); });

const DAY = 86400000;
const settings = () => { const s = defaults(); s.scanDays = 30; s.staleDays = 5; return s; };
const q = (s: string | null) => (s === null ? 'null' : `'${s.replace(/'/g, "''")}'`);

test('列表：最近的算等你，老的算关了；归档、删除、超出天数的不列；没名字用第一句话', async () => {
  const NOW = Date.now();
  const sec = (ms: number) => Math.floor(ms / 1000);
  const ws = path.join(support, 'workspace');
  const rows: [string, string | null, number, number | null, number | null, string | null][] = [
    ['c1', '整理周报', sec(NOW - 3600e3), null, null, null],
    ['c2', null, sec(NOW - 2 * 3600e3), null, null, null],
    ['c3', '老对话', sec(NOW - 10 * DAY), null, null, null],
    ['c4', '归档了', sec(NOW - 3600e3), sec(NOW), null, null],
    ['c5', '删了', sec(NOW - 3600e3), null, sec(NOW), null],
    ['c6', '太老', sec(NOW - 60 * DAY), null, null, null],
    ['c7', '在工作树里', sec(NOW - 3600e3), null, null, '/x/仓库'],
  ];
  const sql = `CREATE TABLE projects (id text PRIMARY KEY NOT NULL, name text NOT NULL, path text NOT NULL, created_at integer);
CREATE TABLE chats (id text PRIMARY KEY NOT NULL, name text, project_id text NOT NULL, created_at integer, updated_at integer, archived_at integer, worktree_path text, deleted_at integer);
CREATE TABLE messages (id text PRIMARY KEY NOT NULL, message_id text NOT NULL, chat_id text NOT NULL, sub_chat_id text NOT NULL, sequence integer NOT NULL, role text NOT NULL, parts text DEFAULT '[]' NOT NULL, searchable_text text, created_at integer);
insert into projects values ('p1', 'workspace', ${q(ws)}, 1);
` + rows.map(([id, name, upd, arch, del, wt]) => `insert into chats values (${q(id)}, ${q(name)}, 'p1', ${upd - 60}, ${upd}, ${arch ?? 'null'}, ${q(wt)}, ${del ?? 'null'});`).join('\n') +
    `\ninsert into messages values ('m1', 'm1', 'c2', 's', 1, 'user', '[]', '帮我查一下天气', 1);`;
  const db = W.qwenworkDb(support);
  execFileSync('/usr/bin/sqlite3', [db], { input: sql });
  const r = await W.scanQwenwork(settings(), { support, now: NOW });
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.sessions.map((x: any) => [x.id, x]));
  assert.deepEqual(Object.keys(by).sort(), ['c1', 'c2', 'c3', 'c7']);
  assert.equal(by.c1.state, 'waiting');
  assert.equal(by.c1.lastTs, Math.floor((NOW - 3600e3) / 1000) * 1000);
  assert.equal(by.c1.cwd, W.QWENWORK_ROOT);
  assert.equal(by.c2.title, '帮我查一下天气');
  assert.equal(by.c3.state, 'closed');
  assert.equal(by.c7.cwd, '/x/仓库');
  assert.equal(by.c1.agentLabel, 'QwenWork');
});

test('没装、表不对：不抛错', async () => {
  const none = await W.scanQwenwork(settings(), { support: path.join(support, '没有') });
  assert.equal(none.found, false);
  const bad = path.join(path.dirname(support), 'Bad');
  fs.mkdirSync(path.join(bad, 'data'), { recursive: true });
  execFileSync('/usr/bin/sqlite3', [W.qwenworkDb(bad)], { input: 'create table other (a);' });
  const r = await W.scanQwenwork(settings(), { support: bad });
  assert.equal(r.ok, false);
  assert.equal(W.toMs(1794141068), 1794141068000);
  assert.equal(W.toMs(1794141068000), 1794141068000);
});
