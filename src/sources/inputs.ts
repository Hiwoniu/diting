// 消息和其他来源：微信助手库、闪念速记、白泽、飞书。全部只读。
// 这些来源产出的只是"AI 建议"或"我记的"，都要用户确认后才进计划。
import fs from 'node:fs';
import path from 'node:path';
import { SRC, loadSettings, loadState, saveState, patchSettings } from '../config.ts';
import { DAY, clip, dayKey, hash, readJson, run, sqliteQuery, startOfDay } from '../util.ts';
import * as store from '../store.ts';
import type { SourceStatus } from '../sense.ts';

export type RawMsg = { key: string; source: string; group: string; who: string; text: string; ts: number; link?: string };

const status = new Map<string, SourceStatus>();
export function inputStatus(): SourceStatus[] { return [...status.values()]; }
function setStatus(x: SourceStatus) { status.set(x.id, x); }

function seenKey(key: string) {
  return store.list(undefined, (i) => i.srcKey === key).length > 0;
}
function bumpStat(field: 'read' | 'irrelevant' | 'suggested', n = 1) {
  const st = loadState();
  const d = (st.stats[dayKey()] ||= { read: 0, irrelevant: 0, suggested: 0 });
  d[field] = (d[field] || 0) + n;
}
export function todayStats() {
  return loadState().stats[dayKey()] || { read: 0, irrelevant: 0, suggested: 0 };
}

// 规则筛：被屏蔽的群、用户说过"这类以后别提"的，直接丢掉，不送给 AI
export function ruleDrop(group: string, who: string, text: string): string {
  const s = loadSettings();
  const split = (v: string) => v.split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean);
  for (const g of split(s.filter.blockGroups)) if (group.includes(g)) return `群"${g}"已屏蔽`;
  for (const m of s.muted) {
    if (!m.pattern) continue;
    const hay = `${group} ${who} ${text}`;
    if (hay.includes(m.pattern)) return `"${m.label}"以后别提`;
  }
  return '';
}
export function isKey(group: string, who: string) {
  const s = loadSettings();
  const split = (v: string) => v.split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean);
  return split(s.filter.keyGroups).some((g) => group.includes(g)) || split(s.filter.keyPeople).some((p) => who.includes(p));
}

// ---------- 微信助手库 ----------
export async function pullWechat() {
  const s = loadSettings();
  if (!s.sources.wechat) return setStatus({ id: 'wechat', name: '微信', reads: '助手库里整理好的结果，不碰聊天库', ok: false, tag: '已关闭' });
  if (!fs.existsSync(SRC.wechatDb)) return setStatus({ id: 'wechat', name: '微信', reads: '助手库里整理好的结果，不碰聊天库', ok: false, tag: '没找到', note: SRC.wechatDb });
  const todos = await sqliteQuery(SRC.wechatDb, "select id, contact, summary, context, due_date, created_ts from todos where status='open' order by id desc limit 50");
  const events = await sqliteQuery(SRC.wechatDb, `select id, event_date, event_time, content, contact from calendar_events where status!='cancelled' and event_date >= '${dayKey()}' order by event_date limit 50`);
  const digests = await sqliteQuery(SRC.wechatDb, "select id, date, content, type from digests where type='digest' order by id desc limit 1");
  if (todos === null && digests === null) return setStatus({ id: 'wechat', name: '微信', reads: '助手库里整理好的结果，不碰聊天库', ok: false, tag: '读不了', note: '库结构和预期不一样' });
  let made = 0;
  for (const t of todos || []) {
    const key = `wx-todo:${t.id}`;
    if (seenKey(key)) continue;
    const drop = ruleDrop('', t.contact || '', t.summary || '');
    bumpStat('read');
    if (drop) { bumpStat('irrelevant'); continue; }
    store.create('suggestion', { title: clip(t.summary, 40), source: '微信', who: t.contact || '', quote: clip(t.context || t.summary, 300), ask: clip(t.summary, 80), cls: '需要我做', due: t.due_date || undefined, srcKey: key, link: '' });
    made++;
  }
  for (const e of events || []) {
    const key = `wx-cal:${e.id}`;
    if (seenKey(key)) continue;
    bumpStat('read');
    store.create('suggestion', { title: clip(e.content, 40), source: '微信', who: e.contact || '', quote: clip(e.content, 300), ask: `${e.event_date}${e.event_time ? ' ' + e.event_time : ''} 有个约定`, cls: '需要我做', due: e.event_date, srcKey: key });
    made++;
  }
  const d = (digests || [])[0];
  if (d && d.date >= dayKey(Date.now() - 2 * DAY)) {
    const key = `wx-digest:${d.id}`;
    if (!seenKey(key)) {
      let top: any[] = [];
      try { const t3 = JSON.parse(d.content)?.top3; top = Array.isArray(t3) ? t3.filter((x: any) => x && typeof x === 'object') : []; } catch {}
      if (top.length) {
        bumpStat('read');
        store.create('suggestion', {
          title: `微信群 ${d.date} 的三条干货`, source: '微信', who: '助手摘要',
          quote: top.map((x: any, i: number) => `${i + 1}. ${clip(x.title, 60)}（${x.group || ''}）`).join('\n'),
          ask: '知道就行，不用做什么', cls: '知道就行', srcKey: key,
        });
        made++;
      }
    }
  }
  if (made) { bumpStat('suggested', made); saveState(); }
  setStatus({ id: 'wechat', name: '微信', reads: '助手库里整理好的结果，不碰聊天库', ok: true, tag: '正常', note: `待办 ${todos?.length || 0} · 约定 ${events?.length || 0}` });
}

