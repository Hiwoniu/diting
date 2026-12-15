// Codex、OpenCode、Cursor 命令行：全部只读。
import fs from 'node:fs';
import path from 'node:path';
import { SRC } from '../config.ts';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, dayKey, readCache, writeCache, run, sqliteQuery, safeStat } from '../util.ts';
import type { Session, Agg } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';

// ---------- 进程 ----------
export type Procs = { codex: boolean; opencode: boolean; cursor: boolean; list: string[] };
export async function scanProcs(): Promise<Procs> {
  const r = await run('/bin/ps', ['-axo', 'pid=,command='], { timeout: 8000 });
  const p: Procs = { codex: false, opencode: false, cursor: false, list: [] };
  if (!r.ok) return p;
  for (const line of r.stdout.split('\n')) {
    if (/codex(\s|$)|CodexCLI|codex-cli/.test(line) && /app-server|codex exec|\/codex(\s|$)/.test(line)) p.codex = true;
    if (/\/opencode(\s|$)|opencode serve/.test(line)) p.opencode = true;
    if (/cursor-agent/.test(line)) p.cursor = true;
  }
  return p;
}

// ---------- Codex ----------
type CodexFile = { size: number; mtimeMs: number; agg: Agg; meta: any; openTurn: boolean; recognized: number };
let codexFiles: Record<string, CodexFile> = {};
let codexLoaded = false;
let codexDirty = false;
const CODEX_CACHE = 'scan-codex.json';
const CODEX_VERSION = 5;

function walk(dir: string, out: string[], cutoff: number) {
  let ents: fs.Dirent[] = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, cutoff);
    else if (e.name.endsWith('.jsonl')) { const st = safeStat(p); if (st && st.mtimeMs >= cutoff) out.push(p); }
  }
}

function codexText(content: any): string {
  let t = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c?.text || '').filter(Boolean).join('\n') : '';
  // Codex 桌面版会在前面拼上"提到的文件"等上下文，真正的话在这个标题后面
  const m = [...t.matchAll(/## My request(?: for Codex)?:/g)].pop();
  if (m) t = t.slice(m.index! + m[0].length);
  else if (/^\s*# Files mentioned/.test(t)) t = t.split('\n').filter((l) => l.trim() && !/^(#|Image attachment:|Distinguish instructions)/.test(l.trim())).join('\n');
  return t.replace(/\[(@[^\]]+)\]\([a-z]+:\/\/[^)]*\)/g, '$1').trim();
}

export function parseCodex(file: string): CodexFile {
  const st = fs.statSync(file);
  const cf: CodexFile = { size: st.size, mtimeMs: st.mtimeMs, agg: emptyAgg(), meta: {}, openTurn: false, recognized: 0 };
  const agg = cf.agg;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return cf; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    // 基础指令和工具清单很大，用不上，直接跳过
    if (line.length > 20000 && (line.includes('"additional_tools"') || line.includes('"base_instructions"') && !line.includes('"session_meta"'))) continue;
    let o: any; try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
    try { codexLine(cf, o); } catch { /* 一行坏数据不影响别的行 */ }
  }
  return cf;
}

// 只有真实的对话事件才算"有人在用"。token_count、thread_settings_applied、turn_context、session_meta 这类
// 是程序自己写的：ChatGPT 打开旧线程时会补一条 thread_settings_applied，不能把一个 20 天没动的会话算成今天活跃。
function touch(agg: Agg, ts: number) {
  if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); }
}

