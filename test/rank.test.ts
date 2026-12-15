// 排队：先看优先级，同优先级里最近有动静的在最上面；超过在做上限只提醒，不藏东西
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('rank', { wipLimit: 2 });
const { entryOrder, sessionLastTs, snapshot } = await import('../src/queue.ts');
const { getWorld } = await import('../src/sense.ts');
const { emptyAgg } = await import('../src/types.ts');
after(() => dropHome(home));

const MIN = 60e3, DAY = 86400e3;

test('最近活动时间：人最后说话和 Agent 最后停下，取更晚的', () => {
  assert.equal(sessionLastTs({ since: 100, lastTs: 50 }), 100);
  assert.equal(sessionLastTs({ since: 30, lastTs: 80 }), 80);
  assert.equal(sessionLastTs({ since: 0, lastTs: 0 }), 0);
});

test('排序：优先级优先；同优先级里越近越前；没标优先级的排在最后', () => {
  const now = Date.now();
  const list = [
    { k: '旧的无优先级', priority: '', lastTs: now - 20 * DAY },
    { k: '刚动过的无优先级', priority: '', lastTs: now - MIN },
    { k: '昨天的 P2', priority: 'P2', lastTs: now - DAY },
    { k: '一小时前的 P2', priority: 'P2', lastTs: now - 60 * MIN },
    { k: '三天前的 P0', priority: 'P0', lastTs: now - 3 * DAY },
  ];
  list.sort(entryOrder);
  assert.deepEqual(list.map((x) => x.k), ['三天前的 P0', '一小时前的 P2', '昨天的 P2', '刚动过的无优先级', '旧的无优先级']);
});

test('在做项目超过上限：最近的会话照样排在最前，不被藏起来，只给提醒', () => {
  const now = Date.now();
  const mkSe = (id: string, pid: string, since: number, lastTs = since) => {
    const agg = emptyAgg(); agg.prompts = 1; agg.lastPromptTs = since - MIN; agg.turnEndTs = since; agg.lastStop = 'end_turn'; agg.lastTexts = ['做完了。'];
    return { key: 'codex:' + id, id, agent: 'codex', agentLabel: 'ChatGPT', file: '', cwd: '/x/' + pid, title: id, state: 'waiting', hint: '', since, lastTs, agg, projectId: pid } as any;
  };
  const mkP = (id: string, activeSince: number, sessions: any[]) => ({
    id, name: id, root: '/x/' + id, status: 'active', priority: '', direction: '', next: '', sessions, lastTs: Math.max(...sessions.map((s) => s.lastTs)),
    lastHumanTs: 0, firstTs: activeSince, activeSince, stale: false, waiting: sessions.length, running: 0, agents: [], worktrees: [], cost7: 0, costAll: 0, manual: false,
  }) as any;
  // 三个项目开始得早（以前它们占住名额），第四个项目是刚刚才动过的
  const s1 = mkSe('老项目一', 'p1', now - 3 * DAY), s2 = mkSe('老项目二', 'p2', now - 2 * DAY), s3 = mkSe('老项目三', 'p3', now - DAY);
  const s4 = mkSe('刚动过的', 'p4', now - 5 * MIN);
  const running = { ...mkSe('在跑的新会话', 'p2', now - 2 * MIN), state: 'running' };
  const runningOld = { ...mkSe('在跑的旧会话', 'p1', now - 30 * MIN), state: 'running' };
  const w = getWorld();
  w.sessions = [s1, s2, s3, s4, runningOld, running];
  w.projects = [mkP('p1', now - 30 * DAY, [s1, runningOld]), mkP('p2', now - 20 * DAY, [s2, running]), mkP('p3', now - 10 * DAY, [s3]), mkP('p4', now - DAY, [s4])];
  const q = snapshot();
  assert.deepEqual(q.waiting.map((e) => e.key), ['codex:刚动过的', 'codex:老项目三', 'codex:老项目二', 'codex:老项目一']);
  assert.equal(q.waiting[0].lastTs, now - 5 * MIN);
  assert.deepEqual(q.hidden, []);
  assert.equal(q.wip.over, true);
  assert.equal(q.wip.doing, 4);
  assert.equal(q.menubar.state, 'over');
  assert.equal(q.menubar.count, 4);
  assert.deepEqual(q.running.map((r: any) => r.key), ['codex:在跑的新会话', 'codex:在跑的旧会话']);
  assert.equal(q.running[0].lastTs, now - 2 * MIN);
});
