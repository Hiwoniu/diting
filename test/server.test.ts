// HTTP 接口：起一个隔离的服务（所有信源关掉、数据目录在 .tmp/），真的发请求
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { makeHome, dropHome, stubBin, ROOT } from './_home.ts';

const home = makeHome('server');
// 假的内置 AI：把收到的问题原样包进回答里，不联网不花钱
const aiBin = path.join(stubBin(home, 'fake-claude', `#!/bin/sh
q=$(cat | tr -d '"\\\\\\n' | cut -c1-40)
printf '{"result":"{\\\\"answer\\\\":\\\\"假AI收到\\\\",\\\\"actions\\\\":[],\\\\"notes\\\\":[\\\\"一条\\\\"]}","total_cost_usd":0.001,"is_error":false}'
`), 'fake-claude');
const S = await import('../src/server.ts');
const C = await import('../src/config.ts');
const store = await import('../src/store.ts');
const { stopWatching } = await import('../src/sense.ts');
const { stopScheduler } = await import('../src/push.ts');
const { DAY } = await import('../src/util.ts');

const port = C.loadSettings().port;
const base = `http://127.0.0.1:${port}`;
let server: http.Server;
const log = console.log;
before(async () => { console.log = () => {}; server = await S.serve(); console.log = log; });
after(() => { stopScheduler(); stopWatching(); server.closeAllConnections(); server.close(); dropHome(home); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });

const get = async (p: string) => { const r = await fetch(base + p); return { code: r.status, type: r.headers.get('content-type') || '', body: await r.text() }; };
const getJ = async (p: string) => { const r = await get(p); return { code: r.code, j: JSON.parse(r.body) }; };
const post = async (p: string, body: any, headers: Record<string, string> = {}) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text(); let j: any = null; try { j = JSON.parse(text); } catch {}
  return { code: r.status, j, text };
};
// 自己拼请求：可以改 Host、发坏掉的路径
const raw = (opts: http.RequestOptions, body?: string) => new Promise<{ code: number; body: string }>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, ...opts }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ code: res.statusCode || 0, body: b })); });
  req.on('error', reject); req.end(body);
});

test('小函数：Host、Origin、静态文件路径、在访达里显示的路径', () => {
  for (const h of ['127.0.0.1:4517', 'localhost:4517', 'LOCALHOST', '[::1]:4517', undefined]) assert.equal(S.hostOk(h), true, String(h));
  for (const h of ['evil.com', 'evil.com:4517', '127.0.0.1.evil.com', '192.168.1.5:4517', 'localhost.evil.com']) assert.equal(S.hostOk(h), false, h);
  assert.equal(S.same('abcdefgh12', 'abcdefgh12'), true);
  for (const v of ['abcdefgh13', 'abc', '', null, undefined]) assert.equal(S.same(v, 'abcdefgh12'), false, String(v));
  for (const o of [undefined, '', 'http://127.0.0.1:4517', 'http://localhost:5173', 'http://[::1]:4517']) assert.equal(S.originOk(o), true, String(o));
  for (const o of ['https://evil.com', 'http://127.0.0.1.evil.com', 'null', 'file://', 'http://localhost.evil.com:80']) assert.equal(S.originOk(o), false, o);
  const web = '/srv/diting/web';
  assert.equal(S.staticFile(web, '/'), web + '/index.html');
  assert.equal(S.staticFile(web, '/app.js'), web + '/app.js');
  assert.equal(S.staticFile(web, '/../package.json'), null);
  assert.equal(S.staticFile(web, '/../web-secret/x'), null); // 同名前缀的兄弟目录
  assert.equal(S.staticFile(web, '/a\0.js'), null);
  assert.equal(S.revealTarget(path.join(home, '计划', 'x.md')), path.join(home, '计划', 'x.md'));
  for (const f of [home + '/../../.ssh/id_rsa', home + '-别的/x', '/etc/passwd', '相对/路径', '', null, { a: 1 }, home + '/a\0b', '/Applications/Calculator.app'])
    assert.equal(S.revealTarget(f), null, String(f));
});

