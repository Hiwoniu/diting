// WorkBuddy / CodeBuddy 共用的会话解析。WorkBuddy 桌面版里跑的就是内嵌的 CodeBuddy 命令行（@genie/agent-cli），
// 两边写的是同一套逐行记录：<家目录>/projects/<目录名>/<会话号>.jsonl，家目录 WorkBuddy 是 ~/.workbuddy，CodeBuddy 是 ~/.codebuddy。
// 每行一个对象，带 cwd、sessionId、timestamp（毫秒数，旧版可能是字符串）。用到的 type：
//   message（role user / assistant；content 是数组：input_text / output_text / image_blob_ref）
//   function_call（name、arguments 是 JSON 串、callId）、function_call_result（callId）、reasoning
//   ai-title（aiTitle）、acp-terminal-state（stopReason，这一轮结束的明确标记；5.12 起才有）
//   session-meta、context-usage、file-history-snapshot：程序自己写的，不算活动
// 子 Agent 的记录在 <会话号>/subagents/ 下，只读项目目录第一层的 .jsonl，自然略过。
// WorkBuddy 另有本地会话库 <家目录>/workbuddy.db（sessions 表：标题、改过的标题、删除时间、后台定时任务、未读），只读打开。
import fs from 'node:fs';
import path from 'node:path';
import { DAY, MIN, clip, readCache, writeCache, sqliteQuery, safeStat } from '../util.ts';
import type { Session, Agg } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { ScanCtx, ScanResult, WatchSpec } from './types.ts';
import { readJsonlLines, appRunning, fileKey, missing, virtualRoot } from './common.ts';

// ---------- 单个会话文件 ----------
// open：这一轮开始了还没见到结束标记；last：最后一条有意义的记录是什么（text / call / result / reasoning / end / user）
export type BuddyFile = {
  size: number; mtimeMs: number; offset: number; agg: Agg;
  open: boolean; last: string; calls: string[]; asking: boolean;
};
export function emptyBuddyFile(): BuddyFile {
  return { size: 0, mtimeMs: 0, offset: 0, agg: emptyAgg(), open: false, last: '', calls: [], asking: false };
}

export function tsOf(v: any): number {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : 0;
  if (typeof v === 'string' && v.trim()) { const n = Number(v); if (Number.isFinite(n) && n > 0) return n; const d = Date.parse(v); return Number.isFinite(d) ? d : 0; }
  return 0;
}