function codexLine(cf: CodexFile, o: any) {
  const agg = cf.agg;
  {
    const ts = (typeof o.timestamp === 'string' && Date.parse(o.timestamp)) || 0;
    if (ts) agg.firstTs ||= ts;
    const p = o.payload && typeof o.payload === 'object' ? o.payload : {};
    if (o.type === 'session_meta') {
      cf.meta = { id: p.id || p.session_id, cwd: p.cwd, originator: p.originator, source: typeof p.source === 'string' ? p.source : JSON.stringify(p.source || ''), version: p.cli_version };
      if (typeof p.cwd === 'string' && p.cwd) agg.cwd = p.cwd; cf.recognized++;
    } else if (o.type === 'turn_context') {
      if (typeof p.cwd === 'string' && p.cwd) agg.cwd = p.cwd;
      if (typeof p.model === 'string' && p.model) agg.model = p.model;
    } else if (o.type === 'event_msg') {
      if (p.type === 'task_started') { cf.openTurn = true; cf.recognized++; touch(agg, ts); }
      else if (p.type === 'item_completed' && p.item?.type === 'UserMessage') {
        noteHumanPrompt(agg, ts, codexText(p.item.content)); cf.recognized++;
      } else if (p.type === 'item_completed' && p.item?.type) {
        touch(agg, ts); // Agent 的消息、命令、改文件、调工具……都是它在干活
      } else if (p.type === 'user_message' && p.message) {
        noteHumanPrompt(agg, ts, String(p.message)); cf.recognized++;
      } else if (p.type === 'agent_message' && p.message) {
        noteAgentActivity(agg, ts, [String(p.message)], '', '');
      } else if (p.type === 'task_complete' || p.type === 'turn_complete') {
        cf.openTurn = false; cf.recognized++;
        noteAgentActivity(agg, ts, p.last_agent_message ? [String(p.last_agent_message)] : [], '', 'end_turn');
      } else if (p.type === 'turn_aborted') {
        cf.openTurn = false; agg.interrupted = true; agg.lastStop = 'interrupted'; touch(agg, ts);
      } else if (p.type === 'token_count' && p.info?.total_token_usage) {
        agg.tokens = p.info.total_token_usage.total_tokens || agg.tokens;
      } else if (p.type === 'exec_approval_request' || p.type === 'apply_patch_approval_request') {
        agg.pendingTool = '等你批准：' + clip(p.command ? [].concat(p.command).join(' ') : '修改文件', 60); agg.pendingToolTs = ts; touch(agg, ts);
      }
    } else if (o.type === 'response_item') {
      if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
        agg.tools++; noteAgentActivity(agg, ts, [], clip(p.name || p.type, 40), 'tool_use');
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        agg.pendingTool = ''; if (ts) agg.turnEndTs = Math.max(agg.turnEndTs, ts); touch(agg, ts);
      } else if (p.type === 'message' && p.role === 'assistant') {
        const t = codexText(p.content); if (t) noteAgentActivity(agg, ts, [t], '', ''); else touch(agg, ts);
      } else if (p.type === 'agent_message' || p.type === 'reasoning') {
        touch(agg, ts);
      }
    }
  }
}

// ---------- ChatGPT / Codex 桌面版的线程信息 ----------
// ChatGPT.app 内嵌 Codex，会话也写在 ~/.codex/sessions 里，但用户在 ChatGPT 里看到的是"线程名"。
// 线程名在 ~/.codex/session_index.jsonl（每行 {id, thread_name, updated_at}）和 ~/.codex/state_5.sqlite 的 threads 表里。
// sqlite 要起子进程读，是异步的；scanCodex 是同步的，所以读到的结果先记下来，下一轮扫描用（也写进缓存，重启后马上能用）。
export type CodexThread = { name?: string; archived?: boolean; sub?: boolean; parent?: string };
let codexThreads: Record<string, CodexThread> = {};
let threadsAt = 0;
let threadsJob: Promise<boolean> | null = null;
const codexHome = () => path.dirname(SRC.codexSessions);

// 子 Agent 线程：source 是 {"subagent":{"thread_spawn":{"parent_thread_id":…}}} 这样的 JSON 串
export function codexSubParent(source: any): string | null {
  const t = typeof source === 'string' ? source : JSON.stringify(source ?? '');
  if (!/subagent|thread_spawn/.test(t)) return null;
  const m = t.match(/"parent_thread_id"\s*:\s*"([^"]+)"/);
  return m ? m[1] : '';
}

export async function refreshCodexThreads(dbPath = path.join(codexHome(), 'state_5.sqlite')): Promise<boolean> {
  while (threadsJob) await threadsJob.catch(() => false); // 同一时间只读一次
  const job = readThreads(dbPath);
  threadsJob = job;
  try { return await job; } finally { threadsAt = Date.now(); threadsJob = null; }
}

async function readThreads(dbPath: string): Promise<boolean> {
  {
    const rows = await sqliteQuery(dbPath, `select id, name, archived, source from threads`);
    if (rows === null) return false; // 读不到或表结构变了：降级回只看 session_index 和首条提示
    const next: Record<string, CodexThread> = {};
    for (const r of rows) {
      if (!r || typeof r.id !== 'string') continue;
      const t: CodexThread = {};
      if (typeof r.name === 'string' && r.name.trim()) t.name = r.name.trim();
      if (Number(r.archived) === 1) t.archived = true;
      const parent = codexSubParent(r.source);
      if (parent !== null) { t.sub = true; if (parent) t.parent = parent; }
      next[r.id] = t;
    }
    codexThreads = next; codexDirty = true;
    return true;
  }
}

