// Pi（及同格式的 StepCode）：逐行会话记录的解析、分支、状态判断、增量读
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('pi');
after(() => dropHome(home));
const P = await import('../src/sources/pi.ts');
const { defaults } = await import('../src/config.ts');
const MIN = 60000, DAY = 86400000;

const iso = (t: number) => new Date(t).toISOString();
function lines(t0: number, extra: any[] = []) {
  return [
    { type: 'session', version: 3, id: 'sess-1', timestamp: iso(t0), cwd: '/tmp/proj' },
    { type: 'model_change', id: 'a1', parentId: null, timestamp: iso(t0), provider: 'x', modelId: 'm' },
    { type: 'message', id: 'u1', parentId: 'a1', timestamp: iso(t0 + 1000), message: { role: 'user', content: [{ type: 'text', text: '改一下按钮颜色' }] } },
    { type: 'message', id: 'b1', parentId: 'u1', timestamp: iso(t0 + 2000), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'edit', arguments: { path: 'a.css' } }], stopReason: 'toolUse', usage: { totalTokens: 10, cost: { total: 0.01 } } } },
    { type: 'message', id: 't1', parentId: 'b1', timestamp: iso(t0 + 3000), message: { role: 'toolResult', toolCallId: 'c1', toolName: 'edit', content: [] } },
    { type: 'message', id: 'b2', parentId: 't1', timestamp: iso(t0 + 4000), message: { role: 'assistant', content: [{ type: 'text', text: '改好了' }], stopReason: 'stop' } },
    ...extra,
  ].map((o) => JSON.stringify(o)).join('\n') + '\n';
}

test('解析：首句、最后回复、改过的文件、花费；stop 算这一轮结束', () => {
  const f = path.join(home, 'a.jsonl');
  fs.writeFileSync(f, lines(Date.now() - 10 * MIN));
  const p = P.parsePiFile(f);
  assert.equal(p.header?.id, 'sess-1'); assert.equal(p.agg.cwd, '/tmp/proj');
  assert.equal(p.agg.firstPrompt, '改一下按钮颜色'); assert.deepEqual(p.agg.lastTexts, ['改好了']);
  assert.deepEqual(p.agg.files, ['a.css']); assert.equal(p.agg.lastStop, 'end_turn'); assert.equal(p.open, false);
  assert.equal(p.agg.tools, 1); assert.ok(Math.abs(p.agg.cost - 0.01) < 1e-9);
});

test('分支：回退后从 u1 另起一条，只算当前分支；session_info 给标题', () => {
  const t0 = Date.now() - 10 * MIN;
  const f = path.join(home, 'b.jsonl');
  fs.writeFileSync(f, lines(t0, [
    { type: 'message', id: 'u2', parentId: 'a1', timestamp: iso(t0 + 5000), message: { role: 'user', content: '换个思路' } },
    { type: 'session_info', id: 'n1', parentId: 'u2', timestamp: iso(t0 + 5500), name: '按钮配色' },
    { type: 'message', id: 'b3', parentId: 'n1', timestamp: iso(t0 + 6000), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'bash', arguments: {} }], stopReason: 'toolUse' } },
  ]));
  const p = P.parsePiFile(f);
  assert.equal(p.agg.prompts, 1); assert.equal(p.agg.lastPrompt, '换个思路');
  assert.equal(p.name, '按钮配色'); assert.equal(p.open, true); assert.equal(p.agg.pendingTool, 'bash');
  assert.deepEqual(p.agg.files, []);
});

test('状态：没完的轮次要进程在且刚动过才算在跑；说完了命令行要进程在才算等你，桌面不看进程', () => {
  const s = defaults(); const now = Date.now();
  const done = P.piAgg({ id: 'x', cwd: '/', ts: now - 2 * DAY }, [
    { id: 'u', parent: null, kind: 'user', ts: now - DAY, text: 'hi' },
    { id: 'b', parent: 'u', kind: 'assistant', ts: now - DAY + 1000, text: 'ok', tools: [], stop: 'stop' },
  ]);
  assert.equal(P.piState(done, now - DAY, true, true, s, now).state, 'waiting');
  assert.equal(P.piState(done, now - DAY, false, true, s, now).state, 'closed');
  assert.equal(P.piState(done, now - DAY, false, false, s, now).state, 'waiting');
  assert.equal(P.piState(done, now - 30 * DAY, true, true, s, now + 20 * DAY).state, 'closed');
  const open = P.piAgg(null, [{ id: 'u', parent: null, kind: 'user', ts: now - MIN, text: 'go' }]);
  assert.equal(P.piState(open, now - MIN, true, true, s, now).state, 'running');
  assert.equal(P.piState(open, now - MIN, false, true, s, now).state, 'closed');
  assert.equal(P.piState(open, now - 20 * MIN, true, true, s, now).state, 'closed');
});

test('扫描：按目录找文件、一句没说的略过、文件变长只读新增部分', () => {
  const dir = path.join(home, 'sessions');
  const sub = path.join(dir, '--tmp-proj--');
  fs.mkdirSync(sub, { recursive: true });
  const t0 = Date.now() - 5 * MIN;
  const f = path.join(sub, '2026-12-05T00-00-00-000Z_sess-1.jsonl');
  fs.writeFileSync(f, lines(t0));
  fs.writeFileSync(path.join(sub, 'empty.jsonl'), JSON.stringify({ type: 'session', version: 3, id: 'e', timestamp: iso(t0), cwd: '/tmp/proj' }) + '\n');
  const sc = P.makePiScanner({ agent: 'pi', agentLabel: 'Pi', dir: () => dir, cache: 'scan-pi-test.json', proc: /x/, needProc: true });
  let r = sc.scan(defaults(), 1e9, true);
  assert.equal(r.filesSeen, 2); assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].key, 'pi:sess-1'); assert.equal(r.sessions[0].state, 'waiting'); assert.equal(r.sessions[0].title, '改一下按钮颜色');
  fs.appendFileSync(f, JSON.stringify({ type: 'message', id: 'u9', parentId: 'b2', timestamp: iso(Date.now()), message: { role: 'user', content: '再改大一点' } }) + '\n');
  r = sc.scan(defaults(), 1e9, true);
  assert.equal(r.sessions[0].state, 'running'); assert.equal(r.sessions[0].agg.lastPrompt, '再改大一点'); assert.equal(r.sessions[0].agg.prompts, 2);
  sc.save();
});

test('信源：目录不存在算没有发现，不抛错', async () => {
  process.env.DITING_PI_SESSIONS = path.join(home, '没有这个目录');
  const r = await P.default.scan({ settings: defaults(), procs: { codex: false, opencode: false, cursor: false, list: [] }, budgetBytes: 1e6 });
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
  assert.deepEqual(P.default.watch!(), []);
  assert.equal(P.default.open!.resume!('abc'), 'pi --session abc');
  delete process.env.DITING_PI_SESSIONS;
});
