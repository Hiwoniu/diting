// 读别人的数据：坏行、半行、超长行、中文路径、SQLite 只读
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('sources');
const foreign = path.join(ROOT, '.tmp', `test-foreign-${process.pid}`, '别人的 目录#1?');
fs.mkdirSync(foreign, { recursive: true });
const { applyLine, parseIncrement } = await import('../src/sources/claude.ts');
const { parseCodex } = await import('../src/sources/agents.ts');
const { emptyAgg } = await import('../src/types.ts');
const { sqliteQuery, sqliteUri, clip, parseJsonLoose, fmtDur, fmtMoney } = await import('../src/util.ts');
const I = await import('../src/sources/inputs.ts');
after(() => { dropHome(home); dropHome(path.dirname(foreign)); });

const newState = () => ({ size: 0, mtimeMs: 0, offset: 0, agg: emptyAgg() }) as any;
const user = (text: string, ts: string) => JSON.stringify({ type: 'user', sessionId: 's1', cwd: '/Users/x/项目', timestamp: ts, message: { role: 'user', content: text } });
const tree = (dir: string) => fs.readdirSync(dir).sort().map((n) => { const s = fs.statSync(path.join(dir, n)); return `${n}:${s.size}:${s.mtimeMs}`; });

test('Claude 会话：null、数字、数组、半截 JSON、乱码行都跳过，不抛错', () => {
  const st = newState();
  for (const bad of ['null', '12345678901', '[1,2,3,4,5,6]', '"just a string"', '{"type":"user","message":', '\u0000\u0001\u0002garbage-line-here', '{"type":"assistant","message":null,"timestamp":12}', '{"type":"user","message":{"content":[null,5,{"type":"text"}]},"timestamp":"不是时间"}', '{"type":"cost-state","modelUsage":{"m":null,"n":7}}'])
    assert.doesNotThrow(() => applyLine(st, Buffer.from(bad)), bad);
  applyLine(st, Buffer.from(user('帮我看看这个报错', '2026-11-30T02:00:00.000Z')));
  assert.equal(st.agg.cwd, '/Users/x/项目');
  assert.equal(st.agg.prompts, 1);
});

test('Claude 会话增量读：最后半行留到下次，补全后接着读，不重复计数', () => {
  const f = path.join(foreign, '会话.jsonl');
  const l1 = user('第一句', '2026-11-30T02:00:00.000Z'), l2 = user('第二句，带中文和表情😀', '2026-11-30T02:05:00.000Z');
  fs.writeFileSync(f, l1 + '\nnull\n' + l2.slice(0, 40));
  const st = newState();
  parseIncrement(f, st, fs.statSync(f).size, 1 << 20);
  assert.equal(st.agg.prompts, 1);
  assert.equal(st.offset, Buffer.byteLength(l1 + '\nnull\n'));
  fs.appendFileSync(f, l2.slice(40) + '\n');
  parseIncrement(f, st, fs.statSync(f).size, 1 << 20);
  assert.equal(st.agg.prompts, 2);
  assert.equal(st.offset, fs.statSync(f).size);
  parseIncrement(f, st, fs.statSync(f).size, 1 << 20);
  assert.equal(st.agg.prompts, 2);
  assert.match(st.agg.lastPrompt, /😀/);
});

test('Claude 会话增量读：预算比一行还小也能往前走；空文件、只有换行的文件没事', () => {
  const f = path.join(foreign, '长行.jsonl');
  const big = JSON.stringify({ type: 'user', sessionId: 's1', timestamp: '2026-11-30T03:00:00.000Z', message: { role: 'user', content: '长'.repeat(3 * 1024 * 1024) } });
  fs.writeFileSync(f, big + '\n' + user('后面这句要读到', '2026-11-30T03:01:00.000Z') + '\n');
  const size = fs.statSync(f).size;
  const st = newState();
  let rounds = 0;
  while (st.offset < size && rounds++ < 50) parseIncrement(f, st, size, 1024 * 1024); // 每轮只给 1 MB
  assert.equal(st.offset, size, `读了 ${rounds} 轮还没读完`);
  assert.equal(st.agg.prompts, 2);
  const e = path.join(foreign, '空.jsonl'); fs.writeFileSync(e, '');
  const st2 = newState(); assert.equal(parseIncrement(e, st2, 0, 1 << 20), 0);
  fs.writeFileSync(e, '\n\n\n'); parseIncrement(e, st2, 3, 1 << 20); assert.equal(st2.offset, 3);
  assert.throws(() => parseIncrement(path.join(foreign, '不存在.jsonl'), newState(), 10, 1 << 20));
});

