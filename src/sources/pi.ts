// Pi（命令行 coding agent，~/.pi/agent）：读它的会话记录 ~/.pi/agent/sessions/--<工作目录>--/<时间>_<会话号>.jsonl。
// 每行一条记录：第一行 {type:"session", id, cwd, timestamp}，之后是 message（user / assistant / toolResult）、
// model_change、session_info（会话名）、compaction 等；每条有 id / parentId，在 Pi 里回退、分叉后，
// 同一个文件里会长出好几条分支，当前分支 = 从最后一条往回顺着 parentId 走。
// StepCode（阶跃）是 Pi 的分支，格式一样，解析在这里，stepcode.ts 直接用。只读。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, dayKey, readCache, writeCache, safeStat } from '../util.ts';
import type { Session, Agg } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanCtx, ScanResult } from './types.ts';
import { missing, psAll, psMatch, readJsonlLines } from './common.ts';

// PI_CODING_AGENT_DIR 是 Pi 自己认的环境变量；测试用 DITING_PI_SESSIONS 直接指到造的样例目录
export const piSessionsDir = () =>
  process.env.DITING_PI_SESSIONS || path.join(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent'), 'sessions');

// ---------- 进程 ----------
// 一轮扫描里几个信源都要看进程，ps 结果和别的信源共用（common.ts 里留 3 秒）
export const psText = (): Promise<string> => psAll();
// Pi 装在 ~/.pi/agent/install/releases/<版本>/，跑起来是 node …/@earendil-works/pi-coding-agent/dist/…/cli.js
export const PI_PROC = /pi-coding-agent\/dist\/|\/\.pi\/agent\/(install\/releases|bin)\/[^ ]*pi(\s|$)/;

// ---------- 解析 ----------
// 一条记录只留算 Agg 要用的东西，正文先截短
export type PiRec = {
  id: string; parent: string | null; kind: 'user' | 'assistant' | 'tool' | 'name' | 'other'; ts: number;
  text?: string; tools?: string[]; files?: string[]; stop?: string; cost?: number; tokens?: number; model?: string; name?: string;
};
export type PiHeader = { id: string; cwd: string; ts: number; parent?: string };
export type PiParsed = { header: PiHeader | null; agg: Agg; name: string; open: boolean; recognized: number };

const tsOf = (o: any, m?: any) => (typeof o?.timestamp === 'string' && Date.parse(o.timestamp)) || (typeof m?.timestamp === 'number' ? m.timestamp : 0) || 0;

function textOf(content: any): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out: string[] = [];
  for (const c of content) {
    if (c?.type === 'text' && typeof c.text === 'string') out.push(c.text);
    else if (c?.type === 'image') out.push('[图片]');
  }
  return out.join('\n').trim();
}

// 把一行记录变成 PiRec；第一行 session 头返回 header
export function piRecord(o: any): { rec?: PiRec; header?: PiHeader } {
  if (!o || typeof o !== 'object') return {};
  if (o.type === 'session') {
    return { header: { id: String(o.id || ''), cwd: typeof o.cwd === 'string' ? o.cwd : '', ts: tsOf(o), ...(typeof o.parentSession === 'string' ? { parent: o.parentSession } : {}) } };
  }
  const id = typeof o.id === 'string' ? o.id : '';
  const parent = typeof o.parentId === 'string' ? o.parentId : null;
  const base = { id, parent, ts: tsOf(o, o.message) };
  if (o.type === 'session_info') return { rec: { ...base, kind: 'name', name: typeof o.name === 'string' ? o.name.trim() : '' } };
  if (o.type !== 'message' || !o.message || typeof o.message !== 'object') return { rec: { ...base, kind: 'other' } };
  const m = o.message;
  if (m.role === 'user') return { rec: { ...base, kind: 'user', text: clip(textOf(m.content), 2000) } };
  if (m.role === 'toolResult') return { rec: { ...base, kind: 'tool' } };
  if (m.role === 'assistant') {
    const texts: string[] = []; const tools: string[] = []; const files: string[] = [];
    for (const c of Array.isArray(m.content) ? m.content : []) {
      if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) texts.push(c.text);
      else if (c?.type === 'toolCall') {
        tools.push(clip(c.name || 'tool', 40));
        const p = c.arguments?.path ?? c.arguments?.file_path;
        if (/^(edit|write|multi_?edit|apply_patch)$/i.test(String(c.name || '')) && typeof p === 'string') files.push(p);
      }
    }
    const u = m.usage || {};
    return { rec: {
      ...base, kind: 'assistant', text: clip(texts.join('\n'), 1500), tools, files,
      stop: typeof m.stopReason === 'string' ? m.stopReason : '', cost: Number(u.cost?.total) || 0, tokens: Number(u.totalTokens) || 0,
      model: typeof m.model === 'string' ? m.model : '',
    } };
  }
  return { rec: { ...base, kind: 'other' } }; // bashExecution、custom 之类
}