// session_index.jsonl 很小，每轮同步读一遍；后写的行覆盖先写的
export function readSessionIndex(file = path.join(codexHome(), 'session_index.jsonl')): Record<string, string> {
  const out: Record<string, string> = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { const o = JSON.parse(line); if (o && typeof o.id === 'string' && typeof o.thread_name === 'string' && o.thread_name.trim()) out[o.id] = o.thread_name.trim(); } catch {}
  }
  return out;
}

// ChatGPT.app 里开的会话 originator 是 "Codex Desktop"；命令行来的仍叫 Codex
export const codexLabel = (originator: any) => (typeof originator === 'string' && /^Codex Desktop$|chatgpt/i.test(originator.trim()) ? 'ChatGPT' : 'Codex');

export function scanCodex(s: Settings, procs: Procs): { sessions: Session[]; filesSeen: number } {
  if (!codexLoaded) {
    const c = readCache<any>(CODEX_CACHE, null);
    if (c && c.version === CODEX_VERSION) { codexFiles = c.files || {}; codexThreads = c.threads || {}; }
    codexLoaded = true;
  }
  if (!threadsJob && Date.now() - threadsAt > MIN) void refreshCodexThreads().catch(() => false);
  const index = readSessionIndex();
  const out: string[] = [];
  walk(SRC.codexSessions, out, Date.now() - s.scanDays * DAY);
  const seen = new Set(out);
  const sessions: Session[] = [];
  const now = Date.now();
  for (const file of out) {
    const st = safeStat(file); if (!st) continue;
    let cf = codexFiles[file];
    if (!cf || cf.size !== st.size || cf.mtimeMs !== st.mtimeMs) {
      try { cf = codexFiles[file] = parseCodex(file); codexDirty = true; } catch { continue; } // 文件刚好被删
    }
    const m = cf.meta || {};
    if (s.ignoreCodexSources.includes(m.source) || s.ignoreOriginators.includes(m.originator)) continue;
    const id = (typeof m.id === 'string' && m.id) || path.basename(file, '.jsonl');
    const th = codexThreads[id] || {};
    if (th.archived) continue; // 在 ChatGPT 里归档了
    if (th.sub || codexSubParent(m.source) !== null) continue; // 子 Agent 线程，父线程里已经有了
    const agg = cf.agg;
    // 最近活动只认真实对话事件；文件被改（比如打开旧线程时补写设置）不代表人在用。
    // 只有格式完全认不出来时才退回按修改时间。
    const lastTs = cf.recognized === 0 ? st.mtimeMs : (agg.lastTs || agg.firstTs);
    const fresh = now - st.mtimeMs;
    let state: Session['state'] = 'closed';
    let hint = '';
    if (cf.recognized === 0) {
      // 格式认不出来：降级，只按修改时间判断
      state = fresh < 2 * MIN ? 'running' : 'closed';
      hint = '会话文件格式没认出来，只按文件修改时间判断';
    } else if (cf.openTurn) {
      if (fresh < 10 * MIN && procs.codex) {
        state = 'running';
        if (agg.pendingTool && fresh > 3 * MIN) hint = `可能在等授权：${clip(agg.pendingTool, 40)} 已停了 ${Math.round(fresh / MIN)} 分钟`;
      } else state = 'closed';
    } else if (procs.codex && now - lastTs < s.staleDays * DAY && agg.prompts > 0) {
      state = 'waiting';
    }
    const name = th.name || index[id] || '';
    sessions.push({
      key: 'codex:' + id, id, agent: 'codex', agentLabel: codexLabel(m.originator), file,
      cwd: agg.cwd || (typeof m.cwd === 'string' ? m.cwd : '') || '', title: clip(name || agg.firstPrompt, 30) || id.slice(0, 8),
      state, hint, since: state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs),
      lastTs, origin: m.originator, agg,
    });
  }
  for (const k of Object.keys(codexFiles)) if (!seen.has(k)) { delete codexFiles[k]; codexDirty = true; }
  if (codexDirty) { writeCache(CODEX_CACHE, { version: CODEX_VERSION, files: codexFiles, threads: codexThreads }); codexDirty = false; }
  return { sessions, filesSeen: out.length };
}

