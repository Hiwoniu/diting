// 通知旁听：外壳程序把系统通知横幅（应用名、标题、正文）转给本机服务，这里存下来、对到信源、套到会话上。
// 规则见 docs/多Agent接入方案.md 第三节。只认注册表里声明了 notice 的应用，别的应用的通知一概不存。
import fs from 'node:fs';
import path from 'node:path';
import { CACHE, writeAtomic } from '../config.ts';
import type { Settings } from '../config.ts';
import { DAY, MIN, clip, hash } from '../util.ts';
import type { Session } from '../types.ts';
import type { AgentSource } from './types.ts';
import { SOURCES } from './registry.ts';
import { listSession, virtualRoot } from './common.ts';

// at：通知出现的时间（毫秒）；bundle：发通知的应用包标识；app：通知上显示的应用名
export type Notice = { at: number; bundle: string; app: string; title: string; body: string };
// 存下来的多一个 src：对到的信源编号
type Stored = Notice & { src: string };

const FILE = () => path.join(CACHE, 'notices.jsonl');
const KEEP = 7 * DAY;
// 同一信源、同标题同正文，5 秒内只收一条：只挡外壳抖动造成的重复投递。
// 更晚到的同内容通知是新的一条（外壳只在横幅从看不见变成看得见时才报），"看过了"之后能靠它重新进队
const DUP = 5000;
const MAX = 2000;

// 包标识、应用名的比较放宽：去空白、忽略大小写。noticeSource 和给外壳的名单（noticeApps）共用这一个，
// 外壳那边按同样的规则归一化后再比（shell/NoticeTap.swift 的 norm）
export const noticeNorm = (s: any) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
const norm = noticeNorm;

// 这条通知是哪个信源的：先按包标识，再按应用名
export function noticeSource(n: Pick<Notice, 'bundle' | 'app'>, sources: AgentSource[] = SOURCES): AgentSource | undefined {
  const b = norm(n.bundle), a = norm(n.app);
  if (b) for (const s of sources) if (s.notice?.bundles.some((x) => norm(x) === b)) return s;
  if (a) for (const s of sources) if (s.notice?.names.some((x) => norm(x) === a)) return s;
  return undefined;
}

// 给外壳的名单：注册表里所有声明了 notice 的包标识和应用名（已归一化、去重、排好序）。
// 外壳只把名单内应用的通知发过来，别的应用的通知原文不出外壳
export function noticeApps(sources: AgentSource[] = SOURCES): { bundles: string[]; names: string[] } {
  const b = new Set<string>(), a = new Set<string>();
  for (const s of sources) {
    for (const x of s.notice?.bundles || []) { const v = norm(x); if (v) b.add(v); }
    for (const x of s.notice?.names || []) { const v = norm(x); if (v) a.add(v); }
  }
  return { bundles: [...b].sort(), names: [...a].sort() };
}

let list: Stored[] | null = null;
function load(now = Date.now()): Stored[] {
  if (!list) {
    list = [];
    try {
      for (const line of fs.readFileSync(FILE(), 'utf8').split('\n')) {
        try { const v = JSON.parse(line); if (v && typeof v.at === 'number' && typeof v.src === 'string') list.push(v); } catch {}
      }
    } catch {}
  }
  const cut = now - KEEP;
  if (list.some((x) => x.at < cut)) list = list.filter((x) => x.at >= cut);
  return list;
}
function save() {
  if (!list) return;
  if (list.length > MAX) list = list.slice(-MAX);
  writeAtomic(FILE(), list.map((x) => JSON.stringify(x)).join('\n') + (list.length ? '\n' : ''));
}

// 收下一条通知。只收注册表里声明了 notice 的应用，别的一概不存；收下返回 true
export function addNotice(n: Notice, sources: AgentSource[] = SOURCES, now = Date.now()): boolean {
  if (!n || typeof n !== 'object') return false;
  const src = noticeSource(n, sources);
  if (!src) return false;
  // 时间不可信（外壳时钟、乱传）：太旧或在未来的按现在算
  let at = Number(n.at);
  if (!Number.isFinite(at) || at < now - KEEP || at > now + 5 * MIN) at = now;
  const rec: Stored = { at, bundle: clip(n.bundle, 120), app: clip(n.app, 60), title: clip(n.title, 120), body: clip(n.body, 400), src: src.id };
  if (!rec.title && !rec.body) return false;
  const all = load(now);
  if (all.some((x) => x.src === rec.src && x.title === rec.title && x.body === rec.body && Math.abs(x.at - at) < DUP)) return false;
  all.push(rec);
  all.sort((a, b) => a.at - b.at);
  save();
  return true;
}

// 某个信源这几天收到的通知（新的在前）
export function noticesOf(srcId: string, now = Date.now()): Stored[] {
  return load(now).filter((x) => x.src === srcId).sort((a, b) => b.at - a.at);
}

// 通知的"主题"：一般就是标题；标题空着或就是应用名时（很多应用这么发）改用正文
function subject(n: Stored, src: AgentSource) {
  const t = norm(n.title);
  if (!t || t === norm(n.app) || t === norm(src.name) || src.notice?.names.some((x) => norm(x) === t)) return n.body || n.title;
  return n.title;
}
const noticeText = (n: Stored) => clip('通知：' + [n.title, n.body].filter(Boolean).join(' — '), 140);

