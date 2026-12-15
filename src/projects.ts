// 项目的动作和详情。停放、恢复、放弃都要留一句理由，写进项目文件。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CACHE, loadSettings, loadState, saveState } from './config.ts';
import { DAY, clip, dayKey, fmtDur, fmtMoney, run } from './util.ts';
import { getWorld, scan } from './sense.ts';
import * as store from './store.ts';
import { getCard } from './cards.ts';
import { snapshot, acked } from './queue.ts';
import { fileURLToPath } from 'node:url';
import { sourceOf } from './sources/registry.ts';
import { cdpJumpDetail } from './cdp.ts';
import type { LinkSession } from './sources/registry.ts';

const STATE_LABEL: Record<string, string> = { running: '在跑', waiting: '停了，等你', closed: '关了' };

export function wipFull(exceptId = '') {
  const q = snapshot();
  const ids = new Set(q.wip.admitted.concat(q.wip.blocked).map((p) => p.id));
  ids.delete(exceptId);
  return ids.size >= q.wip.limit ? { full: true, doing: ids.size, limit: q.wip.limit } : { full: false, doing: ids.size, limit: q.wip.limit };
}

export async function projectAction(id: string, action: string, b: any = {}): Promise<{ ok: boolean; msg?: string }> {
  const it = store.get(id);
  if (!it || it.kind !== 'project') return { ok: false, msg: '找不到这个项目' };
  b = b && typeof b === 'object' ? b : {};
  const txt = (v: any, n: number) => (typeof v === 'string' ? clip(v, n) : '');
  const reason = txt(b.reason, 200);
  const next = txt(b.next, 200);
  const now = new Date().toISOString();
  switch (action) {
    case 'park':
      store.update(id, { status: 'parked', parkedAt: now, parkReason: reason });
      store.appendLog(id, `停放${reason ? '：' + reason : ''}${next ? '。恢复时先做：' + clip(next, 120) : ''}`);
      if (next) store.update(id, { next });
      break;
    case 'resume': {
      const w = wipFull(id);
      // 撤销刚才的停放不算新开一个，不拦
      if (w.full && b.undo !== true) return { ok: false, msg: `在做的已经有 ${w.doing} 个，上限是 ${w.limit}。先停放或做完一个，再恢复这个。` };
      store.update(id, { status: 'active', activeSince: now, touched: now, keptAt: now, parkedAt: null, parkReason: null });
      store.appendLog(id, `恢复${reason ? '：' + reason : ''}`);
      break;
    }
    case 'drop':
      store.update(id, { status: 'dropped', droppedAt: now, dropReason: reason });
      store.appendLog(id, `放弃${reason ? '：' + reason : ''}`);
      break;
    case 'done':
      store.update(id, { status: 'done', doneAt: now });
      store.appendLog(id, `完成${reason ? '：' + reason : ''}`);
      break;
    case 'keep':
      store.update(id, { touched: now, keptAt: now });
      store.appendLog(id, `回顾时决定继续${reason ? '：' + reason : ''}`);
      break;
    case 'priority':
      if (!['P0', 'P1', 'P2', 'P3', ''].includes(b.value)) return { ok: false, msg: '优先级只能是 P0 到 P3' };
      if ((it.priority || '') === b.value) break;
      store.update(id, { priority: b.value });
      store.appendLog(id, `优先级 ${it.priority || '未设'} → ${b.value || '未设'}`);
      break;
    case 'set': {
      const patch: any = {};
      for (const k of ['direction', 'next', 'title']) if (typeof b[k] === 'string') patch[k] = clip(b[k], 200);
      if (patch.title === '') delete patch.title;
      store.update(id, patch);
      break;
    }
    case 'unmake': {
      // 撤销刚才的新建：只删手建、还没有会话的
      const p = getWorld().projects.find((x) => x.id === id);
      if (it.root || (p && p.sessions.length)) return { ok: false, msg: '这个项目已经有会话了，不能撤销新建' };
      store.remove(id);
      break;
    }
    case 'note':
      if (!txt(b.text, 400)) return { ok: false, msg: '什么都没写' };
      store.appendLog(id, txt(b.text, 400));
      break;
    default:
      return { ok: false, msg: '不支持的动作' };
  }
  await scan();
  return { ok: true };
}

