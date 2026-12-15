// Qoder / Qoder CN：逐行记录解析、应用库里的标题和归档、状态判断、两个应用分开标注、增量读
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('qoder');
const base = path.join(ROOT, '.tmp', `test-qoder-${process.pid}`);
fs.mkdirSync(base, { recursive: true });
const Q = await import('../src/sources/qoder.ts');
const { defaults } = await import('../src/config.ts');
const { emptyAgg } = await import('../src/types.ts');
after(() => { dropHome(home); dropHome(base); });

const MIN = 60000, DAY = 86400000;
const settings = () => { const s = defaults(); s.scanDays = 30; s.staleDays = 5; return s; };
const iso = (t: number) => new Date(t).toISOString();

const user = (sid: string, t: number, text: string, extra: any = {}) => ({ type: 'user', timestamp: iso(t), sessionId: sid, cwd: '/x/项目', entrypoint: 'cli', origin: { kind: 'human' }, humanInput: { text, mode: 'prompt' }, message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
const asst = (sid: string, t: number, content: any[], stop: string | null) => ({ type: 'assistant', timestamp: iso(t), sessionId: sid, cwd: '/x/项目', message: { role: 'assistant', model: 'm1', stop_reason: stop, content } });
const result = (sid: string, t: number) => ({ type: 'user', timestamp: iso(t), sessionId: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } });

function variant(name: string, label = 'Qoder CN'): any {
  const v = { label, scheme: label === 'Qoder' ? 'qoder' : 'qoder-cn', home: path.join(base, name, 'home'), support: path.join(base, name, 'support'), proc: /never-match/ };
  fs.mkdirSync(path.join(v.home, 'projects'), { recursive: true });
  fs.mkdirSync(v.support, { recursive: true });
  return v;
}
function writeSession(v: any, dir: string, sid: string, lines: any[], mtime?: number) {
  const d = path.join(v.home, 'projects', dir);
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, sid + '.jsonl');
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  if (mtime) fs.utimesSync(f, mtime / 1000, mtime / 1000);
  return f;
}
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
function makeDb(v: any, rows: { id: string; title: string; archived?: number; kind?: string; unread?: number; active?: boolean; cwd?: string }[]) {
  const db = path.join(v.support, 'main.sqlite');
  fs.rmSync(db, { force: true });
  const sql = `CREATE TABLE chat_sessions (session_id TEXT PRIMARY KEY, session_kind TEXT NOT NULL DEFAULT 'standard', title TEXT NOT NULL, cwd TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0, deleted_at TIMESTAMP, created_at TIMESTAMP NOT NULL, updated_at TIMESTAMP NOT NULL);
CREATE TABLE chat_session_active_turns (session_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, app_run_id TEXT NOT NULL, observed_at INTEGER NOT NULL);
` + rows.map((r) => `insert into chat_sessions (session_id, session_kind, title, cwd, archived, unread, created_at, updated_at) values (${q(r.id)}, ${q(r.kind || 'standard')}, ${q(r.title)}, ${q(r.cwd || '/x/项目')}, ${r.archived || 0}, ${r.unread || 0}, 1, 2);` +
    (r.active ? `insert into chat_session_active_turns values (${q(r.id)}, 't', 'r', 1);` : '')).join('\n');
  execFileSync('/usr/bin/sqlite3', [db], { input: sql });
}

