// 咕咕（Gugu）：也是一个并行跑多家 Agent 的壳，但和 Orca 不同，它给每家 Agent 单独建了一份 home（~/.gugu/agent-homes/<家>/），
// 不和用户自己的 ~/.claude、~/.gemini 同步，所以它开的会话现有信源读不到。会话登记在桌面数据目录（~/.gugu/desktop-user-data-path
// 里写着，默认 ~/Library/Application Support/咕咕）的 gugu4.db：sessions 表一行一个会话（标题、provider、agent_status、
// last_interacted_at、archived_at…），messages 表逐条存消息（sender、content、timestamp）。
// 本机这份库目前没有会话（应用已卸载），格式照库里的建表语句写，状态值没见过真实数据，判断从宽。SQLite 只读 / 快照读。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, sqliteQuery } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanCtx, ScanResult } from './types.ts';
import { appRunning, fileKey, memo, missing, virtualRoot } from './common.ts';

export const GUGU_HOME = process.env.DITING_GUGU_HOME || path.join(os.homedir(), '.gugu');
export const GUGU_ROOT = virtualRoot('咕咕');

// 桌面数据目录：~/.gugu/desktop-user-data-path 里写着；读不到用默认位置
export function guguDataDir(home = GUGU_HOME): string {
  try { const p = fs.readFileSync(path.join(home, 'desktop-user-data-path'), 'utf8').trim(); if (p.startsWith('/')) return p; } catch {}
  return path.join(os.homedir(), 'Library', 'Application Support', '咕咕');
}
export const guguDb = (home = GUGU_HOME) => path.join(guguDataDir(home), 'gugu4.db');

// 时间：SQLite 的 CURRENT_TIMESTAMP（UTC、空格分隔）、ISO，或毫秒数
export function parseGuguTime(v: any): number {
  if (typeof v === 'number') return v > 1e12 ? v : v > 1e9 ? v * 1000 : 0;
  const t = String(v ?? '').trim();
  if (!t) return 0;
  if (/^\d+$/.test(t)) return parseGuguTime(Number(t));
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(t);
  const ms = Date.parse(m ? `${m[1]}T${m[2]}Z` : t);
  return Number.isFinite(ms) && ms > 946684800000 ? ms : 0;
}

const isUser = (sender: any) => /^(user|human|me|self)$/i.test(String(sender || ''));
const busyStatus = (st: string) => /run|work|busy|think|stream|progress|execut|generat/i.test(st);
const askStatus = (st: string) => /approv|permission|input|question|confirm|attention|blocked|wait/i.test(st);

export type GuguRow = {
  id: string; title?: any; provider?: any; created_at?: any; updated_at?: any; last_interacted_at?: any;
  agent_status?: any; agent_status_seen?: any; agent_status_detail?: any; archived_at?: any; parent_session_id?: any; project_path?: any;
};
export type GuguMsg = { session_id: string; sender: string; content: string; timestamp: any };

export function guguSession(r: GuguRow, msgs: GuguMsg[], s: Settings, running: boolean, file: string, now = Date.now()): Session | null {
  if (r.archived_at || r.parent_session_id) return null; // 归档的、子会话不列
  const agg = emptyAgg();
  const id = String(r.id);
  agg.sessionIds = [id];
  let lastUser = false;
  for (const m of msgs) {
    const ts = parseGuguTime(m.timestamp);
    const text = String(m.content ?? '').trim();
    if (isUser(m.sender)) { noteHumanPrompt(agg, ts, text || '[空消息]'); lastUser = true; }
    else { noteAgentActivity(agg, ts, text ? [text] : [], '', ''); lastUser = false; }
  }
  const lastTs = Math.max(agg.lastTs, parseGuguTime(r.last_interacted_at), parseGuguTime(r.updated_at));
  if (!lastTs || lastTs < now - s.scanDays * DAY) return null;
  agg.lastTs = lastTs;
  agg.firstTs = parseGuguTime(r.created_at) || agg.firstTs || lastTs;
  agg.title = typeof r.title === 'string' ? r.title.trim() : '';
  agg.cwd = typeof r.project_path === 'string' && r.project_path.startsWith('/') ? r.project_path : GUGU_ROOT;
  if (!agg.prompts) {
    if (!agg.title) return null;
    agg.prompts = 1; agg.firstPrompt = agg.lastPrompt = clip(agg.title, 600);
  }
  const st = String(r.agent_status || '');
  const detail = typeof r.agent_status_detail === 'string' ? clip(r.agent_status_detail, 40) : '';
  if (!busyStatus(st) && !lastUser) agg.lastStop = 'end_turn';
  let state: Session['state'] = 'closed';
  let hint = '';
  if (busyStatus(st) && running && now - lastTs < 10 * MIN) state = 'running';
  else if (now - lastTs < s.staleDays * DAY) {
    state = 'waiting';
    if (askStatus(st)) { hint = '它在等你：' + (detail || st); agg.pendingTool = hint; agg.pendingToolTs = lastTs; }
    else if (/error|fail/i.test(st)) hint = '出错停下了' + (detail ? '：' + detail : '');
    else if (busyStatus(st)) hint = '这一轮没有正常结束（程序可能被关了）';
    else if (Number(r.agent_status_seen) === 0) hint = '有新回复还没看';
  }
  const prov = typeof r.provider === 'string' && r.provider ? r.provider : '';
  return {
    key: 'gugu:' + id, id, agent: 'gugu', agentLabel: prov ? '咕咕 · ' + prov : '咕咕', file,
    cwd: agg.cwd, title: clip(agg.title || agg.firstPrompt, 30) || id.slice(0, 8), state, hint,
    since: lastTs, lastTs, agg, origin: prov,
  };
}

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

