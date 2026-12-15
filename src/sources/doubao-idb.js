// Doubao desktop: read its own cached conversation list from the IndexedDB of the chat page
// (chrome_doubao-chat_0.indexeddb.leveldb). Read-only, never writes, never touches the app.
//
// Plain JavaScript with ASCII-only source on purpose: diting pipes this exact file into `node` on
// other machines over SSH (Windows VM), so it must run there unchanged and leave nothing behind.
//
// Layers, outside in:
//   LevelDB .log (write-ahead log, newest writes) and .ldb (sorted tables, blocks may be snappy)
//   -> IndexedDB value: varint prefix, then optional Chromium compression marker ff 11 02 + snappy
//   -> Blink envelope (ff <ver> [fe + 12-byte trailer info]) -> V8 structured clone (node:v8)
//   -> { uid, schema: 'conversation-list-data-overall-v2', data: { conversations: [...] } }
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';

function varint(b, i) {
  let r = 0, s = 0;
  for (;;) {
    if (i >= b.length || s > 56) throw new Error('varint overflow');
    const c = b[i++];
    r += (c & 0x7f) * 2 ** s; s += 7;
    if (c < 0x80) return [r, i];
  }
}

const MAX_SNAPPY = 64 * 1024 * 1024;
export function snappy(b) {
  let [n, i] = varint(b, 0);
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_SNAPPY) throw new Error('snappy size overflow');
  const out = Buffer.allocUnsafe(n);
  let o = 0;
  while (i < b.length) {
    const t = b[i++], k = t & 3;
    if (k === 0) {
      let l = t >> 2;
      if (l >= 60) {
        const nb = l - 59;
        if (i + nb > b.length) throw new Error('snappy truncated');
        l = b.readUIntLE(i, nb); i += nb;
      }
      l += 1;
      if (i + l > b.length || o + l > n) throw new Error('snappy literal overflow');
      b.copy(out, o, i, i + l); o += l; i += l;
      continue;
    }
    let l, off;
    if (k === 1) { if (i + 1 > b.length) throw new Error('snappy truncated'); l = ((t >> 2) & 7) + 4; off = ((t >> 5) << 8) | b[i]; i += 1; }
    else if (k === 2) { if (i + 2 > b.length) throw new Error('snappy truncated'); l = (t >> 2) + 1; off = b.readUInt16LE(i); i += 2; }
    else { if (i + 4 > b.length) throw new Error('snappy truncated'); l = (t >> 2) + 1; off = b.readUInt32LE(i); i += 4; }
    if (!off || off > o || o + l > n) throw new Error('bad snappy offset');
    for (let j = 0; j < l; j++) { out[o] = out[o - off]; o++; }
  }
  return out.subarray(0, o);
}

// ---------- LevelDB ----------
// .log: 32 KiB blocks of records (crc4 len2 type1), types 1 full / 2 first / 3 middle / 4 last.
// Each assembled record is a write batch: seq8 count4, then (tag1 key [value]).
function* logPuts(b) {
  let i = 0, frag = null;
  const batches = [];
  while (i + 7 <= b.length) {
    const left = 32768 - (i % 32768);
    if (left < 7) { i += left; continue; }
    const len = b.readUInt16LE(i + 4), type = b[i + 6];
    const p = b.subarray(i + 7, i + 7 + len); i += 7 + len;
    if (type === 0 && len === 0) { i += left - 7; continue; }
    if (type === 1) batches.push(p);
    else if (type === 2) frag = [p];
    else if (type === 3 && frag) frag.push(p);
    else if (type === 4 && frag) { frag.push(p); batches.push(Buffer.concat(frag)); frag = null; }
  }
  for (const rec of batches) {
    if (rec.length < 12) continue;
    let seq = Number(rec.readBigUInt64LE(0));
    const cnt = rec.readUInt32LE(8);
    let j = 12;
    try {
      for (let n = 0; n < cnt; n++, seq++) {
        const tag = rec[j++];
        let kl; [kl, j] = varint(rec, j); j += kl;
        if (tag === 1) { let vl; [vl, j] = varint(rec, j); yield [seq, rec.subarray(j, j + vl)]; j += vl; }
      }
    } catch {}
  }
}

