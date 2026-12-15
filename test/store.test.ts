// Markdown 存取、队列动作、回顾周期
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('store');
const store = await import('../src/store.ts');
const Q = await import('../src/queue.ts');
const R = await import('../src/review.ts');
const P = await import('../src/projects.ts');
const U = await import('../src/understand.ts');
const { DAY } = await import('../src/util.ts');
after(() => dropHome(home));

test('parseDoc / formatDoc：来回一趟不走样', () => {
  const fm = { id: 'a1', kind: 'todo', title: '修复: 登录 #3', due: '2026-12-01', est: 2.5, key: true, empty: '', multi: '第一行\n第二行', dash: '- 不是列表', quote: '他说"好"', tags: ['a', 'b'], sep: 'a b' };
  const text = store.formatDoc(fm, '正文\n---\n正文里的分隔线');
  const back = store.parseDoc(text);
  assert.deepEqual(back.fm, fm);
  assert.equal(back.body, '正文\n---\n正文里的分隔线\n');
});

test('parseDoc：带 BOM 和 \\r\\n 的文件也能读；没有头的当正文', () => {
  const d = store.parseDoc('﻿---\r\nid: x1\r\nkind: todo\r\ntitle: 标题\r\n---\r\n\r\n正文\r\n');
  assert.equal(d.fm.id, 'x1'); assert.equal(d.fm.title, '标题'); assert.equal(d.body, '正文\n');
  assert.deepEqual(store.parseDoc('只有正文').fm, {});
  assert.deepEqual(store.parseDoc('---\nid: 1\n没有结尾').fm, {});
});

test('formatDoc：NaN 和 Infinity 不写进文件', () => {
  const t = store.formatDoc({ id: 'a', est: NaN, n: Infinity, ok: 1 }, '');
  assert.ok(!/est|Infinity|NaN/.test(t));
  assert.equal(store.parseDoc(t).fm.ok, 1);
});

test('create：文件名处理斜杠、表情、开头的点；同名不覆盖', () => {
  const a = store.create('todo', { title: '../../etc/passwd' });
  assert.equal(path.dirname(a.file), path.join(home, '计划'));
  const b = store.create('todo', { title: '.隐藏 ' + '😀'.repeat(60) });
  assert.ok(!path.basename(b.file).startsWith('.'));
  assert.ok(!/�/.test(path.basename(b.file)));
  assert.ok(fs.existsSync(b.file));
  const c1 = store.create('idea', { title: '同名' }); const c2 = store.create('idea', { title: '同名' });
  assert.notEqual(c1.file, c2.file);
  assert.ok(fs.existsSync(c1.file) && fs.existsSync(c2.file));
  for (const f of [a.file, b.file, c1.file, c2.file]) assert.ok(f.startsWith(home + path.sep));
});

test('手改文件把日期写成数字：读回来还是字符串，不让后面的 .slice 抛错', () => {
  const f = path.join(home, '计划', '手改的.md');
  fs.writeFileSync(f, '---\nid: hand1\nkind: todo\ntitle: 12345\nstatus: open\ndue: 20261201\nlayer: day\n---\n\n');
  store.loadAll(true);
  const it = store.get('hand1')!;
  assert.equal(it.due, '20261201'); assert.equal(it.title, '12345');
  assert.doesNotThrow(() => Q.snapshot());
});

test('类型不认识、没有 id 的文件不读进来', () => {
  fs.writeFileSync(path.join(home, '计划', '怪文件.md'), '---\nid: odd1\nkind: __proto__\ntitle: x\n---\n');
  fs.writeFileSync(path.join(home, '计划', '没id.md'), '---\nkind: todo\ntitle: x\n---\n');
  fs.writeFileSync(path.join(home, '计划', '不是文档.md'), '随便写的');
  store.loadAll(true);
  assert.equal(store.get('odd1'), null);
  assert.equal(store.list('todo', (i) => i.title === 'x').length, 0);
});

test('update：不能改 id / kind / file；null 是清掉这个字段', () => {
  const it = store.create('todo', { title: '原样', due: '2026-12-01' });
  const file = it.file;
  store.update(it.id, { id: 'hack', kind: 'project', file: '/tmp/x.md', due: null, title: '改了' });
  const now = store.get(it.id)!;
  assert.equal(now.kind, 'todo'); assert.equal(now.file, file); assert.equal(now.due, undefined); assert.equal(now.title, '改了');
  assert.equal(store.get('hack'), null);
  assert.equal(store.update('不存在', { title: 'x' }), null);
});

test('move：文件搬到新类型的文件夹，旧的删掉', () => {
  const it = store.create('capture', { title: '搬家', text: '搬家' });
  const old = it.file;
  const m = store.move(it.id, 'todo', { status: 'open', layer: 'week' })!;
  assert.equal(path.dirname(m.file), path.join(home, '计划'));
  assert.ok(fs.existsSync(m.file)); assert.ok(!fs.existsSync(old));
  store.loadAll(true);
  assert.equal(store.get(it.id)!.kind, 'todo');
});

