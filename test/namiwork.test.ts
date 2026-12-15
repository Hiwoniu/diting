// 纳米Work：agents/*/sessions/<账号号>/<会话号>.jsonl（Pi 格式）+ 旁注文件 → 会话；task_guide 不算回复；在跑 / 等你 / 过期 / 未读
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('namiwork');
const dir = path.join(ROOT, '.tmp', `test-nami-${process.pid}`);
fs.rmSync(dir, { recursive: true, force: true });
const N = await import('../src/sources/namiwork.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(dir); });

const MIN = 60000, DAY = 86400000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const s = defaults();
const iso = (ago: number) => new Date(NOW - ago).toISOString();
const acct = path.join(dir, 'agents', 'namiwork', 'sessions', '100200300');

// 照真实文件的结构造：头一行 session，之后 message（user / 只有 task_guide 的 assistant / 正式回复）
const head = (id: string, ago: number) => ({ type: 'session', version: 3, id, sessionKey: 'agent:namiwork:main', cwd: '/Applications/Namiwork.app/Contents/Resources', timestamp: iso(ago) });
const user = (id: string, parent: string | null, text: string, ago: number) => ({ type: 'message', id, parentId: parent, timestamp: iso(ago), message: { role: 'user', content: [{ type: 'text', text }], timestamp: NOW - ago } });
const guide = (id: string, parent: string, ago: number) => ({ type: 'message', id, parentId: parent, timestamp: iso(ago), message: { role: 'assistant', content: [{ type: 'task_guide', text: '收到，这就处理。', omitFromModelContext: true }], timestamp: NOW - ago } });
const reply = (id: string, parent: string, text: string, ago: number, stopReason = 'stop') => ({ type: 'message', id, parentId: parent, timestamp: iso(ago), message: { role: 'assistant', content: [{ type: 'text', text }], stopReason, usage: { totalTokens: 100, cost: { total: 0 } }, __openclaw: { runTiming: { terminalReason: 'completed' } }, timestamp: NOW - ago } });

function write(sid: string, lines: any[], mtimeAgo: number) {
  fs.mkdirSync(acct, { recursive: true });
  const f = path.join(acct, sid + '.jsonl');
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const t = (NOW - mtimeAgo) / 1000;
  fs.utimesSync(f, t, t);
}

test('扫描：等你（标题取 aiTitle）、在跑、程序关了没结束、过期、空会话略过、未读', async () => {
  write('s1', [head('s1', 40 * MIN), user('u1', null, '帮我查一下资料', 40 * MIN), guide('g1', 'u1', 39 * MIN), reply('a1', 'g1', '查到了三条。', 30 * MIN)], 30 * MIN);
  write('s2', [head('s2', 2 * MIN), user('u2', null, '写个脚本', 2 * MIN), guide('g2', 'u2', MIN)], MIN);
  write('s3', [head('s3', 9 * DAY), user('u3', null, '以前的事', 9 * DAY), reply('a3', 'u3', '好的', 9 * DAY)], 9 * DAY);
  write('s4', [head('s4', 5 * MIN)], 5 * MIN);
  write('s5', [head('s5', 3 * MIN), user('u5', null, '再问一句', 3 * MIN), reply('a5', 'u5', '答完了', 2 * MIN)], 2 * MIN);
  fs.writeFileSync(path.join(acct, '_session-meta.json'), JSON.stringify({
    s1: { aiTitle: '查资料', aiTitleUpdatedAt: NOW - 39 * MIN, readAt: NOW - 20 * MIN, titleRevision: 1 },
    s5: { aiTitle: '再问一句', readAt: NOW - 10 * MIN },
  }));
  fs.writeFileSync(path.join(acct, 'sessions.json'), JSON.stringify({ 'agent:namiwork:main': { sessionId: 's1', abortedLastRun: false, updatedAt: NOW - 30 * MIN } }));

  const r = N.scanNami(s, true, dir, NOW);
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.equal(by.s1.state, 'waiting'); assert.equal(by.s1.title, '查资料'); assert.deepEqual(by.s1.agg.lastTexts, ['查到了三条。']);
  assert.equal(by.s1.agg.firstPrompt, '帮我查一下资料'); assert.equal(by.s1.agg.lastStop, 'end_turn'); assert.equal(by.s1.hint, '');
  assert.equal(by.s1.cwd, N.NAMI_ROOT);
  // 只有 task_guide 的那条不算回复：这一轮还在跑
  assert.equal(by.s2.state, 'running'); assert.equal(by.s2.title, '写个脚本'); assert.deepEqual(by.s2.agg.lastTexts, []);
  assert.equal(by.s3.state, 'closed');
  assert.equal(by.s4, undefined);
  assert.match(by.s5.hint, /新回复还没看/);

  const r2 = N.scanNami(s, false, dir, NOW);
  const s2 = r2.sessions.find((x) => x.id === 's2')!;
  assert.equal(s2.state, 'waiting'); assert.match(s2.hint, /没有正常结束/);
  // 桌面应用：停下了的不看进程，照样等你
  assert.equal(r2.sessions.find((x) => x.id === 's1')!.state, 'waiting');
});

test('旁注：abortedLastRun 按 sessionKey 对回会话号', () => {
  const d = path.join(dir, 'side');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'sessions.json'), JSON.stringify({ 'agent:namiwork:main': { sessionId: 'x1', abortedLastRun: true } }));
  fs.writeFileSync(path.join(d, '_session-meta.json'), '{坏的');
  const m = N.namiSide(d);
  assert.equal(m.get('x1')!.aborted, true); assert.equal(m.get('x1')!.title, '');
});

test('没有目录：没有发现', () => {
  assert.match(N.scanNami(s, false, path.join(dir, '不存在'), NOW).tag, /没有发现/);
});
