// 回顾：每日 / 每周 / 每月。统计全部从会话记录里算，结论写进 ~/谛听/回顾/。
import { loadSettings, loadState, saveState } from './config.ts';
import { DAY, HOUR, clip, dayKey, fmtDur, fmtMoney, startOfDay, startOfMonth, startOfWeek } from './util.ts';
import { getWorld } from './sense.ts';
import * as store from './store.ts';
import { snapshot } from './queue.ts';
import { ask, SYS_JSON } from './ai.ts';

export type RKind = 'daily' | 'weekly' | 'monthly';
const STEPS: Record<RKind, string[]> = {
  daily: ['昨天回看', '清收件箱', '处理久未动', '定今天三件'],
  weekly: ['上周回看', '处理久未动', '清想法池', '定本周三件'],
  monthly: ['上月回看', '方向还对吗', '处理久未动', '定本月目标'],
};
const LABEL: Record<RKind, string> = { daily: '每日', weekly: '每周', monthly: '每月' };

export function periodOf(kind: RKind, now = Date.now()) {
  if (kind === 'daily') { const to = startOfDay(now); return { from: to - DAY, to, key: 'D' + dayKey(now), name: '昨天', label: dayKey(to - DAY) }; }
  if (kind === 'weekly') { const to = startOfWeek(now); return { from: to - 7 * DAY, to, key: 'W' + dayKey(to), name: '上周', label: `${dayKey(to - 7 * DAY)} 到 ${dayKey(to - DAY)}` }; }
  const to = startOfMonth(now); const from = startOfMonth(to - DAY);
  return { from, to, key: 'M' + dayKey(to).slice(0, 7), name: '上月', label: dayKey(from).slice(0, 7) };
}

// "周日 20:00" → { dow: 0, hm: '20:00' }；写得不对返回 null
export function parseWeekly(text: string): { dow: number; hm: string } | null {
  const m = String(text || '').match(/周([一二三四五六日天])\s*(\d{1,2})[:：](\d\d)/);
  if (!m) return null;
  const h = Number(m[2]), mi = Number(m[3]);
  if (h > 23 || mi > 59) return null;
  return { dow: '日一二三四五六'.indexOf(m[1] === '天' ? '日' : m[1]), hm: `${String(h).padStart(2, '0')}:${m[3]}` };
}
// 现在做这种回顾，回顾的是哪一期。
// 每周回顾定在周日晚上时，回顾的是"到今天为止的这一周"，要把时间往后拨一天再算。
// 以前只有提醒那边这么算，回顾页和"完成"还是按上一周记，结果周日做完了回顾，提醒一直不消失。
export function activePeriod(kind: RKind, now = Date.now(), weekly = loadSettings().weeklyReview) {
  if (kind === 'weekly') {
    const wk = parseWeekly(weekly); const d = new Date(now);
    if (wk && wk.dow === 0 && d.getDay() === 0 && d.toTimeString().slice(0, 5) >= wk.hm) return periodOf('weekly', startOfDay(now) + DAY + 12 * HOUR);
  }
  return periodOf(kind, now);
}

