// 通知旁听：收 / 拒 / 去重 / 过期清理、套到会话上的三种情况、/api/notice 和 /api/notice/apps 的鉴权和入参、注册表里的 notice 声明
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('notices');

const N = await import('../src/sources/notices.ts');
const { defaults, loadSettings } = await import('../src/config.ts');
const { listSession } = await import('../src/sources/common.ts');
const { DAY, MIN } = await import('../src/util.ts');
const { ruleCard } = await import('../src/cards.ts');
const { acked } = await import('../src/queue.ts');
const S = await import('../src/server.ts');
const { stopWatching } = await import('../src/sense.ts');
const { stopScheduler } = await import('../src/push.ts');

// 假信源：不依赖各信源文件里具体填了什么
const src = (id: string, name: string, notice: any): any => ({ id, name, reads: () => '', scan: () => ({ sessions: [], ok: true, tag: '' }), notice });
const WB = src('wbx', 'WorkBuddy', { bundles: ['com.tencent.workbuddy'], names: ['Work Buddy'] });
const ONLY = src('onlyx', '只靠通知', { bundles: ['com.example.only'], names: ['OnlyApp'], only: true });
const NONE = src('nonex', '没声明', undefined);
// B 档：只读得到列表（bodyless）
const BX = { ...src('bx', '只有列表', { bundles: ['com.example.list'], names: ['ListApp'] }), bodyless: true };
const SRCS = [WB, ONLY, NONE, BX];
const settings = defaults();
const FILE = path.join(home, '.cache', 'notices.jsonl');
const now = Date.parse('2026-12-05T10:00:00');
const fresh = () => { try { fs.rmSync(FILE); } catch {} N._reset(); };
const lines = () => { try { return fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

test('收：按包标识或应用名（去空格、忽略大小写）对上声明了 notice 的信源', () => {
  fresh();
  assert.equal(N.addNotice({ at: now, bundle: 'com.tencent.workbuddy', app: '', title: '任务完成', body: '修好了登录页' }, SRCS, now), true);
  assert.equal(N.addNotice({ at: now, bundle: '', app: 'workbuddy', title: '另一件', body: '' }, SRCS, now), true);
  assert.equal(N.addNotice({ at: now, bundle: 'COM.TENCENT.WORKBUDDY', app: 'x', title: '第三件', body: '' }, SRCS, now), true);
  const got = lines();
  assert.equal(got.length, 3);
  assert.ok(got.every((x: any) => x.src === 'wbx'));
});

test('拒：没声明 notice 的应用、对不上的应用、标题正文都空的，一概不存', () => {
  fresh();
  assert.equal(N.addNotice({ at: now, bundle: 'com.apple.mail', app: '邮件', title: '新邮件', body: '你好' }, SRCS, now), false);
  assert.equal(N.addNotice({ at: now, bundle: '', app: '没声明', title: 't', body: 'b' }, SRCS, now), false);
  assert.equal(N.addNotice({ at: now, bundle: 'com.example.only', app: '', title: '', body: '' }, SRCS, now), false);
  assert.equal(N.addNotice(null as any, SRCS, now), false);
  assert.equal(fs.existsSync(FILE), false);
});

test('去重、截短、过期清理、乱填的时间按现在算', () => {
  fresh();
  const n = { at: now, bundle: 'com.example.only', app: 'OnlyApp', title: '需要你确认', body: '要删 3 个文件' };
  assert.equal(N.addNotice(n, SRCS, now), true);
  assert.equal(N.addNotice({ ...n, at: now + 3000 }, SRCS, now + 3000), false); // 5 秒内同一条：外壳抖动的重复投递
  assert.equal(N.addNotice({ ...n, at: now + 10000 }, SRCS, now + 10000), true); // 晚一点到的同内容通知是新的一条
  assert.equal(N.addNotice({ ...n, at: now + 2 * MIN }, SRCS, now + 2 * MIN), true);
  assert.equal(N.noticesOf('onlyx', now + 2 * MIN).length, 3);
  assert.equal(N.addNotice({ ...n, title: 'x'.repeat(500), body: 'y'.repeat(5000) }, SRCS, now), true);
  const long = lines().at(-1);
  assert.ok(long.title.length <= 120 && long.body.length <= 400);
  // 乱填的时间
  assert.equal(N.addNotice({ ...n, title: '未来', at: now + 10 * DAY }, SRCS, now), true);
  assert.equal(lines().find((x: any) => x.title === '未来').at, now);
  // 8 天后：老的全清掉，存下来的文件里也没有了
  const later = now + 8 * DAY;
  assert.equal(N.addNotice({ ...n, title: '新的', at: later }, SRCS, later), true);
  assert.deepEqual(lines().map((x: any) => x.title), ['新的']);
  N._reset();
  assert.equal(N.noticesOf('onlyx', later).length, 1);
});

const sess = (agent: string, id: string, title: string, update: number) =>
  listSession({ agent, agentLabel: agent === 'wbx' ? 'WorkBuddy' : agent, id, title, create: update - 3600000, update, root: '/WorkBuddy', settings, now })!;

test('对上会话：标题最像、且最后更新早于通知的那条标成等你，提示写通知原文', () => {
  fresh();
  const a = sess('wbx', 'a', '修登录页的样式', now - 3 * DAY); a.state = 'closed';
  const b = sess('wbx', 'b', '写周报', now - 2 * DAY); b.state = 'closed';
  const c = sess('wbx', 'c', '修登录页的样式', now - 10 * MIN); c.state = 'running'; // 通知之后又动过，不算
  N.addNotice({ at: now - 30 * MIN, bundle: 'com.tencent.workbuddy', app: 'WorkBuddy', title: 'WorkBuddy', body: '「修登录页的样式」已完成' }, SRCS, now);
  const out = N.applyNotices([a, b, c], [WB], settings, now);
  assert.equal(out.length, 3); // 有会话的信源对上了，不合成
  assert.equal(a.state, 'waiting');
  assert.equal(a.since, now - 30 * MIN);
  assert.match(a.hint, /已完成/);
  assert.equal(b.state, 'closed');
  assert.equal(c.state, 'running');
});

test('合成会话：notice.only 的信源、或本轮一条会话都没读到的 B 档信源（A 档不合成）；同一标题只留一条、时间取最新', () => {
  fresh();
  N.addNotice({ at: now - 50 * MIN, bundle: 'com.example.only', app: 'OnlyApp', title: '构建完成', body: '第一次' }, SRCS, now);
  N.addNotice({ at: now - 5 * MIN, bundle: 'com.example.only', app: 'OnlyApp', title: '构建完成', body: '第二次' }, SRCS, now);
  N.addNotice({ at: now - 8 * MIN, bundle: 'com.example.only', app: 'OnlyApp', title: 'OnlyApp', body: '需要你批准一个命令' }, SRCS, now);
  N.addNotice({ at: now - 7 * MIN, bundle: '', app: 'WorkBuddy', title: '任务完成', body: '' }, SRCS, now);
  N.addNotice({ at: now - 7 * MIN, bundle: '', app: 'ListApp', title: '任务完成', body: '' }, SRCS, now);
  const out = N.applyNotices([], [WB, ONLY, BX], settings, now);
  const only = out.filter((x) => x.agent === 'onlyx');
  assert.equal(only.length, 2);
  const built = only.find((x) => x.title === '构建完成')!;
  assert.match(built.key, /^notice:onlyx:[0-9a-f]{10}$/);
  assert.equal(built.state, 'waiting');
  assert.equal(built.since, now - 5 * MIN);
  assert.equal(built.agg.firstTs, now - 50 * MIN);
  assert.equal(built.cwd, '/只靠通知');
  assert.ok(built.agg.prompts > 0); // 能过 sense.ts 的"没说过话"过滤
  assert.match(built.hint, /第二次/);
  // 标题就是应用名：按正文合成
  assert.ok(only.some((x) => x.title.includes('批准')));
  // 本轮一条会话都没读到的 B 档信源合成；A 档（读得到全文）从不合成
  assert.equal(out.filter((x) => x.agent === 'bx').length, 1);
  assert.equal(out.filter((x) => x.agent === 'wbx').length, 0);
  // 续接卡照实写，不交给 AI
  const card = ruleCard(only.find((x) => x.title.includes('批准'))!);
  assert.match(card.need, /只从通知得知/);
  assert.equal(card.why, '要你回话');
  assert.equal(card.by, 'rule');
  // 看过了：等下一条新通知才重新进队
  const acks = { [built.key]: now };
  assert.equal(acked(built, acks), true);
  N.addNotice({ at: now + MIN, bundle: 'com.example.only', app: 'OnlyApp', title: '构建完成', body: '第三次' }, SRCS, now + MIN);
  const again = N.applyNotices([], [ONLY], settings, now + 2 * MIN).find((x) => x.key === built.key)!;
  assert.equal(again.since, now + MIN);
  assert.equal(acked(again, acks), false);
  // 一模一样的内容再来一条（晚于 5 秒）：也是新通知，看过了之后照样重新进队
  const acks2 = { [built.key]: now + 2 * MIN };
  assert.equal(acked(again, acks2), true);
  assert.equal(N.addNotice({ at: now + 3 * MIN, bundle: 'com.example.only', app: 'OnlyApp', title: '构建完成', body: '第三次' }, SRCS, now + 3 * MIN), true);
  const third = N.applyNotices([], [ONLY], settings, now + 4 * MIN).find((x) => x.key === built.key)!;
  assert.equal(third.since, now + 3 * MIN);
  assert.equal(acked(third, acks2), false);
});

test('A 档：对上已有会话照常标等你；对不上不合成——注册表里新补了 notice 的老信源也一样', async () => {
  const { SOURCES } = await import('../src/sources/registry.ts');
  for (const id of ['claude', 'codex', 'opencode', 'cursor', 'antigravity']) {
    fresh();
    const s = SOURCES.find((x) => x.id === id)!;
    assert.ok(s.notice && !s.notice.only && !s.bodyless, id);
    const app = s.notice!.names[0];
    N.addNotice({ at: now - 5 * MIN, bundle: s.notice!.bundles[0] || '', app, title: app, body: '「修登录页」已完成' }, SOURCES, now);
    assert.equal(N.noticesOf(id, now).length, 1, id);
    // 一条会话都没有：不合成
    assert.equal(N.applyNotices([], [s], settings, now).length, 0, id);
    // 有对得上的会话：标成等你
    const a = listSession({ agent: id, agentLabel: s.name, id: 'a', title: '修登录页', create: now - DAY, update: now - DAY, root: '/x', settings, now })!;
    a.state = 'closed';
    const out = N.applyNotices([a], [s], settings, now);
    assert.equal(out.length, 1, id);
    assert.equal(a.state, 'waiting', id);
  }
});

test('notice.also：豆包主程序的通知也能对上豆包工作读到的任务会话；没启用不对；合不合成只看本信源自己的会话', async () => {
  const { SOURCES } = await import('../src/sources/registry.ts');
  const DB = SOURCES.find((x) => x.id === 'doubao')!, DW = SOURCES.find((x) => x.id === 'doubaowork')!;
  assert.deepEqual(DB.notice!.also, ['doubaowork']);
  const mk = (agent: string, id: string, title: string, update: number) => {
    const se = listSession({ agent, agentLabel: agent, id, title, create: update - DAY, update, root: '/豆包', settings, now })!;
    se.state = 'closed'; return se;
  };
  const note = (title: string, at = now - 5 * MIN) => N.addNotice({ at, bundle: 'com.bot.pc.doubao', app: '豆包', title, body: '任务已完成' }, SOURCES, now);
  // 豆包工作那边的任务会话被标成等你
  fresh(); note('整理竞品调研表');
  let task = mk('doubaowork', 't', '整理竞品调研表', now - DAY), chat = mk('doubao', 'c', '周末去哪玩', now - DAY);
  let out = N.applyNotices([chat, task], [DB, DW], settings, now);
  assert.equal(out.length, 2); // 豆包自己有会话：不合成
  assert.equal(task.state, 'waiting');
  assert.equal(task.since, now - 5 * MIN);
  assert.match(task.hint, /整理竞品调研表/);
  assert.equal(chat.state, 'closed');
  // 豆包工作没启用（不在传入的信源里）：不对它的会话
  task = mk('doubaowork', 't', '整理竞品调研表', now - DAY);
  out = N.applyNotices([chat, task], [DB], settings, now);
  assert.equal(task.state, 'closed');
  assert.equal(out.length, 2); // 豆包自己有会话：照旧不合成
  // 豆包自己一条会话都没有：通知对上了豆包工作的会话就不合成；哪条都对不上时照旧合成
  task = mk('doubaowork', 't', '整理竞品调研表', now - DAY);
  assert.equal(N.applyNotices([task], [DB, DW], settings, now).length, 1);
  assert.equal(task.state, 'waiting');
  assert.equal(N.applyNotices([], [DB, DW], settings, now).filter((x) => x.agent === 'doubao').length, 1);
  // 豆包自己有更像的会话：标自己的；同分时也先标自己的
  fresh(); note('整理竞品调研表');
  task = mk('doubaowork', 't', '整理竞品调研', now - DAY); chat = mk('doubao', 'c', '整理竞品调研表', now - 2 * DAY);
  N.applyNotices([chat, task], [DB, DW], settings, now);
  assert.equal(chat.state, 'waiting'); assert.equal(task.state, 'closed');
  task = mk('doubaowork', 't', '整理竞品调研表', now - 60 * MIN); chat = mk('doubao', 'c', '整理竞品调研表', now - 2 * DAY);
  N.applyNotices([chat, task], [DB, DW], settings, now);
  assert.equal(chat.state, 'waiting'); assert.equal(task.state, 'closed');
  // 两条通知对同一条会话：只认最新的；另一条去对别的会话或留着
  fresh(); note('整理竞品调研表', now - 30 * MIN); note('整理竞品调研表', now - 5 * MIN);
  task = mk('doubaowork', 't', '整理竞品调研表', now - DAY);
  N.applyNotices([task], [DB, DW], settings, now);
  assert.equal(task.since, now - 5 * MIN);
  // 豆包工作自己的较旧通知顶不掉豆包主程序的较新通知（与信源顺序无关）
  fresh(); note('整理竞品调研表', now - 5 * MIN);
  N.addNotice({ at: now - 20 * MIN, bundle: 'com.work.pc.doubao', app: '豆包工作', title: '整理竞品调研表', body: '旧的' }, SOURCES, now);
  for (const order of [[DB, DW], [DW, DB]]) {
    task = mk('doubaowork', 't', '整理竞品调研表', now - DAY);
    N.applyNotices([task], order, settings, now);
    assert.equal(task.since, now - 5 * MIN);
  }
});

test('注册表：老信源补了 notice；同一个包标识、同一个应用名不会被两个信源声明', async () => {
  const { SOURCES } = await import('../src/sources/registry.ts');
  const by = (id: string) => SOURCES.find((x) => x.id === id)!.notice!;
  assert.deepEqual(by('claude').bundles, ['com.anthropic.claudefordesktop']);
  assert.deepEqual(by('codex').bundles, ['com.openai.codex']);
  assert.ok(by('codex').names.includes('ChatGPT'));
  assert.deepEqual(by('opencode').bundles, ['ai.opencode.desktop']);
  assert.deepEqual(by('cursor'), { bundles: [], names: ['Cursor'] });
  assert.deepEqual(by('antigravity').bundles, ['com.google.antigravity']);
  assert.deepEqual(by('doubao').bundles, ['com.bot.pc.doubao']);
  assert.ok(by('doubao').names.includes('豆包'));
  // 豆包主程序的通知归豆包，豆包工作的归豆包工作
  assert.equal(N.noticeSource({ bundle: 'com.bot.pc.doubao', app: '豆包' })?.id, 'doubao');
  assert.equal(N.noticeSource({ bundle: '', app: '豆包' })?.id, 'doubao');
  assert.equal(N.noticeSource({ bundle: 'com.work.pc.doubao', app: '豆包工作' })?.id, 'doubaowork');
  assert.equal(N.noticeSource({ bundle: '', app: '豆包工作' })?.id, 'doubaowork');
  for (const kind of ['bundles', 'names'] as const) {
    const owner = new Map<string, string>();
    for (const s of SOURCES) for (const x of s.notice?.[kind] || []) {
      const k = N.noticeNorm(x);
      assert.ok(k, `${s.id} 的 ${kind} 有空值`);
      const was = owner.get(k);
      assert.ok(!was || was === s.id, `${kind} "${x}" 同时被 ${was} 和 ${s.id} 声明`);
      owner.set(k, s.id);
    }
  }
});

test('名单：和 noticeSource 用同一个归一化；名单里的都能对上信源，名单外的对不上', async () => {
  assert.equal(N.noticeNorm('  Work Buddy\t'), 'workbuddy');
  assert.equal(N.noticeNorm(null), '');
  assert.deepEqual(N.noticeApps(SRCS), { bundles: ['com.example.list', 'com.example.only', 'com.tencent.workbuddy'], names: ['listapp', 'onlyapp', 'workbuddy'] });
  const { SOURCES } = await import('../src/sources/registry.ts');
  const apps = N.noticeApps();
  assert.ok(apps.bundles.includes('com.bot.pc.doubao') && apps.names.includes('豆包'));
  for (const b of apps.bundles) assert.ok(N.noticeSource({ bundle: b, app: '' }), b);
  for (const a of apps.names) assert.ok(N.noticeSource({ bundle: '', app: a }), a);
  // 名单里每一项都是归一化过的
  for (const x of [...apps.bundles, ...apps.names]) assert.equal(x, N.noticeNorm(x));
  const declared = SOURCES.filter((s) => s.notice).flatMap((s) => [...s.notice!.bundles, ...s.notice!.names]).map(N.noticeNorm);
  assert.equal(new Set(declared).size, apps.bundles.length + apps.names.length);
  assert.equal(N.noticeSource({ bundle: 'com.apple.mail', app: '邮件' }), undefined);
});

test('不动：有会话的 A/B 档信源对不上具体会话；关掉的信源；超过 staleDays 的通知不再让会话等你', () => {
  fresh();
  const a = sess('wbx', 'a', '修登录页的样式', now - 3 * DAY); a.state = 'closed';
  N.addNotice({ at: now - 5 * MIN, bundle: 'com.tencent.workbuddy', app: 'WorkBuddy', title: '完全不相干的东西', body: 'zzz' }, SRCS, now);
  const out = N.applyNotices([a], [WB], settings, now);
  assert.equal(out.length, 1);
  assert.equal(a.state, 'closed');
  // 关掉的信源（不在本轮启用名单里）
  N.addNotice({ at: now - 5 * MIN, bundle: 'com.example.only', app: 'OnlyApp', title: '构建完成', body: '' }, SRCS, now);
  assert.equal(N.applyNotices([], [WB], settings, now).filter((x) => x.agent === 'onlyx').length, 0);
  // 旧通知：合成出来是关着的；对上的会话也不改成等你
  fresh();
  const old = now - (settings.staleDays + 1) * DAY;
  N.addNotice({ at: old, bundle: 'com.example.only', app: 'OnlyApp', title: '很早的', body: '' }, SRCS, old);
  const syn = N.applyNotices([], [ONLY], settings, now);
  assert.ok(syn.every((x) => x.state !== 'waiting'));
  const b = sess('wbx', 'b', '很早的', old - DAY); b.state = 'closed';
  N.addNotice({ at: old, bundle: 'com.tencent.workbuddy', app: 'WorkBuddy', title: '很早的', body: '' }, SRCS, old);
  N.applyNotices([b], [WB], settings, now);
  assert.equal(b.state, 'closed');
});

test('旁听器状态和信源页那句话', () => {
  fresh();
  assert.deepEqual(N.noticeStatus(), { tapAt: 0, trusted: null });
  assert.match(N.noticeTag('onlyx', now).tag, /旁听器没在跑/);
  N.noteTap(false, now);
  assert.equal(N.noticeTag('onlyx', now).tag, '需要辅助功能权限才能旁听通知');
  N.noteTap(true, now);
  N.addNotice({ at: now, bundle: 'com.example.only', app: '', title: 'a', body: '' }, SRCS, now);
  assert.deepEqual(N.noticeTag('onlyx', now), { ok: true, tag: '旁听通知中 · 最近 1 条' });
  assert.match(N.noticeTag('onlyx', now + 10 * MIN).tag, /没在跑/); // 心跳断了
});

// ---------- 接口 ----------
const port = loadSettings().port;
const token = loadSettings().token;
let server: http.Server;
const log = console.log;
before(async () => { console.log = () => {}; server = await S.serve(); console.log = log; });
after(() => { stopScheduler(); stopWatching(); server.closeAllConnections(); server.close(); dropHome(home); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
const post = async (body: any, headers: Record<string, string> = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/notice`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { code: r.status, j: await r.json().catch(() => null) };
};

test('接口 /api/notice：口令、来源、方法、入参', async () => {
  fresh();
  const n = { at: Date.now(), bundle: 'x.y', app: 'Nobody', title: 't', body: 'b' };
  assert.equal((await post(n)).code, 401);
  assert.equal((await post(n, { 'X-Diting-Token': 'wrong-token-xx' })).code, 401);
  assert.equal((await post(n, { 'X-Diting-Token': token, Origin: 'https://evil.com' })).code, 403);
  const g = await fetch(`http://127.0.0.1:${port}/api/notice`, { headers: { 'X-Diting-Token': token } });
  assert.equal(g.status, 405);
  // 对不上信源的：收下请求，但不存
  const r = await post(n, { 'X-Diting-Token': token });
  assert.equal(r.code, 200); assert.equal(r.j.kept, false);
  assert.equal((await post({ title: 't' }, { 'X-Diting-Token': token })).code, 400);
  assert.equal((await post({ app: 'a', title: '', body: '' }, { 'X-Diting-Token': token })).code, 400);
  // 心跳
  assert.equal((await post({ beat: true, trusted: false }, { 'X-Diting-Token': token })).code, 200);
  assert.equal(N.noticeStatus().trusted, false);
  assert.ok(N.noticeStatus().tapAt > 0);
  // 小函数：手机来的一律拒，口令空着谁也不放行
  assert.equal(S.noticeApi('POST', true, token, n, token).code, 403);
  assert.equal(S.noticeApi('POST', false, '', n, '').code, 401);
  assert.equal(S.noticeApi('POST', false, [token], { beat: true, trusted: true }, token).code, 200);
});

test('接口 /api/notice/apps：只给本机、带口令的 GET，返回归一化过的名单', async () => {
  const url = `http://127.0.0.1:${port}/api/notice/apps`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { 'X-Diting-Token': 'wrong-token-xx' } })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'X-Diting-Token': token, 'Content-Type': 'application/json' }, body: '{}' })).status, 405);
  const r = await fetch(url, { headers: { 'X-Diting-Token': token } });
  assert.equal(r.status, 200);
  const j: any = await r.json();
  assert.equal(j.ok, true);
  assert.deepEqual({ bundles: j.bundles, names: j.names }, N.noticeApps());
  assert.ok(j.bundles.includes('com.anthropic.claudefordesktop'));
  // 小函数：手机来的一律拒，口令空着谁也不放行
  assert.equal(S.noticeAppsApi('GET', true, token, token).code, 403);
  assert.equal(S.noticeAppsApi('GET', false, '', '').code, 401);
  assert.equal(S.noticeAppsApi('HEAD', false, [token], token).code, 200);
});
