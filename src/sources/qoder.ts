// Qoder / Qoder CN（阿里，com.qoder.app / com.qodercn.app）：两个应用同一套格式，一个信源读两份，agentLabel 区分。
// 会话正文：~/.qoder(-cn)/projects/<目录名>/<会话号>.jsonl，逐行记录，和 Claude Code 几乎一样
//   （user / assistant，assistant 带 stop_reason；另有 runtime-config、workspace-directories、active-leaf 等程序记录）。
// 标题、归档、删除、未读、正在跑的轮次：~/Library/Application Support/com.qoder(cn).app.stable/main.sqlite
//   的 chat_sessions 和 chat_session_active_turns。只读：sqliteQuery 用 immutable 或快照方式打开。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, readCache, writeCache, sqliteQuery, safeStat } from '../util.ts';
import type { Session, Agg } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, WatchSpec } from './types.ts';
import { fileKey, missing, psAll, psMatch, readJsonlLines } from './common.ts';

// ---------- 两个应用 ----------
export type QoderVariant = { label: string; home: string; support: string; scheme: string; proc: RegExp };
const HOME = os.homedir();
export function qoderVariants(): QoderVariant[] {
  const env = process.env;
  return [
    {
      label: 'Qoder', scheme: 'qoder',
      home: env.DITING_QODER_HOME || path.join(HOME, '.qoder'),
      support: env.DITING_QODER_SUPPORT || path.join(HOME, 'Library', 'Application Support', 'com.qoder.app.stable'),
      proc: /\/Qoder\.app\/Contents\/MacOS\/Qoder(\s|$)/,
    },
    {
      label: 'Qoder CN', scheme: 'qoder-cn',
      home: env.DITING_QODER_CN_HOME || path.join(HOME, '.qoder-cn'),
      support: env.DITING_QODER_CN_SUPPORT || path.join(HOME, 'Library', 'Application Support', 'com.qodercn.app.stable'),
      proc: /\/Qoder CN\.app\/Contents\/MacOS\/Qoder CN(\s|$)/,
    },
  ];
}
const projectsDir = (v: QoderVariant) => path.join(v.home, 'projects');
const mainDb = (v: QoderVariant) => path.join(v.support, 'main.sqlite');

// ---------- 逐行解析（增量） ----------
// open：这一轮还没结束（人发了话，Agent 还没给出 end_turn / stop_sequence）
export type QoderFile = { size: number; mtimeMs: number; offset: number; agg: Agg; open: boolean };
const newFile = (): QoderFile => ({ size: 0, mtimeMs: 0, offset: 0, agg: emptyAgg(), open: false });

function isNoise(t: string) {
  const s = t.trimStart();
  return s === '' || s.startsWith('<command-') || s.startsWith('<local-command') || s.startsWith('<system-reminder') ||
    s.startsWith('<task-notification') || s.startsWith('Caveat:') || s.startsWith('[Request interrupted');
}
function userText(o: any): { text: string; toolResult: boolean } {
  const c = o.message?.content;
  if (typeof c === 'string') return { text: c, toolResult: false };
  let text = '', toolResult = false;
  for (const b of Array.isArray(c) ? c : []) {
    if (b?.type === 'text' && typeof b.text === 'string') text += (text ? '\n' : '') + b.text;
    else if (b?.type === 'tool_result') toolResult = true;
  }
  return { text, toolResult };
}
function briefTool(name: string, input: any) {
  if (name === 'AskUserQuestion') return 'AskUserQuestion: 在问你问题';
  if (!input || typeof input !== 'object') return String(name || '');
  const v = input.command || input.file_path || input.description || input.pattern || input.url || input.prompt || '';
  return v && typeof v === 'string' ? `${name}: ${clip(v, 80)}` : String(name || '');
}
const ENDS = new Set(['end_turn', 'stop_sequence', 'max_tokens']);

