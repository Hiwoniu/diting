// 会话搜索：在这一轮读到的全部会话里按关键词找，不分时间范围。
// 查的是内存里的对话记录（agg.log：你说的每句话、Agent 每轮最后那段）加标题、项目、目录、分支，不回头读原文件。
// 性能：每个会话的检索文本归一化后按对象缓存（WeakMap），会话有新动静才重建；拼音和错字用的词表按需才算。
// 准确：多个词必须全中。每个词按命中位置打分（标题 > 你说的话 > Agent 的话 > 项目/目录/来源），
//   原文没中时，纯字母的词再试拼音（「fengmian」「fm」→「封面」），长英文词再试差一个字母的（「spotligth」）。
// 排序：最匹配的几条放最前；其余按时间分组（今天、昨天、近 7 天、近 30 天、更早），组内先看匹配度再看时间。
import type { Session, LogLine } from './types.ts';
import { createHash } from 'node:crypto';
import { DAY, clip, startOfDay } from './util.ts';
import { toPinyin, iniMatch, isLatin, splitPinyin, pyFind, type Py } from './pinyin.ts';

export type SearchHit = {
  key: string; title: string; orig: string; agent: string; agentLabel: string;
  projectId: string; projectName: string; cwd: string; branch: string;
  state: Session['state']; lastTs: number; firstTs: number; prompts: number;
  snippet: string;   // 命中那句话前后的一段；没给关键词时是最后一句你说的话
  who: '你' | 'Agent' | ''; // snippet 是谁说的
  at: number;        // snippet 在对话记录里的位置，预览时从这里展开；-1 表示没定位到
  mk: string;        // 片段里实际中的那几个字（拼音、近似词命中时和查询词不一样），给前端标亮
  fuzzy: boolean;    // 只靠拼音或近似词才中的
  group: string;     // 最匹配 / 今天 / 昨天 / 近 7 天 / 近 30 天 / 更早
  score: number;
};

// 全角转半角、大小写不分、空白压成一个
export const norm = (s: string) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');

type Doc = {
  title: string; orig: string; titleN: string; meta: string; ts: number;
  log: LogLine[]; logN: string[]; // logN：每句归一化后的样子（没变化的直接引用原句，不多占内存）
  you: string[]; agent: string[]; // 你说的 / Agent 说的（归一化后），agent 里还带上 agg.lastTexts
  titlePy: Py; words?: Set<string>;
};
const cache = new WeakMap<Session, Doc>();

// 对话记录：新会话有 agg.log；没有的（只有列表的应用、通知合成的会话）拿首句、末句、Agent 最后几段凑
function logOf(se: Session): LogLine[] {
  const a = se.agg;
  if (a.log?.length) return a.log;
  const out: LogLine[] = [];
  if (a.firstPrompt) out.push({ r: 'u', t: a.firstPrompt, ts: a.firstTs });
  if (a.lastPrompt && a.lastPrompt !== a.firstPrompt) out.push({ r: 'u', t: a.lastPrompt, ts: a.lastPromptTs });
  for (const t of a.lastTexts) if (t) out.push({ r: 'a', t, ts: a.lastTs });
  return out;
}

function docOf(se: Session, projectName: string): Doc {
  let d = cache.get(se);
  const ts = se.lastTs || se.agg.lastTs || se.agg.firstTs || 0;
  const log = logOf(se);
  const a = se.agg;
  const orig = se.title || a.title || clip(a.firstPrompt, 60) || '（没有标题）';
  const title = se.nice || orig;
  // 同一个对象在原地被更新过（有新动静、换了显示标题）就重建
  if (d && d.ts === ts && d.log.length === log.length && d.title === title) return d;
  const both = title === orig ? title : title + '\n' + orig;
  const logN = log.map((l) => { const n = norm(l.t); return n === l.t ? l.t : n; });
  const you = logN.filter((_, i) => log[i].r === 'u');
  const agent = logN.filter((_, i) => log[i].r === 'a');
  // agg.lastTexts 可能比 log 里那段更全（log 每轮只留最后一段）
  for (const t of a.lastTexts) if (t) agent.push(norm(t));
  d = {
    title, orig, titleN: norm(both), you, agent,
    meta: norm([projectName, se.cwd, a.branch, se.agentLabel, se.agent].filter(Boolean).join('\n')), ts,
    log, logN, titlePy: toPinyin(both, 200),
  };
  cache.set(se, d);
  return d;
}

