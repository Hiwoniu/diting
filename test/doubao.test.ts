// 豆包：从它缓存的会话列表里读出对话；本机和远程机器合并去重；最近动过的算等你
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
// @ts-ignore 纯 JS
import { readDoubaoList, snappy, asciiJson } from '../src/sources/doubao-idb.js';
import { doubaoSessions, scanDoubao, okHost } from '../src/sources/doubao.ts';
import { defaults } from '../src/config.ts';

const DAY = 86400000;
const varint = (n: number) => { const b: number[] = []; while (n >= 0x80) { b.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); } b.push(n); return Buffer.from(b); };
// 只用字面量的 snappy：解码器照样得认
const snappyLiteral = (raw: Buffer) => {
  const parts = [varint(raw.length)];
  for (let i = 0; i < raw.length; i += 60) { const c = raw.subarray(i, i + 60); parts.push(Buffer.from([(c.length - 1) << 2]), c); }
  return Buffer.concat(parts);
};
// IndexedDB 里一条值的样子：前缀 varint + [ff 11 02 + snappy] + Blink 头 + V8 序列化
function idbValue(obj: any, compress: boolean) {
  const blink = Buffer.concat([Buffer.from([0xff, 0x15, 0xfe]), Buffer.alloc(12), v8.serialize(obj)]);
  return Buffer.concat([varint(17), compress ? Buffer.concat([Buffer.from([0xff, 0x11, 0x02]), snappyLiteral(blink)]) : blink]);
}
function list(uid: string, convs: any[]) {
  return { uid, schema: 'conversation-list-data-overall-v2', data: { conversations: convs, hasMore: false } };
}
// LevelDB 写前日志：一条完整记录装一个写批次
function logFile(puts: [number, Buffer, Buffer][]) {
  const recs = puts.map(([seq, k, v]) => {
    const head = Buffer.alloc(12); head.writeBigUInt64LE(BigInt(seq)); head.writeUInt32LE(1, 8);
    const batch = Buffer.concat([head, Buffer.from([1]), varint(k.length), k, varint(v.length), v]);
    const h = Buffer.alloc(7); h.writeUInt16LE(batch.length, 4); h[6] = 1;
    return Buffer.concat([h, batch]);
  });
  return Buffer.concat(recs);
}
// LevelDB 有序表：一个数据块（snappy 压过）+ 索引块 + 48 字节尾
function blockOf(entries: [Buffer, Buffer][]) {
  const body = Buffer.concat(entries.map(([k, v]) => Buffer.concat([varint(0), varint(k.length), varint(v.length), k, v])));
  const r = Buffer.alloc(8); r.writeUInt32LE(0, 0); r.writeUInt32LE(1, 4);
  return Buffer.concat([body, r]);
}
function ldbFile(seq: number, k: Buffer, v: Buffer) {
  const ik = Buffer.concat([k, Buffer.alloc(8)]); ik.writeBigUInt64LE((BigInt(seq) << 8n) | 1n, k.length);
  const data = snappyLiteral(blockOf([[ik, v]]));
  const dataT = Buffer.concat([data, Buffer.from([1, 0, 0, 0, 0])]);
  const index = blockOf([[ik, Buffer.concat([varint(0), varint(data.length)])]]);
  const indexOff = dataT.length;
  const footer = Buffer.alloc(48);
  Buffer.concat([varint(0), varint(0), varint(indexOff), varint(index.length)]).copy(footer);
  return Buffer.concat([dataT, index, Buffer.from([0, 0, 0, 0, 0]), footer]);
}

const now = Date.UTC(2026, 11, 1, 12);
const sec = (ms: number) => String(Math.floor(ms / 1000));
const conv = (id: string, name: string, ago: number, extra: any = {}) => ({ conversation_type: 3, conversation_id: id, name, create_time: sec(now - ago - DAY), update_time: sec(now - ago), badge_count: 2, read_badge_count: 2, conversation_status: 1, ...extra });

function fixtureDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diting-doubao-'));
  const key = Buffer.from('0005020101', 'hex');
  // 旧的列表在有序表里，新的在写前日志里（序号更大），要拿新的
  fs.writeFileSync(path.join(dir, '000010.ldb'), ldbFile(5, key, idbValue(list('u1', [conv('1', '旧标题', 3 * DAY)]), false)));
  fs.writeFileSync(path.join(dir, '000011.log'), logFile([
    [9, key, idbValue(list('u1', [conv('1', '新标题', 1 * DAY, { badge_count: 3 }), conv('2', '上个月的', 40 * DAY), conv('3', '十天前的', 10 * DAY)]), true)],
    [10, Buffer.from('other'), idbValue({ schema: 'something-else' }, true)],
  ]));
  fs.writeFileSync(path.join(dir, 'LOG'), '');
  return dir;
}

test('snappy：字面量和回拷都认', () => {
  assert.equal(snappy(snappyLiteral(Buffer.from('hello hello'))).toString(), 'hello hello');
  // 6 个字节的回拷：offset 5 长度 6（tag 类型 1）
  const b = Buffer.from([11, 4 << 2, ...Buffer.from('hello'), ((6 - 4) << 2) | 1, 5]);
  assert.equal(snappy(b).toString(), 'hellohellohe'.slice(0, 11));
});

test('从有序表和写前日志里读出最新的会话列表', () => {
  const r = readDoubaoList(fixtureDir());
  assert.equal(r.ok, true);
  assert.equal(r.uid, 'u1');
  assert.deepEqual(r.conversations.map((c: any) => c.name), ['新标题', '上个月的', '十天前的']);
  assert.equal(r.conversations[0].unread, 1, '未读数 = badge_count − read_badge_count');
  assert.equal(r.conversations[0].update, now - DAY, '秒换成毫秒');
});

test('只有有序表时也能读', () => {
  const dir = fixtureDir(); fs.rmSync(path.join(dir, '000011.log'));
  assert.deepEqual(readDoubaoList(dir).conversations.map((c: any) => c.name), ['旧标题']);
});

test('没有目录或认不出时不报错', () => {
  assert.equal(readDoubaoList('/nope/nope').ok, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diting-doubao-')); fs.writeFileSync(path.join(dir, '000001.log'), Buffer.from('garbage-garbage-garbage'));
  assert.equal(readDoubaoList(dir).ok, false);
});

test('远程输出是纯 ASCII 的 JSON，中文原样还原', () => {
  const s = asciiJson({ name: '豆包' });
  assert.ok(/^[\x00-\x7f]*$/.test(s));
  assert.equal(JSON.parse(s).name, '豆包');
});

test('两台机器同一个账号：合并去重、留新的；最近动过的算等你', () => {
  const s = defaults();
  const c = (id: string, name: string, ago: number, unread = 0) => ({ id, name, type: 3, create: now - ago - DAY, update: now - ago, unread, pinned: false, status: 1 });
  const out = doubaoSessions([
    { where: '本机', list: { ok: true, uid: 'u1', conversations: [c('1', '标题', 3 * DAY)] } },
    { where: 'winvm', list: { ok: true, uid: 'u1', conversations: [c('1', '标题', 1 * DAY, 2), c('2', '老的', 10 * DAY), c('3', '太老', 60 * DAY)] } },
    { where: 'winhome', list: { ok: false, note: '连不上' } },
  ], s, now);
  assert.equal(out.ok, true);
  assert.deepEqual(out.sessions.map((x) => x.key), ['doubao:1', 'doubao:2'], '超出扫描天数的不要');
  const [a, b] = out.sessions;
  assert.equal(a.state, 'waiting'); assert.equal(a.lastTs, now - DAY); assert.equal(a.hint, '有新回复还没看'); assert.equal(a.origin, '本机、winvm');
  assert.equal(b.state, 'closed', `超过 ${s.staleDays} 天没动就不算等你`);
  assert.match(out.note, /winhome：连不上/);
});

test('远程机器在后台读，读完下一轮才用上', async () => {
  const s = defaults(); s.doubao.local = false; s.doubao.ssh = ['winvm', 'bad host;rm'];
  const asked: string[] = [];
  const read = async (h: string) => { asked.push(h); return { ok: true, uid: 'u9', conversations: [{ id: '7', name: '远程的', type: 3, create: now - DAY, update: now - 3600000, unread: 0, pinned: false, status: 1 }] }; };
  const first = scanDoubao(s, { read, now });
  assert.equal(first.sessions.length, 0);
  assert.deepEqual(asked, ['winvm'], '怪主机名不连');
  await new Promise((r) => setTimeout(r, 10));
  const second = scanDoubao(s, { read, now });
  assert.deepEqual(second.sessions.map((x) => x.title), ['远程的']);
  assert.equal(asked.length, 1, '一分钟内不重读');
});

test('主机名只认别名', () => {
  assert.equal(okHost('winvm'), true);
  assert.equal(okHost('-oProxyCommand=x'), false);
  assert.equal(okHost('a b'), false);
});

test('只认 ssh 配置里写了的主机别名，通配不算', async () => {
  const { sshAliases } = await import('../src/sources/doubao.ts');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'diting-ssh-')), 'config');
  fs.writeFileSync(f, 'Host winvm\n  HostName 10.0.0.1\nHost *\n  ServerAliveInterval 30\nhost air air-vpn\n');
  assert.deepEqual(sshAliases(f), ['winvm', 'air', 'air-vpn']);
  assert.deepEqual(sshAliases('/nope'), []);
});

