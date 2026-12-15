// 拼音：让没切输入法的人也能搜。「fengmian」「feng mian」「fm」都能找到「封面」。
// pinyin.txt 由 macOS 自带的转写（CFStringTransform）生成，一行一个音节：音节:字字字…，多音字只取常用读音。
// 用法上分两种：全拼要从音节开头对齐（免得「napi」里的「api」被当成命中）；首字母只拿来比标题，正文里太容易撞。
import fs from 'node:fs';

let table: Map<number, string> | null = null;
function load() {
  if (table) return table;
  table = new Map();
  try {
    const raw = fs.readFileSync(new URL('./pinyin.txt', import.meta.url), 'utf8');
    for (const line of raw.split('\n')) {
      const i = line.indexOf(':');
      if (i < 1) continue;
      const py = line.slice(0, i);
      for (const ch of line.slice(i + 1)) table.set(ch.codePointAt(0)!, py);
    }
  } catch {}
  return table;
}

export type Py = { full: string; starts: Set<number>; ends: Set<number>; ini: string };

// 把一段文字转成拼音串。汉字转成音节，英文字母和数字原样保留成一个"音节"，别的字符当分隔。
// starts / ends 记下每个音节在 full 里的起止位置，用来判断命中是不是对齐在音节边界上。
// ini 是连续汉字的首字母，不同段之间用空格隔开
export function toPinyin(text: string, max = 4000): Py {
  const t = load();
  let full = '', ini = '';
  const starts = new Set<number>(), ends = new Set<number>();
  let word = '';
  const flushWord = () => { if (word) { starts.add(full.length); full += word; ends.add(full.length); word = ''; } };
  let n = 0;
  for (const ch of String(text || '')) {
    if (++n > max) break;
    const py = t.get(ch.codePointAt(0)!);
    if (py) {
      flushWord();
      starts.add(full.length); full += py; ends.add(full.length);
      ini += py[0];
      continue;
    }
    const c = ch.toLowerCase();
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) { word += c; if (ini && !ini.endsWith(' ')) ini += ' '; continue; }
    flushWord();
    if (ini && !ini.endsWith(' ')) ini += ' ';
  }
  flushWord();
  return { full, starts, ends, ini };
}

// 查询词是不是纯字母（只有这种才拿去比拼音）
export const isLatin = (q: string) => /^[a-z]{2,}$/.test(q);

// 全拼命中：从某个音节开头起，到某个音节结尾止。「fengmian」能中「封面」，「engmia」不能
export function pyMatch(p: Py, q: string): boolean {
  if (q.length < 2) return false;
  let i = p.full.indexOf(q);
  while (i >= 0) {
    if (p.starts.has(i) && p.ends.has(i + q.length)) return true;
    i = p.full.indexOf(q, i + 1);
  }
  return false;
}

// 首字母命中：「fm」中「封面」。两三个字母撞上的概率太高，只给标题用
export function iniMatch(p: Py, q: string): boolean {
  return q.length >= 2 && q.length <= 8 && p.ini.includes(q);
}

// 把纯字母的查询切成音节：「fengmian」→ [feng, mian]。切不开（不是拼音）返回 null。
// 优先长音节，切不通再退回短的（「xian」整体是一个音节，「xianzai」→ xian zai）
let syllables: Set<string> | null = null;
const sylSet = () => (syllables ||= new Set(load().values()));
export function splitPinyin(q: string): string[] | null {
  const S = sylSet();
  const memo = new Map<number, string[] | null>();
  const go = (i: number): string[] | null => {
    if (i === q.length) return [];
    if (memo.has(i)) return memo.get(i)!;
    let r: string[] | null = null;
    for (let l = Math.min(6, q.length - i); l >= 1 && !r; l--) {
      const s = q.slice(i, i + l);
      if (!S.has(s)) continue;
      const rest = go(i + l);
      if (rest) r = [s, ...rest];
    }
    memo.set(i, r);
    return r;
  };
  return go(0);
}

// 在原文里找连续几个汉字，读音依次是这几个音节。返回第一个位置，找不到 -1。
// 不预先把正文转成拼音（太占内存），查的时候逐字比
export function pyFind(text: string, syls: string[]): number {
  if (!syls.length) return -1;
  const t = load();
  const first = syls[0], n = syls.length;
  for (let i = 0; i + n <= text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x4e00 || c > 0x9fa5 || t.get(c) !== first) continue;
    let k = 1;
    while (k < n && t.get(text.charCodeAt(i + k)) === syls[k]) k++;
    if (k === n) return i;
  }
  return -1;
}
