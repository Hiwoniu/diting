// Orca（com.stablyai.orca）：并行跑多个命令行 Agent 的壳。它开的每个会话记在
// ~/Library/Application Support/orca/agent-session-domain.db 的 agent_session_records 表（record_json 里有 provider、工作目录、
// 最后一轮的提示和回复）。真正的对话由各家命令行写在自己的目录里（Claude Code 写 ~/.claude、Codex 写 ~/.codex、Pi 写 ~/.pi/agent），
// 那些已经有对应的信源在读。所以这里只补那些信源读不到的 provider，其余只记个数，免得同一条对话出现两次。只读。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, sqliteQuery } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../types.ts';
import type { AgentSource, ScanCtx, ScanResult } from './types.ts';
import { appRunning, fileKey, memo, missing, virtualRoot } from './common.ts';

export const ORCA_DIR = process.env.DITING_ORCA_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'orca');
export const orcaDb = (dir = ORCA_DIR) => path.join(dir, 'agent-session-domain.db');
export const ORCA_ROOT = virtualRoot('Orca');

// 这些 provider 的会话已有别的信源从它们自己的目录读到
export const COVERED: Record<string, string> = {
  claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', cursor: 'Cursor', antigravity: 'Antigravity', pi: 'Pi', gemini: 'Gemini CLI', kiro: 'Kiro',
};

// workspaceId 形如 "<编号>::/绝对/路径"（git 工作树）或 "folder:<编号>"（没有路径）
export function orcaCwd(workspaceId: any): string {
  const t = typeof workspaceId === 'string' ? workspaceId : '';
  const i = t.indexOf('::/');
  return i >= 0 ? t.slice(i + 2) : '';
}

export function orcaSession(rec: any, s: Settings, running: boolean, file: string, now = Date.now()): Session | null {
  if (!rec || typeof rec !== 'object' || typeof rec.sessionId !== 'string') return null;
  const agg = emptyAgg();
  const id = rec.sessionId;
  agg.sessionIds = [id];
  agg.cwd = orcaCwd(rec.location?.workspaceId) || ORCA_ROOT;
  agg.model = typeof rec.options?.model === 'string' ? rec.options.model : '';
  const lt = rec.lastTurn && typeof rec.lastTurn === 'object' ? rec.lastTurn : null;
  const at = Number(lt?.at) || 0;
  if (lt?.prompt) noteHumanPrompt(agg, at, String(lt.prompt));
  if (lt?.reply) noteAgentActivity(agg, at, [String(lt.reply)], '', lt.state === 'settled' ? 'end_turn' : '');
  const lastTs = Math.max(Number(rec.updatedAt) || 0, at);
  if (!lastTs || lastTs < now - s.scanDays * DAY) return null;
  if (!agg.prompts) return null; // 开了窗口没说过话
  agg.lastTs = lastTs; agg.firstTs = Number(rec.createdAt) || lastTs;
  agg.title = typeof rec.conversationName === 'string' ? rec.conversationName.trim() : '';
  const settled = !lt || lt.state === 'settled';
  let state: Session['state'] = 'closed';
  let hint = '';
  if (!settled && running && now - lastTs < 10 * MIN) state = 'running';
  else if (now - lastTs < s.staleDays * DAY) {
    state = 'waiting';
    if (!settled) hint = '这一轮没有正常结束';
    else if (lt?.outcome && lt.outcome !== 'success') hint = '上一轮没成功：' + clip(lt.outcome, 30);
  }
  const prov = String(rec.provider || 'agent');
  return {
    key: 'orca:' + id, id, agent: 'orca', agentLabel: 'Orca · ' + prov, file,
    cwd: agg.cwd, title: clip(agg.title || agg.firstPrompt, 30) || id.slice(0, 8), state, hint,
    since: lastTs, lastTs, agg, origin: prov,
  };
}

export async function scanOrca(s: Settings, running: boolean, db = orcaDb(), now = Date.now()): Promise<ScanResult> {
  if (!fs.existsSync(db)) return missing('Orca 的会话库');
  const rows = await sqliteQuery(db, `select record_json from agent_session_records`);
  if (rows === null) return { sessions: [], ok: false, tag: '读取出错：会话库的表结构没认出来' };
  const sessions: Session[] = [];
  const covered: Record<string, number> = {};
  for (const r of rows) {
    let rec: any; try { rec = JSON.parse(r.record_json); } catch { continue; }
    const prov = String(rec?.provider || '');
    if (COVERED[prov]) { covered[prov] = (covered[prov] || 0) + 1; continue; }
    const se = orcaSession(rec, s, running, db, now);
    if (se) sessions.push(se);
  }
  const cov = Object.entries(covered).map(([p, n]) => `${COVERED[p]} ${n} 个`).join('、');
  return {
    sessions, ok: true,
    tag: `已接上 · ${sessions.length} 个会话`,
    note: cov ? `Orca 里开的 ${cov}由对应的信源读取，这里不重复列` : '',
  };
}

let orcaRunning = false;
const orcaScan = memo(
  async (ctx: ScanCtx) => {
    orcaRunning = await appRunning(/Orca\.app\/Contents\/MacOS\//);
    return `${orcaRunning}:${ctx.settings.scanDays}:${ctx.settings.staleDays}` + fileKey(orcaDb());
  },
  async (ctx) => scanOrca(ctx.settings, orcaRunning),
);

const source: AgentSource = {
  id: 'orca', name: 'Orca',
  reads: () => '读 Orca 的会话登记库（只读）；Claude Code、Codex 等由各自信源读',
  scan: orcaScan,
  watch: () => (fs.existsSync(ORCA_DIR) ? [{ dir: ORCA_DIR, filter: (f: string) => f.startsWith('agent-session-domain.db') }] : []),
  // 登记了 orca:// 链接，但没查到打开某个会话的路由
  open: { app: () => 'Orca' },
  notice: { bundles: ['com.stablyai.orca'], names: ['Orca'] },
};
export default source;
