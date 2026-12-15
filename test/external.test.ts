// 往外调命令的地方（飞书的 lark-cli、内置 AI 的 claude）：全部换成假命令，只看我们传了什么、怎么解析返回
// 这里不会碰到真的飞书，也不会真的调模型。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome, stubBin } from './_home.ts';

const home = makeHome('external');
const logFile = path.join(home, 'lark-calls.log');
const fixtures = path.join(home, 'fixtures');
fs.mkdirSync(fixtures, { recursive: true });
const bin = stubBin(home, 'lark-cli', `#!/bin/sh
for a in "$@"; do printf '%s\\037' "$a" >> "$LARK_LOG"; done; printf '\\036' >> "$LARK_LOG"
case " $* " in
  *" +chat-messages-list "*) cat "$LARK_FIX/messages.json" ;;
  *" +chat-list "*) cat "$LARK_FIX/chats.json" ;;
  *" +agenda "*) cat "$LARK_FIX/agenda.json" ;;
  *" +messages-send "*) printf '{"ok":true,"message_id":"om_fake"}' ;;
  *) echo "unknown" >&2; exit 2 ;;
esac
`);
stubBin(home, 'fake-claude', `#!/bin/sh
cat > "${path.join(home, 'ai-stdin.txt')}"
printf '%s\\n' "$@" > "${path.join(home, 'ai-args.txt')}"
printf '{"result":"好的：{\\\\"notes\\\\":[\\\\"第一条\\\\"]}","total_cost_usd":0.002,"is_error":false}'
`);
stubBin(home, 'fake-claude-slow', '#!/bin/sh\nexec sleep 30\n');
stubBin(home, 'fake-claude-garbage', '#!/bin/sh\ncat >/dev/null\necho "不是 JSON"\n');
process.env.PATH = bin + ':' + process.env.PATH;
process.env.LARK_LOG = logFile; process.env.LARK_FIX = fixtures;
const AI_IN = path.join(home, 'ai-stdin.txt'), AI_ARGS = path.join(home, 'ai-args.txt');

const C = await import('../src/config.ts');
const I = await import('../src/sources/inputs.ts');
const push = await import('../src/push.ts');
const ai = await import('../src/ai.ts');
const { run } = await import('../src/util.ts');
after(() => { push.stopScheduler(); dropHome(home); });

const calls = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\x1e').filter(Boolean).map((l) => l.split('\x1f').filter((x, i, a) => i < a.length - 1)) : []);
const reset = () => fs.rmSync(logFile, { force: true });

test('确认用的是假的 lark-cli', async () => {
  const r = await run('lark-cli', ['im', '+messages-send', '--dry-run']);
  assert.equal(r.stdout, '{"ok":true,"message_id":"om_fake"}');
  reset();
});

test('飞书：没同意之前一个命令都不跑', async () => {
  C.patchSettings({ sources: { feishuMessages: true, feishuCalendar: true }, feishu: { chats: ['oc_a|项目群'], readMarksRead: 'no' } });
  assert.equal(C.loadSettings().feishu.consent, false);
  assert.deepEqual(await I.pullFeishu(), []);
  await I.pullCalendar();
  assert.equal((await I.feishuChats()).ok, false);
  assert.equal((await I.feishuReadTest('oc_a')).ok, false);
  assert.deepEqual(calls(), []);
  assert.equal(I.inputStatus().find((s) => s.id === 'feishu')!.tag, '等你同意');
});

test('飞书：同意了但没实测过"读了会不会标已读"，还是不读；实测是会标已读也不读，除非勾了照读', async () => {
  C.patchSettings({ feishu: { consent: true, readMarksRead: 'unknown' } });
  assert.deepEqual(await I.pullFeishu(), []);
  C.patchSettings({ feishu: { readMarksRead: 'yes', readAnyway: false } });
  assert.deepEqual(await I.pullFeishu(), []);
  assert.deepEqual(calls(), []);
});

