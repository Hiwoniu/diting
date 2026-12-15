// Kiro（亚马逊，dev.kiro.desktop）：读 ~/.kiro/sessions/<工作区哈希>/sess_<编号>/ 下的会话。全部只读。
// session.json：标题、模式、工作目录、创建 / 修改时间、状态（in_progress / waiting_on_user / completed / idle / failed）；
// messages.jsonl：逐行 {id, timestamp, payload:{type…}}，type 有 user / assistant / tool_call / tool_result / turn_start / turn_end（带 stopReason）/ session_start。
// 格式取自 Kiro 自带扩展里的校验定义（kiro.kiro-agent/dist/extension.js）。messages.jsonl 按偏移增量读，解析结果缓存到磁盘。
// Kiro Crew（kirocrew-desktop）本机只有空的索引库，没有会话记录，暂不接。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, readCache, writeCache, safeStat } from '../util.ts';
import type { Session, Agg } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource } from './types.ts';
import { appRunning, missing, readJsonlLines, virtualRoot } from './common.ts';

// 数据根目录：环境变量 DITING_KIRO_HOME 可覆盖（测试指到造的样例目录）
export const kiroHome = () => process.env.DITING_KIRO_HOME || path.join(os.homedir(), '.kiro');

// 一条会话读出来的状态。offset 之前的 messages.jsonl 已经并进 agg
export type KiroFile = {
  metaMtime: number; size: number; mtimeMs: number; offset: number;
  meta: { id: string; title: string; mode: string; cwd: string; created: number; modified: number; status: string; parent: string };
  agg: Agg;
  openTurn: boolean;      // 有 turn_start 还没等到 turn_end
  lastKind: string;       // 最后一条有意义的记录：user / agent / tool
  awaiting: string;       // 等你批准的工具
  pendingId: string;      // 发出去还没结果的工具调用编号
  fromStart: boolean;     // 第一句话来自 session_start（后面同样内容的 user 不重复算）
  recognized: number;
};

const EDIT_KINDS = new Set(['edit', 'delete', 'move']);
const EDIT_ACTIONS = new Set(['editCode', 'append', 'delete', 'createArtifact', 'code']);
// 扩展自己插进对话的系统通知，不是人说的话
const NOTIFY = /^\s*\[notification\/(info|success|warning|error)\]/;

function str(v: any) { return typeof v === 'string' ? v : ''; }

export function readMeta(dir: string): KiroFile['meta'] | null {
  let o: any;
  try { o = JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8')); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const ws = Array.isArray(o.workspacePaths) ? o.workspacePaths : Array.isArray(o.rootPaths) ? o.rootPaths : [];
  return {
    id: str(o.id) || path.basename(dir), title: str(o.title), mode: str(o.agentMode),
    cwd: str(ws.find((p: any) => typeof p === 'string' && p.startsWith('/'))),
    created: Date.parse(str(o.createdAt)) || 0, modified: Date.parse(str(o.lastModifiedAt)) || 0,
    status: str(o.status), parent: str(o.parentSessionId),
  };
}

export function newKiroFile(meta: KiroFile['meta'], metaMtime = 0): KiroFile {
  return { metaMtime, size: 0, mtimeMs: 0, offset: 0, meta, agg: emptyAgg(), openTurn: false, lastKind: '', awaiting: '', pendingId: '', fromStart: false, recognized: 0 };
}

function touch(agg: Agg, ts: number) { if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); } }