// .ldb: footer (last 48 bytes) -> index block -> data blocks; block trailer: type1 (1 = snappy) crc4.
function readBlock(b, off, size) {
  const raw = b.subarray(off, off + size);
  return b[off + size] === 1 ? snappy(raw) : raw;
}
function* blockEntries(blk) {
  const nRestarts = blk.readUInt32LE(blk.length - 4);
  const end = blk.length - 4 - nRestarts * 4;
  let i = 0, key = Buffer.alloc(0);
  while (i < end) {
    let shared, nonShared, vl;
    [shared, i] = varint(blk, i); [nonShared, i] = varint(blk, i); [vl, i] = varint(blk, i);
    key = Buffer.concat([key.subarray(0, shared), blk.subarray(i, i + nonShared)]); i += nonShared;
    yield [key, blk.subarray(i, i + vl)]; i += vl;
  }
}
function* tablePuts(b) {
  if (b.length < 48) return;
  const f = b.subarray(b.length - 48);
  let i = 0, mo, ms, io, is;
  [mo, i] = varint(f, i); [ms, i] = varint(f, i); [io, i] = varint(f, i); [is, i] = varint(f, i);
  for (const [, h] of blockEntries(readBlock(b, io, is))) {
    let j = 0, off, size; [off, j] = varint(h, j); [size, j] = varint(h, j);
    let blk; try { blk = readBlock(b, off, size); } catch { continue; }
    for (const [ik, v] of blockEntries(blk)) {
      if (ik.length < 8) continue;
      const trailer = ik.readBigUInt64LE(ik.length - 8);
      if ((trailer & 0xffn) !== 1n) continue; // deletion
      yield [Number(trailer >> 8n), v];
    }
  }
}

// ---------- IndexedDB value -> JS object ----------
const MARK = Buffer.from('conversation-list-data-overall');
export function decodeValue(v) {
  if (!v || v.length < 4) return null;
  let p; try { [, p] = varint(v, 0); } catch { return null; }
  let raw = v.subarray(p);
  if (raw[0] === 0xff && raw[1] === 0x11 && raw[2] === 0x02) { try { raw = snappy(raw.subarray(3)); } catch { return null; } }
  if (raw.indexOf(MARK) < 0) return null;
  // Blink envelope: ff <version>, newer versions add fe + offset8 + size4 before the V8 header
  if (raw[0] === 0xff && raw[2] === 0xfe) raw = raw.subarray(15);
  else if (raw[0] === 0xff && raw[2] === 0xff) raw = raw.subarray(2);
  try { return v8.deserialize(raw); } catch { return null; }
}

const ms = (v) => { const n = Number(v) || 0; return n > 1e12 ? n : n * 1000; };
const obj = (s) => { if (s && typeof s === 'object') return s; try { const v = JSON.parse(String(s || '')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
// Agent "task" conversation (Doubao task mode, works in a folder on some computer): user-created (type 3) and
// extra.mode_id = 3 or extra.agent_task_param has runtime_type. Plain chats are mode_id 1 with an empty param.
export function isTaskConv(c) {
  if (!c || Number(c.conversation_type) !== 3) return false;
  const ex = obj(c.extra);
  return String(ex.mode_id) === '3' || !!obj(ex.agent_task_param).runtime_type;
}

// Newest snapshot of the "overall" conversation list, flattened to what diting needs.
export function readDoubaoList(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return { ok: false, note: 'no data dir' }; }
  let best = null, bestSeq = -1;
  for (const name of names) {
    const isLog = name.endsWith('.log') && name !== 'LOG.old';
    if (!isLog && !name.endsWith('.ldb')) continue;
    let b; try { b = fs.readFileSync(path.join(dir, name)); } catch { continue; }
    try {
      for (const [seq, v] of (isLog ? logPuts(b) : tablePuts(b))) {
        if (seq <= bestSeq) continue;
        const o = decodeValue(v);
        if (o && typeof o.schema === 'string' && o.schema.startsWith('conversation-list-data-overall') && Array.isArray(o.data && o.data.conversations)) { best = o; bestSeq = seq; }
      }
    } catch {}
  }
  if (!best) return { ok: false, note: 'no conversation list cached' };
  const conversations = best.data.conversations.filter((c) => c && typeof c === 'object').map((c) => ({
    id: String(c.conversation_id || ''),
    name: typeof c.name === 'string' ? c.name : '',
    type: Number(c.conversation_type) || 0,
    create: ms(c.create_time),
    update: ms(c.update_time),
    unread: Math.max(0, (Number(c.badge_count) || 0) - (Number(c.read_badge_count) || 0)),
    pinned: !!c.pinned,
    status: Number(c.conversation_status) || 0,
    task: isTaskConv(c),
  })).filter((c) => c.id);
  return { ok: true, uid: String(best.uid || ''), conversations };
}

// Remote mode: `node --input-type=module -` with this file on stdin and DOUBAO_IDB_DIR unset ->
// read the Windows default location and print ASCII-only JSON.
export function defaultDir() {
  const base = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Doubao', 'User Data')
    : path.join(process.env.HOME || '', 'Library', 'Application Support', 'Doubao');
  return path.join(base, 'Default', 'IndexedDB', 'chrome_doubao-chat_0.indexeddb.leveldb');
}
export function asciiJson(x) {
  return JSON.stringify(x).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
