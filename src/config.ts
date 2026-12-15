// 路径和设置。唯一允许写入的地方是 DATA（默认 ~/谛听/）。
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { HOTKEY_DEFAULTS, normHotkeys } from './hotkeys.ts';
import type { Hotkeys } from './hotkeys.ts';

export const HOME = os.homedir();
// 一律用绝对路径：DITING_HOME 写成相对路径时，assertWritable 的前缀比较才不会全部落空
export const DATA = path.resolve(process.env.DITING_HOME || path.join(HOME, '谛听'));
export const CACHE = path.join(DATA, '.cache');
export const AI_CWD = path.join(DATA, '.ai');
export const SETTINGS_FILE = path.join(DATA, '设置.json');
export const STATE_FILE = path.join(DATA, '状态.json');

export const SRC = {
  claudeProjects: path.join(HOME, '.claude', 'projects'),
  claudeSessions: path.join(HOME, '.claude', 'sessions'),
  claudeSettings: path.join(HOME, '.claude', 'settings.json'),
  codexSessions: path.join(HOME, '.codex', 'sessions'),
  opencodeDb: path.join(HOME, '.local', 'share', 'opencode', 'opencode.db'),
  cursorDir: path.join(HOME, '.cursor'),
  antigravityDb: path.join(HOME, '.gemini', 'antigravity', 'conversation_summaries.db'),
  wechatDb: path.join(HOME, '.wechat-watcher', 'data', 'warehouse', 'assistant.db'),
  flashDir: path.join(HOME, '闪念速记'),
  baizeDir: path.join(HOME, 'Library', 'Application Support', 'BaiZe'),
};

type KnownSources = {
  claude: boolean; codex: boolean; opencode: boolean; cursor: boolean; antigravity: boolean; doubao: boolean;
  wechat: boolean; flash: boolean; baize: boolean;
  feishuMessages: boolean; feishuCalendar: boolean;
};

// Agent 信源的编号由 sources/registry.ts 加载时登记进来。config 不反过来 import 注册表：
// 那样会形成循环引用，信源模块在 config 还没跑完时就会读到未初始化的 SRC
const agentIds: string[] = [];
export function registerAgentSources(ids: string[]) {
  for (const id of ids) if (typeof id === 'string' && id && !agentIds.includes(id)) agentIds.push(id);
  cached = null; // 之前读过的设置可能缺这些开关，下次重读时补齐
}

export type Settings = {
  wipLimit: number;
  staleDays: number;
  scanDays: number;
  dailyReview: string;
  weeklyReview: string;
  port: number;
  lan: boolean;
  token: string;
  hotkey: string;           // 老写法，只管速记；现在跟着 hotkeys.capture 走，留着给旧版壳读
  hotkeys: Hotkeys;         // 全局快捷键：记一件事 / 悬浮窗 / 主窗口 / 搜会话，'' = 不用
  // 信源开关：已知的这几个键，外加注册表里每个 Agent 信源的编号（新信源默认开）
  sources: KnownSources & Record<string, boolean>;
  // 豆包：读不读本机的，以及还通过 SSH 读哪些机器（~/.ssh/config 里的主机别名）
  doubao: { local: boolean; ssh: string[] };
  // 哪些信源的原文可以发给内置 AI
  sendToAI: { sessions: boolean; feishu: boolean; wechat: boolean; flash: boolean };
  feishu: { consent: boolean; testChat: string; chats: string[]; readMarksRead: 'unknown' | 'no' | 'yes'; readAnyway: boolean };
  ignorePaths: string[];
  ignoreCodexSources: string[];
  ignoreOriginators: string[];
  filter: { keyGroups: string; keyPeople: string; blockGroups: string; urgentRule: string };
  muted: { id: string; label: string; pattern: string; at: string }[];
  nudges: { id: string; text: string; at: string }[];
  push: { enabled: boolean; daily: string; userId: string; lastDaily: string };
  ai: { enabled: boolean; bin: string; model: string; envFrom: string; cardsPerPass: number; format: 'anthropic' | 'openai'; baseUrl: string; apiKey: string };
  // 久坐提醒（菜单栏壳读，见 shell/BreakGuard.swift）：连续坐 minutes 分钟满屏提醒，休息 breakMinutes 分钟
  breakReminder: { enabled: boolean; minutes: number; breakMinutes: number };
};