// ---------- 闪念速记：语音闪念进"我记的" ----------
// 索引里写的路径只认闪念目录里面的。写成 ../../ 别处的不读。
export function flashFile(dir: string, rel: any): string | null {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const f = path.resolve(dir, rel);
  return f.startsWith(path.resolve(dir) + path.sep) ? f : null;
}
export function pullFlash(): { text: string; id: string }[] {
  const s = loadSettings();
  const base = { id: 'flash', name: '闪念速记', reads: '语音闪念，转成"我记的"' };
  if (!s.sources.flash) { setStatus({ ...base, ok: false, tag: '已关闭' }); return []; }
  const idx = path.join(SRC.flashDir, 'index.jsonl');
  if (!fs.existsSync(idx)) { setStatus({ ...base, ok: false, tag: '没找到', note: idx }); return []; }
  const st = loadState();
  const first = !st.cursors.flashInit;
  const since = Date.now() - 2 * DAY;
  const fresh: { text: string; id: string }[] = [];
  let voice = 0;
  let lines: string[] = [];
  try { lines = fs.readFileSync(idx, 'utf8').split('\n'); } catch { setStatus({ ...base, ok: false, tag: '读不了' }); return []; }
  for (const line of lines) {
    if (!line || !line.includes('"voice"')) continue;
    let o: any; try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object' || o.sub_type !== 'voice' || o.archived) continue;
    if (typeof o.id !== 'string' && typeof o.id !== 'number') continue;
    voice++;
    if (st.flashSeen[o.id]) continue;
    st.flashSeen[o.id] = 1;
    const ts = Date.parse(o.captured) || 0;
    if (ts < since) continue; // 太早的不补录
    if (first && ts < startOfDay()) continue;
    let text = '';
    const file = flashFile(SRC.flashDir, o.path);
    try {
      if (!file) throw new Error('路径不在闪念目录里');
      const md = fs.readFileSync(file, 'utf8');
      text = md.replace(/^---[\s\S]*?\n---\n?/, '').replace(/^#.*$/gm, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[[^\]]*\]\([^)]*\.(m4a|mp3|wav|aac)\)/gi, '').replace(/^录音[:：]\s*\S+\.(m4a|mp3|wav|aac)\s*/gim, '').replace(/\n{3,}/g, '\n\n').trim();
    } catch {}
    text ||= String(o.title || '');
    if (!text || /未识别出文字/.test(text)) continue;
    const key = `flash:${o.id}`;
    if (seenKey(key)) continue;
    const it = store.create('capture', { title: clip(text, 40), text: clip(text, 2000), via: '闪念速记', srcKey: key, link: file || '' });
    fresh.push({ text, id: it.id });
  }
  st.cursors.flashInit = 1;
  saveState();
  setStatus({ ...base, ok: true, tag: '正常', note: `语音 ${voice} 条` });
  return fresh;
}

// ---------- 白泽：内容流水线的状态 ----------
export async function pullBaize() {
  const s = loadSettings();
  const base = { id: 'baize', name: '白泽', reads: '选题数和发布排期' };
  if (!s.sources.baize) return setStatus({ ...base, ok: false, tag: '已关闭' });
  if (!fs.existsSync(SRC.baizeDir)) return setStatus({ ...base, ok: false, tag: '没找到' });
  let topics = 0;
  try {
    const st = fs.statSync(path.join(SRC.baizeDir, 'items.jsonl'));
    const buf = fs.readFileSync(path.join(SRC.baizeDir, 'items.jsonl'));
    for (let i = 0; i < buf.length; i++) if (buf[i] === 10) topics++;
    void st;
  } catch {}
  const q = readJson<any>(path.join(SRC.baizeDir, 'publish-queue.json'), {});
  const order: any[] = Array.isArray(q.order) ? q.order : [];
  const cards = await sqliteQuery(path.join(SRC.baizeDir, 'registry.db'), "select name from sqlite_master where type='table'");
  let made = 0;
  order.forEach((o, i) => {
    const title = typeof o === 'string' ? o : (o?.title || o?.id || '');
    if (!title) return;
    const key = `baize-pub:${hash(JSON.stringify(o))}`;
    if (seenKey(key)) return;
    store.create('suggestion', { title: clip(`白泽排了一篇待发：${title}`, 40), source: '白泽', who: '发布排期', quote: clip(JSON.stringify(o), 300), ask: '发布要你自己去平台发', cls: '需要我做', srcKey: key });
    made++; void i;
  });
  if (made) { bumpStat('suggested', made); saveState(); }
  setStatus({ ...base, ok: true, tag: '正常', note: `选题 ${topics} 条 · 待发 ${order.length} 篇${cards && cards.length ? '' : ' · 任务库是空的'}` });
}

// ---------- 飞书 ----------
// 得到同意之前，这里一个字都不读。读回来的格式没有实测过，按宽松方式解析。
export function digArray(o: any, depth = 0): any[] {
  if (!o || typeof o !== 'object' || depth > 4) return [];
  if (Array.isArray(o)) return o;
  for (const k of ['items', 'messages', 'data', 'chats', 'events', 'list']) {
    if (o[k]) { const a = digArray(o[k], depth + 1); if (a.length) return a; }
  }
  return [];
}
export function textOf(m: any): string {
  if (!m || typeof m !== 'object') return '';
  let c = m.content ?? m.body?.content ?? m.text ?? '';
  if (typeof c === 'string' && c.startsWith('{')) { try { c = JSON.parse(c); } catch {} }
  if (typeof c === 'object' && c) {
    if (typeof c.text === 'string') return c.text;
    const parts: string[] = [];
    const walk = (x: any) => { if (!x) return; if (typeof x === 'string') return; if (Array.isArray(x)) return x.forEach(walk); if (typeof x.text === 'string') parts.push(x.text); for (const v of Object.values(x)) if (typeof v === 'object') walk(v); };
    walk(c);
    return parts.join(' ');
  }
  return String(c || '');
}

// 群 ID 会作为命令行参数交给 lark-cli，不能以 - 开头
export const CHAT_ID = /^[A-Za-z0-9_][\w\-]{0,99}$/;
export async function lark(args: string[], timeout = 60000) {
  const r = await run('lark-cli', args, { timeout });
  let json: any = null;
  try { json = JSON.parse(r.stdout); } catch {}
  return { ok: r.ok && json !== null, json, raw: r.stdout, err: r.stderr };
}

export async function feishuChats() {
  const s = loadSettings();
  if (!s.feishu.consent) return { ok: false, error: '还没有得到读取飞书的同意', chats: [] as any[] };
  const r = await lark(['im', '+chat-list', '--as', 'user', '--format', 'json', '--page-all', '--page-limit', '5']);
  if (!r.ok) return { ok: false, error: clip(r.err || r.raw, 200), chats: [] };
  const chats = digArray(r.json).filter((c: any) => c && typeof c === 'object').map((c: any) => ({ id: c.chat_id || c.id, name: c.name || c.chat_name || '' })).filter((c: any) => c.id);
  return { ok: true, chats };
}

export async function pullFeishu(): Promise<RawMsg[]> {
  const s = loadSettings();
  const base = { id: 'feishu', name: '飞书消息', reads: '你指定的群里的新消息' };
  if (!s.sources.feishuMessages) { setStatus({ ...base, ok: false, tag: '已关闭' }); return []; }
  if (!s.feishu.consent) { setStatus({ ...base, ok: false, tag: '等你同意', note: '同意前一条都不读' }); return []; }
  if (!s.feishu.chats.length) { setStatus({ ...base, ok: false, tag: '没选群', note: '在设置里选要读的群' }); return []; }
  if (s.feishu.readMarksRead === 'unknown') { setStatus({ ...base, ok: false, tag: '等实测', note: '先在设置里测一下读消息会不会标已读，测完才开始读' }); return []; }
  if (s.feishu.readMarksRead === 'yes' && !s.feishu.readAnyway) { setStatus({ ...base, ok: false, tag: '没在读', note: '实测读了会标已读。要读的话在设置里勾"标已读也照读"' }); return []; }
  const st = loadState();
  const out: RawMsg[] = [];
  let err = '';
  for (const chat of s.feishu.chats) {
    const [chatId, chatName = chatId] = String(chat).split('|');
    if (!CHAT_ID.test(chatId)) { err = '有个群的 ID 写得不对'; continue; }
    const rawCur = Number(st.cursors['feishu:' + chatId]);
    const cur = Number.isFinite(rawCur) && rawCur > 0 && rawCur < Date.now() + DAY ? rawCur : Date.now() - DAY;
    const r = await lark(['im', '+chat-messages-list', '--as', 'user', '--chat-id', chatId, '--start', new Date(cur + 1000).toISOString(), '--end', new Date().toISOString(), '--order', 'asc', '--no-reactions', '--format', 'json', '--page-all', '--page-limit', '4']);
    if (!r.ok) { err = clip(r.err || r.raw, 160); continue; }
    let max = cur;
    for (const m of digArray(r.json)) {
      if (!m || typeof m !== 'object') continue;
      const id = m.message_id || m.id; if (!id) continue;
      let ts = Number(m.create_time || m.createTime || 0); if (ts && ts < 1e12) ts *= 1000;
      if (!ts) ts = Date.parse(m.create_time || '') || Date.now();
      max = Math.max(max, ts);
      const who = String(m.sender?.name || m.sender_name || m.sender?.id || '');
      const text = textOf(m).trim();
      if (!text) continue;
      out.push({ key: `fs:${id}`, source: '飞书', group: chatName, who, text: clip(text, 1200), ts });
    }
    st.cursors['feishu:' + chatId] = max;
  }
  saveState();
  setStatus({ ...base, ok: !err, tag: err ? '出错' : '正常', note: err || `${s.feishu.chats.length} 个群${s.feishu.readMarksRead === 'yes' ? ' · 读了会标已读' : ''}` });
  return out;
}

export async function pullCalendar() {
  const s = loadSettings();
  const base = { id: 'calendar', name: '飞书日历', reads: '今天和明天的日程' };
  if (!s.sources.feishuCalendar) return setStatus({ ...base, ok: false, tag: '已关闭' });
  if (!s.feishu.consent) return setStatus({ ...base, ok: false, tag: '等你同意' });
  const r = await lark(['calendar', '+agenda', '--as', 'user', '--start', new Date(startOfDay()).toISOString(), '--end', new Date(startOfDay() + 2 * DAY - 1000).toISOString(), '--format', 'json']);
  if (!r.ok) return setStatus({ ...base, ok: false, tag: '出错', note: clip(r.err || r.raw, 160) });
  const evs = digArray(r.json).filter((e: any) => e && typeof e === 'object').map((e: any) => {
    const start = e.start_time?.timestamp ? Number(e.start_time.timestamp) * 1000 : Date.parse(e.start_time?.date_time || e.start || e.start_time || '') || 0;
    const end = e.end_time?.timestamp ? Number(e.end_time.timestamp) * 1000 : Date.parse(e.end_time?.date_time || e.end || e.end_time || '') || 0;
    return { title: clip(String(e.summary || e.title || '（无标题）'), 120), start, end };
  }).filter((e: any) => e.start);
  loadState().cursors.calendar = { at: Date.now(), events: evs };
  saveState();
  setStatus({ ...base, ok: true, tag: '正常', note: `${evs.length} 个日程` });
}
export function calendarEvents(): { title: string; start: number; end: number }[] {
  const c = loadState().cursors.calendar;
  return c && typeof c.at === 'number' && Array.isArray(c.events) && Date.now() - c.at < DAY ? c.events : [];
}

// 实测"读消息会不会标已读"：只对用户指定的那个群做，只读元数据对比，不保存内容。
export async function feishuReadTest(chatId: string) {
  const s = loadSettings();
  if (!s.feishu.consent) return { ok: false, msg: '还没有得到同意，不做测试' };
  if (!CHAT_ID.test(String(chatId || ''))) return { ok: false, msg: '要给一个群的 ID（oc_ 开头的那串）' };
  const list = await lark(['im', '+chat-messages-list', '--as', 'user', '--chat-id', chatId, '--page-size', '5', '--no-reactions', '--format', 'json']);
  if (!list.ok) return { ok: false, msg: '读取失败：' + clip(list.err || list.raw, 200) };
  const ids = digArray(list.json).map((m: any) => m?.message_id || m?.id).filter(Boolean);
  return {
    ok: true, read: ids.length,
    msg: `已经用你的身份读了这个群最近 ${ids.length} 条消息（内容没有保存）。现在请到飞书里看：这个群的未读红点还在不在。还在就是"不会标已读"，没了就是"会"。把结果在设置里选上。`,
  };
}
export function setReadMarks(v: 'no' | 'yes' | 'unknown') { patchSettings({ feishu: { readMarksRead: v } }); }