test('飞书消息（假数据）：各种形状的返回都能解析，坏的条目跳过，参数只带用户选的群', async () => {
  C.patchSettings({ feishu: { consent: true, readMarksRead: 'no', chats: ['oc_a|项目群', '--evil', 'oc_b'] } });
  fs.writeFileSync(path.join(fixtures, 'messages.json'), JSON.stringify({ data: { items: [
    null, 5, 'str', { no_id: true },
    { message_id: 'om_1', create_time: '1764470000', sender: { name: '张三' }, content: '{"text":"周五前把接口文档给我"}' },
    { message_id: 'om_2', create_time: 1764470100000, sender_name: '李四', body: { content: '{"content":[[{"tag":"text","text":"富文本"}]]}' } },
    { id: 'om_3', create_time: new Date(Date.now() - 3600e3).toISOString(), sender: { id: 12345 }, text: '纯文本' },
    { message_id: 'om_4', create_time: 1764470200, content: '' },
  ] } }));
  reset();
  const msgs = await I.pullFeishu();
  // 两个合法的群各读一次，都返回同一份假数据
  assert.equal(msgs.length, 6);
  assert.deepEqual(msgs.slice(0, 3).map((m) => [m.key, m.group, m.who, m.text]), [['fs:om_1', '项目群', '张三', '周五前把接口文档给我'], ['fs:om_2', '项目群', '李四', '富文本'], ['fs:om_3', '项目群', '12345', '纯文本']]);
  assert.equal(msgs[0].ts, 1764470000000);
  assert.equal(msgs[3].group, 'oc_b');
  const cs = calls();
  assert.equal(cs.length, 2);
  for (const c of cs) { assert.deepEqual(c.slice(0, 4), ['im', '+chat-messages-list', '--as', 'user']); assert.ok(!c.includes('--evil')); assert.ok(!c.some((a) => /send|reply|create|update|delete/.test(a))); }
  assert.equal(cs[0][cs[0].indexOf('--chat-id') + 1], 'oc_a');
  assert.equal(I.inputStatus().find((s) => s.id === 'feishu')!.tag, '出错'); // 有一个群的 ID 写得不对，要让用户知道
  // 游标推进了：下一次从最新一条之后开始读
  const start = Date.parse(calls()[0][calls()[0].indexOf('--start') + 1]);
  reset(); await I.pullFeishu();
  assert.ok(Date.parse(calls()[0][calls()[0].indexOf('--start') + 1]) > start);
});

test('飞书：命令失败或者返回的不是 JSON，不抛错，状态里写出来', async () => {
  C.patchSettings({ feishu: { chats: ['oc_a'] } });
  fs.writeFileSync(path.join(fixtures, 'messages.json'), '<html>登录过期</html>');
  assert.deepEqual(await I.pullFeishu(), []);
  assert.equal(I.inputStatus().find((s) => s.id === 'feishu')!.ok, false);
  fs.writeFileSync(path.join(fixtures, 'messages.json'), 'null');
  assert.deepEqual(await I.pullFeishu(), []);
  fs.writeFileSync(path.join(fixtures, 'messages.json'), '{"data":"不是数组"}');
  assert.deepEqual(await I.pullFeishu(), []);
});

test('飞书群列表和日历（假数据）', async () => {
  fs.writeFileSync(path.join(fixtures, 'chats.json'), JSON.stringify({ items: [{ chat_id: 'oc_1', name: '一群' }, null, { id: 'oc_2', chat_name: '二群' }, { name: '没 id' }] }));
  assert.deepEqual(await I.feishuChats(), { ok: true, chats: [{ id: 'oc_1', name: '一群' }, { id: 'oc_2', name: '二群' }] });
  const t = Math.floor(Date.now() / 1000);
  fs.writeFileSync(path.join(fixtures, 'agenda.json'), JSON.stringify({ data: { events: [{ summary: '周会', start_time: { timestamp: String(t) }, end_time: { timestamp: String(t + 3600) } }, null, { title: '没时间的' }, { summary: { a: 1 }, start: new Date().toISOString() }] } }));
  await I.pullCalendar();
  const evs = I.calendarEvents();
  assert.equal(evs.length, 2); assert.equal(evs[0].title, '周会'); assert.equal(evs[0].start, t * 1000); assert.equal(typeof evs[1].title, 'string');
});

test('实测已读：只读，不发；群 ID 不像 ID 的不跑命令', async () => {
  reset();
  for (const bad of ['', '--as', '-h', 'oc_a b', 'oc_a;id']) assert.equal((await I.feishuReadTest(bad)).ok, false, bad);
  assert.deepEqual(calls(), []);
  fs.writeFileSync(path.join(fixtures, 'messages.json'), JSON.stringify({ items: [{ message_id: 'a' }, { message_id: 'b' }, null] }));
  const r = await I.feishuReadTest('oc_test');
  assert.equal(r.ok, true); assert.equal(r.read, 2);
  assert.deepEqual(calls()[0].slice(0, 6), ['im', '+chat-messages-list', '--as', 'user', '--chat-id', 'oc_test']);
});

test('推送：没打开不发；接收人以 - 开头不发；试发带 --dry-run；同一天的汇总用同一个去重键', async () => {
  reset();
  assert.equal(C.loadSettings().push.enabled, false);
  assert.deepEqual(await push.send('内容', 'k'), { ok: false, msg: '推送没有打开' });
  assert.equal((await push.sendDaily(true)).ok, false);
  assert.equal((await push.send('内容', 'k', true)).msg, '还没填接收人（你的飞书 open_id）');
  const s = C.loadSettings(); s.push.userId = '--as'; // 绕过接口，直接改设置，看发送这一层自己拦不拦
  assert.equal((await push.send('内容', 'k', true)).ok, false);
  assert.deepEqual(calls(), []);
  C.patchSettings({ push: { userId: 'ou_abc123' } });
  const dry = await push.send('**今天**\n1. 写周报', 'daily:2026-11-30', true);
  assert.equal(dry.ok, true);
  let c = calls()[0];
  assert.deepEqual(c.slice(0, 6), ['im', '+messages-send', '--as', 'bot', '--user-id', 'ou_abc123']);
  assert.equal(c[c.indexOf('--markdown') + 1], '**今天**\n1. 写周报');
  assert.ok(c.includes('--dry-run'));
  const key1 = c[c.indexOf('--idempotency-key') + 1];
  await push.send('别的内容', 'daily:2026-11-30', true);
  assert.equal(calls()[1][calls()[1].indexOf('--idempotency-key') + 1], key1);
  assert.deepEqual(await push.send('内容', 'k'), { ok: false, msg: '推送没有打开' }); // 填了接收人，没打开开关，还是不发
  assert.equal(calls().length, 2);
  C.patchSettings({ push: { enabled: true } });
  reset();
  assert.equal((await push.sendDaily()).ok, true);
  assert.ok(!calls()[0].includes('--dry-run'));
  assert.deepEqual(await push.sendDaily(), { ok: false, msg: '今天已经发过' });
  assert.equal(calls().length, 1);
  C.patchSettings({ push: { enabled: false, userId: '' } });
});

