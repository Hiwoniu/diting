// 全局快捷键：在哪个程序里按都管用（菜单栏壳用 Carbon 注册，不需要辅助功能权限）。
// 写法统一成小写、用 + 连起来："ctrl+alt+space"、"cmd+shift+k"、"f5"。空字符串 = 不用这个快捷键。
// 壳那边（shell/main.swift 的 KEYS）认的键要和这里一致。

export const HOTKEY_ACTIONS = [
  { id: 'capture', label: '记一件事', hint: '弹出速记小窗' },
  { id: 'float', label: '打开 / 收起悬浮窗', hint: '看在等你的事' },
  { id: 'main', label: '打开主窗口', hint: '到「等我」页' },
  { id: 'search', label: '搜会话', hint: '打开主窗口并弹出搜索框' },
] as const;
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number]['id'];
export type Hotkeys = Record<HotkeyAction, string>;

export const HOTKEY_DEFAULTS: Hotkeys = { capture: 'ctrl+alt+space', float: '', main: '', search: '' };

const MODS = ['ctrl', 'alt', 'shift', 'cmd'] as const;
const MOD_ALIAS: Record<string, (typeof MODS)[number]> = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', opt: 'alt', option: 'alt', shift: 'shift', cmd: 'cmd', command: 'cmd' };
const FKEYS = Array.from({ length: 12 }, (_, i) => `f${i + 1}`);
export const HOTKEY_KEYS = new Set<string>([
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
  'space', 'return', 'tab', 'left', 'right', 'up', 'down',
  ';', '.', ',', '/', '-', '=', '[', ']', '\\', "'", '`',
  ...FKEYS,
]);

/** 整理成标准写法；看不懂或不能用就返回 null。'' 原样返回（表示关掉） */
export function normHotkey(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (!s) return '';
  if (s.length > 40) return null;
  const mods = new Set<string>();
  let key = '';
  // "+" 本身不是可用的键，所以直接按 + 切
  for (const raw of s.split('+')) {
    const p = raw.trim();
    if (!p) return null;
    if (MOD_ALIAS[p]) { mods.add(MOD_ALIAS[p]); continue; }
    const k = p === 'enter' ? 'return' : p;
    if (key || !HOTKEY_KEYS.has(k)) return null;
    key = k;
  }
  if (!key) return null;
  // 只按 Shift 加一个字母会挡住正常打字；F 键可以单独用
  const strong = mods.has('ctrl') || mods.has('alt') || mods.has('cmd');
  if (!strong && !FKEYS.includes(key)) return null;
  return [...MODS.filter((m) => mods.has(m)), key].join('+');
}

/**
 * 收一批改动（可以只改其中几个），和现有的合并后检查。
 * 返回合并好的整套，或者一句说给人听的错误。
 */
export function mergeHotkeys(cur: Hotkeys, patch: unknown): { ok: true; hotkeys: Hotkeys } | { ok: false; msg: string } {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, msg: '快捷键的格式不对' };
  const next: Hotkeys = { ...cur };
  for (const a of HOTKEY_ACTIONS) {
    if (!(a.id in (patch as any))) continue;
    const n = normHotkey((patch as any)[a.id]);
    if (n === null) return { ok: false, msg: `「${a.label}」的快捷键用不了：至少要带 ⌃ ⌥ ⌘ 里的一个（F1–F12 可以单独用）` };
    next[a.id] = n;
  }
  const seen = new Map<string, string>();
  for (const a of HOTKEY_ACTIONS) {
    const k = next[a.id];
    if (!k) continue;
    if (seen.has(k)) return { ok: false, msg: `「${a.label}」和「${seen.get(k)}」用了同一个快捷键` };
    seen.set(k, a.label);
  }
  return { ok: true, hotkeys: next };
}

/** 设置文件里的快捷键整理一遍：老版本只有 hotkey 一项（速记），挪进 hotkeys.capture */
export function normHotkeys(raw: unknown, legacy: string): Hotkeys {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as any) : {};
  const out: Hotkeys = { ...HOTKEY_DEFAULTS };
  for (const a of HOTKEY_ACTIONS) {
    if (a.id in src) { const n = normHotkey(src[a.id]); out[a.id] = n ?? HOTKEY_DEFAULTS[a.id]; }
    else if (a.id === 'capture') out.capture = normHotkey(legacy) || HOTKEY_DEFAULTS.capture;
  }
  // 重复的后面那个让掉，免得两边都注册不上
  const seen = new Set<string>();
  for (const a of HOTKEY_ACTIONS) { const k = out[a.id]; if (!k) continue; if (seen.has(k)) out[a.id] = ''; else seen.add(k); }
  return out;
}