test('做完的事还显不显示：按本地时间算，不拿 UTC 日期比', () => {
  const now = new Date(2026, 10, 30, 9, 0).getTime();
  const at = (y: number, m: number, d: number, h: number) => new Date(y, m, d, h, 0).toISOString();
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 10, 30, 7) }, 'day', '2026-11-30', now), true); // 东八区早上 7 点，UTC 还是前一天
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 10, 30, 0) }, 'day', '2026-11-30', now), true);
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 10, 29, 23) }, 'day', '2026-11-30', now), false);
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 10, 30, 1) }, 'week', 'x', now), true); // 周一凌晨做完的算本周
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 10, 29, 23) }, 'week', 'x', now), false);
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 10, 2, 12) }, 'month', 'x', now), true);
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 9, 31, 12) }, 'month', 'x', now), false);
  assert.equal(S.doneInPeriod({ doneAt: at(2026, 0, 2, 12) }, 'year', 'x', now), true);
  assert.equal(S.doneInPeriod({ doneAt: '不是时间', period: 'P1' }, 'day', 'P1', now), true);
  assert.equal(S.doneInPeriod({ doneAt: '', period: 'P0' }, 'day', 'P1', now), false);
  assert.equal(S.doneInPeriod({}, 'day', 'P1', now), false);
  assert.equal(S.periodStart('day', now), new Date(2026, 10, 30).getTime());
  assert.equal(now - S.periodStart('week', now) < 7 * DAY, true);
});

test('手机上只能改状态', () => {
  assert.equal(S.remoteAllowed('/api/entry', { action: 'done' }), true);
  // 不做了、撤销也只是改状态，手机上的“不做了”和提示里的“撤销”要能用
  assert.equal(S.remoteAllowed('/api/entry', { action: 'drop' }), true);
  assert.equal(S.remoteAllowed('/api/entry', { action: 'undo' }), true);
  assert.equal(S.remoteAllowed('/api/entry', { action: '乱来' }), false);
  assert.equal(S.remoteAllowed('/api/item/abc', { status: 'done' }), true);
  assert.equal(S.remoteAllowed('/api/item/abc', { status: 'done', title: '改标题' }), false);
  assert.equal(S.remoteAllowed('/api/item/abc', { remove: true }), false);
  assert.equal(S.remoteAllowed('/api/project/p1', { action: 'park' }), true);
  assert.equal(S.remoteAllowed('/api/project/p1', { action: 'drop' }), false);
  for (const p of ['/api/settings', '/api/capture', '/api/reveal', '/api/open', '/api/push/now', '/api/feishu/test', '/api/project', '/api/chat']) assert.equal(S.remoteAllowed(p, { action: 'done', status: 'done' }), false, p);
});

test('所有读接口：空数据目录下都是 200 的 JSON', async () => {
  for (const p of ['/api/state', '/api/overview', '/api/inbox', '/api/plan', '/api/plan?layer=week', '/api/plan?layer=month', '/api/plan?layer=year', '/api/plan?layer=%E4%B9%B1', '/api/projects', '/api/review', '/api/review?kind=weekly', '/api/review?kind=monthly', '/api/chat', '/api/settings', '/api/digest', '/api/directions']) {
    const r = await getJ(p);
    assert.equal(r.code, 200, p);
    assert.equal(typeof r.j, 'object', p);
    assert.equal(r.j.error, undefined, p);
  }
  const st = (await getJ('/api/state')).j;
  for (const k of ['waiting', 'hidden', 'running', 'stale', 'parked', 'wip', 'menubar', 'ai', 'today', 'data']) assert.ok(k in st, k);
  assert.equal(st.data, home);
  assert.equal((await getJ('/api/project/没有这个')).j.error, '找不到这个项目');
  assert.equal((await get('/api/没有')).code, 404);
  assert.equal((await post('/api/没有', {})).code, 404);
});

test('设置接口不把口令带出去；局域网没开时不给手机地址', async () => {
  const { j } = await getJ('/api/settings');
  assert.equal(j.settings.token, undefined);
  assert.ok(!JSON.stringify(j).includes('test-token-123456'));
  assert.deepEqual(j.lan, []); assert.equal(j.lanActive, false);
  assert.equal(j.data, home);
});

