// 感知层：把各 Agent 的会话读出来，判断在跑 / 停了 / 关了，并把子 Agent、工作区、分叉的会话合并到项目。
import fs from 'node:fs';
import path from 'node:path';
import { HOME, DATA, loadSettings, expandHome } from './config.ts';
import { DAY, MIN, hash, dayKey, clip } from './util.ts';
import { applyTitles } from './titles.ts';
import type { Session } from './types.ts';
import { scanProcs } from './sources/agents.ts';
import type { Procs } from './sources/agents.ts';
import { SOURCES } from './sources/registry.ts';
import type { ScanCtx } from './sources/registry.ts';
import { applyNotices, noticeTag } from './sources/notices.ts';
import * as store from './store.ts';

export type Project = {
  id: string;
  name: string;
  root: string;
  status: 'active' | 'parked' | 'dropped' | 'done';
  priority: string;
  direction: string;
  next: string;
  sessions: Session[];
  lastTs: number;
  lastHumanTs: number;
  firstTs: number;
  activeSince: number;
  stale: boolean;
  waiting: number;
  running: number;
  agents: string[];
  worktrees: string[];
  cost7: number;
  costAll: number;
  manual: boolean;
};

export type SourceStatus = { id: string; name: string; reads: string; ok: boolean; tag: string; note?: string };

export type World = {
  at: number;
  ready: boolean;
  pendingFiles: number;
  sessions: Session[];
  projects: Project[];
  sources: SourceStatus[];
  procs: Procs;
  ignored: number;
};

let world: World = { at: 0, ready: false, pendingFiles: 0, sessions: [], projects: [], sources: [], procs: { codex: false, opencode: false, cursor: false, list: [] }, ignored: 0 };
const listeners: ((w: World) => void)[] = [];
export function onWorld(fn: (w: World) => void) { listeners.push(fn); }
export function getWorld() { return world; }

// ---------- 项目根目录 ----------
const rootCache = new Map<string, { root: string; worktree: string }>();

export function resolveRoot(cwd: string): { root: string; worktree: string } {
  const hit = rootCache.get(cwd);
  if (hit) return hit;
  let root = cwd; let worktree = '';
  // Claude Code 的工作区：<仓库>/.claude/worktrees/<名字>
  const m = /^(.*?)\/\.claude\/worktrees\/([^/]+)/.exec(cwd);
  if (m) { root = m[1]; worktree = m[2]; }
  else {
    // git worktree：.git 是一个文件，里面写着主仓库的位置
    let dir = cwd; let found = '';
    for (let i = 0; i < 12 && dir && dir !== '/' && dir !== HOME; i++) {
      const g = path.join(dir, '.git');
      let st: fs.Stats | null = null;
      try { st = fs.statSync(g); } catch {}
      if (st?.isDirectory()) { found = dir; break; }
      if (st?.isFile()) {
        try {
          const t = fs.readFileSync(g, 'utf8');
          const mm = /gitdir:\s*(.+?)\/\.git\/worktrees\/([^/\s]+)/.exec(t);
          if (mm) { found = mm[1]; worktree = mm[2]; break; }
        } catch {}
        found = dir; break;
      }
      dir = path.dirname(dir);
    }
    if (found) root = found;
  }
  const r = { root, worktree };
  rootCache.set(cwd, r);
  if (rootCache.size > 2000) rootCache.clear();
  return r;
}

export function isIgnored(cwd: string, ignore: string[]) {
  if (!cwd) return true;
  if (cwd === DATA || cwd.startsWith(DATA + '/')) return true;
  for (const p of ignore) { if (cwd === p || cwd.startsWith(p + '/')) return true; }
  return false;
}

function projectName(root: string) {
  if (root === HOME) return '主目录';
  return path.basename(root) || root;
}

let running: Promise<World> | null = null;
let queued: Promise<World> | null = null;

// 同一时间只跑一轮。正在跑的时候再来的调用，等"下一轮"跑完才返回：
// 以前是直接把旧结果还回去，于是"停放项目 → 立刻刷新界面"有时看到的还是停放前的样子。
export function scan(opts: { budgetMB?: number } = {}): Promise<World> {
  if (!running) {
    running = doScan(opts).finally(() => { running = null; });
    return running;
  }
  if (!queued) {
    queued = running.then(() => {}, () => {}).then(() => { queued = null; return scan(opts); });
  }
  return queued;
}

function safeIso(ts: number) {
  return new Date(Number.isFinite(ts) && Math.abs(ts) < 8.64e15 ? ts : Date.now()).toISOString();
}
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let t: any;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error(msg)), ms); t.unref?.(); }),
  ]).finally(() => clearTimeout(t));
}