export async function scanGugu(s: Settings, running: boolean, db = guguDb(), now = Date.now()): Promise<ScanResult> {
  if (!fs.existsSync(db)) return missing('咕咕的会话库');
  const cutoff = new Date(now - (s.scanDays + 1) * DAY).toISOString().slice(0, 19).replace('T', ' ');
  const rows = await sqliteQuery(db, `select s.id, s.title, s.provider, s.created_at, s.updated_at, s.last_interacted_at, s.agent_status, s.agent_status_seen,
      s.agent_status_detail, s.archived_at, s.parent_session_id, p.path as project_path
    from sessions s left join projects p on p.id = s.project_id
    where coalesce(s.last_interacted_at, s.updated_at) >= ${q(cutoff)} order by coalesce(s.last_interacted_at, s.updated_at) desc limit 300`)
    // projects 表没有 path 列时退回不带项目路径
    ?? await sqliteQuery(db, `select id, title, provider, created_at, updated_at, last_interacted_at, agent_status, agent_status_seen, agent_status_detail, archived_at, parent_session_id
      from sessions where coalesce(last_interacted_at, updated_at) >= ${q(cutoff)} order by coalesce(last_interacted_at, updated_at) desc limit 300`);
  if (rows === null) return { sessions: [], ok: false, tag: '读取出错：会话库的表结构没认出来' };
  if (!rows.length) return { sessions: [], ok: true, tag: '已接上 · 最近没有会话' };
  const ids = rows.map((r: any) => q(String(r.id))).join(',');
  const msgs = await sqliteQuery(db, `select session_id, sender, substr(content, 1, 3000) as content, timestamp from (
      select rowid as rid, session_id, sender, content, timestamp,
        row_number() over (partition by session_id order by timestamp desc, rowid desc) as rn,
        row_number() over (partition by session_id, sender order by timestamp, rowid) as rr
      from messages where session_id in (${ids})
    ) where rn <= 40 or rr = 1 order by timestamp, rid`) || [];
  const by = new Map<string, GuguMsg[]>();
  for (const m of msgs) { const k = String(m.session_id); if (!by.has(k)) by.set(k, []); by.get(k)!.push(m); }
  const sessions: Session[] = [];
  for (const r of rows) { const se = guguSession(r, by.get(String(r.id)) || [], s, running, db, now); if (se) sessions.push(se); }
  return { sessions, ok: true, tag: `已接上 · ${sessions.length} 个会话` };
}

let guguRunning = false;
const guguScan = memo(
  async (ctx: ScanCtx) => {
    guguRunning = await appRunning(/(咕咕|Gugu)\.app\/Contents\/MacOS\//i);
    return `${guguRunning}:${ctx.settings.scanDays}:${ctx.settings.staleDays}` + fileKey(guguDb());
  },
  async (ctx) => scanGugu(ctx.settings, guguRunning),
);

const source: AgentSource = {
  id: 'gugu', name: '咕咕',
  reads: () => '读咕咕桌面版本地会话库的只读副本',
  scan: guguScan,
  watch: () => { const d = guguDataDir(); return fs.existsSync(d) ? [{ dir: d, filter: (f: string) => f.startsWith('gugu4.db') }] : []; },
  // 本机已卸载，查不到包标识和链接；程序名按数据目录名猜的
  open: { app: () => '咕咕' },
  notice: { bundles: [], names: ['咕咕', 'Gugu'] },
};
export default source;
