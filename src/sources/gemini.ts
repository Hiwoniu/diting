// Gemini：两样东西放在一个信源里。
// 1. Gemini 桌面版（com.google.GeminiMacOS）：对话在云端，本机 ~/Library/Application Support/com.google.GeminiMacOS/ 只有设置、
//    登录和 MCP 配置，没有对话记录 → C 档，靠旁听它的系统通知。
// 2. Gemini CLI：会话写在 ~/.gemini/tmp/<项目>/chats/session-*.json（{sessionId, startTime, lastUpdated, messages:[{type:'user'|'gemini'|…,
//    content, toolCalls, timestamp}]}），读得到就全文接进来，agentLabel 写 'Gemini CLI'。
//    ~/.gemini/antigravity 是 Antigravity 信源的地盘，这里不碰。本机目前没装 Gemini CLI（没有 tmp 目录），格式按它公开的记录格式写。只读。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, safeStat } from '../util.ts';
import type { Session, Agg } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanCtx, ScanResult } from './types.ts';
import { appRunning, virtualRoot } from './common.ts';

export const GEMINI_HOME = process.env.DITING_GEMINI_HOME || path.join(os.homedir(), '.gemini');
export const GEMINI_DESKTOP_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'com.google.GeminiMacOS');
const tmpDir = (home: string) => path.join(home, 'tmp');
export const GEMINI_CLI_ROOT = virtualRoot('Gemini CLI');

function partsText(c: any): string {
  if (typeof c === 'string') return c.trim();
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' && !p.thought ? p.text : '')).filter(Boolean).join('\n').trim();
  if (c && typeof c.text === 'string') return c.text.trim();
  return '';
}
const tsOf = (v: any) => { const n = typeof v === 'number' ? v : Date.parse(String(v ?? '')); return Number.isFinite(n) && n > 0 ? n : 0; };

export type GeminiChat = { id: string; agg: Agg; openTurn: boolean; ask: string; recognized: number };

// 一份会话记录（整份 JSON，或逐行 JSON 拼回来的消息数组）→ 聚合
export function parseGeminiChat(doc: any): GeminiChat {
  const agg = emptyAgg();
  const gc: GeminiChat = { id: typeof doc?.sessionId === 'string' ? doc.sessionId : '', agg, openTurn: false, ask: '', recognized: 0 };
  const start = tsOf(doc?.startTime);
  if (start) agg.firstTs = start;
  for (const m of Array.isArray(doc?.messages) ? doc.messages : []) {
    if (!m || typeof m !== 'object') continue;
    const ts = tsOf(m.timestamp);
    if (m.type === 'user') {
      const t = partsText(m.content);
      // 斜杠命令（/clear、/stats…）不算一句话
      if (t && !/^\/\w+/.test(t)) { noteHumanPrompt(agg, ts, t); gc.openTurn = true; gc.ask = ''; gc.recognized++; }
    } else if (m.type === 'gemini') {
      gc.recognized++;
      if (typeof m.model === 'string') agg.model = m.model;
      const t = partsText(m.content);
      const calls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
      let open = '';
      for (const c of calls) {
        agg.tools++;
        const name = clip(c?.displayName || c?.name || 'tool', 40);
        const st = String(c?.status || '');
        if (/awaiting|approval|confirm/i.test(st)) gc.ask = '等你批准：' + name;
        if (!st || /executing|scheduled|validating|awaiting|pending/i.test(st)) open = name;
        const f = c?.args && (c.args.file_path || c.args.absolute_path || c.args.path);
        if (/write|replace|edit/i.test(String(c?.name)) && typeof f === 'string' && !agg.files.includes(f)) agg.files.push(f);
      }
      noteAgentActivity(agg, ts, t ? [t] : [], open, open ? 'tool_use' : '');
      // 有正文、没有还在跑的工具：这一轮说完了
      if (t && !open) { gc.openTurn = false; agg.lastStop = 'end_turn'; agg.pendingTool = ''; }
      else if (!open && calls.length) { agg.pendingTool = ''; }
    } else if (m.type === 'error') {
      noteAgentActivity(agg, ts, [], '', 'error'); gc.openTurn = false;
    } else if (m.type === 'info' && /cancel|interrupt|取消/i.test(partsText(m.content))) {
      agg.interrupted = true; noteAgentActivity(agg, ts, [], '', 'interrupted'); gc.openTurn = false;
    }
  }
  const upd = tsOf(doc?.lastUpdated);
  if (upd) agg.lastTs = Math.max(agg.lastTs, upd);
  return gc;
}

export function readGeminiChat(file: string): GeminiChat | null {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  if (file.endsWith('.jsonl')) {
    // 逐行：开头一行是会话信息，其余是消息
    const doc: any = { messages: [] };
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let o: any; try { o = JSON.parse(line); } catch { continue; }
      if (o && typeof o.type === 'string' && 'content' in o) doc.messages.push(o);
      else if (o && typeof o === 'object') Object.assign(doc, o, { messages: doc.messages });
    }
    return parseGeminiChat(doc);
  }
  try { return parseGeminiChat(JSON.parse(text)); } catch { return null; }
}