export function applyQoder(f: QoderFile, o: any) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return;
  const agg = f.agg;
  if (typeof o.sessionId === 'string' && o.sessionId && !agg.sessionIds.includes(o.sessionId)) { agg.sessionIds.push(o.sessionId); if (agg.sessionIds.length > 12) agg.sessionIds.shift(); }
  if (typeof o.cwd === 'string' && o.cwd) agg.cwd = o.cwd;
  if (typeof o.gitBranch === 'string' && o.gitBranch && o.gitBranch !== 'HEAD') agg.branch = o.gitBranch;
  if (typeof o.entrypoint === 'string' && o.entrypoint) agg.entrypoint = o.entrypoint;
  const ts = (typeof o.timestamp === 'string' && Date.parse(o.timestamp)) || 0;
  switch (o.type) {
    case 'workspace-directories':
      if (!agg.cwd && Array.isArray(o.directories) && typeof o.directories[0] === 'string') agg.cwd = o.directories[0];
      return;
    case 'runtime-config': if (typeof o.model === 'string' && o.model) agg.model = o.model; return;
    case 'custom-title': case 'ai-title':
      if (typeof o.customTitle === 'string' && o.customTitle) agg.title = o.customTitle;
      else if (typeof o.title === 'string' && o.title) agg.title = o.title;
      return;
    case 'user': {
      // 压缩上下文时程序写进来的摘要、技能说明等，不是人说的话
      if (o.isSidechain || o.isCompactSummary || o.isVisibleInTranscriptOnly) return;
      const { text, toolResult } = userText(o);
      if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); }
      if (toolResult) { agg.pendingTool = ''; agg.pendingToolTs = 0; if (ts) agg.turnEndTs = Math.max(agg.turnEndTs, ts); return; }
      if (text.includes('[Request interrupted')) { agg.interrupted = true; agg.lastStop = 'interrupted'; f.open = false; return; }
      if (o.isMeta) return;
      const said = typeof o.humanInput?.text === 'string' && o.humanInput.text.trim() ? o.humanInput.text : text;
      if (isNoise(said)) return;
      noteHumanPrompt(agg, ts, said, !o.origin || o.origin?.kind === 'human');
      f.open = true;
      return;
    }
    case 'assistant': {
      if (o.isSidechain) return;
      if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); }
      const msg = o.message && typeof o.message === 'object' ? o.message : {};
      if (typeof msg.model === 'string' && msg.model) agg.model = msg.model;
      const texts: string[] = [];
      let tool = '';
      for (const b of Array.isArray(msg.content) ? msg.content : []) {
        if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) texts.push(b.text);
        else if (b?.type === 'tool_use') {
          tool = briefTool(b.name, b.input); agg.tools++;
          const fp = b.input?.file_path;
          if (typeof fp === 'string' && fp && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name) && !agg.files.includes(fp)) { agg.files.push(fp); if (agg.files.length > 40) agg.files.shift(); }
        }
      }
      const stop = typeof msg.stop_reason === 'string' ? msg.stop_reason : '';
      noteAgentActivity(agg, ts, texts, tool, stop);
      if (ENDS.has(stop)) { f.open = false; agg.pendingTool = ''; agg.pendingToolTs = 0; }
      return;
    }
    default: return;
  }
}

// ---------- 缓存 ----------
const CACHE_NAME = 'scan-qoder.json';
const VERSION = 2; // 2：多了对话记录 agg.log
let files: Record<string, QoderFile> = {};
let loaded = false, dirty = false;
function loadCache() {
  if (loaded) return;
  const c = readCache<any>(CACHE_NAME, null);
  if (c && c.version === VERSION && c.files && typeof c.files === 'object') files = c.files;
  loaded = true;
}
export function saveQoderCache() { if (dirty) { writeCache(CACHE_NAME, { version: VERSION, files }); dirty = false; } }
export function resetQoderCache() { files = {}; loaded = true; dirty = false; }

