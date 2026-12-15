// 各信源共用的小件：库没变不重读、虚拟项目根、只有列表的会话、看进程、增量读逐行记录、"没有发现"。
import fs from 'node:fs';
import type { Settings } from '../config.ts';
import { DAY, clip, run } from '../util.ts';
import type { Session } from '../types.ts';
import { emptyAgg } from '../types.ts';
import type { ScanCtx, ScanResult } from './types.ts';

// 同一个库没变就不重复读（最多隔一分钟读一次）。key 里放库文件（含 WAL）的大小和修改时间
export function memo<T>(keyOf: (ctx: ScanCtx) => Promise<string> | string, fn: (ctx: ScanCtx, key: string) => Promise<T>) {
  let m: { key: string; at: number; val: T } | null = null;
  return async (ctx: ScanCtx) => {
    const key = await keyOf(ctx);
    if (m && m.key === key && Date.now() - m.at < 60000) return m.val;
    const val = await fn(ctx, key);
    m = { key, at: Date.now(), val };
    return val;
  };
}
export function fileKey(file: string) {
  let key = '';
  for (const ext of ['', '-wal']) { try { const st = fs.statSync(file + ext); key += `:${st.size}:${st.mtimeMs}`; } catch {} }
  return key;
}

// 没有工作目录的对话（豆包、桌面聊天类应用）归到一个虚拟项目里，项目名就是应用名。
// 必须是绝对路径（不然找仓库根目录时会顺着当前目录往上找），且本机不存在（空目录会被当成临时会话略过）
export function virtualRoot(name: string) { return '/' + name; }

// 只读得到列表（编号、标题、创建 / 更新时间、未读）的对话，造一条 bodyless 会话。
// 这类对话回话是即时的：最近几天动过的，球都在你这边，算"等你"；更早的算关了。超出扫描天数的返回 null
export type ListItem = {
  agent: string; agentLabel: string; id: string; title: string;
  create: number; update: number; unread?: number;
  // 从哪读到的（本机、SSH 主机别名…），写进 file / origin
  where?: string;
  root: string; settings: Settings; now?: number;
};
export function listSession(o: ListItem): Session | null {
  const now = o.now ?? Date.now();
  if (!o.update || o.update < now - o.settings.scanDays * DAY) return null;
  const title = (o.title || '').trim() || o.agentLabel + '对话';
  const agg = emptyAgg();
  agg.sessionIds = [o.id];
  agg.title = title;
  agg.firstTs = o.create || o.update;
  agg.lastTs = o.update;
  agg.firstPrompt = clip(title, 600);
  agg.lastPrompt = clip(title, 2000);
  agg.prompts = 1; // 列表里没有逐条记录，至少算一次
  agg.turnEndTs = o.update;
  const state: Session['state'] = now - o.update < o.settings.staleDays * DAY ? 'waiting' : 'closed';
  const where = o.where || '';
  return {
    key: o.agent + ':' + o.id, id: o.id, agent: o.agent, agentLabel: o.agentLabel, file: where,
    cwd: o.root, title: clip(title, 30), state, hint: o.unread ? '有新回复还没看' : '',
    since: o.update, lastTs: o.update, agg, origin: where,
  };
}

// 看 ps 里有没有匹配的进程（整行匹配，含路径和参数）
export function psMatch(psText: string, pattern: RegExp): boolean {
  for (const line of psText.split('\n')) if (pattern.test(line)) return true;
  return false;
}
// 一轮扫描里十来个信源都要看进程，ps 的结果共用 3 秒（同时来的几次也只起一个 ps）；读失败时返回空串
let psCache: { at: number; text: Promise<string> } | null = null;
export function psAll(): Promise<string> {
  if (psCache && Date.now() - psCache.at < 3000) return psCache.text;
  const text = run('/bin/ps', ['-axo', 'pid=,command='], { timeout: 8000 }).then((r) => (r.ok ? r.stdout : ''), () => '');
  psCache = { at: Date.now(), text };
  return text;
}
export async function appRunning(pattern: RegExp): Promise<boolean> {
  return psMatch(await psAll(), pattern);
}

// 增量读逐行 JSON：从 fromOffset（字节）读到最后一个换行，返回解析成功的对象和新的偏移。
// 最后一行没写完（没有换行）留到下次；文件变短了（被重写）就从头读，reset 告诉调用方丢掉旧的累计。
export type JsonlRead = { records: any[]; offset: number; reset: boolean };
const JSONL_CHUNK = 4 * 1024 * 1024;
export function readJsonlLines(file: string, fromOffset = 0, maxBytes = 32 * 1024 * 1024): JsonlRead {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    let from = fromOffset > 0 ? fromOffset : 0;
    const reset = from > size;
    if (reset) from = 0;
    if (size === from) return { records: [], offset: from, reset };
    const limit = maxBytes > 0 ? Math.min(size - from, maxBytes) : size - from;
    const buf = Buffer.allocUnsafe(Math.min(JSONL_CHUNK, limit));
    const records: any[] = [];
    let pos = from;
    let readTotal = 0;
    let lastOffset = from;
    let carry: Buffer = Buffer.alloc(0);
    const parseLine = (lineBuf: Buffer) => {
      const t = lineBuf.toString('utf8').trim();
      if (!t) return;
      try { const v = JSON.parse(t); if (v && typeof v === 'object' && !Array.isArray(v)) records.push(v); } catch {}
    };
    while (readTotal < limit) {
      const want = Math.min(buf.length, limit - readTotal);
      const n = fs.readSync(fd, buf, 0, want, pos);
      if (n <= 0) break;
      let start = 0;
      for (;;) {
        const nl = buf.indexOf(0x0a, start);
        if (nl < 0 || nl >= n) break;
        const slice = buf.subarray(start, nl);
        parseLine(carry.length ? Buffer.concat([carry, slice]) : slice);
        carry = Buffer.alloc(0);
        lastOffset = pos + nl + 1;
        start = nl + 1;
      }
      if (start < n) {
        const tail = Buffer.from(buf.subarray(start, n));
        carry = carry.length ? Buffer.concat([carry, tail]) : tail;
      }
      pos += n;
      readTotal += n;
    }
    return { records, offset: lastOffset, reset };
  } catch {
    return { records: [], offset: fromOffset > 0 ? fromOffset : 0, reset: false };
  } finally {
    if (fd >= 0) try { fs.closeSync(fd); } catch {}
  }
}

// 没装、没数据：信源页上写"没有发现…"，不算出错
export function missing(what = '', note?: string): ScanResult {
  return { sessions: [], ok: false, tag: '没有发现' + what, ...(note ? { note } : {}) };
}
