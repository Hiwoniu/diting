// Antigravity（Google 的 Agent IDE）：只读它的会话摘要库 ~/.gemini/antigravity/conversation_summaries.db。
// 库是 WAL 模式，sqliteQuery 会把库和 WAL 拷一份快照到自己的缓存目录再读，不碰原文件。
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { SRC } from '../config.ts';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, run, sqliteQuery } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg } from '../types.ts';
import type { AgentSource, ScanResult } from './types.ts';
import { memo, fileKey, virtualRoot } from './common.ts';

// ---------- 进程 ----------
// 主程序或它的 language_server 在就算开着（关了窗口 language_server 有时还留着，也算）
export function matchAntigravity(psText: string): boolean {
  for (const line of psText.split('\n')) {
    if (/Antigravity\.app\/Contents\/MacOS\/Antigravity(\s|$)/.test(line)) return true;
    if (/Antigravity\.app\/Contents\/Resources\/bin\/language_server(\s|$)/.test(line)) return true;
  }
  return false;
}
export async function antigravityOpen(): Promise<boolean> {
  const r = await run('/bin/ps', ['-axo', 'pid=,command='], { timeout: 8000 });
  return r.ok && matchAntigravity(r.stdout);
}

// ---------- 时间 ----------
// 库里的时间是 Go 写出来的文本：2026-12-01 10:58:32.972413+00:00。没写时区的按 UTC 算。
// 零值（0001-01-01…）和认不出的一律当 0。
export function parseAgTime(v: any): number {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : 0;
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}:?\d{2})?\s*$/i.exec(String(v ?? ''));
  if (!m) return 0;
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  let t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], ms);
  const tz = m[8];
  if (tz && tz.toUpperCase() !== 'Z') {
    const sign = tz[0] === '-' ? -1 : 1;
    const d = tz.slice(1).replace(':', '');
    t -= sign * (Number(d.slice(0, 2)) * 60 + Number(d.slice(2, 4))) * MIN;
  }
  // 早于 2000 年的当作零值
  return t > 946684800000 ? t : 0;
}
// SQL 里按文本比时间用：和库里的格式对齐（UTC、空格分隔）
function sqlTime(ts: number) {
  return new Date(ts).toISOString().slice(0, 19).replace('T', ' ');
}

// workspace_uris 是 JSON 数组，取第一个 file:// 的，解码成路径
export function workspaceCwd(v: any): string {
  let arr: any = v;
  if (typeof v === 'string') { try { arr = JSON.parse(v); } catch { return ''; } }
  if (!Array.isArray(arr)) return '';
  for (const u of arr) {
    if (typeof u !== 'string' || !u.startsWith('file://')) continue;
    try { return fileURLToPath(u).replace(/\/+$/, '') || '/'; } catch {}
    try { return decodeURIComponent(u.slice('file://'.length)).replace(/\/+$/, '') || '/'; } catch {}
  }
  return '';
}

const truthy = (v: any) => v === 1 || v === true || v === '1' || v === 'true';

// 没选项目文件夹就开的对话（从首页直接"新对话"）没有工作目录。以前因为目录是空的被整条略过、永远不出现；
// 像豆包一样归到一个虚拟目录下，单独成一个"Antigravity"项目
export const AG_ROOT = virtualRoot('Antigravity');

// ---------- 归档 ----------
// 在 Antigravity 里点"归档"不改摘要库，只往 annotations/<会话id>.pbtxt 写一行 archived:true（点 Restore 再去掉）。
// 摘要库旁边的 annotations 目录里挨个看，归档了的会话 id 收进集合
export function annotationsDir(db: string) { return path.join(path.dirname(db), 'annotations'); }
export function archivedAntigravity(dir: string): Set<string> {
  const out = new Set<string>();
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith('.pbtxt')) continue;
    let text = '';
    try { text = fs.readFileSync(path.join(dir, n), 'utf8'); } catch { continue; }
    if (/(^|\s)archived:\s*true\b/.test(text)) out.add(n.slice(0, -'.pbtxt'.length));
  }
  return out;
}

