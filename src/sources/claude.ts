// Claude Code：只读 ~/.claude/projects 下的会话文件和 ~/.claude/sessions 下的进程登记。
// 增量读取：每个文件记住读到的偏移量，下次只读新增部分。
import fs from 'node:fs';
import path from 'node:path';
import { SRC } from '../config.ts';
import { DAY, MIN, clip, dayKey, pidAlive, readCache, writeCache } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { Agg } from '../types.ts';
import type { AgentSource } from './types.ts';

export type FileState = { size: number; mtimeMs: number; offset: number; agg: Agg; lastMsgId?: string; sub?: boolean; parent?: string; subagents?: number; subMtime?: number };
const CACHE_NAME = 'scan-claude.json';
const VERSION = 6; // 6：会话聚合里多了对话记录 agg.log，旧缓存没有，要重读一遍
let files: Record<string, FileState> = {};
// 每个模型的单价（美元 / 每百万输入 token 当量），从会话文件里的 cost-state 记录反推出来
let rates: Record<string, number> = {};
let loadedCache = false;
let dirty = false;

function loadCache() {
  if (loadedCache) return;
  const c = readCache<any>(CACHE_NAME, null);
  if (c && c.version === VERSION) { files = c.files || {}; rates = c.rates || {}; }
  loadedCache = true;
}
export function saveClaudeCache() {
  if (dirty) { writeCache(CACHE_NAME, { version: VERSION, files, rates }); dirty = false; }
}

const SKIP_PREFIXES = ['{"type":"api-request', '{"type":"queue-operation', '{"type":"file-history', '{"type":"last-prompt',
  '{"type":"relocated', '{"type":"atis-latch', '{"type":"tools-used', '{"type":"mode"'];

function textOf(content: any): { text: string; toolResult: boolean } {
  if (typeof content === 'string') return { text: content, toolResult: false };
  if (!Array.isArray(content)) return { text: '', toolResult: false };
  let text = ''; let toolResult = false;
  for (const b of content) {
    if (b?.type === 'text' && typeof b.text === 'string') text += (text ? '\n' : '') + b.text;
    else if (b?.type === 'tool_result') toolResult = true;
  }
  return { text, toolResult };
}

// 不是人说的话：命令回显、系统提醒、任务通知等
function isNoise(t: string) {
  const s = t.trimStart();
  return s.startsWith('<command-') || s.startsWith('<local-command') || s.startsWith('<system-reminder') ||
    s.startsWith('<task-notification') || s.startsWith('<side-sessions-event') || s.startsWith('<ci-monitor-event') ||
    s.startsWith('Caveat:') || s.startsWith('[Request interrupted') || s === '';
}

function briefTool(name: string, input: any) {
  if (!input || typeof input !== 'object') return name;
  const v = input.command || input.file_path || input.description || input.pattern || input.url || input.prompt || '';
  return v && typeof v === 'string' ? `${name}: ${clip(v, 80)}` : String(name || '');
}

function noteUsage(st: FileState, o: any, ts: number) {
  const msg = o.message && typeof o.message === 'object' ? o.message : {};
  const u = msg.usage;
  if (!u || typeof u !== 'object' || !msg.id || msg.id === st.lastMsgId || msg.model === '<synthetic>') return;
  st.lastMsgId = msg.id; // 同一条回复会拆成多行，用量只算一次
  const cc = u.cache_creation || {};
  const cw5 = cc.ephemeral_5m_input_tokens || 0, cw1 = cc.ephemeral_1h_input_tokens || 0;
  const cwOther = Math.max(0, (u.cache_creation_input_tokens || 0) - cw5 - cw1);
  const units = (u.input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0) + 1.25 * (cw5 + cwOther) + 2 * cw1 + 5 * (u.output_tokens || 0);
  if (!units) return;
  const day = dayKey(ts || st.agg.lastTs || Date.now());
  const m = (st.agg.units[day] ||= {});
  m[msg.model || '?'] = (m[msg.model || '?'] || 0) + units;
  st.agg.tokens += (u.input_tokens || 0) + (u.output_tokens || 0);
}

