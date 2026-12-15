// OpenClaw（命令行 + 网关的个人助理，npm 包 openclaw）：新版（2026.10 起）每个 agent 一个库
// <状态目录>/agents/<agentId>/agent/openclaw-agent.sqlite，会话在 session_nodes 表里（会话键、标题、状态、最近活动、已读时间）。
// 正文在 transcript_events 里，可能是 zstd 压缩的，这里不读，只列会话：B 档（只有列表）。
// 状态目录默认 ~/.openclaw，OpenClaw 自己认 OPENCLAW_STATE_DIR。库只读打开（有 WAL 就拷快照）。
// 本机装了 openclaw，但还没建过 agent（没有 agents 目录），以下表结构取自 openclaw 2026.10.9 的建表语句，未经真实会话数据验证。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { MIN, sqliteQuery } from '../util.ts';
import type { Session } from '../types.ts';
import type { AgentSource, ScanResult } from './types.ts';
import { fileKey, listSession, memo, missing, virtualRoot } from './common.ts';

export const openclawStateDir = () => process.env.DITING_OPENCLAW_DIR || process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw');
export const OPENCLAW_ROOT = virtualRoot('OpenClaw');

// 各 agent 的库：<状态目录>/agents/*/agent/openclaw-agent.sqlite
export function openclawDbs(stateDir = openclawStateDir()): string[] {
  const out: string[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(path.join(stateDir, 'agents')); } catch { return out; }
  for (const n of names) {
    const f = path.join(stateDir, 'agents', n, 'agent', 'openclaw-agent.sqlite');
    if (fs.existsSync(f)) out.push(f);
  }
  return out;
}

// 时间列按毫秒存；万一是秒也认
const ms = (v: any) => { const n = Number(v) || 0; return n > 0 && n < 1e12 ? n * 1000 : n; };

function titleOf(r: any): string {
  for (const v of [r.label, r.display_name]) if (typeof v === 'string' && v.trim()) return v.trim();
  try {
    const e = JSON.parse(r.entry_json || '{}');
    for (const v of [e.label, e.displayName, e.subject, e.origin?.label]) if (typeof v === 'string' && v.trim()) return v.trim();
  } catch {}
  // 会话键形如 agent:main:main、agent:main:telegram:dm:123，去掉前缀给人看
  return String(r.session_key || '').replace(/^agent:/, '');
}

// 一行 session_nodes 变成会话。子 agent（spawn）和程序内部开的会话不进队列；归档的不列
export function openclawSession(r: any, agentId: string, dbFile: string, s: Settings, now = Date.now()): Session | null {
  if (!r || typeof r.session_key !== 'string') return null;
  if (r.archived_at || r.parent_session_key || r.spawned_by) return null;
  if (r.created_via === 'internal' || r.created_via === 'spawn') return null;
  const update = ms(r.last_activity_at) || ms(r.last_interaction_at) || ms(r.updated_at);
  const read = ms(r.last_read_at);
  const se = listSession({
    agent: 'openclaw', agentLabel: 'OpenClaw', id: r.session_key, title: titleOf(r),
    create: ms(r.created_at), update, unread: read && update > read ? 1 : 0,
    where: dbFile, root: OPENCLAW_ROOT, settings: s, now,
  });
  if (!se) return null;
  se.key = `openclaw:${agentId}:${r.session_key}`;
  if (r.status === 'running' && now - update < 15 * MIN) { se.state = 'running'; se.hint = ''; }
  else if (r.status === 'failed' || r.status === 'timeout') se.hint = r.status === 'failed' ? '上一轮出错停下了' : '上一轮超时了';
  return se;
}

const SQL = `select session_key, label, display_name, entry_json, status, created_via, created_at, updated_at, archived_at,
  last_read_at, last_interaction_at, last_activity_at, parent_session_key, spawned_by from session_nodes order by updated_at desc limit 300`;

export async function scanOpenclaw(s: Settings, stateDir = openclawStateDir(), now = Date.now()): Promise<ScanResult> {
  if (!fs.existsSync(stateDir)) return missing();
  const dbs = openclawDbs(stateDir);
  if (!dbs.length) return missing('会话', '装了 OpenClaw，但还没有建过 agent');
  const sessions: Session[] = [];
  let bad = 0;
  for (const db of dbs) {
    const rows = await sqliteQuery(db, SQL);
    if (rows === null) { bad++; continue; }
    const agentId = path.basename(path.dirname(path.dirname(db)));
    for (const r of rows) { const se = openclawSession(r, agentId, db, s, now); if (se) sessions.push(se); }
  }
  sessions.sort((a, b) => b.lastTs - a.lastTs);
  if (bad === dbs.length) return { sessions: [], ok: false, tag: '读取出错', note: '会话库的表结构没认出来' };
  return { sessions, ok: true, tag: `已接上 · ${dbs.length} 个 agent · ${sessions.length} 个会话`, note: bad ? `${bad} 个库没读出来` : '' };
}

const cached = memo(() => openclawDbs().map(fileKey).join('|') + openclawDbs().join('|'), (ctx) => scanOpenclaw(ctx.settings));

const source: AgentSource = {
  id: 'openclaw', name: 'OpenClaw',
  reads: () => '读各 agent 的会话列表（标题、状态、时间），不读正文',
  scan: (ctx) => cached(ctx),
  watch: () => { const d = path.join(openclawStateDir(), 'agents'); return fs.existsSync(d) ? [{ dir: d, recursive: true, filter: (f: string) => /openclaw-agent\.sqlite/.test(f) }] : []; },
  // 命令行：openclaw tui --session <会话键> 接回那条会话。没有桌面应用，不旁听通知
  open: { resume: (sid) => `openclaw tui --session ${sid}` },
  bodyless: true,
};
export default source;