async function doScan(opts: { budgetMB?: number } = {}): Promise<World> {
  {
    const s = loadSettings();
    const ignore = s.ignorePaths.map(expandHome);
    const procs = await scanProcs();
    const sources: SourceStatus[] = [];
    let all: Session[] = [];
    let pending = 0;

    // 逐个信源读。某个信源抛错不影响别的，信源页上照实写出来
    const ctx: ScanCtx = { settings: s, procs, budgetBytes: (opts.budgetMB ?? 96) * 1024 * 1024 };
    for (const src of SOURCES) {
      const base = { id: src.id, name: src.name, reads: src.reads(s) };
      if (!s.sources[src.id]) { sources.push({ ...base, ok: false, tag: '已关闭' }); continue; }
      try {
        const r = await withTimeout(Promise.resolve().then(() => src.scan(ctx)), 45000, '扫描超时');
        all = all.concat(r.sessions); pending += r.pending || 0;
        // 全靠通知的信源（notice.only）：信源页上写旁听器的状态，不要求各信源自己写
        const t = src.notice?.only ? noticeTag(src.id) : { ok: r.ok, tag: r.tag };
        sources.push({ ...base, ok: t.ok, tag: t.tag, ...(r.note !== undefined ? { note: r.note } : {}) });
      } catch (e: any) {
        console.error('scan', src.id, e);
        sources.push({ ...base, ok: false, tag: '读取出错', note: clip(String(e?.message || e), 120) });
      }
    }

    // 旁听到的系统通知：把对得上的会话标成等你，读不到会话的应用按通知合成会话
    try { all = applyNotices(all, SOURCES.filter((src) => s.sources[src.id]), s, Date.now()); } catch (e) { console.error('notices', e); }

    // 过滤：临时目录、谛听自己的 AI 会话、没说过话的空会话
    let ignored = 0;
    const kept: Session[] = [];
    for (const se of all) {
      // 谛听自己的数据目录由 isIgnored 按路径边界判断，这里只认内置 AI 的标记（直接 startsWith(DATA) 会把 ~/谛听xxx 误判成自己）
      const own = se.agg.firstPrompt.startsWith('[谛听内置AI]');
      if (own || isIgnored(se.cwd, ignore) || (se.agg.prompts === 0 && se.state !== 'running')) { ignored++; continue; }
      kept.push(se);
    }
    // 只是第一句话截断的标题，换成概括过的显示标题（只影响显示）
    try { applyTitles(kept); } catch (e) { console.error('titles', e); }

    // 归并到项目
    store.loadAll();
    const byRoot = new Map<string, store.Item>();
    for (const it of store.list('project')) if (it.root) byRoot.set(it.root, it);
    const groups = new Map<string, Session[]>();
    for (const se of kept) {
      const { root, worktree } = resolveRoot(se.cwd);
      se.worktree = worktree;
      (groups.get(root) || groups.set(root, []).get(root)!).push(se);
    }
    // 嵌套合并：一个根目录如果在另一个有会话的根目录里面（子仓库、自建的工作区目录），并进外层那个。
    // 不并进主目录，也不并进"装了很多项目的容器目录"（比如 ~/me-code）。
    const roots = [...groups.keys()].sort((a, b) => a.length - b.length);
    const isContainer = (r: string) => r === HOME || (path.dirname(r) === HOME && roots.filter((x) => x.startsWith(r + '/')).length >= 5);
    for (const r of roots) {
      const outer = roots.find((x) => x !== r && r.startsWith(x + '/') && groups.has(x) && !isContainer(x));
      if (!outer) continue;
      const rel = path.relative(outer, r);
      for (const se of groups.get(r)!) { se.worktree ||= rel; groups.get(outer)!.push(se); }
      groups.delete(r);
    }
    const now = Date.now();
    const weekAgo = dayKey(now - 6 * DAY);
    const projects: Project[] = [];
    const seenRoots = new Set<string>();
    for (const [root, list] of groups) {
      seenRoots.add(root);
      let it = byRoot.get(root);
      const firstTs = Math.min(...list.map((x) => x.agg.firstTs || x.lastTs)) || Date.now();
      if (!it) {
        it = store.create('project', { id: 'p' + hash(root, 8), title: projectName(root), root, status: 'active', priority: '', direction: '', next: '', activeSince: safeIso(firstTs) });
        byRoot.set(root, it);
      }
      projects.push(buildProject(it, list, now, weekAgo, s.staleDays));
    }
    // 手工建的项目，或者这段时间没有会话的项目
    for (const it of store.list('project')) {
      if (it.root && seenRoots.has(it.root)) continue;
      projects.push(buildProject(it, [], now, weekAgo, s.staleDays));
    }
    // 停放的项目如果又有了人的新动作，自动恢复
    for (const p of projects) {
      const it = store.get(p.id);
      if (it && p.status === 'parked' && it.parkedAt && p.lastHumanTs > Date.parse(it.parkedAt) + 10 * MIN) {
        store.update(p.id, { status: 'active', activeSince: safeIso(p.lastHumanTs) });
        store.appendLog(p.id, '恢复：检测到新的会话活动');
        p.status = 'active'; p.activeSince = p.lastHumanTs;
        p.stale = false;
      }
    }
    projects.sort((a, b) => b.lastTs - a.lastTs);
    for (const p of projects) for (const se of p.sessions) se.projectId = p.id;
    world = { at: now, ready: true, pendingFiles: pending, sessions: kept, projects, sources, procs, ignored };
    for (const src of SOURCES) { try { src.afterScan?.(); } catch (e) { console.error('afterScan', src.id, e); } }
    for (const fn of listeners) { try { fn(world); } catch (e) { console.error(e); } }
    return world;
  }
}