// ---------- 应用库：标题、归档、正在跑的轮次 ----------
export type QoderMeta = { title: string; cwd: string; archived: boolean; deleted: boolean; unread: boolean; kind: string; active: boolean; updated: number };
const metaMemo = new Map<string, { key: string; at: number; val: Map<string, QoderMeta> | null }>();
export async function readQoderMeta(db: string): Promise<Map<string, QoderMeta> | null> {
  if (!fs.existsSync(db)) return null;
  const key = fileKey(db);
  const m = metaMemo.get(db);
  if (m && m.key === key && Date.now() - m.at < MIN) return m.val;
  let rows = await sqliteQuery(db, `select s.session_id, s.title, s.cwd, s.archived, s.unread, s.deleted_at, s.session_kind, s.updated_at,
    (a.session_id is not null) as active from chat_sessions s left join chat_session_active_turns a on a.session_id = s.session_id`);
  // 老版本没有 active_turns 表：退一步只读会话表
  if (rows === null) rows = await sqliteQuery(db, `select session_id, title, cwd, archived, unread, deleted_at, session_kind, updated_at, 0 as active from chat_sessions`);
  let val: Map<string, QoderMeta> | null = null;
  if (rows) {
    val = new Map();
    for (const r of rows) {
      if (!r || typeof r.session_id !== 'string') continue;
      val.set(r.session_id, {
        title: typeof r.title === 'string' ? r.title.trim() : '', cwd: typeof r.cwd === 'string' ? r.cwd : '',
        archived: Number(r.archived) === 1, deleted: r.deleted_at !== null && r.deleted_at !== undefined && r.deleted_at !== '',
        unread: Number(r.unread) === 1, kind: typeof r.session_kind === 'string' ? r.session_kind : 'standard',
        active: Number(r.active) === 1, updated: Number(r.updated_at) || 0,
      });
    }
  }
  metaMemo.set(db, { key, at: Date.now(), val });
  return val;
}

// ---------- 进程 ----------
export async function qoderRunning(vs: QoderVariant[]): Promise<Record<string, boolean>> {
  const ps = await psAll();
  const out: Record<string, boolean> = {};
  for (const v of vs) out[v.label] = psMatch(ps, v.proc);
  return out;
}

// ---------- 状态 ----------
// 有依据才判：
// - 应用库里有"正在跑的轮次"、应用开着、文件 30 分钟内有写入 → running；没有这张表时，轮次没结束且 2 分钟内有写入也算
// - Agent 给了 end_turn / stop_sequence（这一轮结束）或被打断，且没超过 staleDays → waiting
// - 轮次没结束、但最后一个工具是 AskUserQuestion（在问你问题）且应用开着 → waiting
// - 其余（应用关了、半路停下、太久没动）→ closed
export function qoderState(f: QoderFile, meta: QoderMeta | undefined, running: boolean, mtimeMs: number, s: Settings, now = Date.now()) {
  const agg = f.agg;
  const lastTs = agg.lastTs || mtimeMs;
  const fresh = now - mtimeMs;
  let state: Session['state'] = 'closed', hint = '';
  const asking = /^AskUserQuestion/.test(agg.pendingTool);
  if (running && f.open && !asking && ((meta?.active && fresh < 30 * MIN) || fresh < 2 * MIN)) {
    state = 'running';
    if (agg.pendingTool && fresh > 3 * MIN) hint = `可能在等授权：${clip(agg.pendingTool, 40)} 已停了 ${Math.round(fresh / MIN)} 分钟`;
  } else if (now - lastTs < s.staleDays * DAY && agg.prompts > 0 && (!f.open || agg.interrupted || (asking && running))) {
    state = 'waiting';
    if (asking && f.open) hint = '它在问你问题，等你回答';
    else if (agg.interrupted) hint = '这一轮被打断了';
    else if (meta?.unread) hint = '有新回复还没看';
  }
  const since = state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs);
  return { state, hint, since, lastTs };
}