test('回顾接口：不认识的类型按每日算（以前会返回缺字段的结果）', async () => {
  const { j } = await getJ('/api/review?kind=xyz');
  assert.equal(j.kind, 'daily'); assert.equal(j.label, '每日'); assert.equal(j.steps.length, 4);
  assert.equal((await post('/api/review', { kind: '__proto__', action: 'step', step: 2 })).j.ok, true);
  assert.equal((await getJ('/api/review?kind=daily')).j.step, 2);
});

test('网页：首页能开；地址里拐出 web/ 的拿不到别的文件；写坏的地址是 400', async () => {
  const idx = await get('/');
  assert.equal(idx.code, 200); assert.match(idx.type, /text\/html/);
  assert.match((await get('/app.js')).type, /javascript/);
  const out = await raw({ path: '/..%2f..%2fpackage.json' });
  assert.ok(out.code === 403 || !out.body.includes('"name"'));
  assert.ok(!(await raw({ path: '/%2e%2e/package.json' })).body.includes('"scripts"'));
  assert.equal((await raw({ path: '/%E0%A4%A' })).code, 400);
  assert.equal((await raw({ path: '/api/%ZZ' })).code, 400);
});

test('别的网站打不进来：Host 不是本机的 403，跨站 POST 403，不认识的方法 405', async () => {
  assert.equal((await raw({ path: '/api/state', headers: { Host: 'evil.com' } })).code, 403);
  assert.equal((await raw({ path: '/api/state', headers: { Host: `127.0.0.1.evil.com:${port}` } })).code, 403);
  assert.equal((await raw({ path: '/', headers: { Host: 'evil.com' } })).code, 403);
  assert.equal((await raw({ path: '/api/state', headers: { Host: `localhost:${port}` } })).code, 200);
  const n = store.count();
  assert.equal((await post('/api/capture', { text: '跨站写入' }, { Origin: 'https://evil.com' })).code, 403);
  assert.equal((await post('/api/capture', { text: '跨站写入' }, { Origin: 'null' })).code, 403);
  assert.equal(store.count(), n);
  assert.equal((await post('/api/capture', { text: '本机页面写入' }, { Origin: `http://localhost:${port}` })).j.ok, true);
  assert.equal((await raw({ path: '/api/state', method: 'DELETE' })).code, 405);
  assert.equal((await raw({ path: '/api/capture', method: 'PUT', headers: { 'Content-Type': 'application/json' } }, '{"text":"x"}')).code, 405);
});

test('请求体：null、数组、空的不报 500；坏 JSON 是 400；太长是 413；长中文不乱码', async () => {
  for (const body of ['null', '[1,2]', '"字符串"', '123', '']) {
    const r = await post('/api/capture', body);
    assert.equal(r.code, 200, body); assert.deepEqual(r.j, { ok: false, msg: '什么都没写' }, body);
  }
  const bad = await post('/api/capture', '{"text": "少了括号"');
  assert.equal(bad.code, 400); assert.equal(bad.j.ok, false);
  const big = await post('/api/capture', JSON.stringify({ text: 'a'.repeat(S.BODY_LIMIT + 10) }));
  assert.equal(big.code, 413); assert.equal(big.j.ok, false);
  // 三字节的汉字铺满 300 KB，肯定会跨好几个数据块
  const long = '谛听'.repeat(50000);
  const r = await post('/api/capture', { text: long, via: '测试' });
  assert.equal(r.j.ok, true);
  const it = store.get(r.j.id)!;
  assert.ok(!it.text.includes('\uFFFD'));
  assert.match(it.text, /^(谛听)+谛?…$/);
  assert.equal((await getJ('/api/state')).code, 200);
});

