// DeepSeek Harness（com.deepseek.dsh）：读 ~/.dsh/sessions/<目录名>/session-<会话号>/session.v4.jsonl.zstd。
// 每个会话一份 zstd 压缩的逐行事件记录：session（会话号、工作目录）、turn/start、user/message、assistant/message、
// tool/call、tool/result、turn/end（带结束原因）、session/title……全文档位。只读，按大小 + 修改时间缓存解析结果。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, readCache, writeCache, safeStat } from '../util.ts';
import type { Session, Agg } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanCtx, ScanResult } from './types.ts';
import { appRunning, missing } from './common.ts';

export const DSH_HOME = process.env.DITING_DSH_HOME || path.join(os.homedir(), '.dsh');
const sessionsDir = (home: string) => path.join(home, 'sessions');
const FILE = 'session.v4.jsonl.zstd';

export type DshFile = {
  size: number; mtimeMs: number; agg: Agg; id: string; cwd: string; title: string;
  openTurn: boolean; child: boolean; recognized: number; error: string;
};

// zstd 解压：Node 24 自带；没有就认不出来
const unzstd: ((b: Buffer) => Buffer) | null = typeof (zlib as any).zstdDecompressSync === 'function' ? (b) => (zlib as any).zstdDecompressSync(b) : null;

// 消息内容是 [{type:'text',text}, {type:'image'}, {type:'reasoning'}, {type:'tool-call'}…]，只取正文
function textOf(content: any, withImage = false): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const out: string[] = [];
  for (const c of content) {
    if (c?.type === 'text' && typeof c.text === 'string') out.push(c.text);
    else if (withImage && c?.type === 'image') out.push('[图片]');
  }
  return out.join('\n').trim();
}

// 写 / 改文件的工具参数里带路径
function fileArg(name: string, args: any): string {
  if (!/^(write|edit|multi_edit|apply_patch)$/.test(name)) return '';
  let a = args;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return ''; } }
  const p = a && (a.path || a.file_path || a.filePath);
  return typeof p === 'string' ? p : '';
}

export function parseDshText(text: string, base: Partial<DshFile> = {}): DshFile {
  const cf: DshFile = { size: 0, mtimeMs: 0, agg: emptyAgg(), id: '', cwd: '', title: '', openTurn: false, child: false, recognized: 0, error: '', ...base };
  const agg = cf.agg;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o: any; try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
    try { dshLine(cf, o); } catch { /* 一行坏数据不影响别的行 */ }
  }
  agg.cwd = cf.cwd;
  agg.title = cf.title;
  return cf;
}

