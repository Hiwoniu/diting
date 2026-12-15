// ChatGPT.app 里的对话（内嵌 Codex）：叫 ChatGPT、标题用线程名、归档和子 Agent 线程略过、假活动不算活动
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('chatgpt');
// 假的用户主目录：SRC.codexSessions 由它算出来，必须在 import src/ 之前设好
const fakeHome = path.join(ROOT, '.tmp', `test-fakehome-chatgpt-${process.pid}`);
fs.rmSync(fakeHome, { recursive: true, force: true });
process.env.HOME = fakeHome;
const codex = path.join(fakeHome, '.codex');
const { parseCodex, scanCodex, refreshCodexThreads, codexLabel, codexSubParent, readSessionIndex } = await import('../src/sources/agents.ts');
const { loadSettings } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(fakeHome); });

const MIN = 60e3, DAY = 86400e3;
const iso = (t: number) => new Date(t).toISOString();
const line = (type: string, ts: number, payload: any) => JSON.stringify({ timestamp: iso(ts), type, payload });

function rollout(id: string, opts: { originator?: string; source?: any; start: number; talkEnd: number; extra?: string[]; prompt?: string }) {
  const dir = path.join(codex, 'sessions', '2026', '11', '10');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `rollout-x-${id}.jsonl`);
  fs.writeFileSync(f, [
    line('session_meta', opts.start, { id, cwd: '/Users/x/项目-' + id, originator: opts.originator ?? 'Codex Desktop', source: opts.source ?? 'vscode' }),
    line('turn_context', opts.start, { cwd: '/Users/x/项目-' + id, model: 'gpt' }),
    line('event_msg', opts.start + 1000, { type: 'task_started' }),
    line('event_msg', opts.start + 1000, { type: 'user_message', message: opts.prompt ?? '帮我把这个函数改一下' }),
    line('response_item', opts.start + 2000, { type: 'function_call', name: 'shell' }),
    line('response_item', opts.start + 3000, { type: 'function_call_output' }),
    line('event_msg', opts.talkEnd, { type: 'task_complete', last_agent_message: '改好了。' }),
    ...(opts.extra || []),
  ].join('\n') + '\n');
  return f;
}

test('假活动：打开旧线程补写的设置、token 统计、turn_context 不推进最近活动时间', () => {
  const start = Date.now() - 21 * DAY, end = start + 10 * MIN, today = Date.now() - MIN;
  const f = rollout('fake-activity', {
    start, talkEnd: end,
    extra: [
      line('event_msg', end + 1000, { type: 'token_count', info: { total_token_usage: { total_tokens: 99 } } }),
      line('event_msg', today, { type: 'thread_settings_applied', thread_settings: { model: 'gpt' } }),
      line('turn_context', today, { cwd: '/Users/x/项目-fake-activity' }),
    ],
  });
  const cf = parseCodex(f);
  assert.equal(cf.agg.lastTs, end);
  assert.equal(cf.agg.turnEndTs, end);
  assert.equal(cf.agg.tokens, 99);
  const se = scanCodex(loadSettings(), { codex: true, opencode: false, cursor: false, list: [] }).sessions.find((s) => s.id === 'fake-activity')!;
  assert.equal(se.lastTs, end, '文件今天被改过，但最近活动仍是 21 天前');
  assert.equal(se.state, 'closed', '超过久未动天数的不算在等你');
});

test('真实对话事件推进最近活动时间：Agent 消息、工具调用和结果、审批请求、打断', () => {
  const t0 = Date.now() - 2 * DAY;
  const f = rollout('real-activity', {
    start: t0, talkEnd: t0 + 5 * MIN,
    extra: [line('event_msg', t0 + 9 * MIN, { type: 'exec_approval_request', command: ['rm', 'x'] })],
  });
  assert.equal(parseCodex(f).agg.lastTs, t0 + 9 * MIN);
  const g = rollout('aborted', { start: t0, talkEnd: t0 + 5 * MIN, extra: [line('event_msg', t0 + 7 * MIN, { type: 'turn_aborted' })] });
  assert.equal(parseCodex(g).agg.lastTs, t0 + 7 * MIN);
});

test('ChatGPT 标签：originator 是 Codex Desktop 或含 ChatGPT 的叫 ChatGPT，命令行的仍叫 Codex', () => {
  assert.equal(codexLabel('Codex Desktop'), 'ChatGPT');
  assert.equal(codexLabel('ChatGPT macOS'), 'ChatGPT');
  assert.equal(codexLabel('codex_cli_rs'), 'Codex');
  assert.equal(codexLabel(undefined), 'Codex');
  assert.equal(codexSubParent('vscode'), null);
  assert.equal(codexSubParent('{"subagent":{"thread_spawn":{"parent_thread_id":"p1","depth":1}}}'), 'p1');
  assert.equal(codexSubParent({ subagent: 'review' }), '');
});