export function statsFor(from: number, to: number) {
  const w = getWorld();
  const d0 = dayKey(from), d1 = dayKey(to - 1);
  let cost = 0, agentMs = 0, waitMs = 0, waitN = 0, turns = 0, sessions = 0;
  const perProject = new Map<string, { name: string; cost: number; agentMs: number; turns: number }>();
  const marks: { ts: number; p: string }[] = [];
  for (const se of w.sessions) {
    let touched = false;
    for (const [d, v] of Object.entries(se.agg.byDay)) {
      if (d < d0 || d > d1) continue;
      touched = true;
      cost += v.cost; agentMs += v.agentMs; waitMs += v.waitMs; waitN += v.waitN; turns += v.turns;
      const pid = se.projectId || '';
      const pp = perProject.get(pid) || perProject.set(pid, { name: w.projects.find((p) => p.id === pid)?.name || '未归属', cost: 0, agentMs: 0, turns: 0 }).get(pid)!;
      pp.cost += v.cost; pp.agentMs += v.agentMs; pp.turns += v.turns;
    }
    if (touched) sessions++;
    for (const ts of se.agg.promptTs) if (ts >= from && ts < to) marks.push({ ts, p: se.projectId || '' });
  }
  marks.sort((a, b) => a.ts - b.ts);
  let switches = 0;
  for (let i = 1; i < marks.length; i++) if (marks[i].p !== marks[i - 1].p) switches++;
  const done = store.list('todo', (i) => i.status === 'done' && Date.parse(i.doneAt || '') >= from && Date.parse(i.doneAt || '') < to);
  const projects = [...perProject.values()].sort((a, b) => b.agentMs - a.agentMs);
  return {
    sessions, projects: projects.length, turns, switches, prompts: marks.length,
    cost, costText: fmtMoney(cost), agentText: fmtDur(agentMs), agentMs,
    waitAvgText: waitN ? fmtDur(waitMs / waitN) : '没有数据', waitMs, waitN,
    done: done.map((d) => d.title), top: projects.slice(0, 6).map((p) => ({ name: p.name, cost: fmtMoney(p.cost), time: fmtDur(p.agentMs), turns: p.turns })),
  };
}

// 这一期的回顾进度。状态文件里的记录可能不全（旧版本写的、手改过的），缺的字段补上。
function recOf(st: { review: Record<string, any> }, key: string) {
  let rec = st.review[key];
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) rec = st.review[key] = {};
  if (typeof rec.step !== 'number' || !Number.isFinite(rec.step)) rec.step = 0;
  rec.done = !!rec.done;
  if (!rec.decisions || typeof rec.decisions !== 'object' || Array.isArray(rec.decisions)) rec.decisions = {};
  if (rec.notes === undefined) rec.notes = null;
  if (typeof rec.text !== 'string') rec.text = '';
  return rec;
}

export function reviewData(kind: RKind) {
  const s = loadSettings();
  const st = loadState();
  const per = activePeriod(kind);
  const rec = recOf(st, per.key);
  const q = snapshot();
  const stats = statsFor(per.from, per.to);
  const prev = statsFor(per.from - (per.to - per.from), per.from);
  const past = store.list('review', (r) => r.rkind === kind).slice(0, 8).map((r) => ({ id: r.id, title: r.title, created: r.created.slice(0, 10) }));
  return {
    kind, label: LABEL[kind], period: per, steps: STEPS[kind], step: rec.step, done: rec.done, decisions: rec.decisions, text: rec.text || '',
    stale: q.stale, staleDays: s.staleDays, stats, prev: { switches: prev.switches, cost: prev.costText, sessions: prev.sessions },
    notes: rec.notes, inbox: q.inboxCounts, wip: q.wip, past,
    schedule: kind === 'daily' ? s.dailyReview : kind === 'weekly' ? s.weeklyReview : '每月 1 日',
  };
}

export function reviewStep(kind: RKind, step: number) {
  const st = loadState(); const per = activePeriod(kind);
  const rec = recOf(st, per.key);
  rec.step = Math.max(0, Math.min(STEPS[kind].length - 1, Math.round(Number(step)) || 0));
  saveState();
}
export function reviewText(kind: RKind, text: string) {
  const st = loadState(); const per = activePeriod(kind);
  const rec = recOf(st, per.key);
  rec.text = clip(text, 4000); saveState();
}
export function recordDecision(kind: RKind, projectId: string, decision: string, reason: string) {
  const st = loadState(); const per = activePeriod(kind);
  const rec = recOf(st, per.key);
  rec.decisions[projectId] = { decision: clip(String(decision || ''), 20), reason: clip(reason, 200), at: Date.now() };
  saveState();
}

