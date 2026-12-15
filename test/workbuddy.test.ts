// WorkBuddy：剥掉系统提醒取出人话；压缩补发、后台任务回报、程序重发不算新的一句；结束标记 / 静止 / 提问 / 中途停下的状态；
// 增量读；会话库里删掉的、后台定时任务略过，改过的标题优先；直达链接
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('workbuddy');
const fake = path.join(ROOT, '.tmp', `test-wb-${process.pid}`);
fs.mkdirSync(fake, { recursive: true });
const P = await import('../src/sources/workbuddy-parse.ts');
const W = await import('../src/sources/workbuddy.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(fake); });

const MIN = 60000, DAY = 86400000;
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const settings = () => { const s = defaults(); s.scanDays = 30; s.staleDays = 5; return s; };
const ctx = () => ({ settings: settings(), procs: { codex: false, opencode: false, cursor: false, list: [] }, budgetBytes: 1e9 });

const SID = 'aaaaaaaa-1111-2222-3333-444444444444';
const base = (ts: number, extra: any) => ({ id: 'x' + ts, timestamp: ts, sessionId: SID, cwd: '/Users/x/proj', ...extra });
const human = (ts: number, q: string, extra: any = {}) => base(ts, {
  type: 'message', role: 'user', __codebuddyLocal: { sensitiveUserInputReviewed: true },
  content: [{ type: 'input_text', text: `<system-reminder>\n<current_time>\nMonday\n</current_time>\n</system-reminder>\n<user_query>${q}</user_query>` }], ...extra,
});
const say = (ts: number, t: string, status = 'completed', extra: any = {}) => base(ts, { type: 'message', role: 'assistant', status, providerData: { model: 'm-1', ...extra }, content: [{ type: 'output_text', text: t }] });
const call = (ts: number, callId: string, name: string, args: any) => base(ts, { type: 'function_call', callId, name, arguments: JSON.stringify(args) });
const result = (ts: number, callId: string) => base(ts, { type: 'function_call_result', callId, status: 'completed', output: { type: 'text', text: 'ok' } });
const end = (ts: number, stopReason = 'end_turn') => base(ts, { type: 'acp-terminal-state', stopReason });
const lines = (recs: any[]) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
function run(recs: any[]) { const f = P.emptyBuddyFile(); for (const r of recs) P.applyRecord(f, r); return f; }

test('人话：取最后一个 <user_query>，系统提醒和来源标记剥掉；没有 user_query 就只剥系统提醒', () => {
  assert.equal(P.userText([{ type: 'input_text', text: '<system-reminder>环境</system-reminder>\n<user_query><query_source>来自微信</query_source>\n帮我看看</user_query>' }]), '帮我看看');
  assert.equal(P.userText([{ type: 'input_text', text: '<system-reminder>x</system-reminder>直接说的话' }, { type: 'image_blob_ref' }]), '直接说的话');
  assert.equal(P.userText('<user_query>一</user_query><user_query>二</user_query>'), '二');
  assert.equal(P.tsOf('1796262277249'), 1796262277249);
  assert.equal(P.tsOf('2026-12-01T12:00:00.000Z'), NOW);
  assert.equal(P.tsOf(null), 0);
});

test('一轮完整的对话：标题、最后一句、最后回复、改过的文件、模型；有结束标记就是等你', () => {
  const t = NOW - 30 * MIN;
  const f = run([
    base(t - 1, { type: 'session-meta' }),
    human(t, '把按钮改成蓝色'),
    base(t + 1, { type: 'ai-title', aiTitle: '改按钮颜色' }),
    base(t + 2, { type: 'reasoning', content: [] }),
    say(t + 3, '我先看看样式文件。'),
    call(t + 4, 'c1', 'Edit', { file_path: '/Users/x/proj/a.css', old_string: 'red', new_string: 'blue' }),
    result(t + 5, 'c1'),
    say(t + 6, '改好了。'),
    end(t + 7),
    base(t + 8, { type: 'context-usage', contextTokens: 100 }),
  ]);
  const a = f.agg;
  assert.equal(a.title, '改按钮颜色');
  assert.equal(a.prompts, 1);
  assert.equal(a.firstPrompt, '把按钮改成蓝色');
  assert.deepEqual(a.lastTexts, ['我先看看样式文件。', '改好了。']);
  assert.deepEqual(a.files, ['/Users/x/proj/a.css']);
  assert.equal(a.tools, 1);
  assert.equal(a.model, 'm-1');
  assert.equal(a.lastStop, 'end_turn');
  assert.equal(a.cwd, '/Users/x/proj');
  assert.equal(a.pendingTool, '');
  assert.equal(a.lastTs, t + 7, 'context-usage 是程序写的，不算活动');
  const s = P.buddyState(f, { now: NOW, appUp: false, staleDays: 5 });
  assert.equal(s.state, 'waiting');
  assert.equal(s.since, t + 7);
});

test('不是新的一句：上下文压缩补发、后台任务回报、程序替人重发同一句', () => {
  const t = NOW - 30 * MIN;
  const f = run([
    human(t, '第一句'),
    say(t + 1, '好'),
    base(t + 2, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<task-notification><task-id>x</task-id></task-notification>' }] }),
    base(t + 3, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<user_query>第一句</user_query>' }] }),
    base(t + 4, { type: 'message', role: 'user', logicalParentId: 'p', content: [{ type: 'input_text', text: '<user_query>第一句</user_query><user_query>第二句</user_query>' }] }),
    say(t + 5, '完成'),
  ]);
  assert.equal(f.agg.prompts, 1);
  assert.equal(f.agg.lastPrompt, '第一句');
  assert.deepEqual(f.agg.lastTexts, ['好', '完成']);
});

test('旧版没有结束标记：最后是一段回复、静了 2 分钟以上算等你；刚说完、程序开着算在跑', () => {
  const t = NOW - 3 * MIN;
  const recs = [human(t - MIN, '查一下'), call(t - 30000, 'c1', 'Bash', { command: 'ls' }), result(t - 20000, 'c1'), say(t, '查到了')];
  const f = run(recs);
  assert.equal(f.agg.lastStop, '', 'tool_use 已经过去了，不是停下的原因');
  assert.equal(P.buddyState(f, { now: NOW, appUp: true, staleDays: 5 }).state, 'waiting');
  assert.equal(P.buddyState(f, { now: t + MIN, appUp: true, staleDays: 5 }).state, 'running');
});

test('停在工具上：程序开着、10 分钟内算在跑（久了提示可能在等批准）；程序关了算关了；在提问算等你', () => {
  const t = NOW - 5 * MIN;
  const f = run([human(t - MIN, '部署'), call(t, 'c1', 'Bash', { command: 'npm run deploy' })]);
  const r = P.buddyState(f, { now: NOW, appUp: true, staleDays: 5 });
  assert.equal(r.state, 'running');
  assert.match(r.hint, /等你批准/);
  assert.equal(P.buddyState(f, { now: NOW, appUp: false, staleDays: 5 }).state, 'closed');
  const late = P.buddyState(f, { now: NOW + 30 * MIN, appUp: true, staleDays: 5 });
  assert.equal(late.state, 'waiting');
  assert.match(late.hint, /可能在等你批准/);
  const ask = run([human(t - MIN, '帮我选'), call(t, 'c2', 'AskUserQuestion', { questions: [] })]);
  const a = P.buddyState(ask, { now: NOW, appUp: true, staleDays: 5 });
  assert.equal(a.state, 'waiting');
  assert.match(a.hint, /问你问题/);
  // 中间是推理或工具结果、程序关了：没跑完就停了
  const mid = run([human(t - MIN, '跑'), call(t, 'c3', 'Bash', { command: 'x' }), result(t + 1, 'c3')]);
  assert.equal(P.buddyState(mid, { now: NOW, appUp: false, staleDays: 5 }).state, 'closed');
});

test('用户按了停止：算等你并提示中途停下；"Interrupted by user" 不当成回复；超过 staleDays 算关了', () => {
  const t = NOW - 10 * MIN;
  const f = run([human(t, '跑一下'), say(t + 1, '开始'), say(t + 2, 'Interrupted by user', 'incomplete', { error: { message: 'Interrupted by user' } })]);
  assert.equal(f.agg.interrupted, true);
  assert.equal(f.agg.lastStop, 'interrupted');
  assert.deepEqual(f.agg.lastTexts, ['开始']);
  const r = P.buddyState(f, { now: NOW, appUp: false, staleDays: 5 });
  assert.equal(r.state, 'waiting');
  assert.match(r.hint, /中途停下/);
  assert.equal(P.buddyState(f, { now: NOW + 6 * DAY, appUp: true, staleDays: 5 }).state, 'closed');
});

test('增量读：只读新写的整行，没写完的半行留到下次', () => {
  const file = path.join(fake, 'inc.jsonl');
  const t = NOW - 30 * MIN;
  fs.writeFileSync(file, lines([human(t, '一'), say(t + 1, '回一')]));
  let f = P.parseBuddyFile(file);
  assert.equal(f.agg.prompts, 1);
  const half = JSON.stringify(say(t + 3, '回二'));
  fs.appendFileSync(file, lines([human(t + 2, '二')]) + half.slice(0, 10));
  f = P.parseBuddyFile(file, f);
  assert.equal(f.agg.prompts, 2);
  assert.deepEqual(f.agg.lastTexts, []);
  fs.appendFileSync(file, half.slice(10) + '\n' + lines([end(t + 4)]));
  f = P.parseBuddyFile(file, f);
  assert.deepEqual(f.agg.lastTexts, ['回二']);
  assert.equal(f.open, false);
  assert.equal(f.offset, fs.statSync(file).size);
});

test('整个信源：读 projects 下的会话，会话库里删掉的和后台定时任务略过，改过的标题优先；没装时返回没有发现', async () => {
  const wbHome = path.join(fake, 'wb');
  const proj = path.join(wbHome, 'projects', 'Users-x-proj');
  fs.mkdirSync(proj, { recursive: true });
  const now = Date.now();
  const mk = (id: string, title: string, recs: any[]) => fs.writeFileSync(path.join(proj, id + '.jsonl'), lines([base(now - 20 * MIN, { type: 'ai-title', aiTitle: title, sessionId: id }), ...recs]));
  mk('s-done', '自动标题', [human(now - 20 * MIN, '写个脚本'), say(now - 19 * MIN, '写好了'), end(now - 19 * MIN)]);
  mk('s-del', '删掉的', [human(now - 20 * MIN, '删'), say(now - 19 * MIN, '好'), end(now - 19 * MIN)]);
  mk('s-bg', '定时任务', [human(now - 20 * MIN, '签到'), say(now - 19 * MIN, '好'), end(now - 19 * MIN)]);
  fs.writeFileSync(path.join(proj, 's-empty.jsonl'), '');
  fs.mkdirSync(path.join(proj, 's-done', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(proj, 's-done', 'subagents', 'agent-1.jsonl'), lines([human(now, '子任务')]));
  execFileSync('/usr/bin/sqlite3', [path.join(wbHome, 'workbuddy.db')], {
    input: `create table sessions (id text primary key, title text, custom_title text, deleted_at integer, is_background_automation integer, unread integer not null default 0, transport text);
insert into sessions values ('s-done','自动标题','我改的标题',null,null,2,'local');
insert into sessions values ('s-del','删掉的',null,${now},null,0,'local');
insert into sessions values ('s-bg','定时任务',null,null,1,0,'local');
insert into sessions values ('cloud-1','云端',null,-1,null,0,'cloud');`,
  });
  const sc = P.buddyScanner({ agent: 'workbuddy', label: 'WorkBuddy', homes: () => [wbHome], cacheName: 'scan-wb-test.json', appPattern: /不会匹配/, dbName: 'workbuddy.db' });
  const r = await sc.scan(ctx() as any, { appUp: false });
  assert.equal(r.ok, true);
  assert.deepEqual(r.sessions.map((s) => s.id), ['s-done']);
  const s = r.sessions[0];
  assert.equal(s.key, 'workbuddy:s-done');
  assert.equal(s.title, '我改的标题');
  assert.equal(s.state, 'waiting');
  assert.equal(s.hint, '有新回复还没看');
  assert.equal(s.cwd, '/Users/x/proj');
  assert.match(r.note || '', /2 个已删除或后台定时任务/);
  sc.afterScan();
  assert.deepEqual(sc.watch().map((w) => w.dir), [path.join(wbHome, 'projects')]);

  // 默认信源：环境变量指过去
  process.env.DITING_WORKBUDDY_HOME = wbHome;
  try {
    assert.deepEqual(W.workbuddyHomes(), [wbHome]);
    assert.equal(W.default.open?.app?.(s), 'WorkBuddy');
    assert.equal(W.default.open?.link?.(s, () => ''), 'workbuddy://chat/s-done');
    assert.deepEqual(W.default.notice?.bundles, ['com.tencent.workbuddy.mac']);
    process.env.DITING_WORKBUDDY_HOME = path.join(fake, '没有这个目录');
    const m = await W.default.scan(ctx() as any);
    assert.equal(m.ok, false);
    assert.match(m.tag, /没有发现/);
    assert.deepEqual(W.default.watch?.(), []);
  } finally { delete process.env.DITING_WORKBUDDY_HOME; }
});
