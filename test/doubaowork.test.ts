// 豆包工作：独立版的会话列表照豆包读；豆包主程序里的"任务"会话认得出来，带工作目录、在跑状态和改过的文件
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { defaults } from '../src/config.ts';
import { CLAIM_TASKS, isDoubaoTaskConv, readDoubaoTasks, readTaskSnap, scanDoubaoWork, taskSession } from '../src/sources/doubaowork.ts';
import { idbValues } from '../src/sources/doubaowork-ldb.ts';

const DAY = 86400000;
const now = Date.UTC(2026, 11, 5, 12);
const sec = (ms: number) => String(Math.floor(ms / 1000));
const varint = (n: number) => { const b: number[] = []; while (n >= 0x80) { b.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); } b.push(n); return Buffer.from(b); };
const snappyLiteral = (raw: Buffer) => {
  const parts = [varint(raw.length)];
  for (let i = 0; i < raw.length; i += 60) { const c = raw.subarray(i, i + 60); parts.push(Buffer.from([(c.length - 1) << 2]), c); }
  return Buffer.concat(parts);
};
function idbValue(obj: any, compress: boolean) {
  const blink = Buffer.concat([Buffer.from([0xff, 0x15, 0xfe]), Buffer.alloc(12), v8.serialize(obj)]);
  return Buffer.concat([varint(17), compress ? Buffer.concat([Buffer.from([0xff, 0x11, 0x02]), snappyLiteral(blink)]) : blink]);
}
function logFile(puts: [number, Buffer][]) {
  return Buffer.concat(puts.map(([seq, v], i) => {
    const k = Buffer.from('k' + i);
    const head = Buffer.alloc(12); head.writeBigUInt64LE(BigInt(seq)); head.writeUInt32LE(1, 8);
    const batch = Buffer.concat([head, Buffer.from([1]), varint(k.length), k, varint(v.length), v]);
    const h = Buffer.alloc(7); h.writeUInt16LE(batch.length, 4); h[6] = 1;
    return Buffer.concat([h, batch]);
  }));
}
const list = (convs: any[]) => ({ uid: 'u1', schema: 'conversation-list-data-overall-v2', data: { conversations: convs, hasMore: false } });
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), 'diting-dbw-' + p));

// 一条豆包会话。task：任务模式的 extra
function conv(id: string, name: string, ago: number, o: { type?: number; task?: any; chat?: boolean; extra?: any; latest?: number; read?: number } = {}) {
  const extra = o.task ? { mode_id: '3', agent_mode_last_used: '1', agent_task_param: JSON.stringify(o.task), is_loading: '0', running_messages: '{}', local_conversation_id: 'local_' + id, model_item_key: 'm1', ...o.extra }
    : { mode_id: '1', agent_mode_last_used: '2', agent_task_param: '{}', ...o.extra };
  return { conversation_type: o.type ?? 3, conversation_id: id, name, create_time: sec(now - ago - DAY), update_time: sec(now - ago), badge_count: 4, read_badge_count: 4, latest_index: String(o.latest ?? 4), last_read_index: String(o.read ?? 4), extra: JSON.stringify(extra) };
}

function chatDir(convs: any[], extra: [number, any][] = []) {
  const dir = tmp('chat');
  fs.writeFileSync(path.join(dir, '000003.log'), logFile([
    [3, idbValue(list([conv('9', '旧列表', DAY)]), true)],
    [8, idbValue(list(convs), true)],
    ...extra.map(([seq, o]) => [seq, idbValue(o, false)] as [number, Buffer]),
  ]));
  return dir;
}

test('任务和普通对话分得开', () => {
  assert.equal(isDoubaoTaskConv(conv('1', 'a', 0, { task: { runtime_type: 2, workspace: '/x' } })), true);
  assert.equal(isDoubaoTaskConv(conv('2', 'b', 0)), false, '普通聊天');
  assert.equal(isDoubaoTaskConv(conv('3', '豆包', 0, { type: 1, task: { runtime_type: 1 } })), false, '"豆包"本尊那条不算');
});

