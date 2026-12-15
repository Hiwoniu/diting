// 把感知层的会话和记忆层的事项，算成界面要的"等我 / 在跑 / 久未动 / 已停放"和菜单栏的那个数字。
import { loadSettings, loadState, saveState } from './config.ts';
import { DAY, HOUR, MIN, dayKey, fmtDur, startOfDay, startOfWeek } from './util.ts';
import { getWorld } from './sense.ts';
import type { Project } from './sense.ts';
import type { Session } from './types.ts';
import { getCard, ensureCards } from './cards.ts';
import type { Card } from './cards.ts';
import * as store from './store.ts';
import { sessionUrgency, itemUrgency, blockedByText } from './urgency.ts';

export type Entry = {
  key: string;
  type: 'session' | 'item';
  title: string;
  projectId?: string;
  projectName?: string;
  priority: string;         // 手动设的优先级（项目的或待办自己的）
  prio?: string;            // 实际用来排队、画信号格的档位：手动设了就是它，没设就按内容自动算
  prioAuto?: boolean;       // prio 是自动算的
  hot?: boolean;            // 卡住等你超过 30 分钟：同档里排最前
  tag: string;
  agent?: string;
  since: number;
  lastTs: number;           // 最近活动时间（ms）：人最后一次说话或 Agent 最后一次停下，界面用来显示"x 分钟前"
  waited: string;
  card?: Card;
  detail?: string;
  itemId?: string;
  stale?: boolean;
};

const RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3, '': 4 };
export const prioRank = (p: string) => RANK[p] ?? 4;

// 一条会话最近一次有动静的时间：人最后一次说话，或 Agent 最后一次停下，取更晚的
export const sessionLastTs = (se: Pick<Session, 'since' | 'lastTs'>) => Math.max(se.since || 0, se.lastTs || 0);
// 排队：先看优先级（P0 > P1 > P2 > P3 > 无），同优先级里最近有动静的在最上面
// 同档里：手动定的在自动算的前面，卡住久了的再往前
type Orderable = { priority: string; prio?: string; prioAuto?: boolean; hot?: boolean; lastTs: number };
export const entryOrder = (a: Orderable, b: Orderable) =>
  prioRank(a.prio ?? a.priority) - prioRank(b.prio ?? b.priority)
  || (a.prioAuto ? 1 : 0) - (b.prioAuto ? 1 : 0)
  || (b.hot ? 1 : 0) - (a.hot ? 1 : 0)
  || b.lastTs - a.lastTs;

// 没手动设优先级时，给一条在等的会话算自动档位
function autoSession(e: Entry, se: Session, now: number, newestStart: number) {
  if (e.priority) { e.prio = e.priority; return; }
  const c = e.card;
  const why = c?.why || '';
  // 新卡片自带"卡不卡你"；旧卡片没有，就从 Agent 最后说的话里判断（读不到正文的信源信 AI/规则给的说法）
  const blocked = c?.blocked ?? (se.agg.lastTexts.length ? blockedByText(se.agg.lastTexts.at(-1) || '') : /问题|回话/.test(why));
  // 旧卡片写着"在问你"，但其实是跑完顺口一问：说法跟着改成等验收，免得字写着在问你、信号格只有一格
  if (c && !blocked && /问题|回话/.test(why)) e.card = { ...c, why: '等你验收' };
  const u = sessionUrgency({ why: e.card?.why || why, blocked, waitedMs: now - se.since, superseded: newestStart > sessionLastTs(se) });
  e.prio = u.prio; e.prioAuto = true; e.hot = u.hot;
}

export function sessionTitle(p: Project | undefined, se: Session) {
  const pn = p?.name || '未归属';
  const t = se.nice || se.title;
  return t && t !== pn ? `${pn} · ${t}` : pn;
}

// 看过（点开或点了"已处理"）之后还要不要再提醒：Agent 又停下来一次才算新的事。
// 豆包例外：你自己在里面接着聊也会刷新它的更新时间，所以看过之后只在有没看的新回复时再出现。
export function acked(se: Session, acks: Record<string, number>) {
  const at = acks[se.key] || 0;
  if (!at) return false;
  if (at >= se.since) return true;
  return se.agent === 'doubao' && !se.hint;
}

// 存的是 UTC 时间串，显示要按本机时区取月-日
const localMonthDay = (iso: any) => { const t = Date.parse(String(iso || '')); return t ? dayKey(t).slice(5) : ''; };

