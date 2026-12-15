// ZCode（智谱，dev.zcode.app）：桌面应用 + 内置命令行内核。会话存在内核的库 ~/.zcode/cli/db/db.sqlite 里，
// 表结构沿用 OpenCode 的老版：session（目录、标题、时间、归档）、message（data 是 JSON：role、time、finish、error…）、
// part（data 是 JSON：text / tool / step-finish…）。ZCode 自己加了 message.sequence 排序、semantics.transcriptVisibility = hidden 的隐藏消息。
// 桌面端另有 ~/.zcode/v2/tasks-index.sqlite 的 tasks 表（任务标题、未读、归档），按 task_id = 会话号补标题和归档。
// 只读：库有 WAL 时 sqliteQuery 会拷快照再读。本机两个库都还没有会话，以下按表结构写，未经真实会话数据验证。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, dayKey, sqliteQuery } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanResult } from './types.ts';
import { fileKey, memo, missing, psAll, psMatch } from './common.ts';

export const zcodeHome = () => process.env.DITING_ZCODE_HOME || path.join(os.homedir(), '.zcode');
const cliDb = (home = zcodeHome()) => path.join(home, 'cli', 'db', 'db.sqlite');
const tasksDb = (home = zcodeHome()) => path.join(home, 'v2', 'tasks-index.sqlite');
export const ZCODE_PROC = /ZCode\.app\/Contents\/(MacOS\/ZCode(\s|$)|Resources\/app\.asar)|\/zcode(\s|$)/;

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const num = (v: any) => Number(v) || 0;

// 一条会话的消息（按顺序）→ Agg 和"这一轮是不是还没完"
export type ZMsg = { role: string; tc: number; done: number; finish: string; err: string; text: string; tool: string; cost: number; tokens: number; model: string };
export function zcodeAgg(sessionId: string, cwd: string, title: string, msgs: ZMsg[]) {
  const agg = emptyAgg();
  agg.sessionIds = [sessionId]; agg.cwd = cwd; agg.title = title;
  let open = false;
  for (const m of msgs) {
    if (m.role === 'user') { noteHumanPrompt(agg, m.tc, m.text); open = true; continue; }
    if (m.role !== 'assistant') continue;
    const ts = m.done || m.tc;
    // finish：stop 是这一轮说完了；tool-calls 是还要接着调工具；没有 completed 时间是还在写
    const stop = m.err ? (/abort/i.test(m.err) ? 'interrupted' : 'error') : m.finish === 'stop' || m.finish === 'end_turn' ? 'end_turn' : m.finish === 'length' ? 'max_tokens' : m.finish ? 'tool_use' : '';
    noteAgentActivity(agg, ts, m.text ? [m.text] : [], m.tool, stop);
    if (m.tool) agg.tools++;
    if (m.model) agg.model = m.model;
    if (m.tokens) agg.tokens += m.tokens;
    if (m.cost) { agg.cost += m.cost; const b = (agg.byDay[dayKey(ts || Date.now())] ||= { cost: 0, agentMs: 0, turns: 0, waitMs: 0, waitN: 0 }); b.cost += m.cost; }
    if (stop === 'interrupted') agg.interrupted = true;
    open = !m.done || stop === 'tool_use' || (!stop && !!m.tool);
    if (!open) agg.pendingTool = '';
  }
  return { agg, open };
}

export function zcodeState(agg: ReturnType<typeof zcodeAgg>['agg'], open: boolean, updated: number, running: boolean, s: Settings, now = Date.now()) {
  const lastTs = agg.lastTs || updated;
  let state: Session['state'] = 'closed';
  let hint = '';
  if (open) {
    if (running && now - Math.max(updated, lastTs) < 10 * MIN) state = 'running';
  } else if (agg.prompts > 0 && now - lastTs < s.staleDays * DAY) {
    // 桌面应用：任务一直列在侧栏里，说完了就算等你，不看进程
    state = 'waiting';
    if (agg.lastStop === 'error') hint = '上一轮出错停下了';
    else if (agg.lastStop === 'interrupted') hint = '上一轮被打断了';
  }
  return { state, hint, lastTs, since: state === 'running' ? (agg.turnStartTs || lastTs) : (agg.turnEndTs || lastTs) };
}

async function columns(db: string, table: string): Promise<Set<string>> {
  const rows = await sqliteQuery(db, `select name from pragma_table_info(${q(table)})`);
  return new Set((rows || []).map((r: any) => String(r.name)));
}