function dshLine(cf: DshFile, o: any) {
  const agg = cf.agg;
  const ts = typeof o.time === 'number' ? o.time : 0;
  const d = o.data && typeof o.data === 'object' ? o.data : {};
  switch (o.type) {
    case 'session':
      cf.id = typeof o.id === 'string' ? o.id : cf.id;
      if (typeof o.cwd === 'string') cf.cwd = o.cwd;
      if (Number(o.delegationDepth) > 0) cf.child = true; // 子 Agent 的会话，父会话里已经有了
      if (typeof o.createdAt === 'number') agg.firstTs ||= o.createdAt;
      cf.recognized++;
      break;
    case 'session/title':
      if (typeof d.title === 'string' && d.title.trim()) cf.title = d.title.trim();
      break;
    case 'request/context':
      if (typeof d.model === 'string') agg.model = d.model;
      break;
    case 'turn/start':
      cf.openTurn = true; cf.recognized++;
      if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); }
      break;
    case 'user/message':
      // 只有人亲手发的才算；运行时注入的上下文、技能清单、时间提示等都不算
      if (d.source?.kind === 'user') { noteHumanPrompt(agg, ts, textOf(d.content, true) || '[空消息]'); cf.recognized++; }
      break;
    case 'assistant/message': {
      const t = textOf(d.message?.content);
      noteAgentActivity(agg, ts, t ? [t] : [], '', '');
      const u = d.usage;
      if (u && typeof u.totalTokens === 'number') agg.tokens += u.totalTokens;
      break;
    }
    case 'tool/call': {
      const name = typeof d.name === 'string' ? d.name : 'tool';
      agg.tools++;
      noteAgentActivity(agg, ts, [], clip(name, 40), 'tool_use');
      const f = fileArg(name, d.arguments);
      if (f && !agg.files.includes(f)) { agg.files.push(f); if (agg.files.length > 30) agg.files.shift(); }
      break;
    }
    case 'tool/result':
      agg.pendingTool = ''; agg.pendingToolTs = 0;
      if (ts) { agg.turnEndTs = Math.max(agg.turnEndTs, ts); agg.lastTs = Math.max(agg.lastTs, ts); }
      break;
    case 'turn/end': {
      cf.openTurn = false; cf.recognized++;
      const k = d.reason?.kind;
      agg.pendingTool = ''; agg.pendingToolTs = 0;
      if (k === 'completed') { cf.error = ''; noteAgentActivity(agg, ts, [], '', 'end_turn'); }
      else if (k === 'aborted' || k === 'interrupted') { cf.error = ''; agg.interrupted = true; noteAgentActivity(agg, ts, [], '', 'interrupted'); }
      else if (k === 'error') { cf.error = clip(d.reason?.error?.message || '出错', 80); noteAgentActivity(agg, ts, [], '', 'error'); }
      else noteAgentActivity(agg, ts, [], '', String(k || 'end_turn'));
      break;
    }
    default:
      break;
  }
}

export function parseDshFile(file: string): DshFile {
  const st = fs.statSync(file);
  const base = { size: st.size, mtimeMs: st.mtimeMs };
  if (!unzstd) return { ...parseDshText('', base), error: '这个 Node 解不开 zstd' };
  let text = '';
  try { text = unzstd(fs.readFileSync(file)).toString('utf8'); } catch { return parseDshText('', base); }
  return parseDshText(text, base);
}

// ---------- 会话状态 ----------
// 轮次没收尾、程序开着、文件十分钟内还在写 → 在跑；轮次收尾了（或没收尾但程序已经不写了）且没超过 staleDays → 等你。
export function dshSession(file: string, cf: DshFile, s: Settings, running: boolean, now = Date.now()): Session | null {
  if (cf.child || cf.recognized === 0) return null;
  const agg = cf.agg;
  if (!agg.prompts) return null; // 新开了还没说过话
  const id = cf.id || path.basename(path.dirname(file)).replace(/^session-/, '');
  const lastTs = agg.lastTs || cf.mtimeMs;
  const fresh = now - cf.mtimeMs;
  let state: Session['state'] = 'closed';
  let hint = '';
  if (cf.openTurn && running && fresh < 10 * MIN) {
    state = 'running';
    if (agg.pendingTool && fresh > 3 * MIN) hint = `${clip(agg.pendingTool, 30)} 已经 ${Math.round(fresh / MIN)} 分钟没动静`;
  } else if (now - lastTs < s.staleDays * DAY) {
    state = 'waiting';
    if (cf.openTurn) hint = '这一轮没有正常结束（程序可能被关了）';
    else if (agg.lastStop === 'error') hint = '这一轮出错停下了：' + cf.error;
    else if (agg.interrupted) hint = '这一轮被中断了';
  }
  return {
    key: 'deepseek:' + id, id, agent: 'deepseek', agentLabel: 'DeepSeek', file,
    cwd: cf.cwd, title: clip(cf.title || agg.firstPrompt, 30) || id.slice(0, 8),
    state, hint, since: state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs), lastTs, agg,
  };
}

// ---------- 扫描 ----------
const CACHE_NAME = 'scan-deepseek.json';
const CACHE_VERSION = 1;
let files: Record<string, DshFile> = {};
let loaded = false;
let dirty = false;