test('内置 AI（假命令）：不带工具、不读用户配置、不存会话；问题走标准输入；花费记账', async () => {
  C.patchSettings({ ai: { enabled: true, bin: path.join(bin, 'fake-claude'), envFrom: '', model: 'sonnet' } });
  const r = await ai.ask('test', '系统提示', '材料里有"引号"和\n换行、$(id)');
  assert.equal(r.ok, true); assert.deepEqual(r.json, { notes: ['第一条'] }); assert.equal(r.cost, 0.002);
  const args = fs.readFileSync(AI_ARGS, 'utf8').split('\n');
  for (const need of ['-p', '--no-session-persistence', '--strict-mcp-config', '--tools', '--setting-sources', '--system-prompt', '系统提示']) assert.ok(args.includes(need), need);
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--setting-sources') + 1], '');
  assert.equal(fs.readFileSync(AI_IN, 'utf8'), `${ai.AI_MARK} 材料里有"引号"和\n换行、$(id)`);
  const st = ai.aiStatus();
  assert.equal(st.monthCalls, 1); assert.equal(st.todayCalls, 1); assert.ok(Math.abs(st.monthCost - 0.002) < 1e-9); assert.equal(st.lastError, '');
  assert.ok(fs.existsSync(path.join(home, '.cache')) && fs.existsSync(path.join(home, '.ai')));
});

test('内置 AI：关了、命令不存在、输出不是 JSON、超时，都只是返回一个错误，不抛、不挂住', async () => {
  C.patchSettings({ ai: { enabled: false } });
  assert.equal((await ai.ask('t', 's', 'p')).error, '内置 AI 已在设置里关闭');
  C.patchSettings({ ai: { enabled: true, bin: path.join(bin, '没有这个命令') } });
  const miss = await ai.ask('t', 's', 'p');
  assert.equal(miss.ok, false); assert.match(miss.error!, /启动内置 AI 失败/);
  C.patchSettings({ ai: { bin: path.join(bin, 'fake-claude-garbage') } });
  const g = await ai.ask('t', 's', 'p');
  assert.equal(g.ok, false); assert.match(g.error!, /不是 JSON/);
  C.patchSettings({ ai: { bin: path.join(bin, 'fake-claude-slow') } });
  const t0 = Date.now();
  const slow = await ai.ask('t', 's', 'p', 300);
  assert.equal(slow.ok, false); assert.ok(Date.now() - t0 < 5000); assert.match(slow.error!, /没有返回/);
  assert.equal(ai.aiStatus().queued, 0);
  assert.notEqual(ai.aiStatus().lastError, '');
  // 账本里混进一行坏的，统计照常
  fs.appendFileSync(path.join(home, '.cache', 'ai-usage.jsonl'), '{坏的一行\nnull\n');
  assert.equal(ai.aiStatus().monthCalls, 4);
  ai.setAiOffline(true);
  assert.equal(ai.aiUsable(), false);
  assert.equal((await ai.ask('t', 's', 'p')).ok, false);
  ai.setAiOffline(false);
  C.patchSettings({ ai: { enabled: false } });
});

test('内置 AI：同时来一堆请求，最多两个一起跑，全部都有结果', async () => {
  const counter = path.join(home, 'running');
  fs.mkdirSync(counter);
  stubBin(home, 'fake-claude-count', `#!/bin/sh
cat >/dev/null
f="${counter}/$$"; : > "$f"; n=$(ls "${counter}" | wc -l | tr -d ' '); echo "$n" >> "${home}/peak.log"
sleep 0.15; rm -f "$f"
printf '{"result":"{}","total_cost_usd":0}'
`);
  C.patchSettings({ ai: { enabled: true, bin: path.join(bin, 'fake-claude-count') } });
  const rs = await Promise.all(Array.from({ length: 7 }, (_, i) => ai.ask('t' + i, 's', 'p')));
  assert.equal(rs.filter((r) => r.ok).length, 7);
  const peak = Math.max(...fs.readFileSync(path.join(home, 'peak.log'), 'utf8').split('\n').filter(Boolean).map(Number));
  assert.ok(peak <= 2, `同时跑了 ${peak} 个`);
  assert.equal(ai.aiStatus().queued, 0);
  C.patchSettings({ ai: { enabled: false } });
});
