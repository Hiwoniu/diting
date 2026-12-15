// DeepSeek Harness：zstd 压缩的逐行事件记录 → 会话；人话只认 source.kind=user；轮次收尾 / 出错 / 没收尾的状态判断；子 Agent 会话略过
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('deepseek');
const dsh = path.join(ROOT, '.tmp', `test-dsh-${process.pid}`);
const D = await import('../src/sources/deepseek.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(dsh); });

const MIN = 60000, DAY = 86400000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const s = defaults();
let seq = 0;
const ev = (type: string, time: number, data: any = {}) => JSON.stringify({ type, seq: seq++, time, data });
function conv(id: string, cwd: string, t0: number, opts: { end?: any; child?: boolean; title?: string } = {}) {
  return [
    JSON.stringify({ type: 'session', version: 4, id, createdAt: t0, cwd, delegationDepth: opts.child ? 1 : 0 }),
    ev('turn/start', t0 + 1, { turn: 1 }),
    ev('user/message', t0 + 2, { content: [{ type: 'text', text: '注入的时间提示' }], source: { kind: 'time-context' }, role: 'user' }),
    ev('user/message', t0 + 3, { content: [{ type: 'text', text: '帮我改一下首页标题' }], source: { kind: 'user' }, role: 'user' }),
    ...(opts.title ? [ev('session/title', t0 + 4, { title: opts.title })] : []),
    ev('assistant/message', t0 + 5, { message: { role: 'assistant', content: [{ type: 'reasoning', text: '想一想' }, { type: 'tool-call' }] }, usage: { totalTokens: 100 } }),
    ev('tool/call', t0 + 6, { name: 'edit', arguments: JSON.stringify({ path: '/p/index.html' }) }),
    ev('tool/result', t0 + 7, { message: { role: 'tool', content: [] } }),
    ev('assistant/message', t0 + 8, { message: { role: 'assistant', content: [{ type: 'text', text: '改好了，标题换成了新的。' }] }, usage: { totalTokens: 50 } }),
    ...(opts.end === undefined ? [ev('turn/end', t0 + 9, { turn: 1, reason: { kind: 'completed' } })] : opts.end ? [ev('turn/end', t0 + 9, { turn: 1, reason: opts.end })] : []),
  ].join('\n') + '\n';
}
function put(proj: string, id: string, text: string, mtime: number) {
  const dir = path.join(dsh, 'sessions', proj, 'session-' + id);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(f, (zlib as any).zstdCompressSync(Buffer.from(text)));
  fs.utimesSync(f, mtime / 1000, mtime / 1000);
  return f;
}

test('解析：标题、人话、最后回复、改过的文件、用量', () => {
  const cf = D.parseDshText(conv('a1', '/p', NOW - 3 * MIN, { title: '首页标题' }));
  assert.equal(cf.id, 'a1'); assert.equal(cf.cwd, '/p'); assert.equal(cf.title, '首页标题');
  assert.equal(cf.agg.prompts, 1, '注入的上下文不算人话');
  assert.equal(cf.agg.firstPrompt, '帮我改一下首页标题');
  assert.deepEqual(cf.agg.lastTexts, ['改好了，标题换成了新的。']);
  assert.deepEqual(cf.agg.files, ['/p/index.html']);
  assert.equal(cf.agg.tools, 1); assert.equal(cf.agg.tokens, 150);
  assert.equal(cf.agg.lastStop, 'end_turn'); assert.equal(cf.openTurn, false);
});

test('扫描：收尾的等你、没收尾且在写的在跑、出错的带提示、过期的关了、子 Agent 略过', () => {
  put('-p-a', 'a1', conv('a1', '/p/a', NOW - 30 * MIN), NOW - 29 * MIN);
  put('-p-b', 'b1', conv('b1', '/p/b', NOW - 2 * MIN, { end: null }), NOW - MIN);
  put('-p-c', 'c1', conv('c1', '/p/c', NOW - 60 * MIN, { end: { kind: 'error', error: { message: '服务太忙' } } }), NOW - 59 * MIN);
  put('-p-d', 'd1', conv('d1', '/p/d', NOW - 8 * DAY), NOW - 8 * DAY);
  put('-p-e', 'e1', conv('e1', '/p/e', NOW - 10 * MIN, { child: true }), NOW - 9 * MIN);
  const r = D.scanDsh(s, true, { home: dsh, cache: false, now: NOW });
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.equal(by.a1.state, 'waiting'); assert.equal(by.a1.cwd, '/p/a'); assert.equal(by.a1.title, '帮我改一下首页标题');
  assert.equal(by.b1.state, 'running');
  assert.equal(by.c1.state, 'waiting'); assert.match(by.c1.hint, /出错.*服务太忙/);
  assert.equal(by.d1.state, 'closed');
  assert.equal(by.e1, undefined);
  // 程序关着：没收尾的不算在跑，提示照实写
  const r2 = D.scanDsh(s, false, { home: dsh, cache: false, now: NOW });
  const b = r2.sessions.find((x) => x.id === 'b1')!;
  assert.equal(b.state, 'waiting'); assert.match(b.hint, /没有正常结束/);
});

test('没有目录：没有发现，不抛错', () => {
  const r = D.scanDsh(s, false, { home: path.join(dsh, '不存在'), cache: false, now: NOW });
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
});

test('去对话：没有链接，借辅助功能按左侧栏那一行，分组按工作目录末段', () => {
  const ax = D.default.open?.ax?.({ cwd: '/Users/me/code/WeChatBridge-HUB' } as any);
  assert.deepEqual(ax, { bundle: 'com.deepseek.dsh', project: 'WeChatBridge-HUB', rows: true });
  assert.equal(D.default.open?.link, undefined);
});
