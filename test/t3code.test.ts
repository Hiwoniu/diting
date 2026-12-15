// T3 Code：只列现有信源读不到的线程（导入来的、走 Claude Code / Codex 等的略过）
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('t3code');
after(() => dropHome(home));
const T = await import('../src/sources/t3code.ts');
const { defaults } = await import('../src/config.ts');
const t3 = path.join(home, '.t3');

test('没装：没有发现', async () => {
  const r = await T.scanT3(defaults(), path.join(home, 'nope'));
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
});

test('只列别的信源读不到的线程；状态按最后一轮和最后一条消息', async () => {
  const now = Date.now(), iso = (x: number) => new Date(x).toISOString(), t = now - 3600000;
  const db = path.join(t3, 'userdata', 'statev2.sqlite');
  fs.mkdirSync(path.dirname(db), { recursive: true });
  const th = (id: string, prov: string, extra: any = {}) => `('${id}','pr','${id}标题','${prov}',null,'${iso(t)}','${iso(t + 5000)}',null,null,'${JSON.stringify(extra)}')`;
  execFileSync('/usr/bin/sqlite3', [db, `create table orchestration_v2_projection_threads (thread_id text, project_id text, title text, default_provider text, provider_instance_id text, created_at text, updated_at text, archived_at text, deleted_at text, payload_json text);
    create table projection_projects (project_id text, title text, workspace_root text);
    create table orchestration_v2_projection_runs (run_id text, thread_id text, ordinal integer, status text);
    create table orchestration_v2_projection_messages (message_id text, thread_id text, role text, streaming integer, created_at text, updated_at text, payload_json text);
    insert into projection_projects values ('pr','p','/w/p');
    insert into orchestration_v2_projection_threads values ${th('import:codex:1', 'codex')}, ${th('c1', 'claudeAgent')}, ${th('k1', 'kiro')}, ${th('g1', 'grok', { settledAt: iso(t + 9000) })}, ${th('g2', 'grok')};
    insert into orchestration_v2_projection_runs values ('r1','g2',1,'running');
    insert into orchestration_v2_projection_messages values
      ('1','k1','user',0,'${iso(t)}','${iso(t)}','{"text":"查一下日志"}'), ('2','k1','assistant',0,'${iso(t + 5000)}','${iso(t + 5000)}','{"text":"查完了"}'),
      ('3','g1','user',0,'${iso(t)}','${iso(t)}','{"text":"a"}'), ('4','g1','assistant',0,'${iso(t + 1)}','${iso(t + 1)}','{"text":"b"}'),
      ('5','g2','user',0,'${iso(now - 60000)}','${iso(now - 60000)}','{"text":"跑起来"}');`]);
  const r = await T.scanT3(defaults(), t3, true, now);
  assert.equal(r.ok, true); assert.match(r.note || '', /另有 2 个线程/);
  const by = Object.fromEntries(r.sessions.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(by).sort(), ['g1', 'g2', 'k1']);
  assert.equal(by.k1.state, 'waiting'); assert.equal(by.k1.cwd, '/w/p'); assert.deepEqual(by.k1.agg.lastTexts, ['查完了']); assert.equal(by.k1.origin, 'kiro');
  assert.equal(by.g1.state, 'closed'); // 在 T3 里点了已处理
  assert.equal(by.g2.state, 'running');
  assert.deepEqual(T.default.notice?.bundles, ['com.t3tools.t3code']);
});
