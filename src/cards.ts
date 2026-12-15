// 续接卡：你让它 / 它做了 / 要你定。会话停下时由内置 AI 写；AI 不可用或还没写完时用规则兜底。
import { loadSettings } from './config.ts';
import { clip, readCache, writeCache } from './util.ts';
import type { Session } from './types.ts';
import { ask, aiUsable, SYS_JSON } from './ai.ts';
import { sourceOf } from './sources/registry.ts';
import { fromNotice } from './sources/notices.ts';
import { blockedByText } from './urgency.ts';

// 只读得到标题和时间的信源（比如豆包）、按系统通知合成的会话：续接卡照实写，不交给内置 AI 去猜
const bodyless = (se: Session) => { const s = sourceOf(se.agent); return !!(s?.bodyless || s?.summaryOnly) || fromNotice(se); };

// blocked：不回它就干不下去（在等你选方案、授权、给信息）。跑完顺口问一句"还要别的吗"不算。旧卡片没有这个字段
export type Card = { asked: string; did: string; need: string; why: string; by: 'ai' | 'rule'; at: number; blocked?: boolean };
type Entry = { stamp: string; card: Card };

let cache: Record<string, Entry> | null = null;
const inflight = new Set<string>();
const failed = new Map<string, number>();
const listeners: (() => void)[] = [];
export function onCards(fn: () => void) { listeners.push(fn); }

function load() { return (cache ||= readCache<Record<string, Entry>>('cards.json', {})); }
function stampOf(se: Session) { return `${se.agg.lastPromptTs}:${se.agg.turnEndTs}:${se.agg.lastStop}`; }

function lastSentence(t: string, re: RegExp) {
  const parts = t.split(/(?<=[。！？!?\n])/).map((x) => x.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) if (re.test(parts[i])) return parts[i];
  return '';
}