test('actOnEntry：item: 只认计划里的事，项目的 id 不会被标成完成', () => {
  const proj = store.create('project', { title: '一个项目', status: 'active' });
  assert.deepEqual(Q.actOnEntry('item:' + proj.id, 'done'), { ok: false, msg: '找不到这件事' });
  assert.equal(store.get(proj.id)!.status, 'active');
  assert.equal(Q.actOnEntry('item:没有', 'done').ok, false);
  const todo = store.create('todo', { title: '能完成的事', layer: 'day' });
  assert.equal(Q.actOnEntry('item:' + todo.id, 'done').ok, true);
  assert.equal(store.get(todo.id)!.status, 'done');
  assert.equal(Q.actOnEntry('item:' + todo.id, 'later', 'abc').ok, true);
  assert.equal(Q.actOnEntry('item:' + todo.id, 'unsnooze').ok, true);
  // 撤销：做完或不做了的事退回等我
  assert.equal(Q.actOnEntry('item:' + todo.id, 'undo').ok, true);
  assert.equal(store.get(todo.id)!.status, 'open');
  assert.equal(Q.actOnEntry('item:' + todo.id, 'drop').ok, true);
  assert.equal(Q.actOnEntry('item:' + todo.id, 'undo').ok, true);
  assert.equal(store.get(todo.id)!.status, 'open');
  assert.equal(Q.actOnEntry('item:' + todo.id, '乱来').ok, false);
  assert.equal(Q.actOnEntry('claude:没有这个会话', 'done').ok, false);
});

test('snoozeHours：默认 2 小时，夹在 6 分钟到 30 天之间', () => {
  assert.equal(Q.snoozeHours(undefined), 2);
  assert.equal(Q.snoozeHours('abc'), 2);
  assert.equal(Q.snoozeHours(-3), 2);
  assert.equal(Q.snoozeHours(1e9), 720);
  assert.equal(Q.snoozeHours(0.0001), 0.1);
  assert.equal(Q.snoozeHours('24'), 24);
});

test('空目录：snapshot 能出结果', () => {
  const q = Q.snapshot();
  assert.ok(Array.isArray(q.waiting) && Array.isArray(q.running) && Array.isArray(q.stale));
  assert.equal(typeof q.menubar.title, 'string');
  assert.equal(typeof q.wip.limit, 'number');
});

test('parseWeekly：认"周日 20:00"，不认写错的', () => {
  assert.deepEqual(R.parseWeekly('周日 20:00'), { dow: 0, hm: '20:00' });
  assert.deepEqual(R.parseWeekly('周天9:05'), { dow: 0, hm: '09:05' });
  assert.deepEqual(R.parseWeekly('周五 18：30'), { dow: 5, hm: '18:30' });
  assert.equal(R.parseWeekly('周八 20:00'), null);
  assert.equal(R.parseWeekly('周日 25:00'), null);
  assert.equal(R.parseWeekly('每周'), null);
});

test('每周回顾定在周日晚上：周日做完、周一补做记的是同一期，提醒会消失', () => {
  const sunEve = new Date(2026, 10, 29, 21, 0).getTime(); // 2026-11-29 周日
  const sunNoon = new Date(2026, 10, 29, 12, 0).getTime();
  const mon = new Date(2026, 10, 30, 9, 0).getTime();
  assert.equal(new Date(sunEve).getDay(), 0);
  const a = R.activePeriod('weekly', sunEve, '周日 20:00');
  assert.equal(a.key, 'W2026-11-30');
  assert.equal(a.label, '2026-11-23 到 2026-11-29'); // 回顾的是到今天为止的这一周
  assert.equal(R.activePeriod('weekly', mon, '周日 20:00').key, a.key);
  assert.equal(R.activePeriod('weekly', sunNoon, '周日 20:00').key, 'W2026-11-23'); // 还没到点，看的还是上一周
  assert.equal(R.activePeriod('weekly', sunEve, '周五 18:00').key, 'W2026-11-23');
  assert.equal(R.activePeriod('daily', sunEve).key, R.periodOf('daily', sunEve).key);
});