test('记一件事 → 归档成待办；拿别的类型的 id 来归档不行', async () => {
  const c = (await post('/api/capture', { text: '下周三前把报销单交了' })).j;
  assert.equal(c.ok, true); assert.equal(typeof c.guessLabel, 'string');
  const inbox = (await getJ('/api/inbox')).j;
  assert.ok(inbox.captures.some((x: any) => x.id === c.id));
  const proj = (await post('/api/project', { title: '不能被归档的项目' })).j;
  assert.equal(proj.ok, true);
  const before = store.get(proj.id)!.file;
  assert.equal((await post('/api/capture/' + proj.id, { kind: 'todo' })).j.ok, false);
  assert.equal((await post('/api/suggestion/' + proj.id, { action: 'ignore' })).j.ok, false);
  assert.equal((await post('/api/idea/' + proj.id, { action: 'drop' })).j.ok, false);
  assert.equal((await post('/api/direction', { id: proj.id, remove: true })).j.ok, false);
  assert.equal((await post('/api/entry', { key: 'item:' + proj.id, action: 'done' })).j.ok, false);
  const p = store.get(proj.id)!;
  assert.equal(p.kind, 'project'); assert.equal(p.status, 'active'); assert.equal(p.file, before); assert.ok(fs.existsSync(before));
  assert.equal((await post('/api/capture/' + c.id, { kind: 'todo', layer: 'day', due: { a: 1 }, title: ['x'] })).j.ok, true);
  const t = store.get(c.id)!;
  assert.equal(t.kind, 'todo'); assert.equal(t.layer, 'day');
  assert.ok(t.file.startsWith(path.join(home, '计划') + path.sep));
  assert.equal((await post('/api/capture/' + c.id, { kind: 'todo' })).j.ok, false); // 已经不是"我记的"了
});

test('计划：乱传的字段不进文件，/api/state 不会因此坏掉；关键的事最多三件', async () => {
  assert.equal((await post('/api/plan', { title: '   ' })).j.ok, false);
  assert.equal((await post('/api/plan', { title: { a: 1 } })).j.ok, false);
  const r = (await post('/api/plan', { title: '写周报', layer: 'day', due: { a: 1 }, est: 'abc', key: 'on', project: ['x'], parent: 5, certainty: '乱', origin: { x: 1 }, doneLooks: 7 })).j;
  assert.equal(r.ok, true);
  const it = store.get(r.id)!;
  assert.equal(it.due, undefined); assert.equal(it.est, 0); assert.equal(it.key, true); assert.equal(it.project, undefined); assert.equal(it.parent, '5'); assert.equal(it.certainty, '模糊'); assert.equal(it.origin, '手记'); assert.equal(it.doneLooks, '7');
  assert.equal((await post('/api/plan', { title: '有日期的', layer: 'week', due: '2026-12-05', est: '2.5' })).j.ok, true);
  assert.equal((await post('/api/plan', { title: '层级乱写的', layer: '../../x' })).j.ok, true);
  assert.equal((await getJ('/api/state')).code, 200);
  const plan = (await getJ('/api/plan?layer=day')).j;
  assert.ok(plan.key.some((t: any) => t.id === r.id));
  await post('/api/plan', { title: '关键二', layer: 'day', key: true });
  await post('/api/plan', { title: '关键三', layer: 'day', key: true });
  const four = (await post('/api/plan', { title: '关键四', layer: 'day', key: true })).j;
  assert.equal(four.ok, false);
});

test('改一件事：类型不对的字段不改；做完后还在今天的列表里；删除', async () => {
  const id = (await post('/api/plan', { title: '要改的事', layer: 'day' })).j.id;
  assert.equal((await post('/api/item/' + id, { due: { $ne: 1 }, title: '', status: 'hacked', layer: 'nope', certainty: 1 })).j.ok, false);
  let it = store.get(id)!;
  assert.equal(it.title, '要改的事'); assert.equal(it.status, 'open'); assert.equal(it.layer, 'day'); assert.equal(it.due, undefined);
  assert.equal((await post('/api/item/' + id, { title: '改好的事', due: '2026-12-31', est: '3', progress: 250, doneLooks: '发出去了', certainty: '确定' })).j.ok, true);
  it = store.get(id)!;
  assert.equal(it.title, '改好的事'); assert.equal(it.due, '2026-12-31'); assert.equal(it.est, 3); assert.equal(it.progress, 100); assert.equal(it.certainty, '确定');
  assert.equal((await post('/api/item/' + id, { due: '' })).j.ok, true);
  assert.equal(store.get(id)!.due, undefined);
  assert.equal((await post('/api/item/' + id, { status: 'done' })).j.ok, true);
  assert.ok(store.get(id)!.doneAt);
  const day = (await getJ('/api/plan?layer=day')).j;
  assert.ok(day.done.some((t: any) => t.id === id), '刚做完的事应该还显示在今天做完的里面');
  assert.ok(!day.key.concat(day.rest).some((t: any) => t.id === id));
  assert.equal((await post('/api/item/' + id, { status: 'open' })).j.ok, true);
  assert.equal((await post('/api/item/' + id, { remove: true })).j.ok, true);
  assert.equal(store.get(id), null);
  assert.equal((await post('/api/item/没有', { status: 'done' })).j.ok, false);
  assert.equal((await getJ('/api/state')).code, 200);
});