// 标题相似度：一样 1，包含 0.8，否则按两字片段重合（Dice）
function bigrams(s: string) { const out = new Set<string>(); for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2)); if (s.length === 1) out.add(s); return out; }
export function titleScore(a: string, b: string) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if ((x.length >= 2 && y.includes(x)) || (y.length >= 2 && x.includes(y))) return 0.8;
  const A = bigrams(x), B = bigrams(y);
  let hit = 0; for (const g of A) if (B.has(g)) hit++;
  return (2 * hit) / (A.size + B.size || 1);
}
const MATCH = 0.5;

// 各信源扫完之后调用：对到 A/B 档会话的标成"等你"；对不上的，C 档（notice.only）按通知合成会话，
// B 档（bodyless）只在本轮一条会话都没读到时合成，A 档（读得到全文）从不合成——全文都读得到，通知对不上就是对不上，不另造一条。
// notice.also 里的信源（也得在 sources 里）的会话一起当候选，和本信源的混在一起挑：分高的赢，同分先本信源、再最近更新的；
// 合不合成仍只看本信源自己的会话数。sources 只传启用中的信源
export function applyNotices(sessions: Session[], sources: AgentSource[], settings: Settings, now = Date.now()): Session[] {
  const out = sessions.slice();
  const fresh = now - settings.staleDays * DAY;
  // 会话 → 认下的那条通知的时间。跨信源共用：一条会话只认最新的通知（较新的能顶掉较旧的，较旧的顶不掉较新的）
  const claimed = new Map<Session, number>();
  const real = (se: Session) => !se.key.startsWith('notice:');
  for (const src of sources) {
    if (!src.notice) continue;
    const ns = noticesOf(src.id, now).filter((n) => n.at <= now + 5 * MIN);
    if (!ns.length) continue;
    const own = out.filter((se) => se.agent === src.id && real(se));
    const also = new Set((src.notice.also || []).filter((id) => id !== src.id && sources.some((s) => s.id === id)));
    const cands = also.size ? own.concat(out.filter((se) => also.has(se.agent) && real(se))) : own;
    const left: Stored[] = [];
    // 新的通知先挑
    for (const n of ns) {
      let best: Session | null = null, bestScore = 0;
      for (const se of cands) {
        if ((claimed.get(se) ?? -Infinity) >= n.at || se.lastTs >= n.at) continue;
        const sc = Math.max(titleScore(n.title, se.title), titleScore(n.body, se.title), titleScore(n.title, se.agg.title), titleScore(n.body, se.agg.title));
        let better = sc > bestScore;
        if (!better && sc === bestScore && best) {
          const mine = se.agent === src.id, bestMine = best.agent === src.id;
          better = mine !== bestMine ? mine : se.lastTs > best.lastTs;
        }
        if (better) { best = se; bestScore = sc; }
      }
      if (best && bestScore >= MATCH) {
        claimed.set(best, n.at);
        if (n.at >= fresh) { best.state = 'waiting'; best.since = n.at; best.hint = noticeText(n); }
        continue;
      }
      left.push(n);
    }
    if (!left.length || !(src.notice.only || (src.bodyless && own.length === 0))) continue;
    // 对不上具体会话：按"信源 + 通知主题"合成，同一主题只留一条，时间取最新那条
    const groups = new Map<string, Stored[]>();
    for (const n of left) { const k = norm(subject(n, src)); (groups.get(k) || groups.set(k, []).get(k)!).push(n); }
    for (const [k, g] of groups) {
      const newest = g[0], oldest = g[g.length - 1];
      const id = hash(k, 10);
      const key = `notice:${src.id}:${id}`;
      if (out.some((se) => se.key === key)) continue;
      const se = listSession({ agent: src.id, agentLabel: src.name, id: 'notice:' + id, title: subject(newest, src), create: oldest.at, update: newest.at, root: virtualRoot(src.name), settings, now });
      if (!se) continue;
      se.key = key;
      se.file = ''; se.origin = '系统通知';
      // listSession 按 staleDays 定 waiting / closed，这里只补提示
      se.hint = noticeText(newest);
      se.agg.lastTexts = newest.body ? [newest.body] : [];
      out.push(se);
    }
  }
  return out;
}

// 合成会话的标记：key 以 notice: 开头。续接卡照实写"只从通知得知"
export const fromNotice = (se: Pick<Session, 'key'>) => se.key.startsWith('notice:');

// ---------- 旁听器状态 ----------
let tap = { tapAt: 0, trusted: null as boolean | null };
// 外壳的心跳：每半分钟一次，带上有没有辅助功能权限
export function noteTap(trusted: boolean | null, now = Date.now()) { tap = { tapAt: now, trusted }; }

// 旁听器最近一次心跳（或送来通知）的时间（0 = 从没来过）；trusted：外壳有没有辅助功能权限，null = 不知道
export function noticeStatus(): { tapAt: number; trusted: boolean | null } {
  return { ...tap };
}

// 信源页上 C 档信源那句话
export const TAP_ALIVE = 3 * MIN;
export function noticeTag(srcId: string, now = Date.now()): { ok: boolean; tag: string } {
  const st = noticeStatus();
  if (st.trusted === false) return { ok: false, tag: '需要辅助功能权限才能旁听通知' };
  if (!st.tapAt || now - st.tapAt > TAP_ALIVE) return { ok: false, tag: '旁听器没在跑：要开着谛听菜单栏程序，并给它辅助功能权限' };
  return { ok: true, tag: `旁听通知中 · 最近 ${noticesOf(srcId, now).length} 条` };
}

// 测试用：丢掉内存里的状态，下次重新读文件
export function _reset() { list = null; tap = { tapAt: 0, trusted: null }; }