test('读出任务：取最新的列表，带工作目录、在跑标记、未读和开头那句话', () => {
  const ws = tmp('ws');
  const dir = chatDir([
    conv('1', '整理设计稿', 0.1 * DAY, { task: { runtime_type: 2, workspace: ws, device_name: '这台' }, extra: { is_loading: '1' }, latest: 7, read: 5 }),
    conv('2', '普通问答', DAY),
    conv('3', '另一台机器上的', 2 * DAY, { task: { runtime_type: 2, workspace: 'C:\\Users\\x', device_name: 'WIN' }, extra: { running_messages: '{}' } }),
  ], [[9, { version: 1, state: { accountId: 'u1', items: [{ conversationId: 'local_1', messageId: 'input-first:local_1', createTime: 1, prompt: '把设计稿整理一下' }] } }]]);
  const r = readDoubaoTasks(dir);
  assert.equal(r.ok, true); assert.equal(r.uid, 'u1');
  assert.deepEqual(r.tasks!.map((t) => t.name), ['整理设计稿', '另一台机器上的']);
  const [a, b] = r.tasks!;
  assert.equal(a.loading, true); assert.equal(a.workspace, ws); assert.equal(a.unread, 2); assert.equal(a.prompt, '把设计稿整理一下');
  assert.equal(a.update, now - 0.1 * DAY);
  assert.equal(b.loading, false); assert.equal(b.device, 'WIN');
});

test('running_messages 不空也算在跑', () => {
  const dir = chatDir([conv('1', '跑着的', 0, { task: { runtime_type: 2 }, extra: { running_messages: '{"m1":1}' } })]);
  assert.equal(readDoubaoTasks(dir).tasks![0].loading, true);
});

test('快照：取最新一份的起止时间和改过的文件', () => {
  const base = tmp('snap');
  const d1 = path.join(base, 'u1', '1', 'agentA'), d2 = path.join(base, 'u1', '1', 'agentB');
  fs.mkdirSync(d1, { recursive: true }); fs.mkdirSync(d2, { recursive: true });
  fs.writeFileSync(path.join(d1, 'a.json'), JSON.stringify({ execution: { startedAtMs: 1, endedAtMs: 2 }, files: [{ absolutePath: '/old' }] }));
  const t = new Date(Date.now() - 1000); fs.utimesSync(path.join(d1, 'a.json'), t, t);
  fs.writeFileSync(path.join(d2, 'b.json'), JSON.stringify({ execution: { startedAtMs: 10, endedAtMs: 20 }, files: [{ absolutePath: '/w/a.html' }, { absolutePath: '/w/a.html' }, { absolutePath: '/w/b.css' }] }));
  assert.deepEqual(readTaskSnap('u1', '1', base), { start: 10, end: 20, files: ['/w/a.html', '/w/b.css'] });
  assert.equal(readTaskSnap('u1', 'none', base), null);
});

test('任务会话的状态：标着在跑且豆包开着才算在跑；否则按时间算等你或关了', () => {
  const s = defaults();
  const ws = tmp('ws2');
  const t = { id: '1', name: '整理设计稿', create: now - 2 * DAY, update: now - 3600000, unread: 0, loading: true, workspace: ws, device: '这台', model: 'm', localId: 'l', prompt: '开头' };
  const run = taskSession(t, { start: now - 7200000, end: 0, files: ['/w/a'] }, s, true, now)!;
  assert.equal(run.state, 'running'); assert.equal(run.cwd, ws); assert.equal(run.hint, '豆包任务还在跑');
  assert.equal(run.agg.firstPrompt, '开头'); assert.deepEqual(run.agg.files, ['/w/a']); assert.equal(run.key, 'doubaowork:1');
  assert.equal(taskSession(t, null, s, false, now)!.state, 'waiting', '豆包没开，在跑标记不可信');
  const remote = taskSession({ ...t, loading: false, workspace: 'C:\\x', update: now - (s.staleDays + 1) * DAY }, null, s, true, now)!;
  assert.equal(remote.state, 'closed'); assert.equal(remote.cwd, '/豆包'); assert.equal(remote.origin, '这台');
  assert.equal(taskSession({ ...t, update: now - (s.scanDays + 1) * DAY }, null, s, true, now), null, '超出扫描天数的不要');
  assert.equal(taskSession({ ...t, name: '新对话' }, null, s, true, now), null);
});