test('Codex 会话：坏行不影响好行；空文件能读', () => {
  const f = path.join(foreign, 'rollout-坏的.jsonl');
  fs.writeFileSync(f, [
    'null', '42', '[]', '{"type":"event_msg","payload":null}', '{"type":"event_msg","payload":"str","timestamp":5}', '{"type":"response_item","payload":{"type":"function_call","name":{"a":1}}}', '{broken',
    JSON.stringify({ type: 'session_meta', timestamp: '2026-11-30T01:00:00.000Z', payload: { id: 'c1', cwd: '/Users/x/代码', originator: 'codex_cli', source: 'cli' } }),
    JSON.stringify({ type: 'event_msg', timestamp: '2026-11-30T01:00:01.000Z', payload: { type: 'user_message', message: '改一下这个函数' } }),
    JSON.stringify({ type: 'event_msg', timestamp: '2026-11-30T01:00:09.000Z', payload: { type: 'task_complete', last_agent_message: '改好了' } }),
  ].join('\n'));
  const cf = parseCodex(f);
  assert.equal(cf.meta.id, 'c1'); assert.equal(cf.agg.cwd, '/Users/x/代码'); assert.equal(cf.agg.prompts, 1); assert.equal(cf.openTurn, false);
  const e = path.join(foreign, 'rollout-空.jsonl'); fs.writeFileSync(e, '');
  assert.equal(parseCodex(e).recognized, 0);
});

test('SQLite：路径里有中文、空格、# 和 ? 也能读；写不进去；别人目录里不多出文件', async () => {
  const db = path.join(foreign, '库.db');
  execFileSync('/usr/bin/sqlite3', [db, "create table t(a,b); insert into t values(1,'中文'),(2,'x');"]);
  assert.match(sqliteUri(db), /%23.*%3f.*\?immutable=1$/);
  const before = tree(foreign);
  assert.deepEqual(await sqliteQuery(db, 'select a,b from t order by a'), [{ a: 1, b: '中文' }, { a: 2, b: 'x' }]);
  assert.deepEqual(await sqliteQuery(db, 'select a from t where a > 99'), []);
  assert.equal(await sqliteQuery(db, "insert into t values(3,'不该写进去')"), null);
  assert.equal(await sqliteQuery(db, 'delete from t'), null);
  assert.equal(await sqliteQuery(db, 'select * from 没有这张表'), null);
  assert.equal(await sqliteQuery(path.join(foreign, '没有.db'), 'select 1'), null);
  assert.deepEqual(await sqliteQuery(db, 'select count(*) n from t'), [{ n: 2 }]);
  assert.deepEqual(tree(foreign), before);
  const junk = path.join(foreign, '不是库.db'); fs.writeFileSync(junk, '这不是数据库');
  assert.equal(await sqliteQuery(junk, 'select 1 from t'), null);
});

test('SQLite：对方正在写（有 WAL）时读的是自己缓存目录里的快照，原库不动', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = path.join(foreign, '在写的.db');
  const w = new DatabaseSync(db);
  try {
    w.exec("pragma journal_mode=wal; create table t(a); insert into t values(1),(2),(3);");
    assert.ok(fs.statSync(db + '-wal').size > 0);
    const before = tree(foreign);
    assert.deepEqual(await sqliteQuery(db, 'select count(*) n from t'), [{ n: 3 }]);
    assert.deepEqual(tree(foreign), before);
    const snaps = fs.readdirSync(path.join(home, '.cache', 'snap'));
    assert.ok(snaps.some((n) => n.endsWith('在写的.db')));
    w.exec('insert into t values(4)');
    assert.deepEqual(await sqliteQuery(db, 'select count(*) n from t'), [{ n: 4 }]); // 库变了，快照会重拷
  } finally { w.close(); }
});

