// Grok Bot（com.anysphere.sand）：会话在云端沙盒里，本机只有界面留的副本：
// ~/Library/Application Support/Grok Bot/sand-client-persistence/<base32 编码的键>.blob，每个是 {schemaVersion, value} 的 JSON。
// 键 sand.client.slice.account.<账号>.roster.last-roster：侧栏列表（每个 bot 一行：名字、最后活动时间、未读数、等你回复）；
// 键 sand.client.slice.account.<账号>.transcript.replicas.<bot 编号>：这个 bot 最近的对话（最多约 200 条）。
// 一个 bot 就是一条长对话。全文档位，但副本可能比云端旧，最后活动时间以列表为准。只读。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanCtx, ScanResult } from './types.ts';
import { appRunning, memo, missing, virtualRoot } from './common.ts';

export const GROK_DIR = process.env.DITING_GROKBOT_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Grok Bot', 'sand-client-persistence');
export const GROK_ROOT = virtualRoot('Grok Bot');

// 文件名是小写、不补等号的 base32
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function b32decode(s: string): string {
  let bits = 0, val = 0;
  const out: number[] = [];
  for (const c of s) {
    const i = B32.indexOf(c);
    if (i < 0) return '';
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { bits -= 8; out.push((val >> bits) & 0xff); }
  }
  return Buffer.from(out).toString('utf8');
}
export function b32encode(s: string): string {
  let bits = 0, val = 0, out = '';
  for (const b of Buffer.from(s, 'utf8')) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += B32[(val >> bits) & 31]; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

type Blobs = { rosters: Map<string, string>; transcripts: Map<string, string> }; // 账号 → 文件；bot 编号 → 文件
export function listBlobs(dir: string): Blobs | null {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const b: Blobs = { rosters: new Map(), transcripts: new Map() };
  for (const n of names) {
    if (!n.endsWith('.blob')) continue;
    const key = b32decode(n.slice(0, -5));
    let m = /^sand\.client\.slice\.account\.(.+)\.roster\.last-roster$/.exec(key);
    if (m) { b.rosters.set(m[1], path.join(dir, n)); continue; }
    m = /^sand\.client\.slice\.account\.(.+)\.transcript\.replicas\.([\w-]+)$/.exec(key);
    if (m) b.transcripts.set(m[2], path.join(dir, n));
  }
  return b;
}

function readValue(file: string): any {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j.value : null; } catch { return null; }
}

// 对话里有一条 Agent 问你、你还没答的：选项卡片没选、表单没填、本机操作没批
export function askOf(e: any): string {
  const m = e?.message;
  if (!m || e.kind !== 'send-message') return '';
  if (m.type === 'widget' && !('respondedValue' in e)) return '等你选择：' + clip(m.widget?.prompt || '', 40);
  if (m.type === 'user-form' && !e.formResolution) return '等你填表：' + clip(m.formRequest?.title || '', 40);
  if (m.type === 'local-tool-permission' && /^(pending|asking|requested)$/.test(String(m.ask?.status || ''))) return '等你批准：' + clip(m.ask?.action || '本机操作', 30);
  if (m.type === 'auto-review-approval' && /^(pending|asking|requested)$/.test(String(m.approval?.status || ''))) return '等你批准：' + clip(m.approval?.summary || '', 40);
  return '';
}

function agentText(m: any): string {
  if (!m) return '';
  if (m.type === 'text') return String(m.content || '');
  if (m.type === 'attachment') return '发来文件：' + (m.file_name || '');
  if (m.type === 'widget') return String(m.widget?.prompt || '');
  if (m.type === 'user-form') return String(m.formRequest?.title || '');
  return '';
}

export type GrokRow = {
  id: string; name?: string; createdAt?: number; lastActivityAt?: number; unreadCount?: number; hasUnread?: boolean;
  awaitingUserResponse?: any; lastEntry?: { kind?: string; text?: string }; isHiddenFromSidebar?: boolean; isRemovedFromSidebar?: boolean;
};

