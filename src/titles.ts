// 会话的显示标题。很多会话的"标题"其实就是第一句话截断（「继续」「你好，帮我看一下这个报错……」），
// 放在列表和搜索结果里看不出它干了什么。这里给这类会话另起一个 nice 标题：
//   1. 先用规则从第一句话里收拾出一个（去客套、去链接和路径、取第一句），立刻可用；
//   2. 内置 AI 开着的话，后台按批概括「这条会话在做什么」，缓存在 .cache/titles.json，之后一直用缓存。
// 只改显示，不动 se.title：跳到原应用里找对话靠的是原标题。
// 应用自己给了标题（agg.title 有值，比如自定义标题、桌面应用的会话名）就不另起。
import type { Session } from './types.ts';
import { ask, aiUsable, SYS_JSON } from './ai.ts';
import { clip, readCache, writeCache } from './util.ts';

const FILE = 'titles.json';
type Entry = { t: string; n: number; at: number };
let cache: Record<string, Entry> | null = null;
const load = () => (cache ||= readCache<Record<string, Entry>>(FILE, {}));

const flat = (s: string) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[…\.。]+$/, '');

// 标题是不是从第一句话截出来的
export function derivedTitle(se: Session): boolean {
  if (se.agg.title) return false;
  const t = flat(se.title);
  if (!t || se.title === '（没有标题）') return true;
  const f = flat(se.agg.firstPrompt);
  return !!f && f.startsWith(t.slice(0, 20));
}

const FILLER = /^(?:你好|您好|hi|hello|hey|在吗|那个|嗯|好的?|ok|okay)[\s，,。.!！~～]*|^(?:请你|请帮我|请|麻烦你?|你帮我|帮我|帮忙|我想要?|我要|我需要|能不能|能否|可不可以|可以)/i;

// 规则版：从第一句话里收拾出一个短标题
export function ruleTitle(text: string, max = 24): string {
  let s = String(text || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gi, ' ')       // <command-name>…</command-name> 之类的标签块
    .replace(/<[^>\n]{1,60}>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:~|\.{0,2})?\/(?:[^\s/]+\/)+([^\s/]+)/g, '$1')  // 路径只留文件名
    .replace(/[#>*`_]+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
  for (let i = 0; i < 3; i++) s = s.replace(FILLER, '').trim();
  // 取第一句；第一句太短（「继续」）就连着下一句
  const parts = s.split(/(?<=[。！？!?；;\n])/).map((x) => x.replace(/\n/g, ' ').trim()).filter(Boolean);
  let out = '';
  for (const p of parts) { out = !out ? p : /[。！？；]$/.test(out) ? out + p : out + ' ' + p; if (out.replace(/[。！？!?；;\s]/g, '').length >= 6) break; }
  out = out.replace(/[。！？!?；;，,、\s]+$/, '');
  return clip(out || s, max);
}

// 填上 nice：缓存里有 AI 概括的用它，没有就用规则版
export function applyTitles(sessions: Session[]) {
  const c = load();
  for (const se of sessions) {
    if (!derivedTitle(se)) { delete se.nice; continue; }
    const hit = c[se.key];
    se.nice = hit?.t || ruleTitle(se.agg.firstPrompt) || se.title;
  }
  if (aiUsable()) schedule(sessions);
}

// 需要（重新）概括的：没概括过的；或者概括之后又聊了不少（多了 5 句以上、且至少多一半）
function stale(se: Session, e: Entry | undefined) {
  if (!e) return true;
  const n = se.agg.prompts;
  return n >= e.n + 5 && n >= e.n * 1.5;
}

const BATCH = 15;
let busy = false;
let pending: Session[] = [];
function schedule(sessions: Session[]) {
  pending = sessions;
  if (!busy) void runBatches();
}

async function runBatches() {
  busy = true;
  try {
    for (let round = 0; round < 60; round++) {
      const c = load();
      const todo = pending
        .filter((se) => derivedTitle(se) && se.agg.prompts > 0 && (se.agg.firstPrompt || '').trim() && stale(se, c[se.key]))
        .sort((a, b) => (b.lastTs || 0) - (a.lastTs || 0))
        .slice(0, BATCH);
      if (!todo.length || !aiUsable()) return;
      const ok = await titleBatch(todo);
      if (!ok) return; // 这一批失败了就等下一轮扫描再试，免得一直重试烧钱
    }
  } catch (e) {
    console.error('titles', e);
  } finally {
    busy = false;
  }
}

async function titleBatch(list: Session[]): Promise<boolean> {
  const one = (s: string, n: number) => clip(String(s || '').replace(/\s+/g, ' ').trim(), n);
  const material = list.map((se, i) => {
    const a = se.agg;
    const lastA = a.lastTexts.at(-1) || a.log?.findLast?.((l) => l.r === 'a')?.t || '';
    return [`#${i + 1}`, `第一句：${one(a.firstPrompt, 240)}`,
      a.prompts > 1 ? `最近一句：${one(a.lastPrompt, 160)}` : '',
      lastA ? `Agent 最后说：${one(lastA, 240)}` : ''].filter(Boolean).join('\n');
  }).join('\n\n');
  const prompt = `下面是 ${list.length} 条和 AI 助手的会话摘录。给每条起一个标题，用在会话列表里，让人一眼认出这条会话在做什么事。
要求：不超过 16 个字；像任务名，具体到对象（「悬浮窗点一行直接进会话」「修 DeepSeek 跳转失败」）；
不要「关于」「讨论」「咨询」「请求」这种空词，不要以「帮我」「请」开头，不要标点结尾；
摘录信息太少、看不出在做什么（只打了个招呼、只说了一两个字），t 就原样填第一句，不要描述「没有具体任务」。

${material}

输出：{"titles":[{"i":1,"t":"标题"}, ...]}，每条都要有。`;
  const r = await ask('title', SYS_JSON, prompt, 90000);
  const arr = Array.isArray(r.json?.titles) ? r.json.titles : null;
  if (!r.ok || !arr) return false;
  const c = load();
  let n = 0;
  for (const x of arr) {
    const se = list[Number(x?.i) - 1];
    const t = clip(String(x?.t || '').replace(/[\s"「」『』。.!！]+$/g, '').replace(/^["「『]+/, '').trim(), 24);
    if (!se || !t) continue;
    c[se.key] = { t, n: se.agg.prompts, at: Date.now() };
    se.nice = t;
    n++;
  }
  if (n) try { writeCache(FILE, c); } catch {}
  return n > 0;
}
