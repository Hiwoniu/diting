// 纳米Work（360，com.qihoo.namiwork.desktop）：底子是 OpenClaw（记录里带 __openclaw 字段），会话记录用的是 Pi 那套逐行格式。
// 以下结构 2026-12-05 照本机第一条真实对话实测（一问一答，没有调工具）：
//   ~/.namiwork/agents/<agent>/sessions/<账号号>/
//     <会话号>.jsonl         会话主数据。第一行 {type:"session", version:3, id:<会话号>, sessionKey:"agent:namiwork:main", cwd, timestamp}；
//                            之后每行 {type:"message", id, parentId, timestamp, message:{role, content:[…], timestamp(毫秒)}}。
//                            user 的 content 是 [{type:"text", text}]；assistant 先来一条只有 {type:"task_guide"} 的"收到，这就处理"
//                            （omitFromModelContext，没有 stopReason，不算回复），正式回复是 [{type:"text"}] + stopReason:"stop"，
//                            另带 usage、__openclaw.runTiming.terminalReason:"completed"。
//     sessions.json         { <sessionKey>: { sessionId, updatedAt(毫秒), abortedLastRun, … } }
//     _session-meta.json    { <会话号>: { aiTitle（标题，取第一句话生成）, aiTitleUpdatedAt, readAt（用户看过的时间，毫秒） } }
// 实测没用上的：~/.namiwork/data/sessions/sessions.db 的 session_metadata 只有一行登记（message_count=0、name 空、
// last_activity 停在创建时间、state=idle），sessions 表 0 行，acp-sessions.db 也是空的，所以不再读库；
// runtime/nami-harness/sessions/…/rollout-*.jsonl 是底层引擎的续写记录（带系统提示和环境），不是主数据，也不读。
// 推断、没见过真实数据的：调工具的写法（照 Pi：assistant 里 {type:"toolCall"}、stopReason:"toolUse"，再来 role:"toolResult"）、
// 出错 / 被打断时的 stopReason（error / aborted）、abortedLastRun 为 true 的含义、会话改名的 session_info 记录。
// 解析直接用 pi.ts 的 piRecord / piAgg。只读，不碰任何文件。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, clip, readJson, safeStat } from '../util.ts';
import type { Session } from '../types.ts';
import type { AgentSource, ScanCtx, ScanResult } from './types.ts';
import { appRunning, memo, missing, readJsonlLines, virtualRoot } from './common.ts';
import { piAgg, piRecord, piState, type PiHeader, type PiParsed, type PiRec } from './pi.ts';

// 测试用 DITING_NAMIWORK_HOME 指到造的样例目录
export const namiHome = () => process.env.DITING_NAMIWORK_HOME || path.join(os.homedir(), '.namiwork');
export const namiAgentsDir = (home = namiHome()) => path.join(home, 'agents');
export const NAMI_ROOT = virtualRoot('纳米Work');