test('闪念速记：索引里的路径只认目录里面的', () => {
  const dir = path.join(foreign, '闪念');
  assert.equal(I.flashFile(dir, '2026/11/a.md'), path.join(dir, '2026/11/a.md'));
  assert.equal(I.flashFile(dir, '../../.ssh/id_rsa'), null);
  assert.equal(I.flashFile(dir, '/etc/passwd'), null);
  assert.equal(I.flashFile(dir, ''), null);
  assert.equal(I.flashFile(dir, { a: 1 }), null);
  assert.equal(I.flashFile(dir, '.'), null);
});

test('飞书返回的宽松解析（假数据）：各种形状都不抛错', () => {
  assert.deepEqual(I.digArray(null), []);
  assert.deepEqual(I.digArray('字符串'), []);
  assert.deepEqual(I.digArray({ data: { items: [1, 2] } }), [1, 2]);
  assert.deepEqual(I.digArray({ data: { data: { data: { data: { data: { items: [1] } } } } } }), []);
  assert.equal(I.textOf(null), '');
  assert.equal(I.textOf({ content: '{"text":"你好"}' }), '你好');
  assert.equal(I.textOf({ body: { content: '{"content":[[{"tag":"text","text":"第一段"},{"tag":"a","text":"链接"}]]}' } }), '第一段 链接');
  assert.equal(I.textOf({ content: '{坏的' }), '{坏的');
  assert.equal(I.textOf({ text: 5 }), '5');
  assert.equal(I.textOf({}), '');
});

test('群 ID：以 - 开头的不认（不然会被 lark-cli 当成选项）', () => {
  assert.ok(I.CHAT_ID.test('oc_abc123'));
  for (const bad of ['', '--as', '-x', 'oc abc', 'oc_a;rm', '$(id)']) assert.ok(!I.CHAT_ID.test(bad), bad);
});

test('规则筛：屏蔽的群和"以后别提"的直接丢', async () => {
  const C = await import('../src/config.ts');
  C.patchSettings({ filter: { blockGroups: '闲聊群，广告', keyGroups: '项目群', keyPeople: '老板' }, muted: [{ id: 'm1', label: '团建', pattern: '团建' }, { id: 'm2', label: '空的', pattern: '' }] });
  assert.match(I.ruleDrop('周末闲聊群', '张三', '吃了吗'), /已屏蔽/);
  assert.match(I.ruleDrop('项目群', '张三', '周五团建报名'), /以后别提/);
  assert.equal(I.ruleDrop('项目群', '张三', '接口文档更新了'), '');
  assert.equal(I.isKey('一号项目群', '李四'), true);
  assert.equal(I.isKey('别的群', '老板娘'), true);
  assert.equal(I.isKey('别的群', '李四'), false);
});

test('小工具：clip 不切坏表情；钱和时长遇到怪数字不出 NaN；从回答里取 JSON', () => {
  const s = clip('ab😀cd', 4);
  assert.ok(!/[\uD800-\uDBFF]$/.test(s.replace('…', '')), s);
  assert.equal(clip(undefined, 3), ''); assert.equal(clip({ a: 1 }, 50), '[object Object]');
  for (const v of [NaN, Infinity, -5, undefined, null, 'abc']) { assert.ok(!/NaN|Infinity/.test(fmtDur(v as any)), String(v)); assert.ok(!/NaN|Infinity/.test(fmtMoney(v as any)), String(v)); }
  assert.deepEqual(parseJsonLoose('好的：\n```json\n{"a":[1,2]}\n```\n以上'), { a: [1, 2] });
  assert.equal(parseJsonLoose('没有 JSON'), null);
  assert.equal(parseJsonLoose(null as any), null);
});