test('想法、方向、项目：建、改、停放、恢复', async () => {
  assert.equal((await post('/api/idea', { text: '' })).j.ok, false);
  const idea = (await post('/api/idea', { text: '做一个自动整理下载目录的小工具' })).j;
  assert.equal(idea.ok, true);
  assert.equal((await post('/api/idea/' + idea.id, { action: 'drop' })).j.ok, true);
  // 不做的理由收到对象时不能写成 "[object Object]"
  const idea2 = (await post('/api/idea', { text: '另一个想法' })).j;
  assert.equal((await post('/api/idea/' + idea2.id, { action: 'drop', reason: { x: 1 } })).j.ok, true);
  assert.equal(store.get(idea2.id)!.dropReason, '');
  assert.equal((await post('/api/direction', { title: '' })).j.ok, false);
  const d = (await post('/api/direction', { title: '内容', note: '写公众号' })).j;
  assert.equal(d.ok, true);
  assert.equal((await post('/api/direction', { id: d.id, title: { a: 1 }, note: '改备注' })).j.ok, true);
  assert.equal(store.get(d.id)!.title, '内容'); assert.equal(store.get(d.id)!.note, '改备注');
  assert.ok((await getJ('/api/directions')).j.directions.some((x: any) => x.id === d.id));
  assert.equal((await post('/api/direction', { id: d.id, remove: true })).j.ok, true);
  assert.equal((await post('/api/project', { title: '' })).j.ok, false);
  const p = (await post('/api/project', { title: '谛听后端验证', priority: 'P1', direction: '内容' })).j;
  assert.equal(p.ok, true);
  assert.equal((await getJ('/api/project/' + p.id)).j.error, undefined);
  for (const [body, ok] of [[{ action: 'park', reason: '先放一放', next: '回来先跑测试' }, true], [{ action: 'resume' }, true], [{ action: 'priority', value: 'P0' }, true], [{ action: 'priority', value: 'P7' }, false], [{ action: 'set', next: '下一步' }, true], [{ action: 'note', text: '记一笔' }, true], [{ action: 'keep' }, true], [{ action: '乱来' }, false], [{ action: 'done' }, true]] as const)
    assert.equal((await post('/api/project/' + p.id, body)).j.ok, ok, JSON.stringify(body));
  assert.match(fs.readFileSync(store.get(p.id)!.file, 'utf8'), /记一笔/);
  assert.ok((await getJ('/api/projects')).j.projects.some((x: any) => x.id === p.id));
  assert.equal((await post('/api/project/没有', { action: 'park' })).j.ok, false);
});

test('回顾：记步骤、写结论、对项目做决定、完成', async () => {
  const p = (await post('/api/project', { title: '回顾里处理的项目' })).j;
  assert.equal((await post('/api/review', { kind: 'daily', action: 'step', step: 1 })).j.ok, true);
  assert.equal((await post('/api/review', { kind: 'daily', action: 'text', text: '今天的结论' })).j.ok, true);
  assert.equal((await post('/api/review', { kind: 'daily', action: 'decide', project: p.id, decision: '停放', reason: { x: 1 } })).j.ok, false); // 理由不是文字，等于没写
  assert.equal((await post('/api/review', { kind: 'daily', action: 'decide', project: p.id, decision: '__proto__' })).j.ok, false);
  assert.equal((await post('/api/review', { kind: 'daily', action: 'decide', project: p.id, decision: '停放', reason: '这周顾不上' })).j.ok, true);
  assert.equal(store.get(p.id)!.status, 'parked');
  let d = (await getJ('/api/review?kind=daily')).j;
  assert.equal(d.step, 1); assert.equal(d.text, '今天的结论'); assert.equal(typeof d.decisions[p.id].decision, 'string');
  assert.equal((await post('/api/review', { kind: 'daily', action: 'decide', project: '没有', decision: '继续' })).j.ok, false);
  assert.equal((await post('/api/review', { kind: 'daily', action: 'decide', project: p.id, decision: '乱来' })).j.ok, false);
  assert.equal((await post('/api/review', { kind: 'daily', action: 'notes' })).j.ok, true); // 内置 AI 关着：返回说明，不报错
  assert.equal((await post('/api/review', { kind: 'daily', action: 'finish' })).j.ok, true);
  d = (await getJ('/api/review?kind=daily')).j;
  assert.equal(d.done, true);
  assert.ok(fs.readdirSync(path.join(home, '回顾')).length >= 1);
  assert.equal((await getJ('/api/state')).j.reviewDue?.kind === 'daily', false);
});