export function applyLine(st: FileState, line: Buffer) {
  if (line.length < 10) return;
  const head = line.subarray(0, 40).toString('latin1');
  for (const p of SKIP_PREFIXES) if (head.startsWith(p)) return;
  if (line.length > 400 && line.subarray(0, 300).includes('"attachment":{')) return;
  let o: any;
  try { o = JSON.parse(line.toString('utf8')); } catch { return; }
  // 一行合法的 JSON 不一定是对象（null、数字、数组）：不挡住的话下面取字段会抛错，整轮扫描就废了，而且每轮都废在同一行
  if (!o || typeof o !== 'object' || Array.isArray(o)) return;
  const agg = st.agg;
  const ts = (typeof o.timestamp === 'string' && Date.parse(o.timestamp)) || 0;
  if (st.sub) { if (o.type === 'assistant') noteUsage(st, o, ts); return; }
  if (typeof o.sessionId === 'string' && o.sessionId && !agg.sessionIds.includes(o.sessionId)) { agg.sessionIds.push(o.sessionId); if (agg.sessionIds.length > 12) agg.sessionIds.shift(); }
  if (typeof o.cwd === 'string' && o.cwd) agg.cwd = o.cwd;
  if (typeof o.gitBranch === 'string' && o.gitBranch) agg.branch = o.gitBranch;
  if (typeof o.entrypoint === 'string' && o.entrypoint) agg.entrypoint = o.entrypoint;
  switch (o.type) {
    case 'custom-title': if (typeof o.customTitle === 'string' && o.customTitle) agg.title = o.customTitle; return;
    case 'agent-name': if (typeof o.agentName === 'string' && o.agentName && !agg.title) agg.title = o.agentName; return;
    case 'cost-state': {
      // 不直接用它的总额（它很少出现），只用来反推每个模型的单价
      for (const [model, u] of Object.entries<any>(o.modelUsage && typeof o.modelUsage === 'object' ? o.modelUsage : {})) {
        if (!u || typeof u !== 'object') continue;
        const cw5 = u.cacheCreationEphemeral5mInputTokens || 0, cw1 = u.cacheCreationEphemeral1hInputTokens || 0;
        const cwOther = Math.max(0, (u.cacheCreationInputTokens || 0) - cw5 - cw1);
        const units = (u.inputTokens || 0) + 0.1 * (u.cacheReadInputTokens || 0) + 1.25 * (cw5 + cwOther) + 2 * cw1 + 5 * (u.outputTokens || 0);
        if (units > 50000 && u.costUSD > 0) rates[model] = (u.costUSD / units) * 1e6;
      }
      return;
    }
    case 'user': {
      if (o.isSidechain) return;
      const { text, toolResult } = textOf(o.message?.content);
      if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); }
      if (toolResult) { agg.pendingTool = ''; agg.pendingToolTs = 0; return; }
      if (text.includes('[Request interrupted')) { agg.interrupted = true; agg.lastStop = 'interrupted'; return; }
      if (o.isMeta || isNoise(text)) return;
      // 由别的会话或程序发来的提示也算一轮的开始，但不算"人"的打断
      const human = !o.origin || o.origin?.kind === 'human';
      noteHumanPrompt(agg, ts, text, human);
      return;
    }
    case 'assistant': {
      if (o.isSidechain) return;
      if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); }
      noteUsage(st, o, ts);
      const msg = o.message && typeof o.message === 'object' ? o.message : {};
      if (msg.model && msg.model !== '<synthetic>') agg.model = msg.model;
      const texts: string[] = [];
      let tool = '';
      for (const b of Array.isArray(msg.content) ? msg.content : []) {
        if (b?.type === 'text' && b.text?.trim()) texts.push(b.text);
        else if (b?.type === 'tool_use') {
          tool = briefTool(b.name, b.input);
          agg.tools++;
          const fp = b.input?.file_path;
          if (typeof fp === 'string' && fp && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name) && !agg.files.includes(fp)) { agg.files.push(fp); if (agg.files.length > 40) agg.files.shift(); }
        }
      }
      noteAgentActivity(agg, ts, texts, tool, typeof msg.stop_reason === 'string' ? msg.stop_reason : '');
      return;
    }
    default: return;
  }
}

// 单行超过这个长度就不再攒了（正常的会话行到不了）：否则一行比预算还长时，每一轮都从这行开头重读、永远读不完。
const MAX_LINE = 64 * 1024 * 1024;

function safeApply(st: FileState, line: Buffer) {
  try { applyLine(st, line); } catch { /* 一行坏数据不该让整个文件、整轮扫描都停下 */ }
}

export function parseIncrement(file: string, st: FileState, size: number, budgetBytes: number): number {
  const fd = fs.openSync(file, 'r');
  let read = 0;
  try {
    const CH = 4 * 1024 * 1024;
    let carry: Buffer[] = [];
    let carryLen = 0;
    let pos = st.offset;
    // 预算只在行与行之间生效：一行读到一半不能停，不然剩下的预算比这一行短时，每一轮都从这行开头重读，永远读不过去
    while (pos < size && (read < budgetBytes || carryLen > 0)) {
      const len = Math.min(CH, size - pos);
      const buf = Buffer.allocUnsafe(len);
      const n = fs.readSync(fd, buf, 0, len, pos);
      if (n <= 0) break;
      read += n;
      const chunk = buf.subarray(0, n);
      let start = 0;
      while (true) {
        const nl = chunk.indexOf(10, start);
        if (nl < 0) break;
        if (carryLen) { carry.push(chunk.subarray(start, nl)); safeApply(st, Buffer.concat(carry)); carry = []; carryLen = 0; }
        else safeApply(st, chunk.subarray(start, nl));
        start = nl + 1;
      }
      pos += n;
      if (start < n) { carry.push(Buffer.from(chunk.subarray(start))); carryLen += n - start; }
      if (carryLen > MAX_LINE) { carry = []; carryLen = 0; } // 丢掉这行已读的部分；剩下的半截解析不出来，会被自然跳过
      st.offset = pos - carryLen;
    }
  } finally { fs.closeSync(fd); }
  return read;
}