export async function reviewNotes(kind: RKind, force = false) {
  const st = loadState(); const per = activePeriod(kind);
  const rec = recOf(st, per.key);
  if (rec.notes && !force) return rec.notes;
  const stats = statsFor(per.from, per.to);
  const prev = statsFor(per.from - (per.to - per.from), per.from);
  const q = snapshot();
  const r = await ask('review', SYS_JSON, `用户在做${LABEL[kind]}回顾。根据数据指出两到三件值得他注意的事。要具体，带数字，不说空话，不夸奖。
${per.name}（${per.label}）：会话 ${stats.sessions} 个，涉及项目 ${stats.projects} 个，人发话 ${stats.prompts} 次，项目间切换 ${stats.switches} 次，Agent 一共跑了 ${stats.agentText}，花费约 ${stats.costText}，Agent 停下后平均等用户 ${stats.waitAvgText}。
再往前一期：会话 ${prev.sessions} 个，切换 ${prev.switches} 次，花费 ${prev.costText}。
投入最多的项目：${stats.top.map((t) => `${t.name}（${t.time}，${t.cost}）`).join('；') || '无'}
做完的计划事项：${stats.done.join('；') || '没有记录'}
现在在做 ${q.wip.doing} 个项目（上限 ${q.wip.limit}），久未动 ${q.stale.length} 个：${q.stale.slice(0, 6).map((x) => `${x.name} ${x.days} 天`).join('；')}
输出 JSON：{"notes":["……","……"]}，每条 40 字以内。`);
  const notes = Array.isArray(r.json?.notes) ? r.json.notes.map((x: any) => clip(x, 120)).slice(0, 3) : null;
  rec.notes = notes || { error: clip(r.error || '内置 AI 没有返回', 120) };
  saveState();
  return rec.notes;
}

export function finishReview(kind: RKind) {
  const st = loadState(); const per = activePeriod(kind);
  const rec = recOf(st, per.key);
  const stats = statsFor(per.from, per.to);
  const w = getWorld();
  const lines: string[] = [];
  lines.push(`## ${per.name}回看（${per.label}）`);
  lines.push(`- 会话 ${stats.sessions} 个，涉及项目 ${stats.projects} 个`);
  lines.push(`- 项目间切换 ${stats.switches} 次`);
  lines.push(`- Agent 运行 ${stats.agentText}，花费约 ${stats.costText}`);
  lines.push(`- Agent 停下后平均等你 ${stats.waitAvgText}`);
  if (stats.done.length) lines.push(`- 做完：${stats.done.join('；')}`);
  const dec = Object.entries<any>(rec.decisions);
  if (dec.length) {
    lines.push('', '## 对久未动项目的决定');
    for (const [pid, d] of dec) lines.push(`- ${w.projects.find((p) => p.id === pid)?.name || pid}：${d.decision}${d.reason ? '。理由：' + d.reason : ''}`);
  }
  if (Array.isArray(rec.notes) && rec.notes.length) { lines.push('', '## AI 注意到的'); for (const n of rec.notes) lines.push('- ' + n); }
  if (rec.text) lines.push('', '## 我自己写的', rec.text);
  const title = `${LABEL[kind]}回顾 ${kind === 'daily' ? dayKey() : per.label}`;
  const old = store.list('review', (r) => r.pkey === per.key)[0];
  const it = old ? store.update(old.id, { body: lines.join('\n') }) : store.create('review', { title, rkind: kind, pkey: per.key, status: 'done', body: lines.join('\n') });
  rec.done = true; rec.step = STEPS[kind].length - 1;
  saveState();
  return it;
}

// 该不该提醒做回顾
export function reviewDue(nowTs = Date.now()): { kind: RKind; label: string } | null {
  const s = loadSettings(); const st = loadState(); const now = new Date(nowTs);
  const hm = now.toTimeString().slice(0, 5);
  const wk = parseWeekly(s.weeklyReview);
  if (wk && now.getDay() === wk.dow && hm >= wk.hm && !st.review[activePeriod('weekly', nowTs, s.weeklyReview).key]?.done) return { kind: 'weekly', label: '该做每周回顾了' };
  // 定在上午的：过了下午两点就不再催。定在下午或晚上的：一直到当天结束（以前一律卡在 14 点前，设成晚上就永远不提醒）。
  const inWindow = now.getTime() - startOfDay(nowTs) < 14 * HOUR || s.dailyReview >= '14:00';
  if (hm >= s.dailyReview && inWindow && !st.review[periodOf('daily', nowTs).key]?.done) return { kind: 'daily', label: '今天还没做每日回顾' };
  return null;
}