export function snapshot() {
  const s = loadSettings();
  const st = loadState();
  const w = getWorld();
  const now = Date.now();
  store.loadAll();
  const projById = new Map(w.projects.map((p) => [p.id, p]));

  // 在做的项目：没停放、没放弃、没做完，而且没到"久未动"
  // 超过上限只是提醒，不再把哪个项目的事藏起来：以前按"开始得最早"放行前几个，最近刚动过的会话反而被挡住了。
  const doing = w.projects.filter((p) => p.status === 'active' && !p.stale && (p.sessions.length > 0 || p.manual));
  doing.sort((a, b) => prioRank(a.priority) - prioRank(b.priority) || b.lastTs - a.lastTs);
  const over = doing.length > s.wipLimit;

  const waiting: Entry[] = [];
  const hidden: Entry[] = []; // 保留字段给旧界面，永远是空的
  const snoozed: Entry[] = [];
  const running: any[] = [];
  const cardTargets: Session[] = [];

  // 每个项目里最晚开的一条会话什么时候开始：在它之前就停下的会话，说明你已经去开新的了
  const newestStart = new Map<string, number>();
  for (const se of w.sessions) {
    if (!se.projectId) continue;
    const t = se.agg.firstTs || se.since || 0;
    if (t > (newestStart.get(se.projectId) || 0)) newestStart.set(se.projectId, t);
  }

  for (const se of w.sessions) {
    const p = se.projectId ? projById.get(se.projectId) : undefined;
    if (!p || p.status !== 'active') continue;
    if (se.state === 'running') {
      running.push({ key: se.key, title: sessionTitle(p, se), projectId: p.id, projectName: p.name, priority: p.priority, agent: se.agentLabel, since: se.since, lastTs: sessionLastTs(se), detail: se.hint || `已跑 ${fmtDur(now - se.since)}`, mayBlock: !!se.hint });
      continue;
    }
    if (se.state !== 'waiting') continue;
    if (acked(se, st.acks)) continue;
    const e: Entry = {
      key: se.key, type: 'session', title: sessionTitle(p, se), projectId: p.id, projectName: p.name,
      priority: p.priority, tag: p.priority || '', agent: se.agentLabel, since: se.since, lastTs: sessionLastTs(se),
      waited: fmtDur(now - se.since), card: getCard(se), detail: se.hint, stale: p.stale,
    };
    autoSession(e, se, now, newestStart.get(p.id) || 0);
    if ((st.snooze[se.key] || 0) > now) { snoozed.push(e); continue; }
    if (p.stale) continue; // 久未动的项目在回顾里处理，不进"下一件"
    waiting.push(e); cardTargets.push(se);
  }

  // 不是 Agent 的事：今天要做的、要回复的、到期的
  const today = dayKey();
  const todos = store.list('todo', (i) => i.status === 'open');
  const nonAgent: any[] = [];
  for (const it of todos) {
    const due = typeof it.due === 'string' ? it.due : '';
    const dueNow = !!due && due <= today;
    const isToday = it.layer === 'day' && (!it.day || it.day <= today);
    const reply = it.cls === '需要我回复';
    const entry: Entry = {
      key: 'item:' + it.id, type: 'item', itemId: it.id, title: it.title, priority: it.priority || '',
      tag: it.source || (due ? `${due.slice(5)} 前` : it.priority || '今天'), since: Date.parse(it.accepted || it.created) || now,
      lastTs: Date.parse(it.updated || it.accepted || it.created) || now,
      waited: fmtDur(now - (Date.parse(it.accepted || it.created) || now)),
      detail: it.ask || it.next || it.doneLooks || '', projectId: it.project || undefined,
      projectName: it.project ? projById.get(it.project)?.name : undefined,
    };
    if (entry.priority) entry.prio = entry.priority;
    else { entry.prio = itemUrgency({ due, today, reply, isToday }).prio; entry.prioAuto = true; }
    if (isToday || reply || dueNow) {
      if ((st.snooze[entry.key] || 0) > now) snoozed.push(entry); else waiting.push(entry);
    }
    if (!it.project || it.layer === 'day' || it.layer === 'week') {
      if (it.layer === 'day' || it.layer === 'week' || due) nonAgent.push({ id: it.id, title: it.title, tag: due ? `${due.slice(5)} 前` : (it.layer === 'day' ? '今天' : '本周'), next: it.next || it.doneLooks || it.ask || '', certainty: it.certainty || '' });
    }
  }

  // 最近动过的 10 条会话（看没看过、在不在跑都算）：悬浮窗底栏「最近」用，看过的事想再翻出来时不用去主窗口找
  const ago = (ms: number) => ms < MIN ? '刚刚' : ms < HOUR ? `${Math.round(ms / MIN)} 分钟前` : ms < DAY ? `${Math.floor(ms / HOUR)} 小时前` : `${Math.floor(ms / DAY)} 天前`;
  const recent = w.sessions
    .filter((se) => se.projectId && projById.has(se.projectId))
    .map((se) => ({ se, ts: sessionLastTs(se) }))
    .sort((a, b) => b.ts - a.ts).slice(0, 10)
    .map(({ se, ts }) => {
      const p = projById.get(se.projectId!)!;
      const live = se.state === 'running', wait = se.state === 'waiting' && !acked(se, st.acks);
      return { key: se.key, title: sessionTitle(p, se), projectId: p.id, projectName: p.name, agent: se.agentLabel, lastTs: ts,
        detail: live ? '在跑' : wait ? '在等你' : ago(now - ts), state: live ? 'running' : wait ? 'waiting' : 'idle' };
    });

  // 排序：先看优先级；同优先级里最近有动静的在最上面
  waiting.sort(entryOrder);
  running.sort((a, b) => b.lastTs - a.lastTs);

  // 让 AI 先给最前面的几张写续接卡
  const firstKeys = new Set(waiting.slice(0, s.ai.cardsPerPass).map((e) => e.key));
  ensureCards(cardTargets.filter((se) => firstKeys.has(se.key)), (se) => projById.get(se.projectId || '')?.name || '');

  const p0Stuck = waiting.filter((e) => e.priority === 'P0' && e.type === 'session');
  const count = waiting.length;
  const state = p0Stuck.length ? 'p0' : over ? 'over' : count > 0 ? 'wait' : 'idle';
  const menubar = {
    count, state,
    title: state === 'p0' ? `${count} !` : String(count),
    label: { p0: 'P0 项目卡住了', over: '在做的项目超过上限', wait: '有事在等，不急', idle: '没有事在等你' }[state],
  };

  const stale = w.projects.filter((p) => p.stale).map((p) => {
    const se = p.sessions[0];
    return { id: p.id, name: p.name, days: Math.floor((now - p.lastTs) / DAY), direction: p.direction, stoppedAt: se ? getCard(se).need : (p.next || ''), cost: p.costAll, sessions: p.sessions.length };
  }).sort((a, b) => a.days - b.days);
  const parked = w.projects.filter((p) => p.status === 'parked').map((p) => {
    const it = store.get(p.id);
    return { id: p.id, name: p.name, at: localMonthDay(it?.parkedAt), reason: it?.parkReason || '' };
  });

  const weekStart = dayKey(startOfWeek());
  let spendWeek = 0; let unpriced = false;
  for (const se of w.sessions) {
    for (const [d, v] of Object.entries(se.agg.byDay)) if (d >= weekStart) spendWeek += v.cost;
    if (se.agg.unpriced) unpriced = true;
  }

  const inboxCounts = {
    capture: store.list('capture', (i) => i.status === 'open').length,
    suggestion: store.list('suggestion', (i) => i.status === 'open').length,
    idea: store.list('idea', (i) => i.status === 'open').length,
  };

  return {
    at: now, ready: w.ready, pendingFiles: w.pendingFiles,
    menubar,
    wip: { doing: doing.length, limit: s.wipLimit, over, admitted: doing.map((p) => ({ id: p.id, name: p.name, priority: p.priority })), blocked: [] as { id: string; name: string; priority: string }[] },
    waiting, hidden, snoozed, running, recent, nonAgent, stale, parked,
    spendWeek, unpriced, inboxCounts,
    staleDays: s.staleDays,
  };
}