// 用户那句话：WorkBuddy 把真正的话包在 <user_query> 里，前面拼着 <system-reminder>（环境、时间、模式说明……）。
// 有多个 <user_query> 时取最后一个；没有就把系统提醒和附图路径这些块剥掉，剩下的算人话
export function userText(content: any): string {
  const raw = typeof content === 'string' ? content
    : Array.isArray(content) ? content.map((c: any) => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join('\n') : '';
  const qs = [...raw.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)];
  let t = qs.length ? qs[qs.length - 1][1] : raw.replace(/<(system-reminder|image_local_path|attached_files)\b[^>]*>[\s\S]*?<\/\1>/g, '');
  t = t.replace(/<query_source>[\s\S]*?<\/query_source>/g, '');
  return t.trim();
}
function queryCount(content: any) {
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const c of content) if (c && typeof c.text === 'string') n += (c.text.match(/<user_query>/g) || []).length;
  return n;
}
function assistantText(content: any): string {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  return content.map((c: any) => (c && (c.type === 'output_text' || c.type === 'text') && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join('\n').trim();
}
function argsOf(a: any): any {
  if (a && typeof a === 'object') return a;
  if (typeof a !== 'string') return {};
  try { const v = JSON.parse(a); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
function briefTool(name: string, input: any) {
  const v = input.command || input.file_path || input.description || input.query || input.pattern || input.url || input.skill || '';
  return v && typeof v === 'string' ? `${name}: ${clip(v, 80)}` : name;
}

export function applyRecord(f: BuddyFile, o: any) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return;
  const agg = f.agg;
  const ts = tsOf(o.timestamp);
  if (typeof o.cwd === 'string' && o.cwd) agg.cwd = o.cwd;
  if (typeof o.sessionId === 'string' && o.sessionId && !agg.sessionIds.includes(o.sessionId)) { agg.sessionIds.push(o.sessionId); if (agg.sessionIds.length > 12) agg.sessionIds.shift(); }
  const touch = () => { if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); if (f.open) agg.turnEndTs = Math.max(agg.turnEndTs, ts); } };
  switch (o.type) {
    case 'ai-title': if (typeof o.aiTitle === 'string' && o.aiTitle.trim()) agg.title = o.aiTitle.trim(); return;
    case 'message': {
      if (o.role === 'user') {
        // 上下文压缩后补的一条（把之前所有的话串在一起）：不是新话
        if (o.logicalParentId || (!o.__codebuddyLocal && queryCount(o.content) > 1)) return;
        const text = userText(o.content);
        if (!text || /^<task-notification\b/.test(text)) { touch(); return; } // 后台任务回报，不是人说的
        // 没带 __codebuddyLocal 的是这一轮里程序替人补发的（重发同一句、回答提问）：和上一句一样就不算
        if (!o.__codebuddyLocal && text === agg.lastPrompt) { touch(); return; }
        noteHumanPrompt(agg, ts, text, true);
        f.open = true; f.last = 'user'; f.calls = []; f.asking = false;
        return;
      }
      if (o.role === 'assistant') {
        const pd = o.providerData && typeof o.providerData === 'object' ? o.providerData : {};
        if (typeof pd.model === 'string' && pd.model) agg.model = pd.model;
        let t = assistantText(o.content);
        // 被停下时这条回复的正文就是 "Interrupted by user"，不是 Agent 说的话
        const err = pd.error && typeof pd.error === 'object' && typeof pd.error.message === 'string' ? pd.error.message : '';
        if (o.status === 'incomplete' && (t === err || /^Interrupted by user$/i.test(t))) t = '';
        noteAgentActivity(agg, ts, t ? [t] : [], '', '');
        if (ts) agg.firstTs ||= ts;
        // 用户按了停止：这条回复写一半，status 是 incomplete，error 里写着 Interrupted by user
        if (o.status === 'incomplete') { agg.interrupted = true; agg.lastStop = 'interrupted'; f.open = false; f.last = 'end'; f.calls = []; agg.pendingTool = ''; return; }
        // 工具都有了结果、又说了一段话：上一个 tool_use 已经不是"停下的原因"了（旧版不写结束标记，原因只能记成未知）
        if (t) { f.last = 'text'; if (!f.calls.length && agg.lastStop === 'tool_use') agg.lastStop = ''; }
      }
      return;
    }
    case 'function_call': {
      const name = typeof o.name === 'string' ? o.name : 'tool';
      const input = argsOf(o.arguments);
      agg.tools++;
      const fp = input.file_path;
      if (typeof fp === 'string' && fp && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name) && !agg.files.includes(fp)) { agg.files.push(fp); if (agg.files.length > 40) agg.files.shift(); }
      noteAgentActivity(agg, ts, [], clip(briefTool(name, input), 120), 'tool_use');
      if (ts) agg.firstTs ||= ts;
      if (typeof o.callId === 'string') { f.calls.push(o.callId); if (f.calls.length > 50) f.calls.shift(); }
      if (name === 'AskUserQuestion') f.asking = true;
      f.last = 'call';
      return;
    }
    case 'function_call_result': {
      if (typeof o.callId === 'string') f.calls = f.calls.filter((c) => c !== o.callId);
      if (!f.calls.length) { agg.pendingTool = ''; agg.pendingToolTs = 0; f.asking = false; }
      touch(); f.last = 'result';
      return;
    }
    case 'reasoning': touch(); f.last = 'reasoning'; return;
    case 'acp-terminal-state': {
      const stop = typeof o.stopReason === 'string' && o.stopReason ? o.stopReason : 'end_turn';
      noteAgentActivity(agg, ts, [], '', stop);
      if (stop !== 'end_turn') agg.interrupted = /cancel|interrupt|abort/i.test(stop);
      f.open = false; f.last = 'end'; f.calls = []; f.asking = false; agg.pendingTool = '';
      return;
    }
    default: return; // session-meta、context-usage、file-history-snapshot 是程序自己写的
  }
}

// 增量读：只读上次之后新写的整行；文件变短了（被重写）就从头来
export function parseBuddyFile(file: string, prev?: BuddyFile): BuddyFile {
  const st = fs.statSync(file);
  let f = prev && prev.offset <= st.size ? prev : emptyBuddyFile();
  const r = readJsonlLines(file, f.offset);
  if (r.reset) { f = emptyBuddyFile(); const again = readJsonlLines(file, 0); r.records = again.records; r.offset = again.offset; }
  for (const o of r.records) { try { applyRecord(f, o); } catch { /* 一行坏数据不影响别的行 */ } }
  f.offset = r.offset; f.size = st.size; f.mtimeMs = st.mtimeMs;
  return f;
}

