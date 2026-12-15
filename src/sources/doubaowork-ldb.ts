// 豆包工作用的 IndexedDB 读取：把 Chromium IndexedDB 底下的 LevelDB 里所有写入过的值逐条翻出来，
// 只解开含有指定标记的那些（V8 结构化克隆，交给 node:v8）。只读，不碰对方的锁，也不写任何东西。
// 格式和 doubao-idb.js 一样（那边只认会话列表一种值、且要原样送到别的机器上跑，所以这里另写一份通用的）。
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
// @ts-ignore 纯 JS
import { snappy } from './doubao-idb.js';

function varint(b: Buffer, i: number): [number, number] {
  let r = 0, s = 0;
  for (;;) {
    if (i >= b.length) throw new Error('varint 越界');
    const c = b[i++];
    r += (c & 0x7f) * 2 ** s; s += 7;
    if (c < 0x80) return [r, i];
  }
}

// .log：32 KiB 一块，记录头 crc4 len2 type1（1 整条 / 2 开头 / 3 中间 / 4 结尾）；拼好的记录是一个写批次
function* logPuts(b: Buffer): Generator<[number, Buffer]> {
  let i = 0, frag: Buffer[] | null = null;
  const batches: Buffer[] = [];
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

// .ldb：尾部 48 字节 → 索引块 → 数据块；块尾 type1（1 = snappy）crc4
function readBlock(b: Buffer, off: number, size: number): Buffer {
  const raw = b.subarray(off, off + size);
  return b[off + size] === 1 ? snappy(raw) : raw;
}
function* blockEntries(blk: Buffer): Generator<[Buffer, Buffer]> {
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
function* tablePuts(b: Buffer): Generator<[number, Buffer]> {
  if (b.length < 48) return;
  const f = b.subarray(b.length - 48);
  let i = 0, io, is;
  [, i] = varint(f, i); [, i] = varint(f, i); [io, i] = varint(f, i); [is, i] = varint(f, i);
  for (const [, h] of blockEntries(readBlock(b, io, is))) {
    let j = 0, off, size; [off, j] = varint(h, j); [size, j] = varint(h, j);
    let blk; try { blk = readBlock(b, off, size); } catch { continue; }
    for (const [ik, v] of blockEntries(blk)) {
      if (ik.length < 8) continue;
      const trailer = ik.readBigUInt64LE(ik.length - 8);
      if ((trailer & 0xffn) !== 1n) continue; // 删除标记
      yield [Number(trailer >> 8n), v];
    }
  }
}

// 一条 IndexedDB 值：varint 前缀，可能有 ff 11 02 + snappy 压缩，再是 Blink 头（ff 版本 [fe + 12 字节]），然后是 V8 序列化
function unwrap(v: Buffer): Buffer | null {
  if (!v || v.length < 4) return null;
  let p; try { [, p] = varint(v, 0); } catch { return null; }
  let raw = v.subarray(p);
  if (raw[0] === 0xff && raw[1] === 0x11 && raw[2] === 0x02) { try { raw = snappy(raw.subarray(3)); } catch { return null; } }
  return raw;
}
function deserialize(raw: Buffer): any {
  if (raw[0] === 0xff && raw[2] === 0xfe) raw = raw.subarray(15);
  else if (raw[0] === 0xff && raw[2] === 0xff) raw = raw.subarray(2);
  else return undefined;
  try { return v8.deserialize(raw); } catch { return undefined; }
}

// 目录里所有写入过的值（同一个键的旧值也在，靠 seq 分新旧），只解开含有任一标记的
export function* idbValues(dir: string, marks: string[]): Generator<{ seq: number; value: any }> {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return; }
  const bufs = marks.map((m) => Buffer.from(m));
  for (const name of names) {
    const isLog = name.endsWith('.log') && name !== 'LOG.old';
    if (!isLog && !name.endsWith('.ldb')) continue;
    let b: Buffer; try { b = fs.readFileSync(path.join(dir, name)); } catch { continue; }
    try {
      for (const [seq, v] of (isLog ? logPuts(b) : tablePuts(b))) {
        const raw = unwrap(v);
        if (!raw || !bufs.some((m) => raw.indexOf(m) >= 0)) continue;
        const value = deserialize(raw);
        if (value !== undefined) yield { seq, value };
      }
    } catch {}
  }
}

// 目录里 .log / .ldb 的名字、大小、修改时间：没变就不用重读
export function ldbKey(dir: string) {
  let key = '';
  try { for (const n of fs.readdirSync(dir).sort()) if (/\.(log|ldb)$/.test(n)) { const st = fs.statSync(path.join(dir, n)); key += `${n}:${st.size}:${st.mtimeMs};`; } } catch {}
  return key;
}
