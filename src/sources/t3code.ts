// T3 Code（com.t3tools.t3code）：套在 Claude Code、Codex、OpenCode、Pi 等命令行外面的桌面界面。
// 数据在 ~/.t3/userdata/statev2.sqlite：orchestration_v2_projection_threads（线程：标题、项目、用哪个 Agent、归档 / 删除）、
// orchestration_v2_projection_messages（每条消息：role、payload_json.text、streaming）、orchestration_v2_projection_runs（每一轮的状态）。
// 重复问题：T3 里开的线程，底下的 Agent 照样把会话写进自己的目录（claudeAgent → ~/.claude/projects，codex → ~/.codex/sessions），
// 还有大量 import:<agent>:<会话号> 是从这些目录导入的旧会话——现有信源都读得到。所以这里只列现有信源读不到的：
// 不是导入来的、用的 Agent 也不在 COVERED 里的线程。本机 97 个线程全是 claudeAgent / codex，这部分目前为空。只读。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, sqliteQuery } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanResult } from './types.ts';
import { fileKey, memo, missing, psAll, psMatch } from './common.ts';

// T3CODE_HOME 是 T3 自己认的环境变量
export const t3Home = () => process.env.DITING_T3_HOME || process.env.T3CODE_HOME || path.join(os.homedir(), '.t3');
const t3Db = (home = t3Home()) => path.join(home, 'userdata', 'statev2.sqlite');
export const T3_PROC = /T3 Code[^/]*\.app\/Contents\/MacOS\//;
// 这些 Agent 的会话现有信源已经读到（T3 的线程只是它们的另一个入口），不重复列
export const COVERED = new Set(['claudeAgent', 'claude', 'claudeCode', 'codex', 'opencode', 'pi']);
const ACTIVE_RUN = new Set(['queued', 'preparing', 'starting', 'running']);

const ts = (v: any) => (typeof v === 'string' ? Date.parse(v) || 0 : Number(v) || 0);

export type T3Thread = {
  thread_id: string; title: string; provider: string; root: string; worktree: string | null;
  created_at: string; updated_at: string; settled_at: string | null; unsettled_at: string | null; run_status: string | null;
};
export type T3Msg = { thread_id: string; role: string; text: string; streaming: number; created_at: string; updated_at: string };

export function t3Session(t: T3Thread, msgs: T3Msg[], running: boolean, s: Settings, now = Date.now()): Session | null {
  const agg = emptyAgg();
  agg.sessionIds = [t.thread_id];
  agg.cwd = t.worktree || t.root || '';
  agg.title = t.title || '';
  agg.entrypoint = t.provider;
  let streaming = false;
  let lastRole = '';
  for (const m of msgs) {
    if (m.role === 'user') noteHumanPrompt(agg, ts(m.created_at), clip(m.text, 2000));
    else if (m.role === 'assistant') { noteAgentActivity(agg, ts(m.updated_at) || ts(m.created_at), m.text ? [m.text] : [], '', m.streaming ? '' : 'end_turn'); if (m.streaming) streaming = true; }
    else continue;
    lastRole = m.role;
  }
  if (agg.prompts === 0) return null;
  const lastTs = agg.lastTs || ts(t.updated_at);
  if (now - lastTs > s.scanDays * DAY) return null;
  const settled = !!t.settled_at && (!t.unsettled_at || ts(t.settled_at) >= ts(t.unsettled_at));
  let state: Session['state'] = 'closed';
  let hint = '';
  const open = streaming || lastRole === 'user' || ACTIVE_RUN.has(t.run_status || '');
  if (t.run_status === 'waiting') { state = 'waiting'; hint = '在等你回应'; }
  else if (open) { if (running && now - lastTs < 10 * MIN) state = 'running'; }
  // 桌面应用：线程一直在侧栏里，说完了就算等你；你在 T3 里点了"已处理"（settled）就不算
  else if (!settled && now - lastTs < s.staleDays * DAY) state = 'waiting';
  return {
    key: 't3code:' + t.thread_id, id: t.thread_id, agent: 't3code', agentLabel: 'T3 Code', file: t3Db(), cwd: agg.cwd,
    title: clip(t.title || agg.firstPrompt, 30) || t.thread_id.slice(0, 8), state, hint,
    since: state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs), lastTs, origin: t.provider, agg,
  };
}