// 把用量换算成钱：自己的用量加上子 Agent 的用量，乘以反推出来的单价
function priceSession(st: FileState, file: string) {
  const agg = st.agg;
  for (const d of Object.values(agg.byDay)) d.cost = 0;
  agg.cost = 0; agg.unpriced = false;
  const add = (units: Record<string, Record<string, number>>) => {
    for (const [day, models] of Object.entries(units)) {
      for (const [model, u] of Object.entries(models)) {
        const rate = rates[model];
        if (!rate) { agg.unpriced = true; continue; }
        const c = (u * rate) / 1e6;
        agg.cost += c;
        (agg.byDay[day] ||= { cost: 0, agentMs: 0, turns: 0, waitMs: 0, waitN: 0 }).cost += c;
      }
    }
  };
  add(agg.units);
  if (st.subagents) for (const [k, v] of Object.entries(files)) if (v.sub && v.parent === file) add(v.agg.units);
}

type Registry = { pid: number; sessionId: string; cwd: string; status: string; name?: string; statusUpdatedAt?: number; entrypoint?: string; kind?: string; startedAt?: number };

export function readRegistry(): Registry[] {
  const out: Registry[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(SRC.claudeSessions); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const o = JSON.parse(fs.readFileSync(path.join(SRC.claudeSessions, n), 'utf8'));
      if (o && Number.isInteger(o.pid) && o.pid > 0 && typeof o.sessionId === 'string' && o.sessionId && pidAlive(o.pid)) out.push(o);
    } catch {}
  }
  return out;
}

export type ClaudeScan = { sessions: Session[]; pending: number; filesSeen: number; projectsSeen: number };

