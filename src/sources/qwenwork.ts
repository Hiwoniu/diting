// QwenWork（阿里，和 Qoder 同一家做的桌面 Agent）：读它的应用库 ~/Library/Application Support/QwenWork/data/agents.db
// 里的 chats 表（名字、创建 / 更新时间、归档、删除）。只读：sqliteQuery 用 immutable 或快照方式打开。
// 定为 B 档（只有列表）：库里虽有 messages 表（role + parts），本机一条对话都没有，正文格式无从核对，不去猜。
// ~/.qwenwork 下的 host-agent-responses.db、host-content.db 本机也是空的；logs/sessions 只有进程日志，没有对话。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, sqliteQuery } from '../util.ts';
import type { Session } from '../types.ts';
import type { AgentSource, WatchSpec } from './types.ts';
import { fileKey, listSession, missing, virtualRoot } from './common.ts';

const HOME = os.homedir();
export const qwenworkSupport = () => process.env.DITING_QWENWORK_SUPPORT || path.join(HOME, 'Library', 'Application Support', 'QwenWork');
export const qwenworkDb = (support = qwenworkSupport()) => path.join(support, 'data', 'agents.db');
export const QWENWORK_ROOT = virtualRoot('QwenWork');

// drizzle 的整数时间默认是秒（projects.created_at 实测就是秒），也兼容毫秒
export const toMs = (v: any) => { const n = Number(v) || 0; return n > 0 && n < 1e12 ? n * 1000 : n; };

// 工作目录：有工作树就用工作树；项目路径是它自带的默认工作区（在应用数据目录里）时归到虚拟项目
export function qwenworkCwd(r: any, support: string): string {
  for (const p of [r.worktree_path, r.project_path]) {
    if (typeof p !== 'string' || !p || !p.startsWith('/')) continue;
    if (p === support || p.startsWith(support + '/')) continue;
    return p;
  }
  return QWENWORK_ROOT;
}

export function qwenworkSessions(rows: any[], s: Settings, file: string, support: string, now = Date.now()): Session[] {
  const out: Session[] = [];
  for (const r of rows) {
    if (!r || typeof r.id !== 'string' || r.archived_at || r.deleted_at) continue;
    const title = (typeof r.name === 'string' && r.name.trim()) || (typeof r.first_user === 'string' ? r.first_user : '');
    const se = listSession({
      agent: 'qwenwork', agentLabel: 'QwenWork', id: r.id, title,
      create: toMs(r.created_at), update: toMs(r.updated_at) || toMs(r.created_at),
      where: file, root: qwenworkCwd(r, support), settings: s, now,
    });
    if (se) out.push(se);
  }
  return out.sort((a, b) => b.lastTs - a.lastTs);
}

let memo: { key: string; at: number; rows: any[] | null } | null = null;
export async function scanQwenwork(s: Settings, opts: { support?: string; now?: number } = {}) {
  const support = opts.support || qwenworkSupport();
  const db = qwenworkDb(support);
  if (!fs.existsSync(db)) return { found: false, ok: false, sessions: [] as Session[], note: '' };
  const now = opts.now ?? Date.now();
  const key = db + fileKey(db) + ':' + s.scanDays;
  let rows: any[] | null;
  if (memo && memo.key === key && Date.now() - memo.at < 60000) rows = memo.rows;
  else {
    // 按秒比：库里若是毫秒，这一条恒成立，留给 listSession 按天数再筛
    const cutSec = Math.floor((now - s.scanDays * DAY) / 1000);
    rows = await sqliteQuery(db, `select c.id, c.name, c.created_at, c.updated_at, c.archived_at, c.deleted_at, c.worktree_path, p.path as project_path,
      (select m.searchable_text from messages m where m.chat_id = c.id and m.role = 'user' order by m.sequence limit 1) as first_user
      from chats c left join projects p on p.id = c.project_id
      where c.deleted_at is null and c.archived_at is null and c.updated_at >= ${cutSec}
      order by c.updated_at desc limit 300`);
    memo = { key, at: Date.now(), rows };
  }
  if (rows === null) return { found: true, ok: false, sessions: [] as Session[], note: '表结构没认出来' };
  return { found: true, ok: true, sessions: qwenworkSessions(rows, s, db, support, now), note: '' };
}

const appInstalled = () => ['/Applications/QwenWork.app', path.join(HOME, 'Applications', 'QwenWork.app')].some((p) => fs.existsSync(p));

const source: AgentSource = {
  id: 'qwenwork', name: 'QwenWork',
  reads: () => '读 QwenWork 自己的会话列表（标题和时间）',
  scan: async (ctx) => {
    const c = await scanQwenwork(ctx.settings);
    if (!c.found) return missing('QwenWork 的数据');
    if (!c.ok) return { sessions: [], ok: false, tag: '读取出错', note: c.note };
    return {
      sessions: c.sessions, ok: true, tag: `已接上 · ${c.sessions.length} 个对话`,
      note: appInstalled() ? '' : '没找到 QwenWork.app，只读留下的数据',
    };
  },
  watch: () => {
    const dir = path.dirname(qwenworkDb());
    const out: WatchSpec[] = [];
    if (fs.existsSync(dir)) out.push({ dir, filter: (f) => /^agents\.db/.test(path.basename(f)) });
    return out;
  },
  // 本机已卸载，查不到 URL scheme，不填直达链接
  open: { app: () => 'QwenWork', appName: 'QwenWork' },
  bodyless: true,
  // 包标识查不到（应用已卸载），只按通知上的应用名认
  notice: { bundles: [], names: ['QwenWork'] },
};
export default source;
