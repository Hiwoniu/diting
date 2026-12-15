// 记忆层：~/谛听/ 下每件事一个 Markdown 文件（frontmatter + 正文）。
// 内存索引是缓存，随时可以从文件重建（.cache/index.json 只是给命令行和排查用的副本）。
import fs from 'node:fs';
import path from 'node:path';
import { DATA, writeAtomic, removeOwned } from './config.ts';
import { newId, dayKey, writeCache } from './util.ts';

export type Kind = 'project' | 'capture' | 'suggestion' | 'idea' | 'todo' | 'direction' | 'review' | 'chat';

export const FOLDERS: Record<Kind, string> = {
  project: '项目', capture: '收件箱', suggestion: 'AI建议', idea: '想法池',
  todo: '计划', direction: '方向', review: '回顾', chat: '对话',
};

export type Item = {
  id: string;
  kind: Kind;
  title: string;
  status: string;
  created: string;
  updated: string;
  body: string;
  file: string;
  [k: string]: any;
};

const items = new Map<string, Item>();
const fileMtime = new Map<string, number>();
let loaded = false;
const listeners: (() => void)[] = [];
export function onStoreChange(fn: () => void) { listeners.push(fn); }
function emit() { for (const fn of listeners) { try { fn(); } catch {} } }

export function parseDoc(text: string): { fm: Record<string, any>; body: string } {
  const fm: Record<string, any> = {};
  // 用别的编辑器存过可能带 BOM 和 \r\n
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.startsWith('---')) return { fm, body: text };
  const end = text.indexOf('\n---', 3);
  if (end < 0) return { fm, body: text };
  const head = text.slice(text.indexOf('\n') + 1, end);
  for (const line of head.split('\n')) {
    const m = /^([^:#\s][^:]*):\s?([\s\S]*)$/.exec(line);
    if (!m) continue;
    const raw = m[2].trim();
    let v: any = raw;
    if (raw === '') v = '';
    else if (/^[\[{"\-\d]|^(true|false|null)$/.test(raw)) { try { v = JSON.parse(raw); } catch { v = raw; } }
    fm[m[1].trim()] = v;
  }
  return { fm, body: text.slice(end + 4).replace(/^\n+/, '') };
}

export function formatDoc(fm: Record<string, any>, body: string) {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(fm)) {
    if (v === undefined || v === null || k === 'body' || k === 'file') continue;
    let out: string;
    if (typeof v === 'string') out = v === '' || /^[\[{"\-\d\s]|^(true|false|null)$|[\n\r\u2028\u2029:#]|\s$/.test(v) ? JSON.stringify(v) : v;
    else if (typeof v === 'number' && !Number.isFinite(v)) continue;
    else out = JSON.stringify(v);
    // U+2028 / U+2029 在 JSON 里可以原样出现，但不少编辑器把它当换行，转义掉
    lines.push(`${k}: ${out.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}`);
  }
  return `---\n${lines.join('\n')}\n---\n\n${(body || '').trim()}\n`;
}

function slug(title: string) {
  const clean = String(title || '未命名').replace(/[\/\\:*?"<>|\n\r\t#\0]/g, ' ').replace(/\s+/g, ' ').trim();
  // 按字符而不是按 UTF-16 单元截，免得把表情切成半个；开头的点去掉，免得变成隐藏文件
  return Array.from(clean).slice(0, 36).join('').replace(/^\.+/, '').trim() || '未命名';
}

// 这些字段在代码里都当字符串用（.slice、比较大小）。手改文件时写成 due: 20261201 会被读成数字，这里统一转回字符串。
const STR_FIELDS = ['id', 'kind', 'title', 'status', 'created', 'updated', 'due', 'day', 'layer', 'period', 'priority', 'direction', 'next', 'root',
  'project', 'parent', 'doneAt', 'accepted', 'text', 'source', 'who', 'quote', 'ask', 'cls', 'certainty', 'doneLooks', 'note', 'origin', 'via',
  'parkReason', 'parkedAt', 'droppedAt', 'dropReason', 'activeSince', 'touched', 'keptAt', 'srcKey', 'link', 'guess', 'guessProject', 'guessLayer', 'guessDue', 'guessTitle', 'laterUntil'];
export function normalizeItem(it: Record<string, any>) {
  for (const k of STR_FIELDS) {
    const v = it[k];
    if (v === undefined) continue;
    if (v === null) delete it[k];
    else if (typeof v !== 'string') it[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return it;
}

function readFile(file: string): Item | null {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const { fm, body } = parseDoc(text);
    if (fm.id === undefined || fm.id === '' || !fm.kind) return null;
    const it = normalizeItem({ status: '', title: '', created: '', updated: '', ...fm, body, file }) as Item;
    if (!Object.hasOwn(FOLDERS, it.kind)) return null;
    return it;
  } catch { return null; }
}

export function loadAll(force = false) {
  if (loaded && !force) return;
  items.clear(); fileMtime.clear();
  for (const kind of Object.keys(FOLDERS) as Kind[]) {
    const dir = path.join(DATA, FOLDERS[kind]);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.md')) continue;
      const file = path.join(dir, n);
      const it = readFile(file);
      if (it) { items.set(it.id, it); try { fileMtime.set(file, fs.statSync(file).mtimeMs); } catch {} }
    }
  }
  loaded = true;
  writeIndex();
}

// 用户可能直接用编辑器改 Markdown：定期比对修改时间，改过的重新读。
export function refreshFromDisk(): boolean {
  let changed = false;
  const seen = new Set<string>();
  for (const kind of Object.keys(FOLDERS) as Kind[]) {
    const dir = path.join(DATA, FOLDERS[kind]);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.md')) continue;
      const file = path.join(dir, n);
      seen.add(file);
      let m = 0;
      try { m = fs.statSync(file).mtimeMs; } catch { continue; }
      if (fileMtime.get(file) === m) continue;
      const it = readFile(file);
      if (it) { items.set(it.id, it); fileMtime.set(file, m); changed = true; }
    }
  }
  for (const [id, it] of items) {
    if (!seen.has(it.file)) { items.delete(id); fileMtime.delete(it.file); changed = true; }
  }
  if (changed) { writeIndex(); emit(); }
  return changed;
}

let indexTimer: any = null;
function writeIndex() {
  clearTimeout(indexTimer);
  indexTimer = setTimeout(() => {
    try {
      writeCache('index.json', [...items.values()].map(({ body, ...rest }) => rest));
    } catch {}
  }, 300);
  indexTimer.unref?.();
}

function persist(it: Item) {
  const { body, file, ...fm } = it;
  writeAtomic(file, formatDoc(fm, body));
  try { fileMtime.set(file, fs.statSync(file).mtimeMs); } catch {}
  writeIndex();
}

export function create(kind: Kind, data: Partial<Item> & { title: string }): Item {
  loadAll();
  const id = String(data.id || newId());
  const now = new Date().toISOString();
  const dir = path.join(DATA, FOLDERS[kind]);
  let file = path.join(dir, `${slug(data.title)}.md`);
  if (fs.existsSync(file)) file = path.join(dir, `${slug(data.title)}-${id.slice(-4)}.md`);
  const it: Item = { id, kind, status: 'open', created: now, updated: now, body: '', ...data, file } as Item;
  it.id = id; it.kind = kind; it.file = file;
  normalizeItem(it);
  items.set(id, it);
  persist(it);
  emit();
  return it;
}

export function update(id: string, patch: Record<string, any>): Item | null {
  loadAll();
  const it = items.get(id);
  if (!it) return null;
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id' || k === 'file' || k === 'kind') continue;
    if (v === null || v === undefined) delete it[k]; else it[k] = v;
  }
  normalizeItem(it);
  if (typeof it.title !== 'string') it.title = '';
  if (typeof it.status !== 'string') it.status = '';
  it.updated = new Date().toISOString();
  persist(it);
  emit();
  return it;
}

export function appendLog(id: string, line: string) {
  const it = items.get(id);
  if (!it) return;
  const entry = `- ${dayKey()} ${line}`;
  update(id, { body: (it.body ? it.body.trimEnd() + '\n' : '') + entry });
}

// 换类型（比如"我记的"变成想法或计划）时，文件跟着搬到对应文件夹。
export function move(id: string, kind: Kind, patch: Record<string, any> = {}): Item | null {
  loadAll();
  const it = items.get(id);
  if (!it) return null;
  const old = it.file;
  const dir = path.join(DATA, FOLDERS[kind]);
  let file = path.join(dir, path.basename(old));
  if (fs.existsSync(file) && file !== old) file = path.join(dir, `${slug(it.title)}-${id.slice(-4)}.md`);
  it.kind = kind; it.file = file;
  for (const [k, v] of Object.entries(patch)) { if (k === 'id' || k === 'file' || k === 'kind') continue; if (v === undefined || v === null) delete it[k]; else it[k] = v; }
  normalizeItem(it);
  it.updated = new Date().toISOString();
  persist(it);
  if (old !== file) { removeOwned(old); fileMtime.delete(old); }
  emit();
  return it;
}

export function remove(id: string) {
  loadAll();
  const it = items.get(id);
  if (!it) return false;
  // 只删自己目录里的文件
  removeOwned(it.file);
  items.delete(id); fileMtime.delete(it.file);
  writeIndex(); emit();
  return true;
}

export function get(id: string) { loadAll(); return items.get(id) || null; }
export function list(kind?: Kind, pred?: (i: Item) => boolean): Item[] {
  loadAll();
  const out: Item[] = [];
  for (const it of items.values()) {
    if (kind && it.kind !== kind) continue;
    if (pred && !pred(it)) continue;
    out.push(it);
  }
  return out.sort((a, b) => (a.created < b.created ? 1 : -1));
}
export function count() { loadAll(); return items.size; }