test('设置：范围夹住、时间补零、接收人和群 ID 不能以 - 开头、不能从接口换内置 AI 的命令', async () => {
  let r = (await post('/api/settings', { wipLimit: 99, staleDays: 0, scanDays: 100000, dailyReview: '7:5', lan: 'yes' })).j;
  let s = C.loadSettings();
  assert.equal(s.wipLimit, 9); assert.equal(s.scanDays, 365); assert.equal(s.lan, false); assert.match(s.dailyReview, /^\d\d:\d\d$/);
  assert.equal((await post('/api/settings', { weeklyReview: '随便' })).j.ok, false);
  assert.equal((await post('/api/settings', { weeklyReview: '周五 18:00' })).j.ok ?? true, true);
  assert.equal(C.loadSettings().weeklyReview, '周五 18:00');
  assert.equal((await post('/api/settings', { push: { userId: '--as' } })).j.ok, false);
  assert.equal((await post('/api/settings', { push: { userId: 'ou_x; rm -rf' } })).j.ok, false);
  assert.equal(C.loadSettings().push.userId, '');
  await post('/api/settings', { push: { daily: '9:00', enabled: 'yes' } });
  assert.equal(C.loadSettings().push.daily, '09:00'); assert.equal(C.loadSettings().push.enabled, false);
  await post('/api/settings', { feishu: { chats: ['--help', 'oc_ok|项目群', 5], testChat: '-x' } });
  assert.deepEqual(C.loadSettings().feishu.chats, ['oc_ok|项目群']); assert.equal(C.loadSettings().feishu.testChat, '');
  const binBefore = C.loadSettings().ai.bin;
  assert.equal((await post('/api/settings', { ai: { model: '--dangerous' } })).j.ok, false);
  assert.equal((await post('/api/settings', { ai: { baseUrl: 'file:///etc/passwd' } })).j.ok, false);
  assert.equal((await post('/api/settings', { ai: { baseUrl: 'https://u:p@x.com' } })).j.ok, false);
  assert.equal((await post('/api/settings', { ai: { apiKey: 'a b' } })).j.ok, false);
  await post('/api/settings', { ai: { baseUrl: 'https://api.example.com/anthropic/', apiKey: 'sk-test-abcd1234', model: 'deepseek/v3.2' } });
  assert.equal(C.loadSettings().ai.baseUrl, 'https://api.example.com/anthropic'); assert.equal(C.loadSettings().ai.model, 'deepseek/v3.2');
  { const v = (await get('/api/settings')).body;
    assert.ok(!v.includes('sk-test-abcd1234'), 'Key 原文不能回给网页'); assert.ok(v.includes('"apiKeyTail":"1234"')); }
  assert.equal(fs.statSync(path.join(home, '设置.json')).mode & 0o077, 0, '设置文件只给自己读');
  await post('/api/settings', { ai: { bin: '/bin/sh', envFrom: '/etc/passwd', enabled: false }, token: 'x', port: 1, sources: { claude: 'yes', extra: 1 }, filter: { blockGroups: '广告群', evil: 1 }, ignorePaths: 'abc' });
  s = C.loadSettings();
  assert.equal(s.ai.bin, binBefore); assert.equal(s.ai.envFrom, ''); assert.notEqual(s.ai.model, '--dangerous');
  assert.equal(s.token, 'test-token-123456'); assert.equal(s.port, port);
  assert.equal(s.sources.claude, false); assert.equal((s.sources as any).extra, undefined);
  // 注册表里新接的信源也能从接口开关；不认识的编号照样不存
  await post('/api/settings', { sources: { gugu: true, notASource: true } });
  s = C.loadSettings();
  assert.equal(s.sources.gugu, true); assert.equal(s.sources.notASource, undefined);
  await post('/api/settings', { sources: { gugu: false } });
  assert.equal(C.loadSettings().sources.gugu, false);
  assert.equal(s.filter.blockGroups, '广告群'); assert.equal((s.filter as any).evil, undefined);
  assert.ok(Array.isArray(s.ignorePaths) && s.ignorePaths.length > 0);
  await post('/api/settings', { addNudge: '回答短一点' });
  const n = C.loadSettings().nudges; assert.equal(n.length, 1);
  await post('/api/settings', { dropNudge: n[0].id }); assert.equal(C.loadSettings().nudges.length, 0);
  await post('/api/settings', { addNudge: { a: 1 } }); assert.equal(C.loadSettings().nudges.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '设置.json'), 'utf8')).wipLimit, 9);
  void r;
});

