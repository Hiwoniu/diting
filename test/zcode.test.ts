// ZCode：内核会话库（OpenCode 老版表结构）+ 桌面任务索引
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('zcode');
after(() => dropHome(home));
const Z = await import('../src/sources/zcode.ts');
const { defaults } = await import('../src/config.ts');
const zh = path.join(home, '.zcode');
const sql = (db: string, s: string) => { fs.mkdirSync(path.dirname(db), { recursive: true }); execFileSync('/usr/bin/sqlite3', [db, s]); };
const j = (o: any) => `'${JSON.stringify(o).replace(/'/g, "''")}'`;

test('没装：没有发现', async () => {
  const r = await Z.scanZcode(defaults(), path.join(home, 'nope'));
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
});

test('读出会话：说完了算等你，没说完且进程在算在跑；归档、子会话、桌面里删掉的不列；隐藏消息不算', async () => {
  const now = Date.now(), t = now - 20 * 60000;
  const db = path.join(zh, 'cli', 'db', 'db.sqlite');
  sql(db, `create table session (id text primary key, project_id text, parent_id text, slug text, directory text, title text, version text, time_created integer, time_updated integer, time_archived integer, time_deleted integer, last_outcome text);
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text, sequence integer);
    create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text, sequence integer);
    insert into session values ('s1','p',null,'a','/w/a','修登录','1',${t},${t + 3000},null,null,null),
      ('s2','p',null,'b','/w/b','跑测试','1',${now - 60000},${now - 30000},null,null,null),
      ('s3','p',null,'c','/w/c','归档的','1',${t},${t},${t},null,null),
      ('s4','p','s1','d','/w/a','子会话','1',${t},${t},null,null,null),
      ('s5','p',null,'e','/w/e','删掉的','1',${t},${t + 3000},null,null,null);
    insert into message values ('m1','s1',${t},${t},${j({ role: 'user', time: { created: t } })},0),
      ('m2','s1',${t + 1000},${t + 2000},${j({ role: 'assistant', time: { created: t + 1000, completed: t + 2000 }, finish: 'stop', cost: 0.02 })},1),
      ('m3','s1',${t + 2500},${t + 2500},${j({ role: 'user', time: { created: t + 2500 }, semantics: { transcriptVisibility: 'hidden' } })},2),
      ('m4','s2',${now - 60000},${now - 60000},${j({ role: 'user', time: { created: now - 60000 } })},0),
      ('m5','s2',${now - 30000},${now - 30000},${j({ role: 'assistant', time: { created: now - 30000 } })},1),
      ('m6','s5',${t},${t},${j({ role: 'user', time: { created: t } })},0);
    insert into part values ('p1','m1','s1',${t},${t},${j({ type: 'text', text: '登录页报错了' })},0),
      ('p2','m2','s1',${t + 1000},${t + 1000},${j({ type: 'text', text: '已修好' })},0),
      ('p3','m3','s1',${t + 2500},${t + 2500},${j({ type: 'text', text: '内部提示' })},0),
      ('p4','m4','s2',${now - 60000},${now - 60000},${j({ type: 'text', text: '跑一遍测试' })},0),
      ('p5','m5','s2',${now - 30000},${now - 30000},${j({ type: 'tool', tool: 'bash', state: { status: 'running' } })},0),
      ('p6','m6','s5',${t},${t},${j({ type: 'text', text: 'x' })},0);`);
  sql(path.join(zh, 'v2', 'tasks-index.sqlite'), `create table tasks (task_id text, title text, archived integer, deleted integer, unread_at integer, cli_last_outcome text);
    insert into tasks values ('s1','登录页修复',0,0,${t + 2000},null), ('s5','删掉的',0,1,null,null);`);
  const r = await Z.scanZcode(defaults(), zh, true, now);
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.sessions.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(by).sort(), ['s1', 's2']);
  assert.equal(by.s1.state, 'waiting'); assert.equal(by.s1.title, '登录页修复'); assert.equal(by.s1.hint, '有新回复还没看');
  assert.equal(by.s1.agg.firstPrompt, '登录页报错了'); assert.deepEqual(by.s1.agg.lastTexts, ['已修好']); assert.equal(by.s1.agg.prompts, 1);
  assert.equal(by.s1.cwd, '/w/a');
  assert.equal(by.s2.state, 'running'); assert.equal(by.s2.agg.pendingTool, 'bash');
  const r2 = await Z.scanZcode(defaults(), zh, false, now);
  assert.equal(r2.sessions.find((s) => s.id === 's2')!.state, 'closed');
  assert.deepEqual(Z.default.notice?.bundles, ['dev.zcode.app']);
});