// 项目目录：新版在 tmp/<项目>/.project_root 里写着；没有就归到虚拟项目
function projectRoot(dir: string): string {
  try { const p = fs.readFileSync(path.join(dir, '.project_root'), 'utf8').trim(); if (p.startsWith('/')) return p; } catch {}
  return GEMINI_CLI_ROOT;
}

export function geminiCliSession(file: string, gc: GeminiChat, cwd: string, s: Settings, running: boolean, mtimeMs: number, now = Date.now()): Session | null {
  const agg = gc.agg;
  if (!gc.recognized || !agg.prompts) return null;
  const lastTs = agg.lastTs || mtimeMs;
  if (lastTs < now - s.scanDays * DAY) return null;
  agg.cwd = cwd;
  const id = gc.id || path.basename(file).replace(/\.jsonl?$/, '');
  const fresh = now - mtimeMs;
  let state: Session['state'] = 'closed';
  let hint = '';
  if (gc.openTurn && running && fresh < 10 * MIN && !gc.ask) state = 'running';
  else if (now - lastTs < s.staleDays * DAY) {
    state = 'waiting';
    if (gc.ask) hint = gc.ask;
    else if (gc.openTurn) hint = '这一轮没有正常结束（命令行可能被关了）';
    else if (agg.lastStop === 'error') hint = '这一轮出错停下了';
  }
  return {
    key: 'gemini:' + id, id, agent: 'gemini', agentLabel: 'Gemini CLI', file, cwd,
    title: clip(agg.firstPrompt, 30) || id.slice(0, 8), state, hint,
    since: state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs), lastTs, agg,
  };
}

// 按大小 + 修改时间缓存，文件没变不重读
const cache = new Map<string, { size: number; mtimeMs: number; gc: GeminiChat | null }>();

export function scanGeminiCli(s: Settings, running: boolean, home = GEMINI_HOME, now = Date.now()): { sessions: Session[]; found: boolean } {
  const root = tmpDir(home);
  let projs: string[] = [];
  try { projs = fs.readdirSync(root); } catch { return { sessions: [], found: false }; }
  const cutoff = now - s.scanDays * DAY;
  const sessions: Session[] = [];
  const seen = new Set<string>();
  for (const p of projs) {
    const dir = path.join(root, p);
    const chats = path.join(dir, 'chats');
    let names: string[] = [];
    try { names = fs.readdirSync(chats); } catch { continue; }
    const cwd = projectRoot(dir);
    for (const n of names) {
      if (!/^session-.*\.jsonl?$/.test(n)) continue;
      const f = path.join(chats, n);
      const st = safeStat(f); if (!st || st.mtimeMs < cutoff) continue;
      seen.add(f);
      let c = cache.get(f);
      if (!c || c.size !== st.size || c.mtimeMs !== st.mtimeMs) { c = { size: st.size, mtimeMs: st.mtimeMs, gc: readGeminiChat(f) }; cache.set(f, c); }
      if (!c.gc) continue;
      const se = geminiCliSession(f, c.gc, cwd, s, running, st.mtimeMs, now);
      if (se) sessions.push(se);
    }
  }
  for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
  return { sessions, found: true };
}

const source: AgentSource = {
  id: 'gemini', name: 'Gemini',
  reads: () => '桌面版：对话在云端，靠旁听通知；Gemini CLI：读 ~/.gemini/tmp 下的会话记录',
  scan: async (ctx: ScanCtx): Promise<ScanResult> => {
    const running = await appRunning(/(^|\/|\s)gemini(\s|$)|@google\/gemini-cli/);
    const cli = scanGeminiCli(ctx.settings, running);
    const desktop = fs.existsSync('/Applications/Gemini.app') || fs.existsSync(GEMINI_DESKTOP_DIR);
    const parts: string[] = [];
    if (desktop) parts.push('桌面版的对话在云端，本机只有设置，靠旁听通知');
    parts.push(cli.found ? `Gemini CLI ${cli.sessions.length} 个会话` : '没有发现 Gemini CLI 的会话记录');
    // 信源页的标签由通知通道写（notice.only），这里把实际情况写进 note
    return { sessions: cli.sessions, ok: desktop || cli.found, tag: desktop ? '会话在云端，靠通知旁听' : '没有发现', note: parts.join('；') };
  },
  watch: () => (fs.existsSync(tmpDir(GEMINI_HOME)) ? [{ dir: tmpDir(GEMINI_HOME), recursive: true, filter: (f: string) => /session-.*\.jsonl?$/.test(f) }] : []),
  open: {
    // 命令行会话回到工作目录里自己开；桌面版只能调到前面
    app: (se) => (se.agentLabel === 'Gemini CLI' ? '' : 'Gemini'),
    appName: 'Gemini',
  },
  notice: { bundles: ['com.google.GeminiMacOS'], names: ['Gemini'], only: true },
};
export default source;