// ---------- 扫描 ----------
export type QoderScan = { sessions: Session[]; pending: number; filesSeen: number; found: string[]; notes: string[] };
export async function scanQoder(s: Settings, opts: { variants?: QoderVariant[]; running?: Record<string, boolean>; now?: number; budgetBytes?: number } = {}): Promise<QoderScan> {
  loadCache();
  const vs = opts.variants || qoderVariants();
  const now = opts.now ?? Date.now();
  const cutoff = now - s.scanDays * DAY;
  const running = opts.running || await qoderRunning(vs);
  let budget = opts.budgetBytes ?? 96 * 1024 * 1024;
  const out: QoderScan = { sessions: [], pending: 0, filesSeen: 0, found: [], notes: [] };
  const seen = new Set<string>();
  for (const v of vs) {
    const root = projectsDir(v);
    let dirs: string[] = [];
    try { dirs = fs.readdirSync(root); } catch { continue; }
    out.found.push(v.label);
    const list: { file: string; size: number; mtimeMs: number }[] = [];
    for (const d of dirs) {
      let names: string[] = [];
      try { names = fs.readdirSync(path.join(root, d)); } catch { continue; }
      for (const n of names) {
        if (!n.endsWith('.jsonl')) continue;
        const file = path.join(root, d, n);
        const st = safeStat(file);
        if (!st || !st.isFile() || st.mtimeMs < cutoff) continue;
        list.push({ file, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const meta = await readQoderMeta(mainDb(v));
    if (meta === null && fs.existsSync(mainDb(v))) out.notes.push(`${v.label} 的应用库没读出来，标题用第一句话`);
    for (const it of list) {
      seen.add(it.file);
      out.filesSeen++;
      let f = files[it.file];
      if (!f || it.size < f.offset) { f = files[it.file] = newFile(); dirty = true; }
      if (f.offset < it.size) {
        if (budget > 0) {
          const r = readJsonlLines(it.file, f.offset);
          if (r.reset) { f = files[it.file] = newFile(); }
          for (const o of r.records) { try { applyQoder(f, o); } catch { /* 一行坏数据不影响别的行 */ } }
          budget -= r.offset - f.offset;
          f.offset = r.offset; dirty = true;
        }
        if (budget <= 0 && f.offset < it.size - 1) out.pending++;
      }
      f.size = it.size; f.mtimeMs = it.mtimeMs;
      const id = path.basename(it.file, '.jsonl');
      const m = meta?.get(id);
      if (m && (m.archived || m.deleted || m.kind !== 'standard')) continue; // 归档、删除的，侧边小对话和定时任务跑出来的不进队列
      if (!f.agg.prompts) continue; // 还没说过话
      const st = qoderState(f, m, !!running[v.label], it.mtimeMs, s, now);
      const agg = f.agg;
      if (m?.title) agg.title = m.title;
      out.sessions.push({
        key: 'qoder:' + id, id, agent: 'qoder', agentLabel: v.label, file: it.file,
        cwd: m?.cwd || agg.cwd || '', title: clip(m?.title || agg.title || agg.firstPrompt, 30) || id.slice(0, 8),
        state: st.state, hint: st.hint, since: st.since, lastTs: st.lastTs,
        entrypoint: agg.entrypoint || undefined, origin: v.label, partial: f.offset < it.size - 1, agg,
      });
    }
  }
  for (const k of Object.keys(files)) if (!seen.has(k)) { delete files[k]; dirty = true; }
  return out;
}

// ---------- 信源 ----------
const okId = (id: string) => /^[A-Za-z0-9_-]{1,128}$/.test(id);
const variantOf = (label: string) => qoderVariants().find((v) => v.label === label) || qoderVariants()[1];

const source: AgentSource = {
  id: 'qoder', name: 'Qoder',
  reads: () => '读 Qoder / Qoder CN 的会话记录文件和应用库（标题、归档）',
  scan: async (ctx) => {
    const c = await scanQoder(ctx.settings, { budgetBytes: ctx.budgetBytes });
    if (!c.found.length) return missing('Qoder 的会话目录');
    const notes = [...c.notes];
    if (c.pending) notes.push(`还有 ${c.pending} 个文件在后台读`);
    return {
      sessions: c.sessions, pending: c.pending, ok: true,
      tag: `已接上 · ${c.found.join('、')} · ${c.sessions.length} 个会话`, note: notes.join('；'),
    };
  },
  watch: () => {
    const out: WatchSpec[] = [];
    for (const v of qoderVariants()) {
      // 没有会话目录（比如国际版没用过）就不盯它的应用库
      if (!fs.existsSync(projectsDir(v))) continue;
      out.push({ dir: projectsDir(v), recursive: true, filter: (f) => f.endsWith('.jsonl') });
      if (fs.existsSync(v.support)) out.push({ dir: v.support, filter: (f) => /^main\.sqlite/.test(path.basename(f)) });
    }
    return out;
  },
  afterScan: saveQoderCache,
  open: {
    app: (se) => variantOf(se.agentLabel).label,
    // 应用自己注册的直达链接：<scheme>://chat/open?sessionId=<会话号>（Info.plist 里的 URL scheme + 应用内的链接解析）
    link: (se) => (okId(se.id) ? `${variantOf(se.agentLabel).scheme}://chat/open?sessionId=${se.id}` : ''),
  },
  notice: { bundles: ['com.qoder.app', 'com.qodercn.app'], names: ['Qoder', 'Qoder CN'] },
};
export default source;