// ---------- 对卡片的动作 ----------
// "稍后"的小时数：默认 2 小时，最短 6 分钟，最长 30 天
export function snoozeHours(arg: any) {
  const n = Number(arg);
  return Number.isFinite(n) && n > 0 ? Math.max(0.1, Math.min(24 * 30, n)) : 2;
}

export function actOnEntry(key: string, action: string, arg?: any): { ok: boolean; msg?: string } {
  const st = loadState();
  const w = getWorld();
  if (key.startsWith('item:')) {
    const id = key.slice(5);
    // 这里只认计划里的事。以前不看类型，拿一个项目的 id 来也会把它标成"完成"。
    const it = store.get(id);
    if (!it || it.kind !== 'todo') return { ok: false, msg: '找不到这件事' };
    if (action === 'done') { store.update(id, { status: 'done', doneAt: new Date().toISOString() }); return { ok: true }; }
    if (action === 'later') { st.snooze[key] = Date.now() + snoozeHours(arg) * 3600000; saveState(); return { ok: true }; }
    if (action === 'unsnooze') { delete st.snooze[key]; saveState(); return { ok: true }; }
    if (action === 'drop') { store.update(id, { status: 'dropped' }); return { ok: true }; }
    // 撤销：完成、稍后、不做了都退回"等我"
    if (action === 'undo') { store.update(id, { status: 'open' }); delete st.snooze[key]; saveState(); return { ok: true }; }
    return { ok: false, msg: '不支持的动作' };
  }
  const se = w.sessions.find((x) => x.key === key);
  if (!se) return { ok: false, msg: '找不到这个会话' };
  if (action === 'done') { st.acks[key] = Date.now(); saveState(); return { ok: true }; }
  if (action === 'later') { st.snooze[key] = Date.now() + snoozeHours(arg) * 3600000; saveState(); return { ok: true }; }
  if (action === 'unsnooze') { delete st.snooze[key]; saveState(); return { ok: true }; }
  if (action === 'undo') { delete st.acks[key]; delete st.snooze[key]; saveState(); return { ok: true }; }
  return { ok: false, msg: '不支持的动作' };
}