test('没开口的"新对话"草稿不算；豆包的卡片照实说、看过就算完', async () => {
  const { ruleCard, isFyi } = await import('../src/cards.ts');
  const s = defaults();
  const c = (id: string, name: string, unread = 0) => ({ id, name, type: 3, create: now - DAY, update: now - 3600000, unread, pinned: false, status: 1 });
  const out = doubaoSessions([{ where: '本机', list: { ok: true, uid: 'u', conversations: [c('1', '新对话'), c('2', '查个东西', 1)] } }], s, now);
  assert.deepEqual(out.sessions.map((x) => x.id), ['2']);
  assert.equal(out.sessions[0].cwd, '/豆包', '归到"豆包"项目，不会因为没有目录被当成临时会话略过');
  const card = ruleCard(out.sessions[0]);
  assert.equal(card.did, '豆包回了新内容，你还没看');
  assert.ok(isFyi(card));
});

test('"任务"会话：本机读到的在豆包工作开着时跳过，关了或只在远程读到就留着', () => {
  const s = defaults();
  const c = (id: string, name: string, task = false) => ({ id, name, type: 3, create: now - 2 * DAY, update: now - DAY, unread: 0, pinned: false, status: 1, task });
  const reads = [
    { where: '本机', list: { ok: true, uid: 'u1', conversations: [c('1', '普通问答'), c('2', '本机任务', true)] } },
    { where: 'winvm', list: { ok: true, uid: 'u1', conversations: [c('2', '本机任务', true), c('3', '只在远程的任务', true)] } },
  ];
  s.sources.doubaowork = true;
  assert.deepEqual(doubaoSessions(reads, s, now).sessions.map((x) => x.key).sort(), ['doubao:1', 'doubao:3']);
  s.sources.doubaowork = false;
  assert.deepEqual(doubaoSessions(reads, s, now).sessions.map((x) => x.key).sort(), ['doubao:1', 'doubao:2', 'doubao:3']);
});

test('扁平化结果带任务标记', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diting-doubao-'));
  const key = Buffer.from('0005020101', 'hex');
  fs.writeFileSync(path.join(dir, '000011.log'), logFile([[9, key, idbValue(list('u1', [
    conv('1', '普通', DAY, { extra: JSON.stringify({ mode_id: '1', agent_task_param: '{}' }) }),
    conv('2', '任务', DAY, { extra: JSON.stringify({ mode_id: '3', agent_task_param: '{"runtime_type":2}' }) }),
    conv('3', '豆包', DAY, { conversation_type: 1, extra: JSON.stringify({ mode_id: '3' }) }),
  ]), true)]]));
  assert.deepEqual(readDoubaoList(dir).conversations.map((x: any) => x.task), [false, true, false]);
});
