// 咕咕：桌面数据目录从 desktop-user-data-path 读；sessions + messages → 会话；归档、子会话不列；等你确认的提示
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('gugu');
const dir = path.join(ROOT, '.tmp', `test-gugu-${process.pid}`);
const gh = path.join(dir, '.gugu'), data = path.join(dir, '咕咕数据');
fs.mkdirSync(gh, { recursive: true }); fs.mkdirSync(data, { recursive: true });
const U = await import('../src/sources/gugu.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(dir); });

const MIN = 60000, DAY = 86400000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const s = defaults();
const t = (ms: number) => new Date(NOW - ms).toISOString().slice(0, 19).replace('T', ' ');
const q = (v: any) => (v === null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);

test('数据目录', () => {
  fs.writeFileSync(path.join(gh, 'desktop-user-data-path'), data + '\n');
  assert.equal(U.guguDataDir(gh), data);
  assert.equal(U.guguDb(gh), path.join(data, 'gugu4.db'));
});

test('扫描：等你、等你确认、在跑、归档和子会话不列、过期', async () => {
  const db = path.join(data, 'gugu4.db');
  const S = [
    // id, title, provider, last, status, seen, archived, parent
    ['s1', '修登录', 'claude', t(30 * MIN), 'idle', 0, null, null],
    ['s2', '跑迁移', 'codex', t(20 * MIN), 'needs_approval', 1, null, null],
    ['s3', '写文档', 'claude', t(MIN), 'running', 1, null, null],
    ['s4', '归档的', 'claude', t(MIN), 'idle', 1, t(MIN), null],
    ['s5', '子会话', 'claude', t(MIN), 'idle', 1, null, 's1'],
    ['s6', '老的', 'claude', t(9 * DAY), 'idle', 1, null, null],
  ];
  const sql = `CREATE TABLE projects (id text PRIMARY KEY NOT NULL, name text NOT NULL, path text NOT NULL);
CREATE TABLE sessions (id text PRIMARY KEY NOT NULL, project_id text NOT NULL, provider text, config text, created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, last_interacted_at text, provider_session_id text, agent_status text, agent_status_seen integer DEFAULT 1, agent_status_detail text, runtime text, is_pinned integer DEFAULT 0 NOT NULL, parent_session_id text, spawned_by_extension_id text, spawned_by_session_id text, archived_at text, workspace_id text, linked_issue text, automation_run_id text, title text DEFAULT '' NOT NULL, life_hold text);
CREATE TABLE messages (id text PRIMARY KEY NOT NULL, session_id text NOT NULL, content text NOT NULL, sender text NOT NULL, timestamp text DEFAULT CURRENT_TIMESTAMP NOT NULL, metadata text);
insert into projects values ('p1', '项目', '/Users/x/项目');
` + S.map((r) => `insert into sessions (id, project_id, title, provider, created_at, updated_at, last_interacted_at, agent_status, agent_status_seen, archived_at, parent_session_id) values (${q(r[0])}, 'p1', ${q(r[1])}, ${q(r[2])}, ${q(t(2 * DAY))}, ${q(r[3])}, ${q(r[3])}, ${q(r[4])}, ${r[5]}, ${q(r[6])}, ${q(r[7])});`).join('\n')
    + `\ninsert into messages values ('m1', 's1', '登录页报错了', 'user', ${q(t(40 * MIN))}, null);
insert into messages values ('m2', 's1', '修好了，是令牌过期。', 'assistant', ${q(t(30 * MIN))}, null);`;
  execFileSync('/usr/bin/sqlite3', [db], { input: sql });
  const r = await U.scanGugu(s, true, db, NOW);
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by).sort(), ['s1', 's2', 's3', 's6']);
  assert.equal(by.s1.state, 'waiting'); assert.equal(by.s1.cwd, '/Users/x/项目'); assert.match(by.s1.hint, /新回复/);
  assert.equal(by.s1.agg.lastPrompt, '登录页报错了'); assert.deepEqual(by.s1.agg.lastTexts, ['修好了，是令牌过期。']);
  assert.equal(by.s2.state, 'waiting'); assert.match(by.s2.hint, /等你/);
  assert.equal(by.s3.state, 'running');
  assert.equal(by.s6.state, 'closed');
});

test('没有库：没有发现', async () => {
  assert.match((await U.scanGugu(s, false, path.join(dir, '不存在.db'), NOW)).tag, /没有发现/);
});