// 当前分支：从最后一条有 id 的记录顺着 parentId 往回走。老格式没有 id，就按顺序全用
export function activePath(recs: PiRec[]): PiRec[] {
  let leaf = -1;
  for (let i = recs.length - 1; i >= 0; i--) if (recs[i].id) { leaf = i; break; }
  if (leaf < 0) return recs;
  const byId = new Map<string, PiRec>();
  for (const r of recs) if (r.id) byId.set(r.id, r);
  const out: PiRec[] = [];
  const seen = new Set<string>();
  let cur: PiRec | undefined = recs[leaf];
  while (cur && !seen.has(cur.id)) { seen.add(cur.id); out.push(cur); cur = cur.parent ? byId.get(cur.parent) : undefined; }
  return out.reverse();
}

const STOP: Record<string, string> = { stop: 'end_turn', toolUse: 'tool_use', aborted: 'interrupted', error: 'error', length: 'max_tokens' };

export function piAgg(header: PiHeader | null, recs: PiRec[]): PiParsed {
  const agg = emptyAgg();
  if (header) { agg.sessionIds = header.id ? [header.id] : []; agg.cwd = header.cwd; agg.firstTs = header.ts; }
  let name = '';
  let open = false;
  let recognized = header ? 1 : 0;
  for (const r of activePath(recs)) {
    if (r.kind === 'name') { if (r.name) name = r.name; continue; }
    if (r.kind === 'user') {
      noteHumanPrompt(agg, r.ts, r.text || ''); open = true; recognized++;
    } else if (r.kind === 'assistant') {
      recognized++;
      const tool = r.tools?.[0] || '';
      const stop = STOP[r.stop || ''] || r.stop || '';
      noteAgentActivity(agg, r.ts, r.text ? [r.text] : [], tool, stop);
      agg.tools += r.tools?.length || 0;
      for (const f of r.files || []) if (!agg.files.includes(f)) { agg.files.push(f); if (agg.files.length > 20) agg.files.shift(); }
      if (r.model) agg.model = r.model;
      if (r.tokens) agg.tokens += r.tokens;
      if (r.cost) { agg.cost += r.cost; const b = (agg.byDay[dayKey(r.ts || Date.now())] ||= { cost: 0, agentMs: 0, turns: 0, waitMs: 0, waitN: 0 }); b.cost += r.cost; }
      if (stop === 'interrupted') agg.interrupted = true;
      // 停在调工具上就还没完；stop / aborted / error / length 都是这一轮停下了
      open = stop === 'tool_use' || (!stop && !!tool);
    } else if (r.kind === 'tool') {
      agg.pendingTool = '';
      if (r.ts) { agg.turnEndTs = Math.max(agg.turnEndTs, r.ts); agg.lastTs = Math.max(agg.lastTs, r.ts); }
      open = true;
    }
  }
  agg.title = name;
  return { header, agg, name, open, recognized };
}

export function parsePiFile(file: string): PiParsed {
  const { records } = readJsonlLines(file, 0);
  let header: PiHeader | null = null;
  const recs: PiRec[] = [];
  for (const o of records) { const x = piRecord(o); if (x.header && !header) header = x.header; if (x.rec) recs.push(x.rec); }
  return piAgg(header, recs);
}

// ---------- 状态 ----------
// 轮次没结束：文件 10 分钟内动过、进程在 → 在跑；否则算停了（多半是被关掉的）。
// 轮次结束（最后一条是 Agent 的回复）：needProc 时进程在才算等你（命令行关了就不再等你），桌面应用不看进程。
export function piState(p: PiParsed, mtimeMs: number, running: boolean, needProc: boolean, s: Settings, now = Date.now()) {
  const agg = p.agg;
  const lastTs = agg.lastTs || mtimeMs;
  const fresh = now - mtimeMs;
  let state: Session['state'] = 'closed';
  let hint = '';
  if (p.open) {
    if (fresh < 10 * MIN && running) {
      state = 'running';
      if (agg.pendingTool && fresh > 3 * MIN) hint = `可能在等授权：${clip(agg.pendingTool, 40)} 已停了 ${Math.round(fresh / MIN)} 分钟`;
    }
  } else if ((running || !needProc) && now - lastTs < s.staleDays * DAY && agg.prompts > 0) {
    state = 'waiting';
    if (agg.lastStop === 'error') hint = '上一轮出错停下了';
    else if (agg.lastStop === 'interrupted') hint = '上一轮被打断了';
  }
  return { state, hint, lastTs, since: state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs) };
}

// ---------- 扫描（带缓存） ----------
// 内存里留每个文件读到的记录和偏移，文件变长了只读新增的部分；盘上只留算好的结果（size + mtime 对得上就不读）
type Mem = { offset: number; header: PiHeader | null; recs: PiRec[] };
type Disk = { size: number; mtimeMs: number; parsed: PiParsed };
export type PiScanOpts = {
  agent: string; agentLabel: string; dir: () => string; cache: string; proc: RegExp; needProc: boolean;
};