test('解析：人说的话、Agent 回复、工具、改过的文件、模型；压缩摘要和工具结果不算人说话', () => {
  const f: any = { size: 0, mtimeMs: 0, offset: 0, agg: emptyAgg(), open: false };
  const t0 = Date.parse('2026-12-01T08:00:00Z');
  const lines = [
    { type: 'workspace-directories', sessionId: 's1', directories: ['/x/项目'] },
    { type: 'runtime-config', sessionId: 's1', model: 'jmodel' },
    user('s1', t0, '帮我改一下登录页'),
    asst('s1', t0 + 1000, [{ type: 'text', text: '好的，我先看看' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/x/项目/a.ts', old_string: '', new_string: '' } }], 'tool_use'),
    result('s1', t0 + 2000),
    user('s1', t0 + 2500, '这是之前的摘要', { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
    asst('s1', t0 + 3000, [{ type: 'text', text: '改好了' }], 'end_turn'),
  ];
  for (const o of lines) Q.applyQoder(f, o);
  assert.equal(f.agg.prompts, 1);
  assert.equal(f.agg.firstPrompt, '帮我改一下登录页');
  assert.equal(f.agg.cwd, '/x/项目');
  assert.deepEqual(f.agg.files, ['/x/项目/a.ts']);
  assert.equal(f.agg.lastStop, 'end_turn');
  assert.equal(f.agg.lastTexts.at(-1), '改好了');
  assert.equal(f.agg.pendingTool, '');
  assert.equal(f.open, false);
  assert.equal(f.agg.model, 'm1');
  // 坏行、非对象不抛错
  Q.applyQoder(f, null); Q.applyQoder(f, [1, 2]); Q.applyQoder(f, { type: 'assistant' });
});

test('扫描：标题取应用库，归档 / 侧边对话跳过；结束的轮次算等你，太久没动算关了，半路停下且应用没开算关了', async () => {
  Q.resetQoderCache();
  const v = variant('a');
  const NOW = Date.now();
  const done = writeSession(v, '-x-proj', 'aaaa-1', [user('aaaa-1', NOW - 30 * MIN, '第一件事'), asst('aaaa-1', NOW - 29 * MIN, [{ type: 'text', text: '做完了' }], 'end_turn')], NOW - 29 * MIN);
  writeSession(v, '-x-proj', 'bbbb-2', [user('bbbb-2', NOW - 7 * DAY, '老事'), asst('bbbb-2', NOW - 7 * DAY + MIN, [{ type: 'text', text: '好' }], 'end_turn')], NOW - 7 * DAY);
  writeSession(v, '-x-proj', 'cccc-3', [user('cccc-3', NOW - 20 * MIN, '半路'), asst('cccc-3', NOW - 19 * MIN, [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }], 'tool_use')], NOW - 19 * MIN);
  writeSession(v, '-x-proj', 'dddd-4', [user('dddd-4', NOW - 10 * MIN, '归档的'), asst('dddd-4', NOW - 9 * MIN, [{ type: 'text', text: '好' }], 'end_turn')], NOW - 9 * MIN);
  writeSession(v, '-x-proj', 'eeee-5', [user('eeee-5', NOW - 10 * MIN, '侧边'), asst('eeee-5', NOW - 9 * MIN, [{ type: 'text', text: '好' }], 'end_turn')], NOW - 9 * MIN);
  writeSession(v, '-x-proj', 'ffff-6', [{ type: 'runtime-config', sessionId: 'ffff-6', model: 'm' }], NOW - 5 * MIN); // 没说过话
  makeDb(v, [{ id: 'aaaa-1', title: '应用里的标题', unread: 1 }, { id: 'dddd-4', title: '归档', archived: 1 }, { id: 'eeee-5', title: '侧边', kind: 'sideChat' }]);
  const r = await Q.scanQoder(settings(), { variants: [v], running: { 'Qoder CN': false }, now: NOW });
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by).sort(), ['aaaa-1', 'bbbb-2', 'cccc-3']);
  assert.equal(by['aaaa-1'].title, '应用里的标题');
  assert.equal(by['aaaa-1'].state, 'waiting');
  assert.equal(by['aaaa-1'].hint, '有新回复还没看');
  assert.equal(by['aaaa-1'].agentLabel, 'Qoder CN');
  assert.equal(by['aaaa-1'].file, done);
  assert.equal(by['bbbb-2'].state, 'closed');
  assert.equal(by['bbbb-2'].title, '老事'); // 应用库里没有：用第一句话
  assert.equal(by['cccc-3'].state, 'closed');
});

test('状态：应用开着、库里有正在跑的轮次 → running；在问你问题 → waiting；被打断 → waiting', async () => {
  Q.resetQoderCache();
  const v = variant('b', 'Qoder');
  const NOW = Date.now();
  writeSession(v, '-p', 'run-1', [user('run-1', NOW - 5 * MIN, '跑着'), asst('run-1', NOW - 4 * MIN, [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }], 'tool_use')], NOW - 4 * MIN);
  writeSession(v, '-p', 'ask-2', [user('ask-2', NOW - 5 * MIN, '问我'), asst('ask-2', NOW - 4 * MIN, [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [] } }], 'tool_use')], NOW - 4 * MIN);
  writeSession(v, '-p', 'int-3', [user('int-3', NOW - 5 * MIN, '停下'), asst('int-3', NOW - 4 * MIN, [{ type: 'tool_use', name: 'Bash', input: { command: 'x' } }], 'tool_use'),
    { type: 'user', timestamp: iso(NOW - 3 * MIN), sessionId: 'int-3', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }], NOW - 3 * MIN);
  makeDb(v, [{ id: 'run-1', title: '跑着', active: true }]);
  const r = await Q.scanQoder(settings(), { variants: [v], running: { Qoder: true }, now: NOW });
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.equal(by['run-1'].state, 'running');
  assert.equal(by['run-1'].agentLabel, 'Qoder');
  assert.equal(by['ask-2'].state, 'waiting');
  assert.match(by['ask-2'].hint, /问你问题/);
  assert.equal(by['int-3'].state, 'waiting');
  // 应用关了：库里的"正在跑"不作数
  Q.resetQoderCache();
  const r2 = await Q.scanQoder(settings(), { variants: [v], running: { Qoder: false }, now: NOW });
  assert.equal(r2.sessions.find((x) => x.id === 'run-1')!.state, 'closed');
});

test('增量读：追加的行接着读；目录不存在不报错', async () => {
  Q.resetQoderCache();
  const v = variant('c');
  const NOW = Date.now();
  const f = writeSession(v, '-p', 'inc-1', [user('inc-1', NOW - 3 * MIN, '第一句')]);
  let r = await Q.scanQoder(settings(), { variants: [v], running: { 'Qoder CN': true }, now: NOW });
  assert.equal(r.sessions[0].state, 'running');
  fs.appendFileSync(f, JSON.stringify(asst('inc-1', NOW - MIN, [{ type: 'text', text: '完成' }], 'end_turn')) + '\n');
  r = await Q.scanQoder(settings(), { variants: [v], running: { 'Qoder CN': true }, now: NOW });
  assert.equal(r.sessions[0].state, 'waiting');
  assert.equal(r.sessions[0].agg.prompts, 1);
  const none = await Q.scanQoder(settings(), { variants: [{ ...v, home: path.join(base, '没有') }], running: {}, now: NOW });
  assert.equal(none.found.length, 0);
});

test('去对话：直达链接按应用分 scheme', () => {
  const src = Q.default;
  assert.equal(src.open!.link!({ agent: 'qoder', agentLabel: 'Qoder CN', id: 'abc-1' }, () => ''), 'qoder-cn://chat/open?sessionId=abc-1');
  assert.equal(src.open!.link!({ agent: 'qoder', agentLabel: 'Qoder', id: 'abc-1' }, () => ''), 'qoder://chat/open?sessionId=abc-1');
  assert.equal(src.open!.link!({ agent: 'qoder', agentLabel: 'Qoder', id: 'a b' }, () => ''), '');
  assert.deepEqual(src.notice!.bundles, ['com.qoder.app', 'com.qodercn.app']);
});
