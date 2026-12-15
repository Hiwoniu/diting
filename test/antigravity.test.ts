// Antigravity 会话摘要库：时间换算、工作区路径、状态判断、子 Agent 并进父会话、killed 略过、WAL 能读到
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('antigravity');
const foreign = path.join(ROOT, '.tmp', `test-ag-${process.pid}`, 'antigravity 目录');
fs.mkdirSync(foreign, { recursive: true });
const A = await import('../src/sources/antigravity.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(path.dirname(foreign)); });

const NOW = Date.parse('2026-12-01T11:10:00.000Z');
// 和真实库一样的格式：2026-12-01 10:58:32.972413+00:00
const ago = (ms: number) => new Date(NOW - ms).toISOString().replace('T', ' ').replace('Z', '123+00:00');
const MIN = 60000, DAY = 86400000;

const SCHEMA = 'CREATE TABLE `conversation_summaries` (`conversation_id` text,`title` text NOT NULL DEFAULT "",`preview` text NOT NULL DEFAULT "",`step_count` integer NOT NULL DEFAULT 0,`last_modified_time` datetime NOT NULL,`workspace_uris` text NOT NULL,`status` text NOT NULL DEFAULT "",`source` text NOT NULL DEFAULT "",`project_id` text NOT NULL DEFAULT "",`agent_name` text NOT NULL DEFAULT "",`parent_conversation_id` text NOT NULL DEFAULT "",`nesting_depth` integer NOT NULL DEFAULT 0,`battle_id` text NOT NULL DEFAULT "",`winning_conversation_id` text NOT NULL DEFAULT "",`not_fully_idle` numeric NOT NULL DEFAULT false,`killed` numeric NOT NULL DEFAULT false,`last_user_input_time` datetime NOT NULL,`last_user_input_step_index` integer NOT NULL DEFAULT -1,`app_data_dir` text NOT NULL DEFAULT "",`raw_summary` blob,`group_id` text NOT NULL DEFAULT "",PRIMARY KEY (`conversation_id`));';
type Row = { id: string; source?: string; title?: string; preview?: string; mod: string; user: string; ws?: string; status?: string; parent?: string; depth?: number; nfi?: number; killed?: number };
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
function makeDb(name: string, rows: Row[], wal = false) {
  const db = path.join(foreign, name);
  fs.rmSync(db, { force: true }); fs.rmSync(db + '-wal', { force: true }); fs.rmSync(db + '-shm', { force: true });
  const ins = rows.map((r) => `insert into conversation_summaries (conversation_id,source,title,preview,step_count,last_modified_time,workspace_uris,status,parent_conversation_id,nesting_depth,not_fully_idle,killed,last_user_input_time) values (${q(r.id)},${q(r.source ?? '')},${q(r.title ?? '')},${q(r.preview ?? r.title ?? '')},10,${q(r.mod)},${q(r.ws ?? '["file:///Users/x/me-code/%E9%A1%B9%E7%9B%AE%20A"]')},${q(r.status ?? 'CASCADE_RUN_STATUS_IDLE')},${q(r.parent ?? '')},${r.depth ?? 0},${r.nfi ?? 0},${r.killed ?? 0},${q(r.user)});`).join('\n');
  // WAL 模式：写完趁连接还开着，把库和 -wal 原样拷出来（这时新行只在 -wal 里），再换回原名。
  // sqlite3 退出时会 checkpoint 并删掉 -wal，所以不能直接用它留下的文件。
  const sql = (wal ? 'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;\n' : '') + SCHEMA + '\n' + ins;
  const snap = db + '.snap';
  execFileSync('/usr/bin/sqlite3', [db], { input: sql + (wal ? `\n.shell cp ${JSON.stringify(db)} ${JSON.stringify(snap)} && cp ${JSON.stringify(db + '-wal')} ${JSON.stringify(snap + '-wal')}\n` : '') });
  if (wal) { fs.renameSync(snap, db); fs.renameSync(snap + '-wal', db + '-wal'); }
  return db;
}
const settings = () => { const s = defaults(); s.scanDays = 30; s.staleDays = 5; return s; };

test('时间：Go 写出的 UTC 文本换成正确的毫秒；带时区偏移、没写时区、零值、乱写都能处理', () => {
  assert.equal(A.parseAgTime('2026-12-01 10:58:32.972413+00:00'), Date.parse('2026-12-01T10:58:32.972Z'));
  assert.equal(A.parseAgTime('2026-12-01 18:58:32+08:00'), Date.parse('2026-12-01T10:58:32.000Z'));
  assert.equal(A.parseAgTime('2026-12-01T10:58:32.5Z'), Date.parse('2026-12-01T10:58:32.500Z'));
  assert.equal(A.parseAgTime('2026-12-01 10:58:32'), Date.parse('2026-12-01T10:58:32.000Z'));
  assert.equal(A.parseAgTime('0001-01-01 00:00:00+00:00'), 0);
  for (const bad of ['', null, undefined, '昨天', '2026-13', {}]) assert.equal(A.parseAgTime(bad), 0);
});

test('工作区：file:// 的 URL 解码成路径；不是 file 的、坏 JSON、空数组给空串', () => {
  assert.equal(A.workspaceCwd('["file:///Users/x/me-code/%E9%A1%B9%E7%9B%AE%20A"]'), '/Users/x/me-code/项目 A');
  assert.equal(A.workspaceCwd('["vscode-remote://ssh/x", "file:///Users/x/b/"]'), '/Users/x/b');
  assert.equal(A.workspaceCwd('[]'), '');
  assert.equal(A.workspaceCwd('not json'), '');
  assert.equal(A.workspaceCwd('{"a":1}'), '');
});

test('进程：认主程序和 language_server，不认别的 Helper 或插件进程', () => {
  assert.equal(A.matchAntigravity('16422 /Applications/Antigravity.app/Contents/MacOS/Antigravity\n'), true);
  assert.equal(A.matchAntigravity('16589 /Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone\n'), true);
  assert.equal(A.matchAntigravity('1 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --type=gpu\n2 node /Users/x/.gemini/antigravity/plugin_data/x.mjs'), false);
  assert.equal(A.matchAntigravity(''), false);
});

const rows: Row[] = [
  { id: 'run1', title: '正在跑的会话，标题很长很长很长很长很长很长很长很长很长很长很长很长', mod: ago(2 * MIN), user: ago(10 * MIN), status: 'CASCADE_RUN_STATUS_RUNNING', nfi: 1 },
  { id: 'stuck', title: '状态还写着在跑但早就没动了', mod: ago(3 * 60 * MIN), user: ago(4 * 60 * MIN), status: 'CASCADE_RUN_STATUS_RUNNING' },
  { id: 'idle1', title: '停下来等人', mod: ago(20 * MIN), user: ago(25 * MIN), ws: '["file:///Users/x/other"]' },
  { id: 'old', title: '一周前的', mod: ago(7 * DAY), user: ago(7 * DAY) },
  { id: 'ancient', title: '两个月前的', mod: ago(60 * DAY), user: ago(60 * DAY) },
  { id: 'cli1', title: '脚本跑的', mod: ago(5 * MIN), user: ago(6 * MIN), source: 'CORTEX_TRAJECTORY_SOURCE_CLI' },
  { id: 'dead', title: '被杀掉的', mod: ago(5 * MIN), user: ago(6 * MIN), killed: 1 },
  { id: 'sub1', title: '子 Agent 在跑', mod: ago(1 * MIN), user: ago(30 * MIN), parent: 'idle1', depth: 1, status: 'CASCADE_RUN_STATUS_RUNNING' },
  { id: 'sub2', title: '孙 Agent', mod: ago(40 * MIN), user: ago(40 * MIN), parent: 'sub1', depth: 2 },
  { id: 'sub3', title: '被杀的子 Agent', mod: ago(40 * MIN), user: ago(40 * MIN), parent: 'run1', depth: 1, killed: 1 },
];

test('解析：字段、键名、时间、cwd；子 Agent、killed、命令行发起的略过；超出 scanDays 的不要', async () => {
  const db = makeDb('summaries.db', rows);
  const r = await A.scanAntigravity(settings(), true, { db, now: NOW });
  assert.equal(r.ok, true);
  const ids = r.sessions.map((x) => x.id).sort();
  assert.deepEqual(ids, ['idle1', 'old', 'run1', 'stuck']);
  assert.match(r.note, /另有 1 个命令行发起的已略过/);
  const se = r.sessions.find((x) => x.id === 'run1')!;
  assert.equal(se.key, 'antigravity:run1');
  assert.equal(se.agent, 'antigravity');
  assert.equal(se.agentLabel, 'Antigravity');
  assert.equal(se.cwd, '/Users/x/me-code/项目 A');
  assert.equal(se.title.length, 30); assert.ok(se.title.endsWith('…'));
  assert.equal(se.agg.lastPromptTs, NOW - 10 * MIN); // 造数据时小数部分是 .000123，只到微秒，毫秒为 0
  assert.deepEqual(se.agg.promptTs, [se.agg.lastPromptTs]);
  assert.equal(se.agg.turnEndTs, NOW - 2 * MIN);
  assert.equal(se.lastTs, se.agg.turnEndTs);
  assert.ok(se.agg.prompts >= 1);
  assert.match(se.agg.firstPrompt, /^正在跑的会话/);
  assert.equal(se.subagents, 0); // 被杀的子 Agent 不算
  assert.equal(r.sessions.find((x) => x.id === 'idle1')!.cwd, '/Users/x/other');
});

test('状态：在跑 / 等人 / 关了；子 Agent 在跑时父会话也算在跑；程序没开全部算关了', async () => {
  const db = makeDb('summaries2.db', rows);
  const on = await A.scanAntigravity(settings(), true, { db, now: NOW });
  const st = Object.fromEntries(on.sessions.map((x) => [x.id, x.state]));
  assert.equal(st.run1, 'running');
  assert.equal(st.stuck, 'waiting'); // 写着 RUNNING 但三小时没动，不算在跑
  assert.equal(st.idle1, 'running'); // 自己停了，但子 Agent 在跑
  assert.equal(st.old, 'closed');    // 超过 staleDays
  const run1 = on.sessions.find((x) => x.id === 'run1')!;
  assert.equal(run1.since, run1.agg.lastPromptTs);
  const idle1 = on.sessions.find((x) => x.id === 'idle1')!;
  assert.equal(idle1.subagents, 2); // 子 + 孙
  const stuck = on.sessions.find((x) => x.id === 'stuck')!;
  assert.equal(stuck.since, stuck.agg.turnEndTs); // 等人从最后一次动作算

  const off = await A.scanAntigravity(settings(), false, { db, now: NOW });
  assert.ok(off.sessions.every((x) => x.state === 'closed'));
});

test('WAL 模式下还没 checkpoint 的行也读得到，别人目录里不多出文件', async () => {
  const db = makeDb('wal.db', [{ id: 'w1', title: '只在 WAL 里', mod: ago(MIN), user: ago(2 * MIN) }], true);
  assert.ok(fs.statSync(db + '-wal').size > 0, '新行应该只在 -wal 里');
  const before = fs.readdirSync(foreign).sort();
  const r = await A.scanAntigravity(settings(), true, { db, now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.sessions.map((x) => x.id), ['w1']);
  assert.deepEqual(fs.readdirSync(foreign).sort(), before);
});

test('归档：annotations 里写了 archived:true 的会话不出现；没写或写 false 的照常；目录不在也不出错', async () => {
  const db = makeDb('archived.db', [
    { id: 'a1', title: '归档了', mod: ago(MIN), user: ago(2 * MIN) },
    { id: 'a2', title: '恢复了', mod: ago(MIN), user: ago(2 * MIN) },
    { id: 'a3', title: '没标注', mod: ago(MIN), user: ago(2 * MIN) },
  ]);
  const ann = path.join(foreign, 'annotations-archived');
  fs.mkdirSync(ann, { recursive: true });
  // 和真实文件一样：一行 text proto，字段之间两个空格
  fs.writeFileSync(path.join(ann, 'a1.pbtxt'), 'title:"归档了"  archived:true  archival_status_timestamp:{seconds:1796113637  nanos:418517000}  permission_preset:AGENT_PERMISSION_PRESET_TURBO');
  fs.writeFileSync(path.join(ann, 'a2.pbtxt'), 'title:"恢复了"  archived:false  last_user_view_time:{seconds:1796261099  nanos:406000000}');
  assert.deepEqual([...A.archivedAntigravity(ann)], ['a1']);
  const r = await A.scanAntigravity(settings(), true, { db, now: NOW, annotations: ann });
  assert.deepEqual(r.sessions.map((x) => x.id).sort(), ['a2', 'a3']);
  assert.match(r.note, /1 个已归档/);
  assert.equal(A.archivedAntigravity(path.join(foreign, '没有这个目录')).size, 0);
  assert.equal(A.annotationsDir('/x/.gemini/antigravity/conversation_summaries.db'), '/x/.gemini/antigravity/annotations');
});

test('库不在、表不对：不抛错，给出说明', async () => {
  const r = await A.scanAntigravity(settings(), true, { db: path.join(foreign, '没有.db'), now: NOW });
  assert.equal(r.ok, false); assert.match(r.note, /没有找到/);
  const bad = path.join(foreign, 'bad.db');
  execFileSync('/usr/bin/sqlite3', [bad], { input: 'create table t(a);' });
  const r2 = await A.scanAntigravity(settings(), true, { db: bad, now: NOW });
  assert.equal(r2.ok, false); assert.match(r2.note, /表结构/);
});

test('设置：antigravity 开关默认开，乱传的值保持原样', async () => {
  const C = await import('../src/config.ts');
  assert.equal(C.defaults().sources.antigravity, true);
  const s = C.normalize(C.merge(C.defaults(), { sources: { antigravity: 'no' } }));
  assert.equal(s.sources.antigravity, true);
  const s2 = C.normalize(C.merge(C.defaults(), { sources: { antigravity: false } }));
  assert.equal(s2.sources.antigravity, false);
});

// 从首页直接开的对话没有项目文件夹：以前因为目录是空的整条被略过，现在归到虚拟目录 /Antigravity 下
test('没有项目文件夹的对话归到 Antigravity 名下，不再丢掉', async () => {
  const db = makeDb('summaries-nows.db', [{ id: 'home1', title: '首页开的对话', mod: ago(3 * MIN), user: ago(4 * MIN), ws: '[]' }]);
  const r = await A.scanAntigravity(settings(), true, { db, now: NOW });
  assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].cwd, A.AG_ROOT);
});
