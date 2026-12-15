// 信源公共件：库没变不重读、虚拟项目根、只有列表的会话、看进程、增量读逐行记录、"没有发现"
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('common');
after(() => dropHome(home));

const C = await import('../src/sources/common.ts');
const { defaults } = await import('../src/config.ts');
const { DAY } = await import('../src/util.ts');

test('memo：key 不变一分钟内不重读，key 变了马上重读；fileKey 跟着大小和 WAL 变', async () => {
  const f = path.join(home, 'x.db');
  fs.writeFileSync(f, 'a');
  let calls = 0;
  const m = C.memo(() => C.fileKey(f), async (_ctx, key) => { calls++; return key; });
  const ctx: any = { settings: defaults(), procs: {}, budgetBytes: 0 };
  const k1 = await m(ctx); await m(ctx);
  assert.equal(calls, 1);
  fs.writeFileSync(f + '-wal', 'w');
  const k2 = await m(ctx);
  assert.equal(calls, 2); assert.notEqual(k1, k2);
  assert.equal(C.fileKey(path.join(home, '没有这个库')), '');
});

test('virtualRoot：以 / 开头的应用名目录', () => {
  assert.equal(C.virtualRoot('豆包'), '/豆包');
  assert.equal(C.virtualRoot('WorkBuddy'), '/WorkBuddy');
});

test('listSession：近几天动过的算等你，久的算关了，超出扫描天数的不要', () => {
  const s = defaults(); s.staleDays = 5; s.scanDays = 30;
  const now = Date.parse('2026-12-05T12:00:00Z');
  const base = { agent: 'x', agentLabel: '某应用', create: now - 3 * DAY, root: C.virtualRoot('某应用'), settings: s, now };
  const a = C.listSession({ ...base, id: '1', title: '  查个东西  ', update: now - DAY, unread: 2, where: '本机' })!;
  assert.equal(a.key, 'x:1'); assert.equal(a.agent, 'x'); assert.equal(a.cwd, '/某应用');
  assert.equal(a.state, 'waiting'); assert.equal(a.hint, '有新回复还没看');
  assert.equal(a.title, '查个东西'); assert.equal(a.file, '本机'); assert.equal(a.origin, '本机');
  assert.equal(a.agg.prompts, 1); assert.equal(a.agg.firstTs, now - 3 * DAY); assert.equal(a.agg.lastTs, now - DAY);
  assert.deepEqual(a.agg.sessionIds, ['1']);
  const b = C.listSession({ ...base, id: '2', title: '', update: now - 10 * DAY })!;
  assert.equal(b.state, 'closed'); assert.equal(b.hint, ''); assert.equal(b.title, '某应用对话');
  assert.equal(C.listSession({ ...base, id: '3', title: 't', update: now - 40 * DAY }), null);
  assert.equal(C.listSession({ ...base, id: '4', title: 't', update: 0 }), null);
});

test('psMatch / appRunning：按整行匹配进程', async () => {
  const ps = '  1 /sbin/launchd\n 42 /Applications/Foo.app/Contents/MacOS/Foo --x\n';
  assert.equal(C.psMatch(ps, /Foo\.app\/Contents\/MacOS\/Foo(\s|$)/), true);
  assert.equal(C.psMatch(ps, /Bar\.app/), false);
  assert.equal(await C.appRunning(/谛听测试-不存在的程序-\d{9}/), false);
});

test('readJsonlLines：增量读，没写完的最后一行留到下次，坏行跳过，文件变短从头读', () => {
  const f = path.join(home, 'a.jsonl');
  assert.deepEqual(C.readJsonlLines(f), { records: [], offset: 0, reset: false });
  fs.writeFileSync(f, '{"a":1}\n坏行\n[1,2]\n{"b":"中文"}\n{"c":');
  let r = C.readJsonlLines(f);
  assert.deepEqual(r.records, [{ a: 1 }, { b: '中文' }]);
  assert.equal(r.offset, Buffer.byteLength('{"a":1}\n坏行\n[1,2]\n{"b":"中文"}\n'));
  assert.equal(r.reset, false);
  assert.deepEqual(C.readJsonlLines(f, r.offset).records, []);
  fs.appendFileSync(f, '3}\n{"d":4}\n');
  r = C.readJsonlLines(f, r.offset);
  assert.deepEqual(r.records, [{ c: 3 }, { d: 4 }]);
  assert.equal(r.offset, fs.statSync(f).size);
  fs.writeFileSync(f, '{"e":5}\n');
  r = C.readJsonlLines(f, r.offset);
  assert.equal(r.reset, true); assert.deepEqual(r.records, [{ e: 5 }]);
});

test('missing：没装、没数据统一写"没有发现"', () => {
  assert.deepEqual(C.missing(), { sessions: [], ok: false, tag: '没有发现' });
  assert.deepEqual(C.missing('会话记录', '装了但没用过'), { sessions: [], ok: false, tag: '没有发现会话记录', note: '装了但没用过' });
});

test('进程列表一轮里共用：3 秒内重复要只起一个 ps', async () => {
  const { psAll, appRunning } = await import('../src/sources/common.ts');
  const a = psAll(), b = psAll();
  assert.equal(a, b, '同一次 ps');
  assert.equal(typeof (await a), 'string');
  assert.equal(await appRunning(/这个进程肯定不存在-diting-xyz/), false);
});