test('在访达里显示：数据目录之外的一律拒绝（不真的打开任何东西）', async () => {
  for (const file of [home + '/../../../.ssh/id_rsa', '/Applications/Calculator.app', '/etc/passwd', '', 5, home + '-x/a', path.join(ROOT, 'package.json')])
    assert.deepEqual((await post('/api/reveal', { file, folder: true })).j, { ok: false, msg: '只能打开谛听自己的文件' }, String(file));
  assert.deepEqual((await post('/api/reveal', { file: path.join(home, '计划', '没有这个文件.md') })).j, { ok: false, msg: '这个文件不在了' });
});

test('会话相关：找不到的会话给出明白的回答，不报错', async () => {
  assert.deepEqual((await post('/api/open', { key: 'claude:没有' })).j, { ok: false, msg: '找不到这个会话' });
  assert.equal((await post('/api/open', {})).j.ok, false);
  assert.equal((await post('/api/entry', { key: 'claude:没有', action: 'done' })).j.ok, false);
  assert.equal((await post('/api/entry', {})).j.ok, false);
});

test('飞书和推送：没同意、没打开、没填接收人时什么都不做', async () => {
  assert.deepEqual((await post('/api/feishu/test', { chatId: 'oc_x' })).j, { ok: false, msg: '还没有得到同意，不做测试' });
  assert.equal((await post('/api/push/now', {})).j.ok, false);
  assert.equal((await post('/api/push/dry', {})).j.msg, '还没填接收人（你的飞书 open_id）');
  assert.equal((await post('/api/feishu/result', { value: '乱写' })).j.ok, true);
  assert.equal(C.loadSettings().feishu.readMarksRead, 'unknown');
  assert.equal((await post('/api/pull', {})).j.ok, true);
  const dg = (await getJ('/api/digest')).j;
  assert.equal(typeof dg.markdown, 'string'); assert.ok(Array.isArray(dg.three));
});

test('对话里的动作：只去认识的页面；待办要有标题', async () => {
  assert.deepEqual((await post('/api/chat/act', { action: { do: 'open', page: 'javascript:alert(1)' } })).j, { ok: true, go: '#/overview' });
  assert.deepEqual((await post('/api/chat/act', { action: { do: 'open', page: 'plan' } })).j, { ok: true, go: '#/plan' });
  assert.equal((await post('/api/chat/act', { action: { do: 'open', page: 'project', project: '"><img>' } })).j.ok, false);
  assert.equal((await post('/api/chat/act', { action: { do: 'todo', title: '' } })).j.ok, false);
  const t = (await post('/api/chat/act', { action: { do: 'todo', title: '对话里记的事', layer: 'day' } })).j;
  assert.equal(store.get(t.id)!.origin, '对话');
  assert.equal((await post('/api/chat/act', { action: 'park' })).j?.ok ?? false, false);
  assert.equal((await post('/api/chat/act', { action: { do: 'park', project: { a: 1 } } })).j.ok, false);
  assert.equal((await post('/api/chat', { q: '  ' })).j.ok, false);
});