export function ruleCard(se: Session): Card {
  const a = se.agg;
  // 只读得到标题和更新时间，没有正文：照实说。点开看过就算看过
  if (bodyless(se)) {
    const who = se.agentLabel;
    if (fromNotice(se)) {
      const ask = /确认|批准|允许|授权|需要你|等待你|请选择|approve|permission|confirm|input/i.test(se.hint);
      return { asked: clip(se.agg.title || se.title, 60), did: clip(`${who}弹了通知：${se.hint.replace(/^通知：/, '')}`, 70), need: `只从通知得知，具体内容去${who}里看`, why: ask ? '要你回话' : '等你验收', by: 'rule', at: Date.now(), blocked: ask };
    }
    return { asked: clip(se.agg.title || se.title, 60), did: se.hint ? `${who}回了新内容，你还没看` : `${who}已经回复`, need: `看过就算完；要接着聊就在${who}里回`, why: FYI, by: 'rule', at: Date.now(), blocked: false };
  }
  const last = a.lastTexts.at(-1) || '';
  const plain = String(last).replace(/[#*`>|_]/g, ' ');
  let did = clip(plain.split(/[。\n]/).find((x) => x.trim().length > 4) || '', 60);
  if (a.files.length) did = `改了 ${a.files.length} 个文件` + (did ? '。' + did : '');
  if (!did) did = a.tools ? `调用了 ${a.tools} 次工具，没有留下文字说明` : '还没有输出';
  // 最后一句带问号不一定是在问你：跑完顺口问"需要我再改别的吗？"不算，真要你拿主意才算
  const blocked = blockedByText(plain);
  let need = blocked ? clip(lastSentence(plain, /[？?]/), 70) || '它列了几个选项，等你挑一个' : '';
  let why = blocked ? '在问你问题' : '等你验收';
  if (a.interrupted) { need = '你中途打断了它，决定要不要继续'; why = '被打断'; }
  else if (a.lastStop && a.lastStop !== 'end_turn' && a.lastStop !== 'tool_use') { need ||= `它因为"${a.lastStop}"停下了，看一眼`; why = '出错停下'; }
  need ||= '看一眼结果，确认是否算完成';
  return { asked: clip(a.lastPrompt || a.firstPrompt, 60) || '（没读到你的话）', did, need, why, by: 'rule', at: Date.now(), blocked: blocked && why === '在问你问题' };
}

// 以前存下来的卡片用的是旧说法，读出来时换成现在的说法
const WHY_NEW: Record<string, string> = { 只是知会: '只是告诉你一声', 等你决定: '要你回话' };
export const FYI = '只是告诉你一声';
export function getCard(se: Session): Card {
  if (bodyless(se)) return ruleCard(se);
  const e = load()[se.key];
  if (e && e.stamp === stampOf(se)) return WHY_NEW[e.card.why] ? { ...e.card, why: WHY_NEW[e.card.why] } : e.card;
  return ruleCard(se);
}
// 这张卡片是不是不用你回话、看一眼就行
export const isFyi = (c: Card) => c.why === FYI;
export function hasAiCard(se: Session) {
  const e = load()[se.key];
  return !!e && e.stamp === stampOf(se);
}

export function ensureCards(sessions: Session[], projectName: (se: Session) => string) {
  const s = loadSettings();
  if (!aiUsable() || !s.sendToAI.sessions) return;
  let n = 0;
  for (const se of sessions) {
    if (n >= s.ai.cardsPerPass) break;
    if (bodyless(se)) continue;
    if (se.state !== 'waiting' || se.partial) continue;
    const stamp = stampOf(se);
    const id = se.key + '|' + stamp;
    if (hasAiCard(se) || inflight.has(id)) continue;
    if ((failed.get(id) || 0) > Date.now() - 10 * 60000) continue;
    inflight.add(id); n++;
    const a = se.agg;
    const prompt = `下面是一个编程 Agent 会话停下来时的材料。请写一张"续接卡"，让用户不用翻记录就知道要做什么。

项目：${projectName(se)}
会话标题：${se.title}
Agent：${se.agentLabel}
用户最初的要求：${clip(a.firstPrompt, 300)}
用户最近一次说的话：${clip(a.lastPrompt, 900)}
这一轮它改过的文件数：${a.files.length}（${a.files.slice(-6).map((f) => f.split('/').pop()).join('、')}）
这一轮它调用工具次数：${a.tools}
停下的原因标记：${a.lastStop || '未知'}${a.interrupted ? '（被用户打断）' : ''}
它最后说的话（从旧到新）：
${a.lastTexts.map((t, i) => `【${i + 1}】${t}`).join('\n') || '（没有文字）'}

输出 JSON：{"asked":"你让它做什么，20 字以内","did":"它做了什么，25 字以内，说结果不说过程","need":"现在需要用户决定或确认什么，30 字以内；如果它在问问题，把问题说清楚","why":"要你回话|等你验收|在问你问题|出错停下|被打断|只是告诉你一声","blocked":true或false}

blocked 的判断：用户不回答，它是不是就没法往下做（在等用户选方案、要授权、要用户提供信息或确认方向）→ true。
活已经做完、只是最后顺口问一句"还需要别的吗 / 要不要我再…"，或者只是汇报结果 → false，这时 why 也不要写"在问你问题"或"要你回话"。`;
    ask('card', SYS_JSON, prompt).then((r) => {
      inflight.delete(id);
      const j = r.json;
      if (!r.ok || !j || !j.need) { failed.set(id, Date.now()); return; }
      // AI 偶尔把"不用你做什么"写进 need（比如"无需操作"），这种其实是"只是告诉你一声"，别让它当成一件事摆在最前面
      const fyi = /^(无需|无须|不需要|没有需要|暂无)/.test(String(j.need).trim());
      let why = fyi ? '只是告诉你一声' : clip(j.why || '等你验收', 12);
      const blocked = !fyi && j.blocked === true;
      // AI 说"在问你"却又判定不卡你：那就是跑完顺口一问，按等验收算
      if (!blocked && /问题|回话/.test(why)) why = '等你验收';
      const card: Card = { asked: clip(j.asked, 60), did: clip(j.did, 70), need: fyi ? '只是告诉你一声，看一眼就行' : clip(j.need, 90), why, by: 'ai', at: Date.now(), blocked };
      const c = load();
      delete c[se.key]; // 先删再放，让它排到最后：下面按顺序只留最近 400 张，不然刚更新的卡会被当成最旧的删掉
      c[se.key] = { stamp, card };
      // 只留最近的 400 张
      const keys = Object.keys(c);
      if (keys.length > 400) for (const k of keys.slice(0, keys.length - 400)) delete c[k];
      try { writeCache('cards.json', c); } catch {}
      for (const fn of listeners) { try { fn(); } catch {} }
    }).catch(() => { inflight.delete(id); failed.set(id, Date.now()); });
  }
}
