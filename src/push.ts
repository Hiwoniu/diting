// 推送：每日汇总和 P0 卡住提醒，发到用户自己的飞书。
// 向飞书发消息属于对外发送：只有用户在设置里亲手打开"推送"之后才会发，默认关闭。
import { loadSettings, loadState, saveState, patchSettings } from './config.ts';
import { MIN, clip, dayKey, hash } from './util.ts';
import { snapshot } from './queue.ts';
import * as store from './store.ts';
import { run } from './util.ts';
import { pullAll } from './understand.ts';
import { reviewDue } from './review.ts';

export function digestData() {
  const q = snapshot();
  const today = dayKey();
  const plan = store.list('todo', (i) => i.status === 'open' && i.layer === 'day' && (!i.day || i.day <= today)).slice(0, 3)
    .map((t) => ({ title: t.title, detail: t.doneLooks || t.next || '', tag: t.certainty || '' }));
  const three = plan.length ? plan : q.waiting.slice(0, 3).map((e) => ({ title: e.title, detail: e.card?.need || e.detail || '', tag: e.priority || '' }));
  const p0 = q.waiting.concat(q.hidden).filter((e) => e.priority === 'P0' && e.type === 'session').map((e) => ({ title: e.title, need: e.card?.need || '', waited: e.waited, key: e.key }));
  return {
    date: today, three, fromPlan: plan.length > 0,
    waiting: q.waiting.length, running: q.running.length, doing: q.wip.doing, limit: q.wip.limit, over: q.wip.over,
    suggestions: q.inboxCounts.suggestion, captures: q.inboxCounts.capture, stale: q.stale.length, p0,
  };
}

export function digestMarkdown() {
  const d = digestData();
  const lines = [`**谛听 · ${d.date}**`, '', '**今天先做这三件**'];
  d.three.forEach((t, i) => lines.push(`${i + 1}. ${t.title}${t.detail ? '\n   ' + clip(t.detail, 60) : ''}`));
  if (!d.three.length) lines.push('今天还没定。打开谛听定一下。');
  lines.push('', `等你的 ${d.waiting} 件 · 在跑 ${d.running} 个 · 在做 ${d.doing}/${d.limit}${d.over ? '（超了）' : ''}`);
  if (d.suggestions || d.captures) lines.push(`收件箱：AI 建议 ${d.suggestions} 条，我记的 ${d.captures} 条`);
  if (d.stale) lines.push(`久未动的项目 ${d.stale} 个，回顾时定一下去留`);
  for (const p of d.p0) lines.push('', `**P0 卡住：${p.title}**`, `等了 ${p.waited}。${p.need}`);
  return lines.join('\n');
}

export const USER_ID = /^[A-Za-z0-9_][A-Za-z0-9_\-@.]{0,99}$/;
export async function send(markdown: string, key: string, dry = false) {
  const s = loadSettings();
  if (!dry && !s.push.enabled) return { ok: false, msg: '推送没有打开' };
  if (!s.push.userId) return { ok: false, msg: '还没填接收人（你的飞书 open_id）' };
  // 这个值是作为命令行参数交出去的，以 - 开头会被当成选项
  if (!USER_ID.test(s.push.userId)) return { ok: false, msg: '接收人写得不对，要填飞书的 open_id（ou_ 开头的那串）' };
  const args = ['im', '+messages-send', '--as', 'bot', '--user-id', s.push.userId, '--markdown', markdown, '--idempotency-key', hash(key, 32)];
  if (dry) args.push('--dry-run');
  const r = await run('lark-cli', args, { timeout: 30000 });
  return { ok: r.ok, msg: clip(r.ok ? r.stdout : (r.stderr || r.stdout), 600) };
}

export async function sendDaily(force = false) {
  const s = loadSettings();
  const today = dayKey();
  if (!force && s.push.lastDaily === today) return { ok: false, msg: '今天已经发过' };
  const r = await send(digestMarkdown(), 'daily:' + today + (force ? ':' + Date.now() : ''));
  if (r.ok) patchSettings({ push: { lastDaily: today } });
  return r;
}

let timer: any = null;
let first: any = null;
let ticking = false;
const tried = new Map<string, number>(); // 发失败的，十分钟内不再试，免得每分钟起一个 lark-cli
const RETRY = 10 * MIN;
export async function tick() {
  if (ticking) return; // 上一轮还没跑完（拉取可能要几十秒），不叠着跑
  ticking = true;
  try {
    await pullAll();
    const s = loadSettings();
    if (!s.push.enabled) return;
    const now = Date.now();
    const hm = new Date().toTimeString().slice(0, 5);
    if (hm >= s.push.daily && s.push.lastDaily !== dayKey() && hm < '23:00' && now - (tried.get('daily') || 0) > RETRY) {
      const r = await sendDaily();
      if (!r.ok) tried.set('daily', now);
    }
    const st = loadState();
    let dirty = false;
    for (const k of Object.keys(st.pushed)) if (now - Number(st.pushed[k]) > 7 * 24 * 3600000) { delete st.pushed[k]; dirty = true; }
    for (const p of digestData().p0) {
      const k = 'p0:' + p.key;
      if (st.pushed[k] && now - st.pushed[k] < 6 * 3600000) continue;
      if (now - (tried.get(k) || 0) < RETRY) continue;
      const r = await send(`**P0 卡住：${p.title}**\n等了 ${p.waited}。${p.need}`, k + ':' + dayKey());
      if (r.ok) { st.pushed[k] = Date.now(); dirty = true; } else tried.set(k, now);
    }
    if (dirty) saveState();
  } catch (e) { console.error('scheduler', e); } finally { ticking = false; }
}
export function startScheduler() {
  stopScheduler();
  timer = setInterval(tick, MIN);
  first = setTimeout(tick, 5000);
}
export function stopScheduler() { clearInterval(timer); clearTimeout(first); timer = first = null; }
export { reviewDue };