export async function scanZcode(s: Settings, home = zcodeHome(), running = false, now = Date.now()): Promise<ScanResult> {
  if (!fs.existsSync(home)) return missing();
  const db = cliDb(home);
  if (!fs.existsSync(db)) return missing('会话库');
  const sc = await columns(db, 'session');
  if (!sc.has('id') || !sc.has('time_updated')) return { sessions: [], ok: false, tag: '读取出错', note: '会话库的表结构没认出来' };
  const opt = (c: string) => (sc.has(c) ? c : 'null');
  const cutoff = now - s.scanDays * DAY;
  const sessRows = await sqliteQuery(db, `select id, directory, title, time_created, time_updated, ${opt('task_type')} task_type, ${opt('last_outcome')} last_outcome from session
    where time_updated > ${cutoff} and ${sc.has('parent_id') ? 'parent_id is null' : '1'} and ${sc.has('time_archived') ? 'time_archived is null' : '1'}
    and ${sc.has('time_deleted') ? 'time_deleted is null' : '1'} order by time_updated desc limit 200`);
  if (sessRows === null) return { sessions: [], ok: false, tag: '读取出错', note: '会话表读不出来' };
  if (!sessRows.length) return { sessions: [], ok: true, tag: '已接上 · 0 个会话' };

  // 桌面端的任务索引：标题、归档、删除、未读
  const tasks = new Map<string, any>();
  if (fs.existsSync(tasksDb(home))) {
    const ids = sessRows.map((r: any) => q(String(r.id))).join(',');
    const rows = await sqliteQuery(tasksDb(home), `select task_id, title, archived, deleted, unread_at, cli_last_outcome from tasks where task_id in (${ids})`);
    for (const r of rows || []) tasks.set(String(r.task_id), r);
  }

  const mc = await columns(db, 'message');
  // ZCode 按 sequence 排（导入、分叉来的会话靠它），老数据 sequence 为空的排最后（倒序时排最前）
  const desc = mc.has('sequence') ? 'm.sequence is null desc, m.sequence desc, m.time_created desc, m.rowid desc' : 'm.time_created desc, m.id desc';
  const hidden = `coalesce(json_extract(m.data, '$.semantics.transcriptVisibility'), 'visible') != 'hidden'`;
  const ids = sessRows.map((r: any) => q(String(r.id))).join(',');
  // 每个会话取最后 40 条消息（够算最后一轮）和第一条人说的话；文字从 part 里拼，工具取最后一个
  const msgRows = await sqliteQuery(db, `with mm as (
      select m.*, row_number() over (partition by m.session_id order by ${desc}) rn
      from message m where m.session_id in (${ids}) and ${hidden})
    select mm.session_id sid, mm.rn, mm.time_created tc,
      json_extract(mm.data, '$.role') role, json_extract(mm.data, '$.time.completed') done, json_extract(mm.data, '$.finish') finish,
      json_extract(mm.data, '$.error.name') err, json_extract(mm.data, '$.cost') cost, json_extract(mm.data, '$.tokens.output') + json_extract(mm.data, '$.tokens.input') tokens,
      json_extract(mm.data, '$.modelID') model,
      (select group_concat(json_extract(p.data, '$.text'), char(10)) from part p where p.message_id = mm.id and json_extract(p.data, '$.type') = 'text'
        and coalesce(json_extract(p.data, '$.synthetic'), 0) = 0) text,
      (select json_extract(p.data, '$.tool') from part p where p.message_id = mm.id and json_extract(p.data, '$.type') = 'tool' order by p.time_created desc limit 1) tool
    from mm where mm.rn <= 40 or mm.id = (select m2.id from message m2 where m2.session_id = mm.session_id and json_extract(m2.data, '$.role') = 'user' order by m2.time_created limit 1)`);
  const bySid = new Map<string, ZMsg[] & { rn?: number[] }>();
  const rnOf = new Map<ZMsg, number>();
  for (const r of msgRows || []) {
    const m: ZMsg = {
      role: String(r.role || ''), tc: num(r.tc), done: num(r.done), finish: String(r.finish || ''), err: String(r.err || ''),
      text: clip(r.text || '', 2000), tool: r.tool ? clip(r.tool, 40) : '', cost: num(r.cost), tokens: num(r.tokens), model: String(r.model || ''),
    };
    rnOf.set(m, num(r.rn));
    const list = bySid.get(String(r.sid)) || [];
    list.push(m); bySid.set(String(r.sid), list);
  }

  const sessions: Session[] = [];
  for (const r of sessRows) {
    const id = String(r.id);
    const t = tasks.get(id);
    if (t && (num(t.archived) || num(t.deleted))) continue;
    const msgs = (bySid.get(id) || []).sort((a, b) => rnOf.get(b)! - rnOf.get(a)!); // rn 大的在前 = 时间早的在前
    const title = (t && typeof t.title === 'string' && t.title.trim()) || (typeof r.title === 'string' ? r.title.trim() : '');
    const { agg, open } = zcodeAgg(id, typeof r.directory === 'string' ? r.directory : '', title, msgs);
    if (!msgs.length) { agg.prompts = title ? 1 : 0; agg.firstPrompt = title; agg.lastPrompt = title; agg.firstTs = num(r.time_created); agg.lastTs = num(r.time_updated); }
    if (agg.prompts === 0) continue;
    const st = zcodeState(agg, open, num(r.time_updated), running, s, now);
    if (t && t.unread_at && st.state === 'waiting' && !st.hint) st.hint = '有新回复还没看';
    sessions.push({
      key: 'zcode:' + id, id, agent: 'zcode', agentLabel: 'ZCode', file: db, cwd: agg.cwd,
      title: clip(title || agg.firstPrompt, 30) || id.slice(0, 8), state: st.state, hint: st.hint, since: st.since, lastTs: st.lastTs,
      origin: typeof r.task_type === 'string' ? r.task_type : undefined, agg,
    });
  }
  return { sessions, ok: true, tag: `已接上 · ${sessions.length} 个会话` };
}

const cached = memo(() => fileKey(cliDb()) + '|' + fileKey(tasksDb()), async (ctx) => {
  const running = psMatch(await psAll(), ZCODE_PROC);
  return scanZcode(ctx.settings, zcodeHome(), running);
});

const source: AgentSource = {
  id: 'zcode', name: 'ZCode',
  reads: () => '读内核的会话库（只读快照）',
  scan: (ctx) => cached(ctx),
  watch: () => { const d = path.dirname(cliDb()); return fs.existsSync(d) ? [{ dir: d, filter: (f: string) => /^db\.sqlite/.test(f) }] : []; },
  // 注册了 zcode:// 协议，但打开某条对话的链接格式查不到，不填；只把程序调到前面
  open: { app: () => 'ZCode' },
  notice: { bundles: ['dev.zcode.app'], names: ['ZCode', '智谱 ZCode'] },
};
export default source;