function walk(dir: string, out: { file: string; size: number; mtimeMs: number }[], cutoff: number, depth = 0) {
  let ents: fs.Dirent[] = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 2) walk(p, out, cutoff, depth + 1); }
    else if (e.name.endsWith('.jsonl')) { const st = safeStat(p); if (st && st.mtimeMs >= cutoff) out.push({ file: p, size: st.size, mtimeMs: st.mtimeMs }); }
  }
}

const VERSION = 1;
export function makePiScanner(o: PiScanOpts) {
  const mem = new Map<string, Mem>();
  let disk: Record<string, Disk> = {};
  let loaded = false, dirty = false;

  function update(file: string): PiParsed {
    let m = mem.get(file);
    const r = readJsonlLines(file, m ? m.offset : 0);
    if (!m || r.reset) { m = { offset: 0, header: null, recs: [] }; mem.set(file, m); }
    for (const rec of r.records) { const x = piRecord(rec); if (x.header && !m.header) m.header = x.header; if (x.rec) m.recs.push(x.rec); }
    m.offset = r.offset;
    return piAgg(m.header, m.recs);
  }

  function scan(s: Settings, budgetBytes: number, running: boolean, now = Date.now()) {
    if (!loaded) {
      const c = readCache<any>(o.cache, null);
      if (c && c.version === VERSION && c.files && typeof c.files === 'object') disk = c.files;
      loaded = true;
    }
    const list: { file: string; size: number; mtimeMs: number }[] = [];
    walk(o.dir(), list, now - s.scanDays * DAY);
    list.sort((a, b) => b.mtimeMs - a.mtimeMs); // 最近动过的先读
    const seen = new Set(list.map((f) => f.file));
    let budget = budgetBytes > 0 ? budgetBytes : Infinity;
    let pending = 0, readAny = false;
    const sessions: Session[] = [];
    for (const f of list) {
      let d = disk[f.file];
      let stale = false;
      if (!d || d.size !== f.size || d.mtimeMs !== f.mtimeMs) {
        const need = f.size - (mem.get(f.file)?.offset || 0);
        // 这一轮读够了：先用上次的结果（没有就先不列），下一轮接着读
        if (readAny && need > budget) { pending++; if (!d) continue; stale = true; }
        else {
          try { d = disk[f.file] = { size: f.size, mtimeMs: f.mtimeMs, parsed: update(f.file) }; dirty = true; } catch { continue; }
          budget -= Math.max(0, need); readAny = true;
        }
      }
      const p = d.parsed;
      if (!p.header || p.agg.prompts === 0) continue; // 打开就退出、一句话没说的不算
      const id = p.header.id || path.basename(f.file, '.jsonl').replace(/^.*_/, '');
      const st = piState(p, f.mtimeMs, running, o.needProc, s, now);
      sessions.push({
        key: o.agent + ':' + id, id, agent: o.agent, agentLabel: o.agentLabel, file: f.file,
        cwd: p.agg.cwd, title: clip(p.name || p.agg.firstPrompt, 30) || id.slice(0, 8),
        state: st.state, hint: st.hint, since: st.since, lastTs: st.lastTs, agg: p.agg,
        ...(stale ? { partial: true } : {}),
      });
    }
    for (const k of Object.keys(disk)) if (!seen.has(k)) { delete disk[k]; mem.delete(k); dirty = true; }
    for (const k of mem.keys()) if (!seen.has(k)) mem.delete(k);
    return { sessions, filesSeen: list.length, pending };
  }

  function save() {
    if (!dirty) return;
    writeCache(o.cache, { version: VERSION, files: disk });
    dirty = false;
  }

  // 拼成注册表要的那一项里 scan / watch / afterScan 三件
  async function scanCtx(ctx: ScanCtx) {
    const dir = o.dir();
    if (!fs.existsSync(dir)) return missing('会话目录');
    const running = psMatch(await psText(), o.proc);
    const c = scan(ctx.settings, ctx.budgetBytes, running);
    const r: ScanResult = {
      sessions: c.sessions, pending: c.pending, ok: c.filesSeen > 0,
      tag: c.filesSeen ? `已接上 · ${c.sessions.length} 个会话` : '没有发现会话',
      note: c.pending ? `还有 ${c.pending} 个文件下一轮再读` : '',
    };
    return r;
  }
  const watch = () => { const d = o.dir(); return fs.existsSync(d) ? [{ dir: d, recursive: true }] : []; };
  return { scan, save, scanCtx, watch };
}

const pi = makePiScanner({ agent: 'pi', agentLabel: 'Pi', dir: piSessionsDir, cache: 'scan-pi.json', proc: PI_PROC, needProc: true });

const source: AgentSource = {
  id: 'pi', name: 'Pi',
  reads: () => '读会话记录文件和进程',
  scan: pi.scanCtx,
  watch: pi.watch,
  afterScan: pi.save,
  // 纯命令行，没有桌面应用：续接用 pi --session <会话号>（Pi 认完整或部分会话号）
  open: { resume: (sid) => `pi --session ${sid}` },
};
export default source;