// 把一条 messages.jsonl 记录并进状态
export function kiroLine(kf: KiroFile, o: any) {
  const p = o && typeof o.payload === 'object' && o.payload ? o.payload : null;
  if (!p) return;
  const agg = kf.agg;
  const ts = Date.parse(str(o.timestamp)) || 0;
  switch (p.type) {
    case 'session_start': {
      const t = str(p.content).trim();
      if (t && agg.prompts === 0) { noteHumanPrompt(agg, ts, t, !p.backgroundExecution); kf.fromStart = true; kf.lastKind = 'user'; }
      kf.recognized++; break;
    }
    case 'user': {
      const t = str(p.content).trim();
      kf.recognized++;
      if (!t || NOTIFY.test(t)) { touch(agg, ts); break; }
      if (kf.fromStart && agg.prompts === 1 && clip(t, 2000) === agg.lastPrompt) { kf.fromStart = false; break; }
      kf.fromStart = false;
      // 钩子触发的不算人说话
      noteHumanPrompt(agg, ts, t, p.source !== 'hook');
      kf.lastKind = 'user'; kf.awaiting = ''; kf.pendingId = '';
      break;
    }
    case 'turn_start': kf.openTurn = true; kf.recognized++; touch(agg, ts); break;
    case 'assistant': {
      const t = str(p.content).trim();
      if (t && p.operationType !== 'Reasoning') { noteAgentActivity(agg, ts, [t], '', ''); kf.lastKind = 'agent'; }
      else touch(agg, ts);
      break;
    }
    case 'tool_call': {
      const id = str(p.toolCallId);
      const name = clip(str(p.title) || str(p.toolName) || '工具', 40);
      if (id !== kf.pendingId) { agg.tools++; noteAgentActivity(agg, ts, [], name, 'tool_use'); }
      else touch(agg, ts);
      kf.pendingId = id; kf.lastKind = 'tool';
      if (p.status === 'awaiting_approval') { kf.awaiting = name; agg.pendingTool = '等你批准：' + name; agg.pendingToolTs = ts; }
      else if (['completed', 'failed', 'denied'].includes(p.status)) { kf.awaiting = ''; agg.pendingTool = ''; kf.pendingId = ''; }
      else kf.awaiting = '';
      const fp = str(p.filePath);
      if (fp && (EDIT_KINDS.has(p.kind) || EDIT_ACTIONS.has(p.actionType)) && !agg.files.includes(fp)) { agg.files.push(fp); if (agg.files.length > 30) agg.files.shift(); }
      break;
    }
    case 'tool_result':
      if (!kf.pendingId || str(p.toolCallId) === kf.pendingId) { agg.pendingTool = ''; kf.pendingId = ''; kf.awaiting = ''; }
      if (ts) agg.turnEndTs = Math.max(agg.turnEndTs, ts);
      touch(agg, ts); kf.lastKind = 'tool';
      break;
    case 'turn_end': {
      const stop = str(p.stopReason) || 'end_turn';
      kf.openTurn = false; kf.recognized++; kf.awaiting = ''; kf.pendingId = ''; agg.pendingTool = '';
      noteAgentActivity(agg, ts, [], '', stop);
      if (stop === 'cancelled') agg.interrupted = true;
      kf.lastKind = 'agent';
      break;
    }
    default: touch(agg, ts);
  }
}

// 增量读 messages.jsonl：变长了只读新增的部分，变短了（被重写）从头来
export function refreshKiro(dir: string, old: KiroFile | undefined): KiroFile | null {
  const metaSt = safeStat(path.join(dir, 'session.json'));
  if (!metaSt) return null;
  let kf = old;
  if (!kf || kf.metaMtime !== metaSt.mtimeMs) {
    const meta = readMeta(dir);
    if (!meta) return null;
    if (kf) { kf.meta = meta; kf.metaMtime = metaSt.mtimeMs; } else kf = newKiroFile(meta, metaSt.mtimeMs);
  }
  const file = path.join(dir, 'messages.jsonl');
  const st = safeStat(file);
  if (!st) { if (kf.size) kf = newKiroFile(kf.meta, kf.metaMtime); return kf; }
  if (st.size === kf.size && st.mtimeMs === kf.mtimeMs) return kf;
  if (st.size < kf.offset) kf = newKiroFile(kf.meta, kf.metaMtime);
  const r = readJsonlLines(file, kf.offset);
  if (r.reset) kf = newKiroFile(kf.meta, kf.metaMtime);
  for (const o of r.records) { try { kiroLine(kf, o); } catch { /* 一行坏数据不影响别的行 */ } }
  kf.offset = r.offset; kf.size = st.size; kf.mtimeMs = st.mtimeMs;
  return kf;
}

// 判状态：明确的轮次结束 / 等你批准 / Kiro 自己标的 waiting_on_user → 等你；轮次没结束、Kiro 在跑、最近有写入 → 在跑
export function kiroSession(dir: string, kf: KiroFile, s: Settings, running: boolean, now = Date.now()): Session | null {
  const agg = kf.agg, m = kf.meta;
  if (m.parent) return null; // 子会话，父会话里已经有了
  if (agg.prompts === 0) return null; // 新建了还没开口
  const lastTs = agg.lastTs || m.modified || m.created;
  if (!lastTs || lastTs < now - s.scanDays * DAY) return null;
  const fresh = now - Math.max(kf.mtimeMs || 0, lastTs);
  const live = now - lastTs < s.staleDays * DAY;
  let state: Session['state'] = 'closed';
  let hint = '';
  if (kf.awaiting && live) { state = 'waiting'; hint = '等你批准：' + kf.awaiting; }
  else if (kf.openTurn || m.status === 'in_progress') {
    if (running && fresh < 10 * MIN) state = 'running';
    else if (live && m.status === 'waiting_on_user') state = 'waiting';
  } else if (live) {
    if ((agg.lastStop && agg.lastStop !== 'tool_use') || m.status === 'waiting_on_user' || m.status === 'completed' || m.status === 'failed') state = 'waiting';
    // 没有轮次标记的老格式：最后是 Agent 说话、且静止了两分钟以上才算停下
    else if (kf.lastKind === 'agent' && fresh > 2 * MIN) state = 'waiting';
    else if (running && fresh < 10 * MIN) state = 'running';
    if (state === 'waiting' && agg.interrupted) hint = '上一轮被中断了';
    if (state === 'waiting' && m.status === 'failed') hint = '上一轮出错停下了';
  }
  agg.cwd ||= m.cwd;
  agg.sessionIds = [m.id];
  const title = m.title && !/^new session$/i.test(m.title.trim()) ? m.title : '';
  agg.title = title;
  agg.entrypoint = m.mode;
  return {
    key: 'kiro:' + m.id, id: m.id, agent: 'kiro', agentLabel: 'Kiro', file: path.join(dir, 'messages.jsonl'),
    cwd: m.cwd || virtualRoot('Kiro'), title: clip(title || agg.firstPrompt, 30) || m.id.slice(0, 13), state, hint,
    since: state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs), lastTs,
    entrypoint: m.mode, origin: 'Kiro', agg,
  };
}