// ---------- 会话 ----------
export async function scanAntigravity(s: Settings, running: boolean, opts: { db?: string; now?: number; annotations?: string } = {}): Promise<{ sessions: Session[]; ok: boolean; note: string }> {
  const db = opts.db || SRC.antigravityDb;
  if (!fs.existsSync(db)) return { sessions: [], ok: false, note: '没有找到会话摘要库' };
  const archived = archivedAntigravity(opts.annotations || annotationsDir(db));
  const now = opts.now ?? Date.now();
  const cutoff = sqlTime(now - s.scanDays * DAY);
  // 顶层会话最多 300 个；子 Agent 一起取出来，只用来数个数、看它是不是还在跑
  const rows = await sqliteQuery(db,
    `select conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, parent_conversation_id, nesting_depth, not_fully_idle, killed, last_user_input_time
     from conversation_summaries
     where max(last_user_input_time, last_modified_time) >= '${cutoff}'
     order by (nesting_depth > 0 or parent_conversation_id != ''), max(last_user_input_time, last_modified_time) desc
     limit 1000`);
  if (rows === null) return { sessions: [], ok: false, note: '表结构没认出来' };

  const cutMs = now - s.scanDays * DAY;
  const isChild = (r: any) => (Number(r.nesting_depth) || 0) > 0 || !!r.parent_conversation_id;
  const busy = (r: any) => {
    const mod = parseAgTime(r.last_modified_time);
    return !truthy(r.killed) && (String(r.status || '').includes('RUNNING') || truthy(r.not_fully_idle)) && mod > 0 && now - mod < 15 * MIN;
  };
  const sessions: Session[] = [];
  const byId = new Map<string, Session>();
  const parentOf = new Map<string, string>();
  for (const r of rows) if (r.parent_conversation_id) parentOf.set(String(r.conversation_id), String(r.parent_conversation_id));

  // 命令行发起的会话（source 是 …_SOURCE_CLI）多半是脚本批量跑的：一天能有两百个、每个两三步，
  // 不是人在对话，像 Codex 的 exec 一样略过，不然"等我"会被它们淹掉
  const isCli = (r: any) => /_SOURCE_CLI$/.test(String(r.source || ''));
  let cli = 0, arch = 0;
  for (const r of rows) {
    if (isChild(r) || truthy(r.killed)) continue;
    if (isCli(r)) { cli++; continue; }
    if (sessions.length >= 300) break;
    const id = String(r.conversation_id || '');
    if (!id) continue;
    if (archived.has(id)) { arch++; continue; } // 在 Antigravity 里归档了
    const userTs = parseAgTime(r.last_user_input_time);
    const modTs = parseAgTime(r.last_modified_time);
    const lastTs = Math.max(userTs, modTs);
    if (!lastTs || lastTs < cutMs) continue;
    const title = typeof r.title === 'string' ? r.title.trim() : '';
    const preview = typeof r.preview === 'string' ? r.preview.trim() : '';

    const agg = emptyAgg();
    agg.sessionIds = [id];
    agg.cwd = workspaceCwd(r.workspace_uris) || AG_ROOT;
    agg.title = title;
    agg.firstTs = userTs || modTs;
    agg.lastTs = lastTs;
    agg.firstPrompt = clip(title || preview, 600);
    agg.lastPrompt = clip(preview || title, 2000);
    agg.lastPromptTs = userTs;
    agg.prompts = 1; // 摘要库里没有逐条的提问记录，至少算一次
    agg.promptTs = userTs ? [userTs] : [];
    agg.turnStartTs = userTs;
    agg.turnEndTs = modTs;

    let state: Session['state'] = 'closed';
    if (running && busy(r)) state = 'running';
    else if (running && userTs && now - userTs < s.staleDays * DAY) state = 'waiting';

    const se: Session = {
      key: 'antigravity:' + id, id, agent: 'antigravity', agentLabel: 'Antigravity', file: db,
      cwd: agg.cwd, title: clip(title || preview, 30) || id.slice(0, 8), state, hint: '',
      since: state === 'running' ? (userTs || modTs) : (modTs || userTs), lastTs, agg,
      subagents: 0,
    };
    sessions.push(se);
    byId.set(id, se);
  }

  // 子 Agent：往上找到顶层会话，记个数（被杀掉的不算）；子 Agent 还在跑，父会话也算在跑
  for (const r of rows) {
    if (!isChild(r) || truthy(r.killed)) continue;
    let pid = String(r.parent_conversation_id || '');
    for (let i = 0; i < 8 && pid && !byId.has(pid); i++) pid = parentOf.get(pid) || '';
    const parent = pid ? byId.get(pid) : undefined;
    if (!parent) continue;
    parent.subagents = (parent.subagents || 0) + 1;
    if (running && busy(r) && parent.state !== 'running') {
      parent.state = 'running';
      parent.since = parent.agg.lastPromptTs || parent.since;
    }
  }
  return { sessions, ok: true, note: `${sessions.length} 个会话` + (cli ? `，另有 ${cli} 个命令行发起的已略过` : '') + (arch ? `，${arch} 个已归档的不算` : '') };
}