// 很短的纯字母/数字词（「fm」「ui」「api」）在长文里到处都能撞上（哈希、链接、长单词中间），
// 只认从词开头起的；长一点的词照常按子串找
const SHORT = /^[a-z0-9]{1,3}$/;
const isWordChar = (c: string | undefined) => !!c && /[a-z0-9]/.test(c);
export function findTerm(hay: string, t: string): number {
  if (!SHORT.test(t)) return hay.indexOf(t);
  let i = hay.indexOf(t);
  while (i >= 0 && isWordChar(hay[i - 1])) i = hay.indexOf(t, i + 1);
  return i;
}
const has = (hay: string, t: string) => findTerm(hay, t) >= 0;
// 拼音查询切成的音节，同一个词只切一次
const sylCache = new Map<string, string[] | null>();
const sylOf = (t: string) => { if (!sylCache.has(t)) { if (sylCache.size > 500) sylCache.clear(); sylCache.set(t, isLatin(t) ? splitPinyin(t) : null); } return sylCache.get(t)!; };
// 正文里的英文词，给错字比对用
function wordsOf(d: Doc) {
  if (d.words) return d.words;
  const w = new Set<string>();
  for (const s of [d.titleN, d.meta, ...d.you, ...d.agent]) for (const m of s.matchAll(/[a-z][a-z0-9_-]{3,}/g)) w.add(m[0]);
  return (d.words = w);
}
// 编辑距离是不是不超过 1（多一个、少一个、错一个、或相邻两个字母对调）
export function near1(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

// 一个词的得分：8 标题 / 4 你说的话 / 2 Agent 的话 / 1 项目目录来源；拼音和近似词另算，fuzzy 标记出来
function termScore(d: Doc, t: string): { s: number; fuzzy: boolean } {
  if (has(d.titleN, t)) return { s: 8, fuzzy: false };
  if (d.you.some((x) => has(x, t))) return { s: 4, fuzzy: false };
  if (d.agent.some((x) => has(x, t))) return { s: 2, fuzzy: false };
  if (has(d.meta, t)) return { s: 1, fuzzy: false };
  if (isLatin(t)) {
    const syl = sylOf(t);
    // 两个音节起才在正文里找（单个音节同音字太多）；首字母只比标题
    if ((syl && pyFind(d.titleN, syl) >= 0) || (t.length <= 6 && iniMatch(d.titlePy, t))) return { s: 6, fuzzy: true };
    if (syl && syl.length >= 2 && (d.you.some((x) => pyFind(x, syl) >= 0) || d.agent.some((x) => pyFind(x, syl) >= 0))) return { s: 3, fuzzy: true };
  }
  if (/^[a-z][a-z0-9_-]{4,}$/.test(t)) {
    for (const w of wordsOf(d)) if (Math.abs(w.length - t.length) <= 1 && near1(w, t)) return { s: 1, fuzzy: true };
  }
  return { s: 0, fuzzy: false };
}

// 关键词前后各留一点上下文
export function snippetOf(text: string, term: string, span = 48) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const i = norm(flat).indexOf(norm(term));
  if (i < 0) return clip(flat, span * 2);
  const a = Math.max(0, i - span), b = Math.min(flat.length, i + term.length + span);
  return (a > 0 ? '…' : '') + flat.slice(a, b) + (b < flat.length ? '…' : '');
}

export function groupOf(ts: number, now: number) {
  const d0 = startOfDay(now);
  if (ts >= d0) return '今天';
  if (ts >= d0 - DAY) return '昨天';
  if (ts >= now - 7 * DAY) return '近 7 天';
  if (ts >= now - 30 * DAY) return '近 30 天';
  return '更早';
}
export const GROUPS = ['最匹配', '今天', '昨天', '近 7 天', '近 30 天', '更早'];

