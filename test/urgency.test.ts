// 信号格自动档位：先看内容，再看时间；跑完的不会因为放久了变成最高
import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedByText, sessionUrgency, itemUrgency } from '../src/urgency.ts';
import { entryOrder } from '../src/queue.ts';

const MIN = 60e3, DAY = 86400e3;

test('跑完顺口一问不算卡住，真要你拿主意才算', () => {
  assert.equal(blockedByText('改好了，测试都过了。需要我再帮你改别的吗？'), false);
  assert.equal(blockedByText('已经提交。还有什么要调整的吗？'), false);
  assert.equal(blockedByText('Done. Want me to open a PR?'), false);
  assert.equal(blockedByText('两种做法都能行，你想用 Redis 还是直接存文件？'), true);
  assert.equal(blockedByText('删除前确认一下：这 12 个文件都可以删吗？'), true);
  assert.equal(blockedByText('有两条路：\n1. 继续路线 A\n2. 直接上路线 B\n你选一个。'), true);
  assert.equal(blockedByText('全部完成，已推送到远端。'), false);
  assert.equal(blockedByText('插件装好、IDEA 重启后，我会继续在界面上完成这几步。装完告诉我，我接着做后面的配置。'), true);
  assert.equal(blockedByText('这一步需要你先在浏览器里登录一次。'), true);
  assert.equal(blockedByText('我会把首批能力限定在能核实店号的查询，缺少线索时追问。'), false);
});

test('卡住等你：3 格，等过 30 分钟排到同档最前', () => {
  assert.deepEqual(sessionUrgency({ why: '在问你问题', blocked: true, waitedMs: 5 * MIN, superseded: false }), { prio: 'P1', hot: false });
  assert.deepEqual(sessionUrgency({ why: '要你回话', blocked: true, waitedMs: 40 * MIN, superseded: false }), { prio: 'P1', hot: true });
});

test('跑完等验收：1 格，放一天变 0 格；不会越放越高', () => {
  assert.equal(sessionUrgency({ why: '等你验收', blocked: false, waitedMs: 2 * 3600e3, superseded: false }).prio, 'P3');
  assert.equal(sessionUrgency({ why: '等你验收', blocked: false, waitedMs: 2 * DAY, superseded: false }).prio, '');
  // AI 写了"在问你"但判定不卡你（顺口一问）：照等验收算
  assert.equal(sessionUrgency({ why: '在问你问题', blocked: false, waitedMs: 2 * DAY, superseded: false }).prio, '');
});

test('出错、打断 2 格；只是告诉你一声 0 格', () => {
  assert.equal(sessionUrgency({ why: '出错停下', blocked: false, waitedMs: MIN, superseded: false }).prio, 'P2');
  assert.equal(sessionUrgency({ why: '被打断', blocked: false, waitedMs: MIN, superseded: false }).prio, 'P2');
  assert.equal(sessionUrgency({ why: '只是告诉你一声', blocked: false, waitedMs: MIN, superseded: false }).prio, '');
});

test('同项目里之后又开了新会话：旧的降到 1 格', () => {
  assert.deepEqual(sessionUrgency({ why: '在问你问题', blocked: true, waitedMs: 2 * 3600e3, superseded: true }), { prio: 'P3', hot: false });
});

test('待办：过期紧急、今天到期高、今天要做中', () => {
  const today = '2026-12-12';
  assert.equal(itemUrgency({ due: '2026-12-10', today, reply: false, isToday: false }).prio, 'P0');
  assert.equal(itemUrgency({ due: today, today, reply: false, isToday: false }).prio, 'P1');
  assert.equal(itemUrgency({ due: '', today, reply: false, isToday: true }).prio, 'P2');
});

test('排队：按实际档位；同档里手动的在前，卡住久的再往前', () => {
  const now = Date.now();
  const list = [
    { k: '自动 1 格', priority: '', prio: 'P3', prioAuto: true, lastTs: now },
    { k: '自动 3 格 刚停', priority: '', prio: 'P1', prioAuto: true, lastTs: now - MIN },
    { k: '自动 3 格 卡久了', priority: '', prio: 'P1', prioAuto: true, hot: true, lastTs: now - 3600e3 },
    { k: '手动 P1', priority: 'P1', prio: 'P1', lastTs: now - DAY },
  ];
  list.sort(entryOrder);
  assert.deepEqual(list.map((x) => x.k), ['手动 P1', '自动 3 格 卡久了', '自动 3 格 刚停', '自动 1 格']);
});
