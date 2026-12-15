import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { CACHE, writeAtomic, assertWritable, removeOwned } from './config.ts';

export const DAY = 86400000;
export const HOUR = 3600000;
export const MIN = 60000;

export function hash(s: string, n = 10) {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, n);
}
export function newId() {
  return Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
}
export function dayKey(ts: number | Date = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function clip(s: any, n: number) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  let cut = Math.max(0, n - 1);
  // 别把一个表情（代理对）从中间切开，切开了写进文件就是乱码
  const c = s.charCodeAt(cut - 1);
  if (c >= 0xd800 && c <= 0xdbff) cut--;
  return s.slice(0, cut) + '…';
}
export function startOfDay(ts = Date.now()) {
  const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime();
}
// 周一为一周的开始
export function startOfWeek(ts = Date.now()) {
  const d = new Date(startOfDay(ts));
  const wd = (d.getDay() + 6) % 7;
  return d.getTime() - wd * DAY;
}
export function startOfMonth(ts = Date.now()) {
  const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}
export function startOfYear(ts = Date.now()) {
  return new Date(new Date(ts).getFullYear(), 0, 1).getTime();
}

export function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeCache(name: string, data: any) {
  writeAtomic(path.join(CACHE, name), JSON.stringify(data));
}
export function readCache<T>(name: string, fallback: T): T {
  return readJson(path.join(CACHE, name), fallback);
}

export function run(cmd: string, args: string[], opts: { timeout?: number; env?: any; cwd?: string; input?: string; maxBuffer?: number } = {}):
  Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, {
      timeout: opts.timeout ?? 30000, env: opts.env, cwd: opts.cwd,
      maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024, encoding: 'utf8',
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || (err ? err.message : '')), code: err ? ((err as any).code ?? 1) : 0 });
    });
    if (opts.input !== undefined && child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(opts.input); }
  });
}

// SQLite 只读：没有 WAL 时用 immutable=1 直接读；有 WAL 时把库和 WAL 拷一份快照到自己的缓存目录再读。
// 绝不在别人的目录里打开可写连接。
export function sqliteUri(dbPath: string) {
  // encodeURI 不会转 ? 和 #，路径里有这两个字符时 URI 会被截断
  return `file:${encodeURI(dbPath).replace(/\?/g, '%3f').replace(/#/g, '%23')}?immutable=1`;
}
let snapSeq = 0;
export async function sqliteQuery(dbPath: string, sql: string): Promise<any[] | null> {
  if (!fs.existsSync(dbPath)) return null;
  let args = ['-readonly', '-json', sqliteUri(dbPath), sql];
  let walSize = 0;
  try { walSize = fs.statSync(dbPath + '-wal').size; } catch {}
  if (walSize > 0) {
    try {
      const st = fs.statSync(dbPath);
      const snap = path.join(CACHE, 'snap', hash(dbPath) + '-' + path.basename(dbPath));
      const stamp = `${st.size}:${st.mtimeMs}:${walSize}:${fs.statSync(dbPath + '-wal').mtimeMs}`;
      const stampFile = snap + '.stamp';
      let old = '';
      try { old = fs.readFileSync(stampFile, 'utf8'); } catch {}
      if (old !== stamp || !fs.existsSync(snap)) {
        fs.mkdirSync(path.dirname(snap), { recursive: true });
        for (const ext of ['', '-wal']) {
          // 用系统的拷贝（APFS 上是瞬间的克隆），不把整个库读进内存；先拷到临时名再改名
          const dst = snap + ext; const tmp = `${dst}.tmp-${process.pid}-${++snapSeq}`;
          assertWritable(dst);
          try {
            fs.copyFileSync(dbPath + ext, tmp);
            fs.renameSync(tmp, dst);
          } catch (e) {
            try { fs.unlinkSync(tmp); } catch {}
            throw e;
          }
        }
        removeOwned(snap + '-shm');
        writeAtomic(stampFile, stamp);
      }
      // 快照是自己的副本，要回放 WAL，所以不能用只读方式打开
      args = ['-json', snap, sql];
    } catch { return null; }
  }
  const r = await run('/usr/bin/sqlite3', args, { timeout: 20000 });
  if (!r.ok) return null;
  const out = r.stdout.trim();
  if (!out) return [];
  try { const j = JSON.parse(out); return Array.isArray(j) ? j : null; } catch { return null; }
}

export function fmtDur(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const m = Math.round(ms / MIN);
  if (m < 1) return '不到 1 分';
  if (m < 60) return `${m} 分`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} 小时 ${m % 60} 分` : `${h} 小时`;
  const d = Math.floor(h / 24);
  return `${d} 天`;
}
export function fmtMoney(n: number) {
  if (!Number.isFinite(n) || n <= 0) return '$0';
  return n < 10 ? '$' + n.toFixed(2) : '$' + Math.round(n);
}

export function pidAlive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; }
}

export function safeStat(p: string) {
  try { return fs.statSync(p); } catch { return null; }
}

export function parseJsonLoose(text: string): any {
  if (!text || typeof text !== 'string') return null;
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  const c = t.indexOf('['), d = t.lastIndexOf(']');
  if (c >= 0 && d > c) { try { return JSON.parse(t.slice(c, d + 1)); } catch {} }
  return null;
}