export function listDshFiles(home: string, cutoff: number): string[] {
  const out: string[] = [];
  let projs: string[] = [];
  try { projs = fs.readdirSync(sessionsDir(home)); } catch { return out; }
  for (const p of projs) {
    let ss: string[] = [];
    try { ss = fs.readdirSync(path.join(sessionsDir(home), p)); } catch { continue; }
    for (const sdir of ss) {
      if (!sdir.startsWith('session-')) continue;
      const f = path.join(sessionsDir(home), p, sdir, FILE);
      const st = safeStat(f);
      if (st && st.mtimeMs >= cutoff) out.push(f);
    }
  }
  return out;
}

export function scanDsh(s: Settings, running: boolean, opts: { home?: string; budgetBytes?: number; cache?: boolean; now?: number } = {}): ScanResult {
  const home = opts.home || DSH_HOME;
  if (!fs.existsSync(sessionsDir(home))) return missing('会话目录');
  const useCache = opts.cache !== false;
  if (useCache && !loaded) {
    const c = readCache<any>(CACHE_NAME, null);
    if (c && c.version === CACHE_VERSION && c.files) files = c.files;
    loaded = true;
  }
  const now = opts.now ?? Date.now();
  const list = listDshFiles(home, now - s.scanDays * DAY);
  const seen = new Set(list);
  let budget = opts.budgetBytes ?? 96 * 1024 * 1024;
  let pending = 0;
  const sessions: Session[] = [];
  // 新的先读：预热时最近的会话先出来
  list.sort((a, b) => (safeStat(b)?.mtimeMs || 0) - (safeStat(a)?.mtimeMs || 0));
  for (const f of list) {
    const st = safeStat(f); if (!st) continue;
    let cf = files[f];
    if (!cf || cf.size !== st.size || cf.mtimeMs !== st.mtimeMs) {
      if (budget <= 0) { pending++; if (!cf) continue; } // 留给下一轮；旧结果先用着
      else {
        budget -= st.size * 3; // 压缩比大约三比一
        try { cf = files[f] = parseDshFile(f); dirty = true; } catch { continue; }
      }
    }
    const se = dshSession(f, cf, s, running, now);
    if (se) sessions.push(se);
  }
  for (const k of Object.keys(files)) if (!seen.has(k)) { delete files[k]; dirty = true; }
  if (useCache && dirty) { writeCache(CACHE_NAME, { version: CACHE_VERSION, files }); dirty = false; }
  if (!unzstd) return { sessions: [], ok: false, tag: '读不了：这个 Node 版本解不开 zstd 压缩的会话记录' };
  return { sessions, ok: true, tag: `已接上 · ${sessions.length} 个会话`, pending };
}

const source: AgentSource = {
  id: 'deepseek', name: 'DeepSeek Harness',
  reads: () => '读 ~/.dsh 下压缩的会话记录（只读）',
  scan: async (ctx: ScanCtx) => scanDsh(ctx.settings, await appRunning(/DeepSeek Harness\.app\/Contents\/MacOS\//), { budgetBytes: ctx.budgetBytes }),
  watch: () => (fs.existsSync(sessionsDir(DSH_HOME)) ? [{ dir: sessionsDir(DSH_HOME), recursive: true, filter: (f: string) => f.endsWith('.zstd') }] : []),
  // 包里登记的 dsh:// 链接只认 dsh://open，页面也没有会话路由，没有命令行续接。
  // 左侧栏按项目分组、每条会话是一行"标题 相对时间"，借辅助功能按那一行（分组行的名字是工作目录的末段）
  open: {
    app: () => 'DeepSeek Harness',
    ax: (se) => ({ bundle: 'com.deepseek.dsh', project: se.cwd ? path.basename(se.cwd) : '', rows: true }),
  },
  notice: { bundles: ['com.deepseek.dsh'], names: ['DeepSeek Harness', 'DeepSeek'] },
};
export default source;