// ---------- 状态 ----------
// 依据（保守）：
//   有 acp-terminal-state（这一轮结束）或用户按了停止 → 等你
//   这一轮没结束：最后是 Agent 的一段话、且静了 2 分钟以上（旧版不写结束标记）→ 等你
//   在用提问工具问你、程序开着 → 等你
//   程序开着、10 分钟内有写入 → 在跑；停在工具调用上超过 10 分钟、程序还开着 → 等你（多半在等你批准）
//   其余（程序关了、轮次没跑完就停了）→ 关了；超过 staleDays 没动 → 关了
export function buddyState(f: BuddyFile, o: { now: number; appUp: boolean; staleDays: number }): { state: Session['state']; hint: string; since: number } {
  const agg = f.agg;
  const lastTs = agg.lastTs || f.mtimeMs;
  const quiet = o.now - Math.max(lastTs, f.mtimeMs || 0);
  const since = agg.turnEndTs || lastTs;
  if (o.now - lastTs >= o.staleDays * DAY) return { state: 'closed', hint: '', since };
  if (!f.open) {
    if (agg.interrupted) return { state: 'waiting', hint: '这一轮中途停下了', since };
    return { state: 'waiting', hint: '', since };
  }
  if (f.last === 'text' && quiet >= 2 * MIN) return { state: 'waiting', hint: '', since };
  if (f.asking && o.appUp) return { state: 'waiting', hint: '在问你问题，等你回答', since: agg.pendingToolTs || since };
  if (o.appUp && quiet < 10 * MIN) {
    const hint = agg.pendingTool && quiet > 3 * MIN ? `可能在等你批准：${clip(agg.pendingTool, 40)} 已停了 ${Math.round(quiet / MIN)} 分钟` : '';
    return { state: 'running', hint, since: agg.turnStartTs || lastTs };
  }
  if (o.appUp && agg.pendingTool) return { state: 'waiting', hint: `停在工具调用上 ${Math.round(quiet / MIN)} 分钟，可能在等你批准：${clip(agg.pendingTool, 40)}`, since: agg.pendingToolTs || since };
  return { state: 'closed', hint: '这一轮没跑完就停了', since };
}

// ---------- 本地会话库 ----------
export type BuddyMeta = { title?: string; deleted?: boolean; background?: boolean; unread?: number };
export async function readBuddyDb(db: string): Promise<Record<string, BuddyMeta> | null> {
  const rows = await sqliteQuery(db, `select id, title, custom_title, deleted_at, is_background_automation, unread from sessions`);
  if (rows === null) return null;
  const out: Record<string, BuddyMeta> = {};
  for (const r of rows) {
    if (!r || typeof r.id !== 'string') continue;
    const m: BuddyMeta = {};
    const t = (typeof r.custom_title === 'string' && r.custom_title.trim()) || (typeof r.title === 'string' && r.title.trim()) || '';
    if (t) m.title = t;
    if (Number(r.deleted_at) > 0) m.deleted = true; // 云端会话没删时写的是 -1
    if (Number(r.is_background_automation) === 1) m.background = true;
    if (Number(r.unread) > 0) m.unread = Number(r.unread);
    out[r.id] = m;
  }
  return out;
}

// ---------- 扫描 ----------
export type BuddyConf = {
  agent: string; label: string;
  homes: () => string[];       // 家目录（其下有 projects/），可多个
  cacheName: string;
  appPattern: RegExp;          // ps 里认程序在不在
  dbName?: string;             // 家目录下的会话库文件名
};

const CACHE_VERSION = 1;

