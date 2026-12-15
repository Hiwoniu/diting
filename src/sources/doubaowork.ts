// 豆包工作（字节）。"豆包工作"在本机有过两种形态：
// 1) 独立的 DoubaoWork.app（com.work.pc.doubao，"豆包工作浏览器"是它里面 DoubaoWork Browser.app 的替身）。
//    它有自己的会话列表，缓存在 ~/Library/Application Support/DoubaoWork/…/chrome_doubaowork-chat_0.indexeddb.leveldb，
//    格式和豆包一样（doubao-idb.js 直接能读）。这台机器上的程序已经删了，数据停在 11 月，读得到就照样列出来。
// 2) 豆包主程序里的"任务"模式（Agent 在本机某个目录里干活）。会话就在豆包主库的会话列表里，
//    extra 里有 mode_id = 3 和 agent_task_param（工作目录、设备），is_loading / running_messages 表示任务还在跑；
//    本机跑过的任务另有 coding/snapshot/<账号>/<会话>/<agentId>/*.json，记着这一轮的起止时间和改过的文件。
//    这批任务由这里带着工作目录和"在跑"状态产出；豆包信源（doubao.ts）在本信源开着时跳过本机读到的任务，
//    本信源关了、或任务只在远程机器上读到，就仍留在豆包信源里。
// 只读：只读文件，不连调试端口，不碰豆包的配置。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../config.ts';
import type { Session } from '../types.ts';
import { emptyAgg } from '../types.ts';
import { DAY, clip } from '../util.ts';
import type { AgentSource, ScanResult, WatchSpec } from './types.ts';
import { appRunning, listSession, missing, virtualRoot } from './common.ts';
import { idbValues, ldbKey } from './doubaowork-ldb.ts';
// @ts-ignore 纯 JS
import { readDoubaoList, isTaskConv } from './doubao-idb.js';

const AS = path.join(os.homedir(), 'Library', 'Application Support');
export const DOUBAOWORK_DIR = process.env.DITING_DOUBAOWORK_DIR || path.join(AS, 'DoubaoWork', 'Default', 'IndexedDB', 'chrome_doubaowork-chat_0.indexeddb.leveldb');
export const DOUBAO_CHAT_DIR = process.env.DITING_DOUBAO_CHAT_DIR || path.join(AS, 'Doubao', 'Default', 'IndexedDB', 'chrome_doubao-chat_0.indexeddb.leveldb');
export const DOUBAO_SNAP_DIR = process.env.DITING_DOUBAO_SNAPSHOT_DIR || path.join(AS, 'Doubao', 'coding', 'snapshot');
// 豆包主程序里的任务由这里列（默认）；设 DITING_DOUBAOWORK_TASKS=0 就不列（这时得把豆包信源里的跳过也去掉）
export const CLAIM_TASKS = process.env.DITING_DOUBAOWORK_TASKS !== '0';
export const DOUBAOWORK_ROOT = virtualRoot('豆包工作');
const DOUBAO_ROOT = virtualRoot('豆包');