// 一个 bot 的副本 + 列表行 → 会话。最后一条是你说的、刚说不久、程序开着 → 在跑；最近几天动过 → 等你；更早 → 关了
export function grokSession(row: GrokRow, entries: any[], s: Settings, running: boolean, file: string, now = Date.now()): Session | null {
  const agg = emptyAgg();
  agg.sessionIds = [row.id];
  agg.cwd = GROK_ROOT;
  let lastUserTs = 0, lastAgentTs = 0, ask = '';
  const list = (Array.isArray(entries) ? entries : []).slice().sort((a, b) => (a?.seq ?? 0) - (b?.seq ?? 0));
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const ts = typeof e.timestampMs === 'number' ? e.timestampMs : 0;
    if (e.kind === 'message' && e.role === 'user') {
      noteHumanPrompt(agg, ts, String(e.content || '')); lastUserTs = ts; ask = '';
    } else if (e.kind === 'user-attachment') {
      if (ts) agg.lastTs = Math.max(agg.lastTs, ts);
    } else if (e.kind === 'send-message') {
      const t = agentText(e.message);
      noteAgentActivity(agg, ts, t ? [t] : [], '', '');
      lastAgentTs = ts;
      ask = askOf(e) || ask;
      if (e.message?.type === 'widget' && 'respondedValue' in e) ask = '';
      if (e.message?.type === 'attachment' && e.message.file_name && !agg.files.includes(e.message.file_name)) agg.files.push(e.message.file_name);
    } else if (e.kind === 'voice-call') {
      if (ts) agg.lastTs = Math.max(agg.lastTs, ts);
    }
  }
  const rosterTs = Number(row.lastActivityAt) || 0;
  // 副本比列表旧：用列表里的最后一句补上
  if (rosterTs > agg.lastTs + 1000 && row.lastEntry?.text) { noteAgentActivity(agg, rosterTs, [row.lastEntry.text], '', ''); lastAgentTs = rosterTs; }
  const lastTs = Math.max(agg.lastTs, rosterTs);
  if (!lastTs || lastTs < now - s.scanDays * DAY) return null;
  agg.lastTs = lastTs;
  agg.firstTs ||= Number(row.createdAt) || lastTs;
  agg.title = (row.name || '').trim();
  if (!agg.prompts) { agg.prompts = 1; agg.firstPrompt = agg.lastPrompt = clip(agg.title || 'Grok Bot 对话', 600); }
  if (lastAgentTs >= lastUserTs && lastAgentTs) agg.lastStop = 'end_turn';
  if (ask) { agg.pendingTool = ask; agg.pendingToolTs = lastAgentTs; }

  let state: Session['state'] = 'closed';
  let hint = '';
  const userLast = lastUserTs > lastAgentTs;
  if (userLast && running && now - lastUserTs < 10 * MIN) state = 'running';
  else if (now - lastTs < s.staleDays * DAY) {
    state = 'waiting';
    if (row.awaitingUserResponse) hint = '它在等你回复';
    else if (ask) hint = ask;
    else if (userLast) hint = '最后一句是你发的，还没看到回复';
    else if (row.unreadCount || row.hasUnread) hint = row.unreadCount ? `有 ${row.unreadCount} 条新消息还没看` : '有新消息还没看';
  }
  return {
    key: 'grokbot:' + row.id, id: row.id, agent: 'grokbot', agentLabel: 'Grok Bot', file,
    cwd: GROK_ROOT, title: clip(agg.title || agg.firstPrompt, 30) || row.id.slice(0, 8), state, hint,
    since: state === 'running' ? lastUserTs : lastTs, lastTs, agg,
  };
}

export function scanGrok(s: Settings, running: boolean, dir = GROK_DIR, now = Date.now()): ScanResult {
  const b = listBlobs(dir);
  if (!b) return missing('Grok Bot 的本地数据');
  if (!b.rosters.size) return missing('Grok Bot 的对话列表', '还没登录或还没建过 bot');
  const rows = new Map<string, GrokRow>();
  for (const f of b.rosters.values()) {
    const v = readValue(f);
    for (const r of Array.isArray(v?.rows) ? v.rows : []) {
      if (!r || typeof r.id !== 'string' || r.isRemovedFromSidebar || r.isHiddenFromSidebar) continue;
      const cur = rows.get(r.id);
      if (!cur || (r.lastActivityAt || 0) > (cur.lastActivityAt || 0)) rows.set(r.id, r);
    }
  }
  const sessions: Session[] = [];
  for (const r of rows.values()) {
    const tf = b.transcripts.get(r.id);
    const entries = tf ? readValue(tf)?.entries : [];
    const se = grokSession(r, entries, s, running, tf || '', now);
    if (se) sessions.push(se);
  }
  return { sessions, ok: true, tag: `已接上 · ${sessions.length} 个 bot 对话（共 ${rows.size} 个 bot）` };
}

// 目录里文件的大小和修改时间都没变，一分钟内不重读
function dirKey(dir: string) {
  let key = '';
  try { for (const n of fs.readdirSync(dir)) if (n.endsWith('.blob')) { const st = fs.statSync(path.join(dir, n)); key += `${n.length}:${st.size}:${st.mtimeMs};`; } } catch {}
  return key;
}
let grokRunning = false;
const grokScan = memo(
  async (ctx: ScanCtx) => {
    grokRunning = await appRunning(/Grok Bot\.app\/Contents\/MacOS\/Grok Bot(\s|$)/);
    return `${grokRunning}:${ctx.settings.scanDays}:${ctx.settings.staleDays}:` + dirKey(GROK_DIR);
  },
  async (ctx) => scanGrok(ctx.settings, grokRunning),
);

const source: AgentSource = {
  id: 'grokbot', name: 'Grok Bot',
  reads: () => '读 Grok Bot 界面在本机留的对话副本（只读）',
  scan: grokScan,
  watch: () => (fs.existsSync(GROK_DIR) ? [{ dir: GROK_DIR, filter: (f: string) => f.endsWith('.blob') }] : []),
  // grokbot:// 只查到侧栏和登录回调的路由，没有打开某个 bot 的
  open: { app: () => 'Grok Bot' },
  notice: { bundles: ['com.anysphere.sand'], names: ['Grok Bot', 'Grok'] },
};
export default source;