export function searchSessions(sessions: Session[], projectName: (id: string) => string, q: string, now = Date.now(), limit = 200) {
  const raw = String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
  const terms = raw.map(norm);
  const phrase = raw.length > 1 ? norm(raw.join(' ')) : '';
  const found: { se: Session; d: Doc; score: number; fuzzy: boolean }[] = [];
  for (const se of sessions) {
    const d = docOf(se, se.projectId ? projectName(se.projectId) : '');
    let score = 0, fuzzy = false;
    if (terms.length) {
      let ok = true;
      for (const t of terms) {
        const r = termScore(d, t);
        if (!r.s) { ok = false; break; }
        score += r.s; fuzzy ||= r.fuzzy;
      }
      if (!ok) continue;
      if (d.titleN.split('\n').includes(terms.join(' '))) score += 20;            // 标题整句就是它
      else if (phrase && (d.titleN.includes(phrase) || d.you.some((x) => x.includes(phrase)))) score += 6; // 几个词连着出现
    }
    found.push({ se, d, score, fuzzy });
  }
  // 分档：粗分数只拿来分档，同档按时间，免得一条很旧的会话仅因多命中一个字段就压过昨天的
  const n = Math.max(1, terms.length);
  const tier = (x: { score: number; fuzzy: boolean }) =>
    x.score >= 20 ? 4 : x.score >= 8 * n && !x.fuzzy ? 3 : x.score >= 4 * n && !x.fuzzy ? 2 : x.fuzzy ? 0 : 1;
  found.sort((x, y) => tier(y) - tier(x) || y.d.ts - x.d.ts);
  // 最匹配：标题就中了的，最多 3 条，拎到最前面
  const top = new Set(terms.length ? found.filter((x) => tier(x) >= 3).slice(0, 3) : []);
  const order = GROUPS.slice(1);
  const rest = found.filter((x) => !top.has(x));
  rest.sort((x, y) => order.indexOf(groupOf(x.d.ts, now)) - order.indexOf(groupOf(y.d.ts, now)) || tier(y) - tier(x) || y.d.ts - x.d.ts);
  const list = [...top, ...rest].slice(0, limit);
  const hits: SearchHit[] = list.map((x) => {
    const { se, d, score, fuzzy } = x;
    const loc = locate(d, raw, terms);
    return {
      key: se.key, title: d.title, orig: d.orig, agent: se.agent, agentLabel: se.agentLabel,
      projectId: se.projectId || '', projectName: se.projectId ? projectName(se.projectId) : '',
      cwd: se.cwd, branch: se.agg.branch, state: se.state, lastTs: d.ts, firstTs: se.agg.firstTs, prompts: se.agg.prompts,
      ...loc, fuzzy, group: top.has(x) ? '最匹配' : groupOf(d.ts, now), score,
    };
  });
  const groups: Record<string, number> = {};
  for (const x of found) { const g = top.has(x) ? '最匹配' : groupOf(x.d.ts, now); groups[g] = (groups[g] || 0) + 1; }
  return { total: found.length, hits, groups };
}