const ms = (v: any) => { const n = Number(v) || 0; return n > 1e12 ? n : n * 1000; };
const parse = (s: any) => { if (s && typeof s === 'object') return s; try { const v = JSON.parse(String(s || '')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

// ---------- 豆包主程序里的任务 ----------
// 普通对话 mode_id = 1、agent_task_param 为空；任务 mode_id = 3，带 runtime_type（2 = 在某台电脑的目录里跑）。
// conversation_type 1 是"豆包"本尊那条长对话，3 才是用户自己开的。判断写在 doubao-idb.js 里，豆包信源靠它跳过任务
export const isDoubaoTaskConv: (c: any) => boolean = isTaskConv;

export type DoubaoTask = {
  id: string; name: string; create: number; update: number; unread: number;
  loading: boolean; workspace: string; device: string; model: string; localId: string; prompt: string;
};
export type DoubaoTaskList = { ok: boolean; uid?: string; note?: string; tasks?: DoubaoTask[] };

const LIST_MARK = 'conversation-list-data-overall';
const PROMPT_MARK = 'input-first:';
export function readDoubaoTasks(dir = DOUBAO_CHAT_DIR): DoubaoTaskList {
  if (!fs.existsSync(dir)) return { ok: false, note: '本机没装豆包' };
  let best: any = null, bestSeq = -1;
  const prompts = new Map<string, { at: number; text: string }>();
  for (const { seq, value: o } of idbValues(dir, [LIST_MARK, PROMPT_MARK])) {
    if (o && typeof o.schema === 'string' && o.schema.startsWith(LIST_MARK) && Array.isArray(o.data?.conversations)) {
      if (seq > bestSeq) { best = o; bestSeq = seq; }
      continue;
    }
    // 新建任务时输入框里的第一句话，按本地会话号存着（{ state: { items: [{ conversationId, messageId: 'input-first:…', prompt }] } }）
    for (const it of Array.isArray(o?.state?.items) ? o.state.items : []) {
      if (!it || typeof it.prompt !== 'string' || !String(it.messageId || '').startsWith(PROMPT_MARK)) continue;
      const at = Number(it.createTime) || 0, cur = prompts.get(it.conversationId);
      if (!cur || at >= cur.at) prompts.set(String(it.conversationId), { at, text: it.prompt });
    }
  }
  if (!best) return { ok: false, note: '没有缓存的会话列表' };
  const tasks: DoubaoTask[] = [];
  for (const c of best.data.conversations) {
    if (!isDoubaoTaskConv(c)) continue;
    const ex = parse(c.extra), p = parse(ex.agent_task_param);
    const running = parse(ex.running_messages);
    const latest = Number(c.latest_index) || 0, read = Number(c.last_read_index) || 0;
    const localId = String(ex.local_conversation_id || '');
    tasks.push({
      id: String(c.conversation_id || ''), name: typeof c.name === 'string' ? c.name : '',
      create: ms(c.create_time), update: ms(c.update_time),
      unread: Math.max(0, latest - read, (Number(c.badge_count) || 0) - (Number(c.read_badge_count) || 0)),
      loading: String(ex.is_loading) === '1' || Object.keys(running).length > 0,
      workspace: typeof p.workspace === 'string' ? p.workspace : '', device: typeof p.device_name === 'string' ? p.device_name : '',
      model: String(ex.model_item_key || ''), localId, prompt: prompts.get(localId)?.text || '',
    });
  }
  return { ok: true, uid: String(best.uid || ''), tasks: tasks.filter((t) => t.id) };
}

// 本机跑过的任务每一轮留一份快照：起止时间、改过的文件。取最新的一份，按大小 + 修改时间缓存
export type TaskSnap = { start: number; end: number; files: string[] };
const snapCache = new Map<string, { key: string; snap: TaskSnap | null }>();
export function readTaskSnap(uid: string, convId: string, base = DOUBAO_SNAP_DIR): TaskSnap | null {
  const dir = path.join(base, uid, convId);
  let newest = '', newestM = 0, size = 0;
  try {
    for (const a of fs.readdirSync(dir)) {
      let names: string[] = []; try { names = fs.readdirSync(path.join(dir, a)); } catch { continue; }
      for (const n of names) {
        if (!n.endsWith('.json')) continue;
        const f = path.join(dir, a, n);
        try { const st = fs.statSync(f); if (st.mtimeMs > newestM) { newest = f; newestM = st.mtimeMs; size = st.size; } } catch {}
      }
    }
  } catch { return null; }
  if (!newest) return null;
  const key = `${newest}:${size}:${newestM}`, hit = snapCache.get(dir);
  if (hit && hit.key === key) return hit.snap;
  let snap: TaskSnap | null = null;
  try {
    const j = JSON.parse(fs.readFileSync(newest, 'utf8'));
    const files: string[] = [];
    for (const f of Array.isArray(j.files) ? j.files : []) if (typeof f?.absolutePath === 'string' && !files.includes(f.absolutePath)) files.push(f.absolutePath);
    snap = { start: Number(j.execution?.startedAtMs) || 0, end: Number(j.execution?.endedAtMs) || 0, files: files.slice(0, 30) };
  } catch {}
  snapCache.set(dir, { key, snap });
  return snap;
}

// 任务会话：工作目录在本机就归到那个目录的项目里，否则归到"豆包"虚拟项目。
// 在跑：缓存里标着 is_loading / running_messages，且豆包程序开着（程序关了标记可能是残留的）；
// 不在跑：最近 staleDays 天里动过算等你，更早的算关了
export function taskSession(t: DoubaoTask, snap: TaskSnap | null, s: Settings, appUp: boolean, now = Date.now()): Session | null {
  if (!t.update || t.update < now - s.scanDays * DAY) return null;
  if (!t.name.trim() || t.name.trim() === '新对话') return null;
  const local = t.workspace.startsWith('/') && fs.existsSync(t.workspace);
  const agg = emptyAgg();
  agg.sessionIds = [t.id];
  agg.title = t.name;
  agg.cwd = local ? t.workspace : '';
  agg.model = t.model;
  agg.entrypoint = 'doubao-task';
  agg.firstTs = t.create || t.update;
  agg.lastTs = Math.max(t.update, snap?.end || 0);
  agg.firstPrompt = clip(t.prompt || t.name, 600);
  agg.lastPrompt = clip(t.prompt || t.name, 2000);
  agg.prompts = 1;
  agg.turnStartTs = snap?.start || t.update;
  agg.turnEndTs = snap?.end || t.update;
  if (snap) agg.files = snap.files;
  const running = t.loading && appUp;
  const state: Session['state'] = running ? 'running' : now - agg.lastTs < s.staleDays * DAY ? 'waiting' : 'closed';
  const where = local ? '本机' : t.device || '';
  return {
    key: 'doubaowork:' + t.id, id: t.id, agent: 'doubaowork', agentLabel: '豆包任务', file: where,
    cwd: local ? t.workspace : DOUBAO_ROOT, title: clip(t.name, 30), state,
    hint: running ? '豆包任务还在跑' : t.unread ? '有新回复还没看' : '',
    since: running ? agg.turnStartTs : agg.lastTs, lastTs: agg.lastTs, entrypoint: 'doubao-task', agg, origin: where,
  };
}

// ---------- 独立的豆包工作（旧版 DoubaoWork.app）----------
// 只列用户自己开的对话（type 3）：type 1 是"豆包"本尊那条（和豆包主库是同一条），type 6 是服务通知
export function legacySessions(list: any, s: Settings, now = Date.now()): Session[] {
  const out: Session[] = [];
  for (const c of list?.conversations || []) {
    if (c.type !== 3 || !c.name || c.name.trim() === '新对话') continue;
    const se = listSession({ agent: 'doubaowork', agentLabel: '豆包工作', id: c.id, title: c.name, create: c.create, update: c.update, unread: c.unread, where: '本机', root: DOUBAOWORK_ROOT, settings: s, now });
    if (se) out.push(se);
  }
  return out;
}

// ---------- 扫描 ----------
export type DoubaoWorkOpts = { legacyDir?: string; chatDir?: string; snapDir?: string; claim?: boolean; appUp?: () => Promise<boolean>; now?: number };
let legacyMemo: { dir: string; key: string; list: any } | null = null;
let taskMemo: { dir: string; key: string; list: DoubaoTaskList } | null = null;

// 本机豆包主库里的任务列表，库没变就不重读（豆包信源和本信源共用这一份）
function loadTasks(chatDir: string): DoubaoTaskList {
  const key = ldbKey(chatDir);
  if (!taskMemo || taskMemo.dir !== chatDir || taskMemo.key !== key) {
    let list: DoubaoTaskList;
    try { list = readDoubaoTasks(chatDir); } catch (e: any) { list = { ok: false, note: '读取出错：' + clip(String(e?.message || e), 60) }; }
    taskMemo = { dir: chatDir, key, list };
  }
  return taskMemo.list;
}
// 豆包信源问：本机读到的任务这一轮由豆包工作列吗？只有本信源开着、并且确实读得到任务列表时才是；
// 读不到（库正在整理、格式变了、读取出错）就让豆包信源照常列出来，免得两边都看不到
export function claimsLocalTasks(s: Settings, chatDir = DOUBAO_CHAT_DIR): boolean {
  if (!CLAIM_TASKS || s.sources?.doubaowork === false || s.doubao?.local === false) return false;
  if (!fs.existsSync(chatDir)) return false;
  return loadTasks(chatDir).ok;
}

export async function scanDoubaoWork(s: Settings, o: DoubaoWorkOpts = {}): Promise<ScanResult> {
  const legacyDir = o.legacyDir || DOUBAOWORK_DIR, chatDir = o.chatDir || DOUBAO_CHAT_DIR;
  const claim = o.claim ?? CLAIM_TASKS, now = o.now ?? Date.now();
  const sessions: Session[] = [];
  const parts: string[] = [];
  let found = false;
  if (fs.existsSync(legacyDir)) {
    found = true;
    const key = ldbKey(legacyDir);
    if (!legacyMemo || legacyMemo.dir !== legacyDir || legacyMemo.key !== key) legacyMemo = { dir: legacyDir, key, list: readDoubaoList(legacyDir) };
    if (legacyMemo.list.ok) { const l = legacySessions(legacyMemo.list, s, now); sessions.push(...l); parts.push(`独立版 ${l.length} 个对话`); }
    else parts.push('独立版没读到会话列表');
  }
  // 设置里关了"读本机豆包"，本机的任务也不读（豆包信源那边同样不读本机，两边一致）
  if (claim && s.doubao?.local !== false && fs.existsSync(chatDir)) {
    found = true;
    const tl = loadTasks(chatDir);
    if (tl.ok) {
      const tasks = tl.tasks || [];
      // 有标着在跑的才去看豆包开没开
      const appUp = tasks.some((t) => t.loading) ? await (o.appUp || (() => appRunning(/\/Doubao\.app\/Contents\/MacOS\/Doubao(\s|$)/)))() : false;
      let n = 0;
      for (const t of tasks) {
        const se = taskSession(t, tl.uid ? readTaskSnap(tl.uid, t.id, o.snapDir || DOUBAO_SNAP_DIR) : null, s, appUp, now);
        if (!se) continue;
        // 同一个对话可能独立版和任务列表里都有，键一样（doubaowork:<id>）：留任务这条（有工作目录、改过的文件），
        // 不然列表里会出现两条同键的，悬浮窗按键对行，后一条占了前一条的行，中间空出一格
        const dup = sessions.findIndex((x) => x.key === se.key);
        if (dup >= 0) sessions.splice(dup, 1);
        sessions.push(se); n++;
      }
      parts.push(`豆包任务 ${n} 个`);
    } else parts.push('豆包任务：' + (tl.note || '没读到'));
  }
  if (!found) return missing('豆包工作');
  sessions.sort((a, b) => b.lastTs - a.lastTs);
  const ok = !!legacyMemo?.list?.ok || (claim && !!taskMemo?.list.ok);
  return { sessions, ok, tag: (ok ? '已接上 · ' : '') + parts.join('，') };
}

const source: AgentSource = {
  id: 'doubaowork', name: '豆包工作',
  reads: () => '读豆包工作（独立版）缓存的会话列表' + (CLAIM_TASKS ? '，以及豆包里"任务"模式的会话（工作目录、是否在跑、改过的文件）' : ''),
  scan: (ctx) => scanDoubaoWork(ctx.settings),
  watch: () => {
    const w: WatchSpec[] = [];
    if (fs.existsSync(DOUBAOWORK_DIR)) w.push({ dir: DOUBAOWORK_DIR, filter: (f) => /\.(log|ldb)$/.test(f) });
    if (CLAIM_TASKS && fs.existsSync(DOUBAO_CHAT_DIR)) w.push({ dir: DOUBAO_CHAT_DIR, filter: (f) => /\.(log|ldb)$/.test(f) });
    return w;
  },
  // 两个程序都只对外开放了启动链接（doubaowork: / doubaoapp:），没有打开某条对话的，只把程序调到前面
  open: { app: (se) => se.entrypoint === 'doubao-task' ? 'Doubao' : 'DoubaoWork', appName: '豆包工作' },
  bodyless: true,
  // 豆包主程序（com.bot.pc.doubao）的通知归豆包信源，这里只认独立版
  notice: { bundles: ['com.work.pc.doubao', 'com.work.pc.doubao.browser'], names: ['豆包工作', 'DoubaoWork', 'Doubao Work'] },
};
export default source;