export function buddyScanner(conf: BuddyConf) {
  let files: Record<string, BuddyFile> = {};
  let loaded = false, dirty = false;
  const metas = new Map<string, { key: string; at: number; val: Record<string, BuddyMeta> | null }>();

  async function metaOf(home: string): Promise<Record<string, BuddyMeta>> {
    if (!conf.dbName) return {};
    const db = path.join(home, conf.dbName);
    if (!fs.existsSync(db)) return {};
    const key = fileKey(db);
    const m = metas.get(db);
    if (m && m.key === key && Date.now() - m.at < MIN) return m.val || {};
    let val: Record<string, BuddyMeta> | null = null;
    try { val = await readBuddyDb(db); } catch {}
    metas.set(db, { key, at: Date.now(), val });
    return val || {};
  }

  async function scan(ctx: ScanCtx, opts: { now?: number; appUp?: boolean } = {}): Promise<ScanResult> {
    if (!loaded) {
      const c = readCache<any>(conf.cacheName, null);
      if (c && c.version === CACHE_VERSION && c.files && typeof c.files === 'object') files = c.files;
      loaded = true;
    }
    const s = ctx.settings;
    const now = opts.now ?? Date.now();
    const homes = conf.homes().filter((h) => fs.existsSync(path.join(h, 'projects')));
    if (!homes.length) return missing('会话', `没有找到 ${conf.homes().map((h) => path.join(h, 'projects')).join('、')}`);
    const cutoff = now - s.scanDays * DAY;
    const appUp = opts.appUp ?? await appRunning(conf.appPattern).catch(() => false);
    const seen = new Set<string>();
    const best = new Map<string, Session>();
    let budget = ctx.budgetBytes > 0 ? ctx.budgetBytes : Infinity;
    let pending = 0, skipped = 0, filesSeen = 0;
    for (const home of homes) {
      const meta = await metaOf(home);
      const root = path.join(home, 'projects');
      let dirs: string[] = [];
      try { dirs = fs.readdirSync(root); } catch { continue; }
      for (const d of dirs) {
        const dir = path.join(root, d);
        let names: string[] = [];
        try { names = fs.readdirSync(dir); } catch { continue; }
        for (const n of names) {
          if (!n.endsWith('.jsonl')) continue;
          const file = path.join(dir, n);
          const st = safeStat(file);
          if (!st || !st.isFile() || st.size === 0 || st.mtimeMs < cutoff) continue;
          filesSeen++; seen.add(file);
          let f = files[file];
          if (!f || f.size !== st.size || f.mtimeMs !== st.mtimeMs) {
            if (budget <= 0) { pending++; if (!f) continue; }
            else {
              try { const before = f ? f.offset : 0; f = files[file] = parseBuddyFile(file, f); budget -= Math.max(0, f.offset - before); dirty = true; } catch { continue; }
            }
          }
          const id = n.slice(0, -'.jsonl'.length);
          const m = meta[id] || {};
          if (m.deleted) { skipped++; continue; }      // 在应用里删掉了
          if (m.background) { skipped++; continue; }   // 定时任务在后台自己跑的
          const agg = f.agg;
          if (!agg.prompts) continue;                  // 开了没说话
          const { state, hint, since } = buddyState(f, { now, appUp, staleDays: s.staleDays });
          const title = m.title || agg.title || clip(agg.firstPrompt, 30) || id.slice(0, 8);
          const se: Session = {
            key: conf.agent + ':' + id, id, agent: conf.agent, agentLabel: conf.label, file,
            cwd: agg.cwd || virtualRoot(conf.label), title: clip(title, 30), state,
            hint: hint || (m.unread ? '有新回复还没看' : ''), since, lastTs: agg.lastTs || st.mtimeMs,
            partial: f.offset < st.size - 1, agg,
          };
          const cur = best.get(se.key);
          if (!cur || se.lastTs > cur.lastTs) best.set(se.key, se);
        }
      }
    }
    for (const k of Object.keys(files)) if (!seen.has(k)) { delete files[k]; dirty = true; }
    const sessions = [...best.values()].sort((a, b) => b.lastTs - a.lastTs);
    if (!filesSeen) return { sessions, ok: true, tag: '已接上 · 最近没有会话' };
    return {
      sessions, ok: true, pending,
      tag: `已接上 · ${sessions.length} 个会话`,
      note: [pending ? `还有 ${pending} 个文件在后台读` : '', skipped ? `另有 ${skipped} 个已删除或后台定时任务的会话已略过` : ''].filter(Boolean).join('；'),
    };
  }

  function afterScan() {
    if (dirty) { writeCache(conf.cacheName, { version: CACHE_VERSION, files }); dirty = false; }
  }

  function watch(): WatchSpec[] {
    return conf.homes().map((h) => path.join(h, 'projects')).filter((d) => fs.existsSync(d))
      .map((dir) => ({ dir, recursive: true, filter: (file: string) => file.endsWith('.jsonl') }));
  }

  // 测试用：清掉内存里的缓存
  function reset() { files = {}; loaded = true; dirty = false; metas.clear(); }

  return { scan, afterScan, watch, reset };
}

// 环境变量里写的家目录（用系统路径分隔符隔开），没写就用默认
export function homesFrom(env: string | undefined, defaults: string[]): string[] {
  const v = (env || '').split(path.delimiter).map((x) => x.trim()).filter(Boolean);
  return v.length ? v.map((x) => path.resolve(x)) : defaults;
}