// 找出该给人看的那句话：先挑标题里没有的那个词（标题已经能看到的词，再给一段就是重复），
// 在对话记录里从新往旧找含它的，同一句里中的词越多越好
type Loc = { snippet: string; who: SearchHit['who']; at: number; mk: string };
function locate(d: Doc, raw: string[], terms: string[]): Loc {
  const who = (i: number) => (d.log[i].r === 'u' ? '你' : 'Agent') as SearchHit['who'];
  if (terms.length) {
    const order = terms.map((_, i) => i).sort((x, y) => Number(d.titleN.includes(terms[x])) - Number(d.titleN.includes(terms[y])));
    for (const k of order) {
      let best = -1, bestN = 0;
      for (let i = d.logN.length - 1; i >= 0; i--) {
        if (!has(d.logN[i], terms[k])) continue;
        const c = terms.filter((t) => has(d.logN[i], t)).length;
        if (c > bestN) { best = i; bestN = c; if (c === terms.length) break; }
      }
      if (best >= 0) {
        const s = snippetOf(d.log[best].t, raw[k]);
        return { snippet: norm(s) === norm(d.title) ? '' : s, who: who(best), at: best, mk: '' };
      }
      // 拼音中的：找到那几个字，片段围着它们
      const syl = sylOf(terms[k]);
      if (syl && syl.length >= 2) {
        for (let i = d.logN.length - 1; i >= 0; i--) {
          const p = pyFind(d.logN[i], syl);
          if (p < 0) continue;
          const mk = d.logN[i].slice(p, p + syl.length);
          return { snippet: snippetOf(d.log[i].t, mk), who: who(i), at: i, mk };
        }
      }
      // 近似词中的：找到那个拼错前的词
      if (/^[a-z][a-z0-9_-]{4,}$/.test(terms[k])) {
        for (let i = d.logN.length - 1; i >= 0; i--) {
          for (const m of d.logN[i].matchAll(/[a-z][a-z0-9_-]{3,}/g)) {
            if (Math.abs(m[0].length - terms[k].length) > 1 || !near1(m[0], terms[k])) continue;
            return { snippet: snippetOf(d.log[i].t, m[0]), who: who(i), at: i, mk: m[0] };
          }
        }
      }
    }
  }
  // 没给关键词，或者词只在标题/项目里：给最后一句你说的话
  for (let i = d.log.length - 1; i >= 0; i--) {
    if (d.log[i].r !== 'u') continue;
    const s = clip(d.log[i].t.replace(/\s+/g, ' '), 110);
    return { snippet: norm(s) === norm(d.title) ? '' : s, who: '你', at: i, mk: '' };
  }
  return { snippet: '', who: '', at: -1, mk: '' };
}

// 预览：命中那句前后几句对话。at 没给（或越界）时按关键词重新定位，再不行就看最后几句
export function previewSession(se: Session, projectName: string, q: string, at = -1, before = 3, after = 4) {
  const d = docOf(se, projectName);
  const raw = String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
  const terms = raw.map(norm);
  const loc = locate(d, raw, terms);
  if (!(at >= 0 && at < d.log.length)) at = loc.at;
  if (at < 0) at = d.log.length - 1;
  const from = Math.max(0, at - before), to = Math.min(d.log.length, at + after + 1);
  return {
    key: se.key, title: d.title, orig: d.orig, agentLabel: se.agentLabel, projectName, cwd: se.cwd, branch: se.agg.branch,
    state: se.state, firstTs: se.agg.firstTs, lastTs: d.ts, prompts: se.agg.prompts, at, mk: loc.mk,
    total: d.log.length, before: from, after: d.log.length - to,
    lines: d.log.slice(from, to).map((l, i) => ({ r: l.r, t: clip(l.t, 600), ts: l.ts, hit: from + i === at })),
  };
}

// 给系统聚焦搜索（Spotlight）登记用的清单。标题用显示标题，说明里放来源、项目和你最近说的一句；
// text：谛听自己搜索时查的全部文字（标题、原标题、整段对话、项目、目录、分支、来源），写进索引的正文字段，只用来检索、不显示。
// sig 变了壳才重新登记这一条，没变的不动
export type SpotItem = { key: string; title: string; desc: string; keywords: string[]; text: string; ts: number; sig: string };
export function spotlightList(sessions: Session[], projectName: (id: string) => string): SpotItem[] {
  return sessions.map((se) => {
    const pn = se.projectId ? projectName(se.projectId) : '';
    const d = docOf(se, pn);
    const said = clip((se.agg.lastPrompt || se.agg.firstPrompt || '').replace(/\s+/g, ' ').trim(), 140);
    const head = [se.agentLabel, pn].filter(Boolean).join(' · ');
    const desc = said && norm(said) !== norm(d.title) ? `${head} — ${said}` : head;
    const keywords = [...new Set([pn, se.agentLabel, se.agg.branch, d.title !== d.orig ? d.orig : ''].filter(Boolean))];
    const text = clip([d.title, d.title !== d.orig ? d.orig : '', ...d.log.map((l) => l.t), ...se.agg.lastTexts, pn, se.cwd, se.agg.branch, se.agentLabel].filter(Boolean).join('\n'), 60000);
    const sig = createHash('sha1').update(`${d.ts}|${d.title}|${desc}|${keywords.join(',')}|${text}`).digest('base64').slice(0, 16);
    return { key: se.key, title: d.title, desc, keywords, text, ts: d.ts, sig };
  }).sort((a, b) => b.ts - a.ts);
}