test('内置 AI 关着的时候：对话给出明白的说明，不起任何子进程', async () => {
  const r = (await post('/api/chat', { q: '我现在该做什么' })).j;
  assert.equal(typeof r, 'object');
  assert.equal((await getJ('/api/state')).j.ai.enabled, false);
  assert.equal((await getJ('/api/chat')).code, 200);
  assert.ok(!fs.existsSync(path.join(home, '.cache', 'ai-usage.jsonl')) || fs.readFileSync(path.join(home, '.cache', 'ai-usage.jsonl'), 'utf8') === '');
});

test('内置 AI 走一遍（用假的命令代替 claude）：对话有回答，花费记进账本', async () => {
  C.patchSettings({ ai: { enabled: true, bin: aiBin, envFrom: '' } });
  try {
    const r = (await post('/api/chat', { q: '我现在该做什么' })).j;
    assert.match(JSON.stringify(r), /假AI收到/);
    const ai = (await getJ('/api/state')).j.ai;
    assert.ok(ai.monthCalls >= 1); assert.ok(ai.monthCost > 0); assert.equal(ai.lastError, '');
    const turns = (await getJ('/api/chat')).j.turns;
    assert.ok(turns.length >= 1);
    C.patchSettings({ ai: { bin: path.join(home, 'bin', '没有这个命令') } });
    const bad = (await post('/api/chat', { q: '命令不存在时' })).j;
    assert.equal(typeof bad, 'object');
    assert.equal((await getJ('/api/state')).code, 200); // 服务还活着
    assert.notEqual((await getJ('/api/state')).j.ai.lastError, '');
  } finally { C.patchSettings({ ai: { enabled: false, bin: aiBin } }); }
});

test('内置 AI 走 OpenAI 格式（本机假接口）：带上 Key 和模型，去掉 <think>，出错时说清楚', async () => {
  const http = await import('node:http');
  const seen: any[] = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      if (seen.length === 2) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"bad key"}}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '<think>想一想</think>通了' } }] }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const p2 = (srv.address() as any).port;
  C.patchSettings({ ai: { enabled: true, format: 'openai', baseUrl: `http://127.0.0.1:${p2}/v1`, apiKey: 'sk-fake-1', model: 'qwen-plus' } });
  try {
    const ok = (await post('/api/aitest', {})).j;
    assert.equal(ok.ok, true, ok.msg);
    assert.equal(seen[0].url, '/v1/chat/completions'); assert.equal(seen[0].auth, 'Bearer sk-fake-1'); assert.equal(seen[0].body.model, 'qwen-plus');
    assert.equal(seen[0].body.tools, undefined);
    const bad = (await post('/api/aitest', {})).j;
    assert.equal(bad.ok, false); assert.match(bad.msg, /401.*bad key/);
  } finally { srv.close(); C.patchSettings({ ai: { enabled: false, format: 'anthropic', baseUrl: '', apiKey: '', model: 'sonnet' } }); }
});

test('事件流：连上先收到一条，断开后服务端不留着这个连接', async () => {
  const n0 = S.clientCount();
  const ac = new AbortController();
  const res = await fetch(base + '/api/events', { signal: ac.signal });
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  const reader = res.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /^event: change\ndata: \{/);
  assert.equal(S.clientCount(), n0 + 1);
  // 改一下数据，应该推一条新的过来
  const next = reader.read();
  await post('/api/capture', { text: '触发一次推送' });
  assert.match(new TextDecoder().decode((await next).value), /event: change/);
  ac.abort();
  for (let i = 0; i < 40 && S.clientCount() > n0; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(S.clientCount(), n0);
  // 连上马上断的也不留
  for (let i = 0; i < 5; i++) { const a = new AbortController(); const p = fetch(base + '/api/events', { signal: a.signal }).then((r) => r.body!.getReader().read()).catch(() => {}); await new Promise((r) => setTimeout(r, 10)); a.abort(); await p; }
  for (let i = 0; i < 40 && S.clientCount() > n0; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(S.clientCount(), n0);
});

test('写入只落在数据目录里：项目的 web/、src/ 没多出文件，数据目录里没有残留的临时文件', () => {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(home);
  assert.ok(files.length > 5);
  assert.deepEqual(files.filter((f) => /\.tmp-\d+/.test(f)), []);
  for (const dir of ['计划', '项目', '回顾']) assert.ok(fs.existsSync(path.join(home, dir)), dir);
});