// ---------- 扫描 ----------
const CACHE_NAME = 'scan-kiro.json';
const CACHE_VERSION = 2; // 2：多了对话记录 agg.log
let files: Record<string, KiroFile> = {};
let loaded = false;
let dirty = false;

// sessions/<工作区哈希>/sess_*/ 里有 session.json 的目录；修改时间早于 cutoff 的跳过
export function listSessionDirs(home: string, cutoff: number): string[] {
  const out: string[] = [];
  const base = path.join(home, 'sessions');
  let buckets: string[] = [];
  try { buckets = fs.readdirSync(base); } catch { return out; }
  for (const b of buckets) {
    if (b.startsWith('.')) continue;
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(base, b)); } catch { continue; }
    for (const n of names) {
      if (!n.startsWith('sess_')) continue;
      const dir = path.join(base, b, n);
      const a = safeStat(path.join(dir, 'session.json')), c = safeStat(path.join(dir, 'messages.jsonl'));
      if (!a) continue;
      if (Math.max(a.mtimeMs, c?.mtimeMs || 0) < cutoff) continue;
      out.push(dir);
    }
  }
  return out;
}

export async function scanKiro(s: Settings, opts: { home?: string; running?: boolean; now?: number; cache?: boolean } = {}) {
  const home = opts.home || kiroHome();
  const useCache = opts.cache !== false;
  if (useCache && !loaded) {
    const c = readCache<any>(CACHE_NAME, null);
    if (c && c.version === CACHE_VERSION && c.files) files = c.files;
    loaded = true;
  }
  if (!fs.existsSync(path.join(home, 'sessions'))) return { sessions: [] as Session[], found: false, dirs: 0 };
  const now = opts.now ?? Date.now();
  const dirs = listSessionDirs(home, now - s.scanDays * DAY);
  const seen = new Set<string>();
  const sessions: Session[] = [];
  const store = useCache ? files : {};
  const got: [string, KiroFile][] = [];
  for (const dir of dirs) {
    seen.add(dir);
    const old = store[dir];
    const before = old ? `${old.metaMtime}:${old.size}:${old.mtimeMs}` : '';
    const kf = refreshKiro(dir, old);
    if (!kf) { if (old) { delete store[dir]; dirty = true; } continue; }
    if (`${kf.metaMtime}:${kf.size}:${kf.mtimeMs}` !== before) { store[dir] = kf; dirty = true; }
    got.push([dir, kf]);
  }
  // 看进程要起 ps（本机要几秒），只有十分钟内有动静、轮次又没结束的会话才需要
  const need = got.some(([, kf]) => now - Math.max(kf.mtimeMs, kf.agg.lastTs) < 10 * MIN && (kf.openTurn || kf.meta.status === 'in_progress' || kf.lastKind !== 'agent'));
  const running = opts.running ?? (need ? await appRunning(/Kiro\.app\/Contents\/MacOS\/Kiro(\s|$)/) : false);
  for (const [dir, kf] of got) {
    const se = kiroSession(dir, kf, s, running, now);
    if (se) sessions.push(se);
  }
  if (useCache) for (const k of Object.keys(files)) if (!seen.has(k)) { delete files[k]; dirty = true; }
  sessions.sort((a, b) => b.lastTs - a.lastTs);
  return { sessions, found: true, dirs: dirs.length };
}

function saveCache() {
  if (!dirty) return;
  writeCache(CACHE_NAME, { version: CACHE_VERSION, files });
  dirty = false;
}

const source: AgentSource = {
  id: 'kiro', name: 'Kiro',
  reads: () => '读 ~/.kiro/sessions 里的会话记录和进程',
  scan: async (ctx) => {
    const r = await scanKiro(ctx.settings);
    if (!r.found) return missing('（没装 Kiro 或还没开过会话）');
    return { sessions: r.sessions, ok: true, tag: `已接上 · ${r.sessions.length} 个会话`, note: r.dirs > r.sessions.length ? `另有 ${r.dirs - r.sessions.length} 个空会话或子会话已略过` : '' };
  },
  afterScan: saveCache,
  watch: () => {
    const dir = path.join(kiroHome(), 'sessions');
    return fs.existsSync(dir) ? [{ dir, recursive: true, filter: (f: string) => /session\.json$|messages\.jsonl$/.test(f) }] : [];
  },
  // Kiro 注册了 kiro:// 链接，但只用于登录回调，没有打开某条会话的入口
  open: { app: () => 'Kiro', appName: 'Kiro' },
  notice: { bundles: ['dev.kiro.desktop'], names: ['Kiro'] },
};
export default source;