const defaults0 = { wipLimit: 3, staleDays: 5, scanDays: 30, port: 4517, dailyReview: '08:30', push: { daily: '08:30' }, ai: { cardsPerPass: 8 } };

export function defaults(): Settings {
  return {
    wipLimit: 3,
    staleDays: 5,
    scanDays: 30,
    dailyReview: '08:30',
    weeklyReview: '周日 20:00',
    port: 4517,
    lan: true,
    token: crypto.randomBytes(9).toString('base64url'),
    hotkey: 'ctrl+alt+space',
    hotkeys: { ...HOTKEY_DEFAULTS },
    sources: {
      ...Object.fromEntries(agentIds.map((id) => [id, true])),
      claude: true, codex: true, opencode: true, cursor: true, antigravity: true, doubao: true,
      wechat: true, flash: true, baize: true,
      feishuMessages: false, feishuCalendar: false,
    },
    doubao: { local: true, ssh: [] },
    sendToAI: { sessions: true, feishu: true, wechat: true, flash: true },
    feishu: { consent: false, testChat: '', chats: [], readMarksRead: 'unknown', readAnyway: false },
    ignorePaths: [
      '/private/tmp', '/tmp', '/private/var',
      '~/Library/Application Support/Claude',
      '~/.wesight/tmp', '~/.claude', '~/.codex', '~/谛听',
    ],
    ignoreCodexSources: ['exec'],
    ignoreOriginators: ['wesight_obsidian'],
    filter: { keyGroups: '', keyPeople: '', blockGroups: '', urgentRule: '' },
    muted: [],
    nudges: [],
    push: { enabled: false, daily: '08:30', userId: '', lastDaily: '' },
    ai: { enabled: true, bin: 'claude', model: 'sonnet', envFrom: '~/.claude/settings.json', cardsPerPass: 8, format: 'anthropic', baseUrl: '', apiKey: '' },
    breakReminder: { enabled: true, minutes: 50, breakMinutes: 3 },
  };
}

// 合并时守住类型：设置文件是人手改的，接口也可能收到乱传的值。类型对不上的一律保留原值，
// 不然一个 "ignorePaths": "abc" 就能让每一轮扫描都抛错。
export function merge<T>(base: T, over: any): T {
  if (over === undefined || over === null) return base;
  if (Array.isArray(base)) return (Array.isArray(over) ? over : base) as T;
  if (typeof base === 'object' && base !== null) {
    if (typeof over !== 'object' || Array.isArray(over)) return base;
    const out: any = { ...base };
    for (const k of Object.keys(over)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = k in (base as any) ? merge((base as any)[k], over[k]) : over[k];
    }
    return out;
  }
  if (typeof base === 'number') { const n = typeof over === 'string' && over.trim() !== '' ? Number(over) : over; return (typeof n === 'number' && Number.isFinite(n) ? n : base) as T; }
  if (typeof base === 'boolean') return (typeof over === 'boolean' ? over : base) as T;
  if (typeof base === 'string') return (typeof over === 'string' ? over : base) as T;
  return over as T;
}

const clampInt = (v: any, lo: number, hi: number, dflt: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
// "8:30" 这种没补零的写法会让按字符串比较时间的地方全错，统一成 HH:MM
export function normTime(v: any, dflt: string) {
  const m = /^\s*(\d{1,2})[:：](\d{2})\s*$/.exec(String(v ?? ''));
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return dflt;
  return m[1].padStart(2, '0') + ':' + m[2];
}
const strList = (v: any): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);