function buildProject(it: store.Item, list: Session[], now: number, weekAgo: string, staleDays: number): Project {
  list.sort((a, b) => b.lastTs - a.lastTs);
  let lastTs = 0, lastHumanTs = 0, firstTs = 0, cost7 = 0, costAll = 0, waiting = 0, running = 0;
  const agents = new Set<string>(); const wts = new Set<string>();
  for (const se of list) {
    lastTs = Math.max(lastTs, se.lastTs);
    lastHumanTs = Math.max(lastHumanTs, se.agg.lastPromptTs || 0);
    firstTs = firstTs ? Math.min(firstTs, se.agg.firstTs || se.lastTs) : (se.agg.firstTs || se.lastTs);
    costAll += se.agg.cost;
    for (const [d, v] of Object.entries(se.agg.byDay)) if (d >= weekAgo) cost7 += v.cost;
    if (se.state === 'waiting') waiting++;
    if (se.state === 'running') running++;
    agents.add(se.agentLabel);
    if (se.worktree) wts.add(se.worktree);
  }
  const status = (['active', 'parked', 'dropped', 'done'].includes(it.status) ? it.status : 'active') as Project['status'];
  const updatedTs = Date.parse(it.touched || it.created || '') || 0;
  // 用户点过「继续」或恢复过，就从那一刻重新算久未动；否则有会话的项目只看会话。
  const keptTs = Date.parse(it.keptAt || '') || 0;
  const ref = Math.max(lastTs, keptTs, list.length ? 0 : updatedTs);
  return {
    id: it.id, name: it.title, root: it.root || '', status,
    priority: it.priority || '', direction: it.direction || '', next: it.next || '',
    sessions: list, lastTs: ref, lastHumanTs, firstTs,
    activeSince: Date.parse(it.activeSince || it.created || '') || firstTs,
    stale: status === 'active' && running === 0 && now - ref > staleDays * DAY,
    waiting, running, agents: [...agents], worktrees: [...wts], cost7, costAll, manual: !it.root,
  };
}

// ---------- 监听 ----------
let timer: any = null;
let debounce: any = null;
let warmTimer: any = null;
const watchers: fs.FSWatcher[] = [];

export function startWatching() {
  // 节流而不是防抖：会话忙的时候文件一直在变，防抖会一直等不到
  const kick = () => { if (debounce) return; debounce = setTimeout(() => { debounce = null; scan().catch((e) => console.error('scan', e)); }, 1500); };
  // 各信源声明要盯的目录，一有变化就提前收一轮，不用等定时
  for (const src of SOURCES) {
    for (const w of src.watch?.() || []) {
      try {
        const fw = fs.watch(w.dir, { recursive: !!w.recursive }, (_e, f) => { if (!w.filter || w.filter(String(f || ''))) kick(); });
        fw.on('error', () => {}); watchers.push(fw);
      } catch {}
    }
  }
  // 兜底：进程存活和"命令停了多久"需要定时看一眼
  timer = setInterval(() => scan().catch((e) => console.error('scan', e)), 15000);
  // 启动预热：第一轮只读一部分，剩下的分批读完
  let warmRound = 0, prevPending = Infinity;
  const warm = async () => {
    warmTimer = null;
    const w = await scan({ budgetMB: 48 });
    if (w.pendingFiles > 0 && ++warmRound < 20 && w.pendingFiles < prevPending) {
      prevPending = w.pendingFiles;
      warmTimer = setTimeout(() => { warm().catch((e) => console.error('warm', e)); }, 400);
    }
  };
  warm().catch((e) => console.error('warm', e));
}
export function stopWatching() {
  clearInterval(timer); clearTimeout(debounce); clearTimeout(warmTimer); debounce = null; warmTimer = null;
  for (const w of watchers) { try { w.close(); } catch {} }
  watchers.length = 0;
}