test('扫描：独立版只列用户自己的对话；任务开关关着不产出，开着才产出', async () => {
  const s = defaults();
  const legacy = chatDir([conv('5', '豆包', DAY, { type: 1 }), conv('6', '服务通知', DAY, { type: 6 }), conv('7', '周报初稿', DAY), conv('8', '新对话', DAY)]);
  const main = chatDir([conv('1', '整理设计稿', 0.1 * DAY, { task: { runtime_type: 2 }, extra: { is_loading: '1' } }), conv('2', '普通问答', DAY)]);
  const off = await scanDoubaoWork(s, { legacyDir: legacy, chatDir: main, claim: false, now });
  assert.deepEqual(off.sessions.map((x) => x.key), ['doubaowork:7']);
  assert.equal(off.sessions[0].cwd, '/豆包工作'); assert.equal(off.sessions[0].state, 'waiting'); assert.equal(off.ok, true);
  let asked = 0;
  const on = await scanDoubaoWork(s, { legacyDir: legacy, chatDir: main, snapDir: tmp('nosnap'), claim: true, appUp: async () => { asked++; return true; }, now });
  assert.deepEqual(on.sessions.map((x) => x.key), ['doubaowork:1', 'doubaowork:7']);
  assert.equal(on.sessions[0].state, 'running'); assert.equal(asked, 1);
  assert.match(on.tag, /豆包任务 1 个/);
});

test('扫描：同一个对话独立版和任务列表都有时只留任务这条，不出同键的两条', async () => {
  const s = defaults();
  const legacy = chatDir([conv('9', '固定 Dock 栏', DAY)]);
  const main = chatDir([conv('9', '固定 Dock 栏', 0.1 * DAY, { task: { runtime_type: 2 } })]);
  const r = await scanDoubaoWork(s, { legacyDir: legacy, chatDir: main, snapDir: tmp('nosnap2'), claim: true, appUp: async () => false, now });
  assert.deepEqual(r.sessions.map((x) => x.key), ['doubaowork:9']);
  assert.notEqual(r.sessions[0].cwd, '/豆包工作', '留下的是任务这条');
});

test('任务默认就由这里列；设置里关了读本机豆包就不读本机任务', async () => {
  assert.equal(CLAIM_TASKS, process.env.DITING_DOUBAOWORK_TASKS !== '0');
  const s = defaults(); s.doubao.local = false;
  const main = chatDir([conv('1', '整理设计稿', 0.1 * DAY, { task: { runtime_type: 2 } })]);
  const r = await scanDoubaoWork(s, { legacyDir: '/nope/a', chatDir: main, claim: true, now });
  assert.deepEqual(r.sessions, []);
});

test('都没有时返回没有发现，不报错', async () => {
  const r = await scanDoubaoWork(defaults(), { legacyDir: '/nope/a', chatDir: '/nope/b', claim: true, now });
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
});

test('通用读取：只解开含标记的值，坏文件不报错', () => {
  const dir = chatDir([conv('1', 'x', 0)], [[20, { other: 'thing' }]]);
  fs.writeFileSync(path.join(dir, '000009.ldb'), Buffer.from('garbage-garbage-garbage-garbage-garbage-garbage-garbage'));
  const got = [...idbValues(dir, ['conversation-list-data-overall'])];
  assert.equal(got.length, 2);
  assert.deepEqual([...idbValues('/nope', ['x'])], []);
});

test('豆包信源只在这里真读得到任务列表时才跳过本机任务，免得两边都看不到', async () => {
  const { claimsLocalTasks } = await import('../src/sources/doubaowork.ts');
  const { scanDoubao } = await import('../src/sources/doubao.ts');
  const s = defaults(); s.doubao.ssh = [];
  const main = chatDir([conv('1', '整理设计稿', 0.1 * DAY, { task: { runtime_type: 2 } }), conv('2', '普通问答', DAY)]);
  const empty = tmp('empty-chat'); fs.mkdirSync(empty, { recursive: true });
  assert.equal(claimsLocalTasks(s, '/nope/b'), false, '没装豆包');
  assert.equal(claimsLocalTasks(s, empty), false, '目录在、但读不到任务列表');
  if (CLAIM_TASKS) {
    assert.equal(claimsLocalTasks(s, main), true);
    // 豆包信源：读得到时任务归豆包工作，豆包只留普通问答
    assert.deepEqual(scanDoubao(s, { localDir: main, now }).sessions.map((x) => x.key), ['doubao:2']);
  }
  // 豆包工作这一轮读不到（claimTasks = false）：任务留在豆包信源里
  assert.deepEqual(scanDoubao(s, { localDir: main, now, claimTasks: false }).sessions.map((x) => x.key).sort(), ['doubao:1', 'doubao:2']);
  s.sources.doubaowork = false;
  assert.equal(claimsLocalTasks(s, main), false, '豆包工作关了');
  s.sources.doubaowork = true; s.doubao.local = false;
  assert.equal(claimsLocalTasks(s, main), false, '不读本机豆包');
});