export async function createProject(title: string, b: any = {}) {
  b = b && typeof b === 'object' ? b : {};
  const txt = (v: any, n: number) => (typeof v === 'string' ? clip(v, n) : '');
  title = clip(String(title || '').trim(), 60);
  if (!title) return { ok: false, msg: '要有个名字' };
  const w = wipFull();
  const parked = w.full;
  const it = store.create('project', {
    title, status: parked ? 'parked' : 'active', priority: ['P0', 'P1', 'P2', 'P3'].includes(b.priority) ? b.priority : 'P2', direction: txt(b.direction, 200), next: txt(b.next, 200),
    activeSince: new Date().toISOString(), touched: new Date().toISOString(),
    ...(parked ? { parkedAt: new Date().toISOString(), parkReason: '建的时候在做的已经到上限' } : {}),
  });
  await scan();
  return { ok: true, id: it.id, msg: parked ? `在做的已经到上限 ${w.limit} 个，这个先放在"已停放"里。` : '' };
}

// 近 n 天每天的花费（美元），最早的在前
function daily(p: any, n: number) {
  const now = Date.now(), keys = Array.from({ length: n }, (_, i) => dayKey(now - (n - 1 - i) * DAY));
  const m: Record<string, number> = {};
  for (const se of p.sessions) for (const [d, v] of Object.entries(se.agg.byDay as Record<string, any>)) m[d] = (m[d] || 0) + (v.cost || 0);
  return keys.map((d) => ({ d, cost: Math.round((m[d] || 0) * 100) / 100 }));
}

export function projectList() {
  const w = getWorld();
  return w.projects.map((p) => ({
    id: p.id, name: p.name, status: p.status, stale: p.stale, priority: p.priority, direction: p.direction, next: p.next,
    waiting: p.waiting, running: p.running, sessions: p.sessions.length, agents: p.agents,
    last: p.lastTs ? fmtDur(Date.now() - p.lastTs) + '前' : '没有会话', lastTs: p.lastTs, cost7: fmtMoney(p.cost7), manual: p.manual,
    spark: daily(p, 7).map((x) => x.cost),
  }));
}

export function projectDetail(id: string) {
  const w = getWorld();
  const p = w.projects.find((x) => x.id === id);
  const it = store.get(id);
  if (!p || !it) return null;
  const now = Date.now();
  const weekAgo = dayKey(now - 6 * DAY);
  let agentMs = 0, waitMs = 0, waitN = 0, s7 = 0;
  const timeline = p.sessions.slice(0, 40).map((se) => {
    let c7 = 0, used = false;
    for (const [d, v] of Object.entries(se.agg.byDay)) if (d >= weekAgo) { agentMs += v.agentMs; waitMs += v.waitMs; waitN += v.waitN; c7 += v.cost; used = true; }
    if (used) s7++;
    const card = getCard(se);
    return {
      key: se.key, title: se.nice || se.title || '（没有标题）', agent: se.agentLabel, state: se.state, stateLabel: STATE_LABEL[se.state] + (se.hint ? ' · ' + se.hint : ''),
      when: fmtDur(now - se.lastTs) + '前', lastTs: se.lastTs, worktree: se.worktree || '', subagents: se.subagents || 0,
      cost: fmtMoney(se.agg.cost), unpriced: se.agg.unpriced, asked: card.asked, did: card.did, need: se.state === 'waiting' ? card.need : '', by: card.by,
    };
  });
  const acks = loadState().acks || {};
  const top = p.sessions.find((se) => se.state === 'waiting' && !acked(se, acks));
  const stuck = top ? { ...getCard(top), key: top.key, title: top.title, waited: fmtDur(now - top.since) } : null;
  const related = store.list(undefined, (i) => i.project === id && ['todo', 'idea', 'suggestion', 'capture'].includes(i.kind) && i.status === 'open')
    .map((i) => ({ id: i.id, kind: i.kind, title: i.title, tag: i.kind === 'todo' ? (i.due ? i.due.slice(5) + ' 前' : ({ day: '今天', week: '本周', month: '本月', year: '今年' } as any)[i.layer] || '计划') : i.kind === 'idea' ? '想法' : i.kind === 'suggestion' ? 'AI 建议' : '我记的' }));
  const log = String(it.body || '').split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)).reverse().slice(0, 30);
  return {
    id, name: p.name, root: p.root, status: p.status, stale: p.stale, priority: p.priority, direction: p.direction, next: p.next,
    agents: p.agents, worktrees: p.worktrees, manual: p.manual, parkReason: it.parkReason || '', parkedAt: it.parkedAt || '',
    file: it.file, stuck, timeline, related, log,
    week: {
      sessions: s7, running: p.running, cost: fmtMoney(p.cost7), costAll: fmtMoney(p.costAll),
      unpriced: p.sessions.some((se) => se.agg.unpriced),
      youWait: fmtDur(agentMs), itWaits: waitN ? `平均 ${fmtDur(waitMs / waitN)}` : '没有数据',
    },
    lastText: p.lastTs ? fmtDur(now - p.lastTs) + '前' : '',
    days: daily(p, 14),
    since: it.activeSince || it.created || '', endAt: it.doneAt || it.droppedAt || '', endReason: it.dropReason || '',
  };
}