test('reviewDue：到点提醒，做完就不提醒；每日回顾定在晚上也会提醒', async () => {
  const C = await import('../src/config.ts');
  C.patchSettings({ weeklyReview: '周日 20:00', dailyReview: '08:30' });
  const st = C.loadState();
  const sunEve = new Date(2026, 10, 29, 21, 0).getTime();
  st.review[R.periodOf('daily', sunEve).key] = { done: true };
  assert.deepEqual(R.reviewDue(sunEve), { kind: 'weekly', label: '该做每周回顾了' });
  st.review[R.activePeriod('weekly', sunEve, '周日 20:00').key] = { done: true };
  assert.equal(R.reviewDue(sunEve), null);
  const tue = new Date(2026, 11, 1, 9, 0).getTime();
  assert.equal(R.reviewDue(tue)?.kind, 'daily');
  assert.equal(R.reviewDue(new Date(2026, 11, 1, 8, 0).getTime()), null);
  assert.equal(R.reviewDue(new Date(2026, 11, 1, 15, 0).getTime()), null); // 定在上午的，过了下午两点不再催
  C.patchSettings({ dailyReview: '21:30' });
  assert.equal(R.reviewDue(new Date(2026, 11, 1, 21, 0).getTime()), null);
  assert.equal(R.reviewDue(new Date(2026, 11, 1, 22, 0).getTime())?.kind, 'daily');
  C.patchSettings({ dailyReview: '08:30' });
});

test('回顾：没有任何会话时也能出数据，能记步骤、写结论、完成', () => {
  for (const kind of ['daily', 'weekly', 'monthly'] as const) {
    const d = R.reviewData(kind);
    assert.equal(d.kind, kind); assert.equal(d.steps.length, 4); assert.equal(d.stats.sessions, 0);
    R.reviewStep(kind, 99);
    assert.equal(R.reviewData(kind).step, 3);
    R.reviewText(kind, '我写的结论');
    const it = R.finishReview(kind)!;
    assert.equal(it.kind, 'review');
    assert.ok(it.file.startsWith(path.join(home, '回顾') + path.sep));
    assert.match(fs.readFileSync(it.file, 'utf8'), /我写的结论/);
    assert.equal(R.reviewData(kind).done, true);
  }
});

test('statsFor：做完的事按 doneAt 落在哪一期算', () => {
  const now = Date.now();
  const t = store.create('todo', { title: '刚做完的', status: 'done', doneAt: new Date(now - 1000).toISOString() });
  assert.ok(R.statsFor(now - DAY, now).done.includes('刚做完的'));
  assert.ok(!R.statsFor(now - 3 * DAY, now - 2 * DAY).done.includes('刚做完的'));
  store.remove(t.id);
});

test('接上会话的命令：目录里有空格、引号、$() 都原样进单引号', () => {
  assert.equal(P.shq("a'b"), `'a'\\''b'`);
  const cmd = P.resumeCommand('claude', '/Users/x/我的 项目/$(touch pwned)`id`"', 'abc-123');
  assert.equal(cmd, `cd '/Users/x/我的 项目/$(touch pwned)\`id\`"' && claude --resume abc-123`);
  assert.equal(P.resumeCommand('codex', '/a', 'x; rm -rf ~'), `cd '/a' && codex resume 'x; rm -rf ~'`);
  assert.equal(P.resumeCommand('opencode', '/a', 'ses_1'), `cd '/a' && opencode --session ses_1`);
  assert.equal(P.resumeCommand('别的', '/a', '1'), '');
});

test('项目动作：类型不对的参数不抛错，也不写进文件', async () => {
  const r = await P.createProject('测试项目', { priority: { a: 1 }, direction: 5, next: ['x'] });
  assert.equal(r.ok, true);
  const it = store.get(r.id!)!;
  assert.equal(it.priority, 'P2'); assert.equal(it.direction, ''); assert.equal(it.next, '');
  assert.equal((await P.projectAction(r.id!, 'park', { reason: { x: 1 }, next: 7 })).ok, true);
  assert.equal(store.get(r.id!)!.parkReason, '');
  assert.equal((await P.projectAction(r.id!, 'priority', { value: 'P9' })).ok, false);
  assert.equal((await P.projectAction(r.id!, 'note', { text: {} })).ok, false);
  assert.equal((await P.projectAction(r.id!, '乱来', null as any)).ok, false);
  const todo = store.create('todo', { title: '不是项目' });
  assert.equal((await P.projectAction(todo.id, 'done', {})).ok, false);
  assert.equal((await P.createProject('   ', {})).ok, false);
});

test('fileCapture：乱传的层级、日期、标题不进文件', () => {
  const c = U.capture('明天把周报发给老板', '测试')!;
  assert.equal(c.kind, 'capture');
  const r = U.fileCapture(c.id, 'todo', { title: { a: 1 }, layer: '../x', due: { $gt: 1 }, project: 42, certainty: 'x' })!;
  assert.equal(r.kind, 'todo');
  assert.equal(typeof r.title, 'string'); assert.ok(r.title.length > 0);
  assert.ok(['day', 'week', 'month', 'year'].includes(r.layer));
  assert.ok(r.due === undefined || /^\d{4}-\d\d-\d\d$/.test(r.due));
  assert.equal(r.certainty, '模糊');
  assert.equal(r.project, undefined);
  assert.equal(U.capture('   ', '测试'), null);
  assert.equal(U.fileCapture('没有', 'todo'), null);
});