export async function scanT3(s: Settings, home = t3Home(), running = false, now = Date.now()): Promise<ScanResult> {
  const db = t3Db(home);
  if (!fs.existsSync(db)) return missing();
  const cutoff = new Date(now - s.scanDays * DAY).toISOString();
  const threads = await sqliteQuery(db, `select t.thread_id, t.title, coalesce(t.provider_instance_id, t.default_provider) provider,
      p.workspace_root root, json_extract(t.payload_json, '$.worktreePath') worktree, t.created_at, t.updated_at,
      json_extract(t.payload_json, '$.settledAt') settled_at, json_extract(t.payload_json, '$.unsettledAt') unsettled_at,
      (select r.status from orchestration_v2_projection_runs r where r.thread_id = t.thread_id order by r.ordinal desc limit 1) run_status
    from orchestration_v2_projection_threads t left join projection_projects p on p.project_id = t.project_id
    where t.archived_at is null and t.deleted_at is null and t.updated_at > '${cutoff}'
      and coalesce(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') != 'subagent'
    order by t.updated_at desc limit 300`);
  if (threads === null) return { sessions: [], ok: false, tag: '读取出错', note: '库的表结构没认出来' };
  const own = (threads as T3Thread[]).filter((t) => !t.thread_id.startsWith('import:') && !COVERED.has(t.provider));
  const sessions: Session[] = [];
  if (own.length) {
    const ids = own.map((t) => `'${t.thread_id.replace(/'/g, "''")}'`).join(',');
    // 每个线程最后 30 条消息
    const rows = await sqliteQuery(db, `select thread_id, role, text, streaming, created_at, updated_at from (
        select thread_id, role, json_extract(payload_json, '$.text') text, streaming, created_at, updated_at,
          row_number() over (partition by thread_id order by created_at desc, message_id desc) rn
        from orchestration_v2_projection_messages where thread_id in (${ids})) where rn <= 30 order by created_at, rn desc`);
    const by = new Map<string, T3Msg[]>();
    for (const r of (rows || []) as T3Msg[]) { const l = by.get(r.thread_id) || []; l.push({ ...r, text: String(r.text || '') }); by.set(r.thread_id, l); }
    for (const t of own) { const se = t3Session(t, by.get(t.thread_id) || [], running, s, now); if (se) sessions.push(se); }
  }
  const dup = threads.length - own.length;
  return {
    sessions, ok: true, tag: `已接上 · ${sessions.length} 个线程`,
    note: dup ? `另有 ${dup} 个线程走的是 Claude Code / Codex 等，已由那些信源读到，这里不重复列` : '',
  };
}

const cached = memo(() => fileKey(t3Db()), async (ctx) => scanT3(ctx.settings, t3Home(), psMatch(await psAll(), T3_PROC)));

const source: AgentSource = {
  id: 't3code', name: 'T3 Code',
  reads: () => '读它的线程库（只读快照），只列别的信源读不到的线程',
  scan: (ctx) => cached(ctx),
  watch: () => { const d = path.dirname(t3Db()); return fs.existsSync(d) ? [{ dir: d, filter: (f: string) => /^statev2\.sqlite/.test(f) }] : []; },
  // 注册了 t3code:// 协议，但打开某个线程的链接格式查不到，不填
  open: { app: () => 'T3 Code (Beta)', appName: 'T3 Code' },
  notice: { bundles: ['com.t3tools.t3code'], names: ['T3 Code', 'T3 Code (Beta)'] },
};
export default source;