// 把取值范围也收一下：数字夹到合理区间，列表只留字符串。
export function normalize(s: Settings): Settings {
  const d = defaults0;
  s.wipLimit = clampInt(s.wipLimit, 1, 9, d.wipLimit);
  s.breakReminder.minutes = clampInt(s.breakReminder.minutes, 10, 240, 50);
  s.breakReminder.breakMinutes = clampInt(s.breakReminder.breakMinutes, 1, 30, 3);
  s.staleDays = clampInt(s.staleDays, 1, 60, d.staleDays);
  s.scanDays = clampInt(s.scanDays, 1, 365, d.scanDays);
  s.port = clampInt(s.port, 1, 65535, d.port);
  s.dailyReview = normTime(s.dailyReview, d.dailyReview);
  s.push.daily = normTime(s.push.daily, d.push.daily);
  s.ai.cardsPerPass = clampInt(s.ai.cardsPerPass, 0, 20, d.ai.cardsPerPass);
  if (s.ai.format !== 'openai') s.ai.format = 'anthropic';
  // 信源开关只留布尔值；注册表里有、设置里还没有的（新接的信源）补成默认开
  const src: any = s.sources && typeof s.sources === 'object' && !Array.isArray(s.sources) ? s.sources : (s.sources = defaults().sources);
  for (const k of Object.keys(src)) if (typeof src[k] !== 'boolean') delete src[k];
  for (const id of agentIds) if (!(id in src)) src[id] = true;
  s.ignorePaths = strList(s.ignorePaths);
  s.doubao.ssh = strList(s.doubao.ssh).filter((h) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(h));
  s.ignoreCodexSources = strList(s.ignoreCodexSources);
  s.ignoreOriginators = strList(s.ignoreOriginators);
  s.feishu.chats = strList(s.feishu.chats);
  if (!['unknown', 'no', 'yes'].includes(s.feishu.readMarksRead)) s.feishu.readMarksRead = 'unknown';
  s.muted = (Array.isArray(s.muted) ? s.muted : []).filter((x) => x && typeof x === 'object' && typeof x.pattern === 'string');
  s.hotkeys = normHotkeys(s.hotkeys, s.hotkey);
  s.hotkey = s.hotkeys.capture;
  s.nudges = (Array.isArray(s.nudges) ? s.nudges : []).filter((x) => x && typeof x === 'object' && typeof x.text === 'string');
  return s;
}

export function ensureDirs() {
  for (const d of [DATA, CACHE, AI_CWD, path.join(CACHE, 'snap')]) fs.mkdirSync(d, { recursive: true });
}

let cached: Settings | null = null;
let cachedMtime = 0;

export function loadSettings(): Settings {
  let mtime = 0;
  try { mtime = fs.statSync(SETTINGS_FILE).mtimeMs; } catch {}
  if (cached && mtime === cachedMtime) return cached;
  let s = defaults();
  let raw: any = null;
  let text: string | null = null;
  try { text = fs.readFileSync(SETTINGS_FILE, 'utf8'); } catch {}
  if (text !== null) {
    try { raw = JSON.parse(text); } catch {}
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      // 文件在但读不懂（手改时少了个逗号之类）：不能拿默认值盖掉它，那样口令、屏蔽规则、飞书的选择全没了。
      // 先留一份备份，这一轮用上一次读到的设置（没有就用默认值），等用户改好再读。
      raw = null;
      try { writeAtomic(SETTINGS_FILE + '.读不懂的备份', text); } catch {}
      console.error(`设置文件读不懂，先按${cached ? '上一次的' : '默认'}设置跑：${SETTINGS_FILE}`);
      if (cached) { cachedMtime = mtime; return cached; }
      cached = normalize(s); cachedMtime = mtime;
      return cached;
    }
    // 老设置只有 hotkey（速记）一项：挪进 hotkeys.capture，不然会被默认值盖掉
    if (!raw.hotkeys && typeof raw.hotkey === 'string') raw = { ...raw, hotkeys: { capture: raw.hotkey } };
    s = merge(s, raw);
  }
  cached = normalize(s);
  // 没有文件就建一个；文件里没有口令（比如只写了端口）也要存下来，不然每次重读都换一个口令，手机上的登录就掉了
  if (raw === null || typeof raw.token !== 'string' || !raw.token) saveSettings(cached); else cachedMtime = mtime;
  return cached;
}