// ---------- OpenCode ----------
export async function scanOpencode(s: Settings, procs: Procs): Promise<{ sessions: Session[]; ok: boolean; note: string }> {
  if (!fs.existsSync(SRC.opencodeDb)) return { sessions: [], ok: false, note: '没有找到数据库' };
  const cutoff = Date.now() - s.scanDays * DAY;
  let rows = await sqliteQuery(SRC.opencodeDb,
    `select id, parent_id, directory, title, cost, tokens_input, tokens_output, time_created, time_updated, time_busy, time_idle, time_archived from session_v2 where time_updated > ${cutoff} order by time_updated desc limit 300`);
  if (rows === null) {
    // 旧版表名，降级
    rows = await sqliteQuery(SRC.opencodeDb, `select id, parent_id, directory, title, time_created, time_updated from session where time_updated > ${cutoff} order by time_updated desc limit 300`);
    if (rows === null) return { sessions: [], ok: false, note: '表结构没认出来' };
  }
  const sessions: Session[] = [];
  const now = Date.now();
  for (const r of rows) {
    if (r.parent_id) continue; // 子 Agent 会话并进父会话
    const agg = emptyAgg();
    agg.cwd = typeof r.directory === 'string' ? r.directory : ''; agg.title = typeof r.title === 'string' ? r.title : '';
    agg.firstTs = r.time_created || 0; agg.lastTs = r.time_updated || 0;
    agg.cost = Number(r.cost) || 0; agg.tokens = (r.tokens_input || 0) + (r.tokens_output || 0);
    agg.prompts = 1; agg.firstPrompt = agg.title;
    agg.turnEndTs = r.time_idle || r.time_updated || 0;
    // 按本地日期记，和别处的 dayKey 对齐（用 UTC 的话，早上 8 点前的花费会算到前一天）
    if (agg.cost) agg.byDay[dayKey(agg.lastTs || Date.now())] = { cost: agg.cost, agentMs: 0, turns: 0, waitMs: 0, waitN: 0 };
    let state: Session['state'] = 'closed';
    const busy = (r.time_busy || 0) > (r.time_idle || 0);
    if (procs.opencode && !r.time_archived) {
      if (busy && now - agg.lastTs < 15 * MIN) state = 'running';
      else if (now - agg.lastTs < s.staleDays * DAY) state = 'waiting';
    }
    sessions.push({
      key: 'opencode:' + r.id, id: String(r.id), agent: 'opencode', agentLabel: 'OpenCode', file: SRC.opencodeDb,
      cwd: agg.cwd, title: clip(r.title, 30) || String(r.id).slice(0, 8), state, hint: '',
      since: state === 'running' ? (r.time_busy || agg.lastTs) : agg.turnEndTs, lastTs: agg.lastTs, agg,
    });
  }
  return { sessions, ok: true, note: `${rows.length} 个会话` };
}

// ---------- Cursor 命令行 ----------
// 本机 ~/.cursor 下目前没有可读的会话记录，这里只探测，找到 agent-transcripts 才列出来。
export function scanCursor(s: Settings, procs: Procs): { sessions: Session[]; note: string } {
  const root = path.join(SRC.cursorDir, 'projects');
  const sessions: Session[] = [];
  let projs: string[] = [];
  try { projs = fs.readdirSync(root); } catch { return { sessions, note: '没有找到 ~/.cursor/projects' }; }
  const cutoff = Date.now() - s.scanDays * DAY;
  for (const p of projs) {
    const tdir = path.join(root, p, 'agent-transcripts');
    let names: string[] = [];
    try { names = fs.readdirSync(tdir); } catch { continue; }
    for (const n of names) {
      const f = path.join(tdir, n);
      const st = safeStat(f); if (!st || st.mtimeMs < cutoff) continue;
      const agg = emptyAgg();
      agg.cwd = '/' + p.replace(/-/g, '/'); agg.firstTs = st.birthtimeMs; agg.lastTs = st.mtimeMs; agg.prompts = 1;
      const fresh = Date.now() - st.mtimeMs;
      sessions.push({
        key: 'cursor:' + n, id: n, agent: 'cursor', agentLabel: 'Cursor', file: f, cwd: agg.cwd,
        title: n.replace(/\.\w+$/, '').slice(0, 30), state: fresh < 2 * MIN ? 'running' : (procs.cursor && fresh < DAY ? 'waiting' : 'closed'),
        hint: '只按文件修改时间判断', since: st.mtimeMs, lastTs: st.mtimeMs, agg,
      });
    }
  }
  return { sessions, note: sessions.length ? `${sessions.length} 个会话` : '已安装，本机没有可读的会话记录' };
}