// budgetBytes：每次调用最多新读这么多字节，剩下的留给下一轮（启动时低优先级预热）。
export function scanClaude(scanDays: number, budgetBytes = 96 * 1024 * 1024): ClaudeScan {
  loadCache();
  const cutoff = Date.now() - scanDays * DAY;
  const now = Date.now();
  const list: { file: string; size: number; mtimeMs: number; dir: string }[] = [];
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(SRC.claudeProjects); } catch { return { sessions: [], pending: 0, filesSeen: 0, projectsSeen: 0 }; }
  const projDirs = new Set<string>();
  for (const d of dirs) {
    const dir = path.join(SRC.claudeProjects, d);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      const file = path.join(dir, n);
      let stt; try { stt = fs.statSync(file); } catch { continue; }
      if (stt.mtimeMs < cutoff) continue;
      list.push({ file, size: stt.size, mtimeMs: stt.mtimeMs, dir });
      projDirs.add(d);
    }
  }
  list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const seen = new Set<string>();
  let budget = budgetBytes;
  let pending = 0;
  for (const f of list) {
    seen.add(f.file);
    let st = files[f.file];
    if (!st || f.size < st.offset) { st = files[f.file] = { size: 0, mtimeMs: 0, offset: 0, agg: emptyAgg() }; }
    if (st.offset < f.size) {
      if (budget > 0) {
        try { budget -= parseIncrement(f.file, st, f.size, budget); } catch { /* 文件刚好被删或读不了：这一轮先跳过 */ }
        dirty = true;
      }
      if (st.offset < f.size - 1 && budget <= 0) pending++;
    }
    st.size = f.size; st.mtimeMs = f.mtimeMs;
    // 子 Agent 的记录在 <会话 id>/subagents/ 下，合并进父会话：只累计用量，不单独成会话
    const subDir = path.join(f.dir, path.basename(f.file, '.jsonl'), 'subagents');
    st.subagents = 0; st.subMtime = 0;
    let subs: string[] = [];
    try { subs = fs.readdirSync(subDir).filter((x) => x.endsWith('.jsonl')); } catch {}
    for (const sn of subs) {
      const sf = path.join(subDir, sn);
      let sst; try { sst = fs.statSync(sf); } catch { continue; }
      st.subagents++; st.subMtime = Math.max(st.subMtime, sst.mtimeMs);
      seen.add(sf);
      let ss = files[sf];
      if (!ss || sst.size < ss.offset) ss = files[sf] = { size: 0, mtimeMs: 0, offset: 0, agg: emptyAgg(), sub: true, parent: f.file };
      if (ss.offset < sst.size && budget > 0) { try { budget -= parseIncrement(sf, ss, sst.size, budget); } catch {} dirty = true; }
      ss.size = sst.size; ss.mtimeMs = sst.mtimeMs;
    }
  }
  for (const k of Object.keys(files)) if (!seen.has(k)) { delete files[k]; dirty = true; }

  const registry = readRegistry();
  const regBySid = new Map<string, Registry>();
  for (const r of registry) regBySid.set(r.sessionId, r);

  // 一个进程登记只归属一个会话文件：优先按文件名精确匹配，剩余未认领的再按 agg.sessionIds 兜底，
  // 避免分支/侧边会话因为历史记录里带着父会话的 sessionId 而重复认领同一个运行中的进程。
  const regByFile = new Map<string, Registry>();
  const used = new Set<string>();
  for (const f of list) {
    const base = path.basename(f.file, '.jsonl');
    const reg = regBySid.get(base);
    if (reg && !used.has(reg.sessionId)) { regByFile.set(f.file, reg); used.add(reg.sessionId); }
  }
  for (const f of list) {
    if (regByFile.has(f.file)) continue;
    const agg = files[f.file].agg;
    for (const sid of agg.sessionIds) {
      if (used.has(sid)) continue;
      const r = regBySid.get(sid);
      if (r) { regByFile.set(f.file, r); used.add(r.sessionId); break; }
    }
  }

  const sessions: Session[] = [];
  for (const f of list) {
    const st = files[f.file];
    const agg = st.agg;
    const base = path.basename(f.file, '.jsonl');
    const reg = regByFile.get(f.file);
    priceSession(st, f.file);
    const lastTs = Math.max(agg.lastTs, 0) || f.mtimeMs;
    const fresh = now - Math.max(f.mtimeMs, st.subMtime || 0);
    let state: Session['state'];
    let hint = '';
    let since = agg.turnEndTs || lastTs;
    if (reg) {
      if (reg.status === 'busy') {
        state = 'running';
        since = agg.turnStartTs || reg.statusUpdatedAt || lastTs;
        if (agg.pendingTool && fresh > 3 * MIN) hint = `可能在等授权：${clip(agg.pendingTool, 40)} 已停了 ${Math.round(fresh / MIN)} 分钟`;
      } else {
        state = 'waiting';
        since = Math.max(agg.turnEndTs || 0, reg.statusUpdatedAt || 0) || lastTs;
        if (reg.status && reg.status !== 'idle') hint = `状态：${reg.status}`;
      }
    } else if (fresh < 2 * MIN && agg.lastStop !== 'end_turn') {
      state = 'running';
      since = agg.turnStartTs || lastTs;
    } else {
      state = 'closed';
    }
    sessions.push({
      key: 'claude:' + base,
      id: base,
      agent: 'claude',
      agentLabel: 'Claude Code',
      file: f.file,
      cwd: (typeof reg?.cwd === 'string' && reg.cwd) || agg.cwd || '',
      title: (typeof reg?.name === 'string' && reg.name) || agg.title || clip(agg.firstPrompt, 30) || base.slice(0, 8),
      state, hint, since,
      lastTs,
      pid: reg?.pid,
      entrypoint: reg?.entrypoint || agg.entrypoint,
      subagents: st.subagents || 0,
      partial: st.offset < f.size - 1,
      agg,
    });
  }
  // 登记里有、但还没有会话文件的进程（刚打开还没说话）不进队列
  return { sessions, pending, filesSeen: list.length, projectsSeen: projDirs.size };
}

// ---------- 信源 ----------
const source: AgentSource = {
  id: 'claude', name: 'Claude Code',
  reads: () => '读会话记录文件和进程',
  scan: (ctx) => {
    const c = scanClaude(ctx.settings.scanDays, ctx.budgetBytes);
    return {
      sessions: c.sessions, pending: c.pending, ok: c.filesSeen > 0,
      tag: c.filesSeen ? `已接上 · ${c.projectsSeen} 个项目目录` : '没有发现会话',
      note: c.pending ? `还有 ${c.pending} 个文件在后台读` : '',
    };
  },
  watch: () => [{ dir: SRC.claudeSessions, recursive: true }, { dir: SRC.claudeProjects, recursive: true }],
  afterScan: saveClaudeCache,
  open: {
    resume: (sid) => `claude --resume ${sid}`,
    app: (se) => (/desktop/i.test(se.entrypoint || '') ? 'Claude' : ''),
    link: (se, desktopId) => { const local = desktopId(se.id); return local ? `claude://code/continue?session=${local}` : ''; },
  },
  // Claude 桌面版（/Applications/Claude.app，本机查实）。A 档：通知只对已有会话，不合成
  notice: { bundles: ['com.anthropic.claudefordesktop'], names: ['Claude'] },
};
export default source;