// 会话文件：agents/*/sessions/*/*.jsonl（_ 开头的是程序自己的旁注文件，不是会话）
export type NamiFile = { file: string; size: number; mtimeMs: number };
export function namiFiles(home = namiHome(), cutoff = 0): NamiFile[] {
  const out: NamiFile[] = [];
  const ls = (d: string) => { try { return fs.readdirSync(d); } catch { return []; } };
  const root = namiAgentsDir(home);
  for (const agent of ls(root)) {
    const sd = path.join(root, agent, 'sessions');
    for (const acct of ls(sd)) {
      const dir = path.join(sd, acct);
      for (const n of ls(dir)) {
        if (!n.endsWith('.jsonl') || n.startsWith('_') || n.startsWith('.')) continue;
        const p = path.join(dir, n);
        const st = safeStat(p);
        if (st && st.isFile() && st.mtimeMs >= cutoff) out.push({ file: p, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  return out;
}

// 解析一个会话文件。只有 task_guide（"收到，这就处理"）的 assistant 记录：没正文、没调工具、没有 stopReason，
// 当成普通回复会把这一轮算成"已停下"，这里改成 other 跳过——正式回复写出来之前这一轮都算没结束
export function parseNamiFile(file: string): PiParsed {
  const { records } = readJsonlLines(file, 0);
  let header: PiHeader | null = null;
  const recs: PiRec[] = [];
  for (const o of records) {
    const x = piRecord(o);
    if (x.header && !header) header = x.header;
    if (!x.rec) continue;
    const r = x.rec;
    if (r.kind === 'assistant' && !r.text && !r.tools?.length && !r.stop) recs.push({ ...r, kind: 'other' });
    else recs.push(r);
  }
  return piAgg(header, recs);
}

// 同目录的两个旁注文件：标题 / 看过的时间按会话号，abortedLastRun 按 sessionKey → sessionId 对回会话号
export type NamiSide = { title: string; readAt: number; aborted: boolean };
export function namiSide(dir: string): Map<string, NamiSide> {
  const out = new Map<string, NamiSide>();
  const get = (id: string) => { let v = out.get(id); if (!v) { v = { title: '', readAt: 0, aborted: false }; out.set(id, v); } return v; };
  const meta = readJson<any>(path.join(dir, '_session-meta.json'), null);
  if (meta && typeof meta === 'object') {
    for (const [id, m] of Object.entries<any>(meta)) {
      if (!m || typeof m !== 'object') continue;
      const v = get(id);
      if (typeof m.aiTitle === 'string') v.title = m.aiTitle.trim();
      if (typeof m.readAt === 'number') v.readAt = m.readAt;
    }
  }
  const ss = readJson<any>(path.join(dir, 'sessions.json'), null);
  if (ss && typeof ss === 'object') {
    for (const m of Object.values<any>(ss)) if (m && typeof m.sessionId === 'string' && m.abortedLastRun === true) get(m.sessionId).aborted = true;
  }
  return out;
}

// 一个会话 → Session。桌面应用：停下了就算等你，不看进程；没停的、程序开着、文件十分钟内动过 → 在跑
export function namiSession(f: NamiFile, p: PiParsed, side: NamiSide | undefined, s: Settings, running: boolean, now = Date.now()): Session | null {
  if (!p.header || p.agg.prompts === 0) return null; // 新建了没说话的不算
  const id = p.header.id || path.basename(f.file, '.jsonl');
  const agg = { ...p.agg, cwd: NAMI_ROOT };
  const title = side?.title || p.name || agg.firstPrompt;
  agg.title = title;
  const st = piState({ ...p, agg }, f.mtimeMs, running, false, s, now);
  let { state, hint } = st;
  if (p.open && state === 'closed' && now - st.lastTs < s.staleDays * DAY) {
    state = 'waiting'; hint = '这一轮没有正常结束（程序可能被关了）';
  }
  if (state === 'waiting' && !hint) {
    if (side?.aborted) hint = '上一轮被打断了';
    else if (side?.readAt && agg.turnEndTs > side.readAt) hint = '有新回复还没看';
  }
  return {
    key: 'namiwork:' + id, id, agent: 'namiwork', agentLabel: '纳米Work', file: f.file,
    cwd: NAMI_ROOT, title: clip(title, 30) || id.slice(0, 8), state, hint,
    since: state === 'running' ? st.since : (agg.turnEndTs || st.lastTs), lastTs: st.lastTs, agg,
  };
}

// 解析结果按文件留在内存里，大小和修改时间没变就不重读
const parsed = new Map<string, { size: number; mtimeMs: number; p: PiParsed }>();
export function scanNami(s: Settings, running: boolean, home = namiHome(), now = Date.now()): ScanResult {
  if (!fs.existsSync(namiAgentsDir(home))) return missing('纳米Work 的会话目录');
  const files = namiFiles(home, now - s.scanDays * DAY).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 300);
  const seen = new Set<string>();
  const sides = new Map<string, Map<string, NamiSide>>();
  const sessions: Session[] = [];
  for (const f of files) {
    seen.add(f.file);
    let c = parsed.get(f.file);
    if (!c || c.size !== f.size || c.mtimeMs !== f.mtimeMs) {
      try { c = { size: f.size, mtimeMs: f.mtimeMs, p: parseNamiFile(f.file) }; } catch { continue; }
      parsed.set(f.file, c);
    }
    const dir = path.dirname(f.file);
    if (!sides.has(dir)) sides.set(dir, namiSide(dir));
    const id = c.p.header?.id || path.basename(f.file, '.jsonl');
    const se = namiSession(f, c.p, sides.get(dir)!.get(id), s, running, now);
    if (se) sessions.push(se);
  }
  for (const k of parsed.keys()) if (!seen.has(k)) parsed.delete(k);
  return { sessions, ok: true, tag: sessions.length ? `已接上 · ${sessions.length} 个会话` : '已接上 · 最近没有会话' };
}

// 缓存键：各会话文件和同目录旁注文件（标题、已读时间）的大小、修改时间。新消息写进 .jsonl，改标题 / 看过写进旁注
function namiKey(s: Settings): string {
  const files = namiFiles(namiHome(), Date.now() - s.scanDays * DAY);
  const dirs = new Set(files.map((f) => path.dirname(f.file)));
  let key = files.map((f) => `${f.file}:${f.size}:${f.mtimeMs}`).join('|');
  for (const d of dirs) for (const n of ['sessions.json', '_session-meta.json']) {
    const st = safeStat(path.join(d, n));
    if (st) key += `|${n}:${st.size}:${st.mtimeMs}`;
  }
  return key;
}

let namiRunning = false;
const namiScan = memo(
  async (ctx: ScanCtx) => {
    namiRunning = await appRunning(/Namiwork\.app\/Contents\/MacOS\//);
    return `${namiRunning}:${ctx.settings.scanDays}:${ctx.settings.staleDays}:` + namiKey(ctx.settings);
  },
  async (ctx) => scanNami(ctx.settings, namiRunning),
);

const source: AgentSource = {
  id: 'namiwork', name: '纳米Work',
  reads: () => '读纳米Work 的会话记录文件（只读）',
  scan: namiScan,
  // 盯 agents 整个目录：新会话会在 agents/<agent>/sessions/<账号号>/ 下新建文件
  watch: () => {
    const d = namiAgentsDir();
    return fs.existsSync(d) ? [{ dir: d, recursive: true, filter: (f: string) => /\.jsonl$|(^|\/)(sessions|_session-meta)\.json$/.test(f) }] : [];
  },
  // 登记了 namiwork:// 链接，但没查到打开某条会话的路由，只把程序调到前面
  open: { app: () => 'Namiwork', appName: '纳米Work' },
  notice: { bundles: ['com.qihoo.namiwork.desktop'], names: ['纳米Work', 'Namiwork', '纳米'] },
};
export default source;