// ---------- 信源 ----------
// 库（含 WAL）没变、程序开关没变，一分钟内不重读。进程每轮都看一眼（scanProcs 不认它）
let agOpen = false;
const antigravityScan = memo(
  async (ctx) => {
    agOpen = await antigravityOpen();
    let key = `${agOpen}:${ctx.settings.scanDays}:${ctx.settings.staleDays}` + fileKey(SRC.antigravityDb);
    // 归档 / 恢复只改 annotations 目录，不动摘要库
    try { key += `:${fs.statSync(annotationsDir(SRC.antigravityDb)).mtimeMs}`; } catch {}
    return key;
  },
  async (ctx): Promise<ScanResult> => {
    const c = await scanAntigravity(ctx.settings, agOpen);
    return { sessions: c.sessions, ok: c.ok, tag: c.ok ? `已接上 · ${c.note}` : c.note };
  },
);

const source: AgentSource = {
  id: 'antigravity', name: 'Antigravity',
  reads: () => '读本地会话摘要库',
  scan: antigravityScan,
  // 会话摘要库一有变化（新开对话、对话停下）就收一轮，不用等定时。只看库所在的那一层目录
  watch: () => [{ dir: path.dirname(SRC.antigravityDb), filter: (f) => f.startsWith(path.basename(SRC.antigravityDb)) }],
  open: {
    // 没有续接命令，链接也打不开某条对话：先借调试端口切页面（cdp），不行再用 axJump 按左侧栏那条，最后把程序调到前面
    app: () => 'Antigravity',
    // 项目名用来在搜索结果里区分同名对话；没有项目文件夹的对话在 Antigravity 里也不带项目名
    ax: (se) => ({ bundle: 'com.google.antigravity', project: se.cwd && se.cwd !== AG_ROOT ? path.basename(se.cwd) : '' }),
    // 它每次启动都开着调试端口，主界面是 https://127.0.0.1:<端口>/ 上的单页应用，对话地址 /c/<编号>（本机查实，2.37.0）
    cdp: (se) => ({ portFile: path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'), route: `/c/${se.id}`, page: /^https:\/\/127\.0\.0\.1:\d+\// }),
  },
  // 摘要库只有标题、摘要和时间，读不到它回了什么、为什么停下：续接卡照实写，不让 AI 猜成"出错停下""被打断"
  summaryOnly: true,
  // /Applications/Antigravity.app，本机查实
  notice: { bundles: ['com.google.antigravity'], names: ['Antigravity'] },
};
export default source;