export function saveSettings(s: Settings) {
  ensureDirs();
  writeAtomic(SETTINGS_FILE, JSON.stringify(s, null, 2) + '\n', 0o600); // 里面有口令和 API Key，只给自己读
  cached = s;
  cachedMtime = fs.statSync(SETTINGS_FILE).mtimeMs;
}

export function patchSettings(patch: any): Settings {
  const s = normalize(merge(loadSettings(), patch));
  saveSettings(s);
  return s;
}

// 所有写入都经过这里：拒绝写到 DATA 之外。
// 除了比较路径前缀，还要看符号链接：~/谛听/项目 如果是一个指向别处的链接，前缀看着没问题，实际会写到外面去。
function realOfNearest(p: string): string {
  let cur = p;
  const tail: string[] = [];
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch {}
    const up = path.dirname(cur);
    if (up === cur) break;
    tail.push(path.basename(cur));
    cur = up;
  }
  return p;
}
export function isInsideData(file: string): boolean {
  if (typeof file !== 'string' || !file || file.includes('\0')) return false;
  const abs = path.resolve(file);
  if (abs !== DATA && !abs.startsWith(DATA + path.sep)) return false;
  const realData = realOfNearest(DATA);
  // 只解析到父目录：最后一段如果本身是链接，rename 换掉的是链接自己，不会写穿
  const realAbs = abs === DATA ? realData : path.join(realOfNearest(path.dirname(abs)), path.basename(abs));
  return realAbs === realData || realAbs.startsWith(realData + path.sep);
}
export function assertWritable(file: string) {
  if (!isInsideData(file)) throw new Error('只读约束：拒绝写入 ' + path.resolve(String(file)));
}

let tmpSeq = 0;
export function writeAtomic(file: string, content: string | Buffer, mode?: number) {
  assertWritable(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 目录是这一步才建出来的话，再确认一次没有被链接带出去
  assertWritable(file);
  const tmp = `${file}.tmp-${process.pid}-${++tmpSeq}`;
  try {
    fs.writeFileSync(tmp, content, mode ? { mode } : undefined);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

// 删除也只许删自己目录里的
export function removeOwned(file: string): boolean {
  if (!isInsideData(file) || path.resolve(file) === DATA) return false;
  try { fs.rmSync(file, { force: true }); return true; } catch { return false; }
}

export function expandHome(p: string) {
  return p === '~' || p.startsWith('~/') ? path.join(HOME, p.slice(1)) : p;
}

// 不能重建的小状态：确认过的会话、稍后、推送记录、回顾进度、游标。
export type State = {
  acks: Record<string, number>;
  snooze: Record<string, number>;
  pushed: Record<string, number>;
  review: Record<string, any>;
  cursors: Record<string, any>;
  flashSeen: Record<string, 1>;
  stats: Record<string, any>;
};

let state: State | null = null;
const isMap = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
export function loadState(): State {
  if (state) return state;
  const base: State = { acks: {}, snooze: {}, pushed: {}, review: {}, cursors: {}, flashSeen: {}, stats: {} };
  let text: string | null = null;
  try { text = fs.readFileSync(STATE_FILE, 'utf8'); } catch {}
  if (text !== null) {
    let raw: any = null;
    try { raw = JSON.parse(text); } catch {}
    if (isMap(raw)) {
      // 每一项都必须是对象，不然后面 st.acks[key] 这种取值会直接抛错
      for (const k of Object.keys(base) as (keyof State)[]) if (isMap(raw[k])) (base as any)[k] = raw[k];
    } else if (text.trim()) {
      // 读不懂的状态文件留一份备份再重建（里面有"确认过 / 稍后 / 回顾进度"）
      try { writeAtomic(STATE_FILE + '.读不懂的备份', text); } catch {}
    }
  }
  state = base;
  return state;
}
export function saveState() {
  if (state) writeAtomic(STATE_FILE, JSON.stringify(state, null, 1) + '\n');
}