test('标题用线程名：sqlite 的 name 优先，其次 session_index，再没有用首条提示；归档和子 Agent 线程略过', async () => {
  const now = Date.now();
  rollout('named-db', { start: now - DAY, talkEnd: now - DAY + MIN, prompt: '一段很长的首条提示，不该当标题' });
  rollout('named-index', { start: now - DAY, talkEnd: now - DAY + MIN, prompt: '首条提示二' });
  rollout('unnamed', { start: now - DAY, talkEnd: now - DAY + MIN, prompt: '首条提示三' });
  rollout('cli', { start: now - DAY, talkEnd: now - DAY + MIN, originator: 'codex_cli_rs', source: 'cli' });
  rollout('archived', { start: now - DAY, talkEnd: now - DAY + MIN });
  rollout('sub-db', { start: now - DAY, talkEnd: now - DAY + MIN });
  rollout('sub-meta', { start: now - DAY, talkEnd: now - DAY + MIN, source: { subagent: { thread_spawn: { parent_thread_id: 'named-db' } } } });
  fs.writeFileSync(path.join(codex, 'session_index.jsonl'), [
    JSON.stringify({ id: 'named-index', thread_name: '旧线程名', updated_at: iso(now) }),
    '{坏行',
    JSON.stringify({ id: 'named-index', thread_name: '改过的线程名', updated_at: iso(now) }),
    JSON.stringify({ id: 'named-db', thread_name: '索引里的名字', updated_at: iso(now) }),
  ].join('\n'));
  assert.equal(readSessionIndex(path.join(codex, 'session_index.jsonl'))['named-index'], '改过的线程名');

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(codex, 'state_5.sqlite'));
  db.exec(`create table threads (id text primary key, title text, name text, archived integer, source text, recency_at integer, updated_at integer, first_user_message text);`);
  const ins = db.prepare('insert into threads (id, title, name, archived, source) values (?, ?, ?, ?, ?)');
  ins.run('named-db', '首条提示', '继续多 agent 并行开发', 0, 'vscode');
  ins.run('named-index', '首条提示二', null, 0, 'vscode');
  ins.run('archived', 'x', '归档了的', 1, 'vscode');
  ins.run('sub-db', 'x', '子线程', 0, '{"subagent":{"thread_spawn":{"parent_thread_id":"named-db","depth":1}}}');
  db.close();
  assert.equal(await refreshCodexThreads(path.join(codex, 'state_5.sqlite')), true);

  const procs = { codex: true, opencode: false, cursor: false, list: [] };
  const byId = new Map(scanCodex(loadSettings(), procs).sessions.map((s) => [s.id, s]));
  assert.equal(byId.get('named-db')?.title, '继续多 agent 并行开发');
  assert.equal(byId.get('named-db')?.agentLabel, 'ChatGPT');
  assert.equal(byId.get('named-db')?.agent, 'codex');
  assert.equal(byId.get('named-db')?.state, 'waiting');
  assert.equal(byId.get('named-index')?.title, '改过的线程名');
  assert.equal(byId.get('unnamed')?.title, '首条提示三');
  assert.equal(byId.get('cli')?.agentLabel, 'Codex');
  assert.ok(!byId.has('archived'));
  assert.ok(!byId.has('sub-db'));
  assert.ok(!byId.has('sub-meta'));
});

test('sqlite 读不到：降级，仍按 session_index 和首条提示出标题', async () => {
  assert.equal(await refreshCodexThreads(path.join(codex, '没有这个库.sqlite')), false);
  const byId = new Map(scanCodex(loadSettings(), { codex: true, opencode: false, cursor: false, list: [] }).sessions.map((s) => [s.id, s]));
  assert.equal(byId.get('named-index')?.title, '改过的线程名');
  assert.equal(byId.get('unnamed')?.title, '首条提示三');
});

test('续接命令：Antigravity 没有命令行续接，留空', async () => {
  const P = await import('../src/projects.ts');
  assert.equal(P.resumeCommand('antigravity', '/a', 'x'), '');
  assert.equal(P.resumeCommand('codex', '/a', 'ses_1'), `cd '/a' && codex resume ses_1`);
});