// "去处理"：把人带回那个会话。只是打开应用或给出恢复命令，不往会话里写任何东西。
// 给人复制去终端里跑的命令：路径和会话号用单引号包住。双引号里的 $(…) 和反引号还是会被 shell 执行，目录名里带这些就出事了。
export function shq(s: string) { return `'${String(s ?? '').replace(/'/g, `'\\''`)}'`; }
export function resumeCommand(agent: string, cwd: string, id: string) {
  const sid = /^[\w.\-]+$/.test(String(id)) ? String(id) : shq(id);
  const tail = sourceOf(agent)?.open?.resume?.(sid) || '';
  return tail ? `cd ${shq(cwd)} && ${tail}` : '';
}
// Claude 桌面版里每个会话有自己的编号（local_…），会话记录文件里的是命令行编号。
// 两者的对应关系存在 ~/Library/Application Support/Claude/claude-code-sessions/**/local_*.json。
export const CLAUDE_DESKTOP_SESSIONS = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
let desktopIds = new Map<string, string>();
function scanDesktopIds(dir: string, out: Map<string, string>, depth = 0) {
  let ents: fs.Dirent[] = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 4) scanDesktopIds(p, out, depth + 1);
    else if (e.isFile() && /^local_[\w-]+\.json$/.test(e.name)) {
      try {
        const j = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (typeof j?.cliSessionId === 'string' && typeof j?.sessionId === 'string' && !j.isArchived) out.set(j.cliSessionId, j.sessionId);
      } catch {}
    }
  }
}
export function claudeDesktopId(cliId: string, dir = CLAUDE_DESKTOP_SESSIONS): string {
  if (!desktopIds.has(cliId)) { const m = new Map<string, string>(); scanDesktopIds(dir, m); desktopIds = m; }
  const id = desktopIds.get(cliId) || '';
  return /^local_[A-Za-z0-9-]{1,64}$/.test(id) ? id : '';
}

// 能直接跳到那条对话的链接。Antigravity 的链接只支持新建对话和打开首页，没有"打开某条对话"，它走下面的 axJump。
export function sessionLink(se: LinkSession, desktopId = claudeDesktopId): string {
  return sourceOf(se.agent)?.open?.link?.(se, desktopId) || '';
}

// Antigravity 的链接打不开某条对话，但它左侧栏每条对话都是一个链接（地址以 /c/<对话编号> 结尾）。
// 谛听.app 里带了个小工具 diting-ax，借辅助功能把那条链接按下去。没权限、没编过程序包、那条不在左侧栏，都退回只调起程序。
const _srcDir = path.dirname(fileURLToPath(import.meta.url));
export const AX_HELPER = process.env.DITING_AX_HELPER
  || [
    path.join(_srcDir, '..', '..', '..', 'MacOS', 'diting-ax'),
    path.join(_srcDir, '..', 'build', '谛听.app', 'Contents', 'MacOS', 'diting-ax'),
  ].find((p) => fs.existsSync(p))
  || path.join(_srcDir, '..', 'build', '谛听.app', 'Contents', 'MacOS', 'diting-ax');
export type AxResult = 'jumped' | 'noperm' | 'missing' | 'nohelper';
interface AxDetail {
  result: AxResult;
  helper: string;
  helperExists: boolean;
  bundle: string;
  project: string;
  rows: boolean;
  code?: number;
  stdout?: string;
  stderr?: string;
  ms: number;
}
const JUMP_LOG_MAX = 512 * 1024;
function logJump(entry: Record<string, unknown>) {
  try {
    fs.mkdirSync(CACHE, { recursive: true });
    const p = path.join(CACHE, 'jump.log');
    try {
      const st = fs.statSync(p);
      if (st.size > JUMP_LOG_MAX) {
        const buf = fs.readFileSync(p, 'utf8');
        const cut = buf.indexOf('\n', Math.floor(buf.length / 2));
        fs.writeFileSync(p, cut > 0 ? buf.slice(cut + 1) : '');
      }
    } catch {}
    fs.appendFileSync(p, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
  } catch {}
}
let axPrompted = false;
async function axJumpDetail(bundle: string, id: string, title: string, helper = AX_HELPER, project = '', rows = false): Promise<AxDetail> {
  const t0 = Date.now();
  const helperExists = fs.existsSync(helper);
  if (!helperExists) {
    try { fs.appendFileSync(path.join(CACHE, 'ax.log'), `${new Date().toISOString()} ${id} nohelper helper=${helper} env=${process.env.DITING_AX_HELPER || ''}\n`); } catch {}
    return { result: 'nohelper', helper, helperExists: false, bundle, project, rows, ms: Date.now() - t0 };
  }
  const args = ['--bundle', bundle, '--title', title];
  if (rows) args.push('--row');
  else if (/^[\w-]{1,128}$/.test(id)) args.push('--url-suffix', `/c/${id}`);
  if (project) args.push('--project', project);
  // 系统的授权提示每次启动服务只弹一次，免得每点一次都弹
  if (!axPrompted) { axPrompted = true; args.push('--prompt'); }
  // 左侧栏找不到时要开搜索、等结果、再确认跳过去，得给够时间
  const r = await run(helper, args, { timeout: 15000 });
  const stdout = r.stdout.trim().replace(/\s+/g, ' ').slice(0, 1500);
  const stderr = r.stderr.trim().replace(/\s+/g, ' ').slice(0, 1500);
  // 每次结果记一行，跳不过去时好查
  try { fs.appendFileSync(path.join(CACHE, 'ax.log'), `${new Date().toISOString()} ${id} code=${r.code} ${stdout || stderr}\n`); } catch {}
  const result: AxResult = r.code === 0 ? 'jumped' : r.code === 2 ? 'noperm' : 'missing';
  return { result, helper, helperExists: true, bundle, project, rows, code: r.code, stdout, stderr, ms: Date.now() - t0 };
}
export async function axJump(bundle: string, id: string, title: string, helper = AX_HELPER, project = '', rows = false): Promise<AxResult> {
  return (await axJumpDetail(bundle, id, title, helper, project, rows)).result;
}

export async function openSession(key: string) {
  const t0 = Date.now();
  const w = getWorld();
  const se = w.sessions.find((x) => x.key === key);
  if (!se) {
    logJump({ event: 'open', key, found: false, totalSessions: w.sessions.length, totalMs: Date.now() - t0 });
    return { ok: false, msg: '找不到这个会话' };
  }
  const spec = sourceOf(se.agent)?.open || {};
  const cmd = resumeCommand(se.agent, se.cwd, se.id);
  const app = spec.app?.(se) || '';
  let opened = false;
  let jumped = false;
  const link = sessionLink(se);
  let ax: AxResult | '' = '';
  let linkStep: Record<string, unknown> | undefined;
  let cdpStep: Record<string, unknown> | undefined;
  let axStep: Record<string, unknown> | undefined;
  let openAppStep: Record<string, unknown> | undefined;
  if (link) {
    const s0 = Date.now();
    const r = await run('/usr/bin/open', [link], { timeout: 5000 });
    jumped = opened = r.ok;
    linkStep = { link, ok: r.ok, code: r.code, stderr: r.stderr.trim().slice(0, 500), ms: Date.now() - s0 };
  }
  if (!jumped && spec.cdp && /^[\w-]{1,128}$/.test(se.id)) {
    const t = spec.cdp(se);
    const d = await cdpJumpDetail(t.portFile, t.route, t.page);
    cdpStep = { ...d };
    try { fs.appendFileSync(path.join(CACHE, 'ax.log'), `${new Date().toISOString()} ${se.id} cdp=${d.result} reason=${d.reason}${d.error ? ' err=' + d.error : ''}\n`); } catch {}
    jumped = d.result === 'jumped';
  }
  if (!link && !jumped && spec.ax) {
    // 先在后台按下那条对话，再把程序调到前面，免得先露出上一条对话再闪过去
    const t = spec.ax(se);
    const d = await axJumpDetail(t.bundle, se.id, se.agg?.title || se.title, AX_HELPER, t.project, !!t.rows);
    ax = d.result;
    axStep = { ...d };
    jumped = ax === 'jumped';
  }
  if (!opened && app) {
    const s0 = Date.now();
    const r = await run('/usr/bin/open', ['-a', app], { timeout: 5000 });
    opened = r.ok;
    openAppStep = { app, ok: r.ok, code: r.code, stderr: r.stderr.trim().slice(0, 500), ms: Date.now() - s0 };
  }
  void loadSettings;
  const appName = spec.appName || app;
  // 点开看过就算看过，不再排在队里，也不再提醒；它之后再停下来等你，会重新出现。
  // 以前只有"不用你回话"的才算，要你确认的点开几次都还挂着，像是在反复催。
  let seen = false;
  if (se.state === 'waiting') { loadState().acks[se.key] = Date.now(); saveState(); seen = true; }
  // 服务不是谛听.app 拉起来的（比如在终端里手动跑的），辅助功能权限算在终端头上，给谛听开权限没用
  const foreign = ax === 'noperm' && !process.env.DITING_OWNER_PID;
  const res = foreign
    ? { ok: true, seen, cmd, app, opened, jumped, axGuide: false, cwd: se.cwd, title: se.title, live: se.state !== 'closed', msg: `已经把 ${appName} 调到前面，在左侧找"${se.title}"。现在的谛听服务是从终端启动的，辅助功能权限算不到谛听头上；关掉这个服务、让谛听自己重新拉起来，就能直接跳到这条对话` }
    : { ok: true, seen, cmd, app, opened, jumped, axGuide: ax === 'noperm', cwd: se.cwd, title: se.title, live: se.state !== 'closed', msg: jumped ? `已经在 ${appName} 里打开"${se.title}"` : opened ? (ax === 'noperm' ? `已经把 ${appName} 调到前面，在左侧找"${se.title}"。给谛听开一下辅助功能权限，以后点一下就能直接跳到这条对话（系统设置 › 隐私与安全性 › 辅助功能）` : ax === 'missing' ? `在 ${appName} 里没认出这条（左侧栏和搜索都没找到唯一的一条），已经把 ${appName} 调到前面，在左侧找"${se.title}"` : `${appName} 不支持直接打开某条对话，已经把它调到前面，在左侧找"${se.title}"`) : (se.state !== 'closed' ? '这个会话还开着，切回它所在的终端窗口就行。找不到的话用下面的命令重新接上。' : '会话已经关了，用下面的命令接上。') };
  logJump({
    event: 'open',
    found: true,
    agent: se.agent,
    key: se.key,
    id: se.id,
    title: se.title,
    state: se.state,
    cwd: se.cwd,
    app,
    appName,
    ownerPid: process.env.DITING_OWNER_PID || '',
    envAxHelper: process.env.DITING_AX_HELPER || '',
    axHelper: AX_HELPER,
    axHelperExists: fs.existsSync(AX_HELPER),
    ...(linkStep ? { linkStep } : {}),
    ...(cdpStep ? { cdpStep } : {}),
    ...(axStep ? { axStep } : {}),
    ...(openAppStep ? { openAppStep } : {}),
    opened,
    jumped,
    ax,
    foreign,
    msg: res.msg,
    totalMs: Date.now() - t0,
  });
  return res;
}
