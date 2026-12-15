// 谛听 v2 · 公共小工具（所有页面共用）。设计稿：design/mobbin/v2/base.js
'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MORPH = { duration: 420, easing: 'cubic-bezier(.22,.9,.24,1)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHELL = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.diting;
const tell = (m) => { if (SHELL) SHELL.postMessage(m); };
// 手机或别的电脑通过局域网打开时，只能做轻量处理（服务端也会拦）
const REMOTE = !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const typing = (e) => !!(e && e.target && e.target.matches && e.target.matches('input,textarea,select,[contenteditable]'));

// ── 网络 ──
async function get(p) { const r = await fetch(p); return r.json(); }
async function post(p, b) {
  const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
  let j = {}; try { j = await r.json(); } catch {}
  if (j && j.ok === false && j.msg) toast(j.msg, { kind: 'warn', ms: 4200 });
  return j || {};
}

// ── 提示条：底部浮起，可撤销（Z） ──
function toast(text, { undo, kind, ms } = {}) {
  const box = $('#toasts'); if (!box) return;
  const t = document.createElement('div'); t.className = 'toast' + (kind ? ' ' + kind : '');
  const ic = kind === 'warn' ? '<svg viewBox="0 0 16 16"><path d="M8 3v6M8 11.5v.5"/></svg>'
    : kind === 'go' ? '<svg viewBox="0 0 16 16"><path d="M6 3h7v7M13 3L5 11"/></svg>'
      : '<svg viewBox="0 0 16 16"><path d="M3 8.5l3 3 7-7"/></svg>';
  t.innerHTML = `${ic}<span>${esc(text)}</span>${undo ? '<button>撤销 <kbd>Z</kbd></button><i class="bar2"></i>' : ''}`;
  box.appendChild(t);
  const kill = () => { if (!t.isConnected) return; t.classList.add('out'); setTimeout(() => t.remove(), 260); if (window._undo === fire) window._undo = null; };
  const fire = undo ? async () => { kill(); try { await undo(); } catch (e) { toast('没撤回：' + e.message, { kind: 'warn' }); } } : null;
  if (undo) { window._undo = fire; $('button', t).onclick = fire; }
  while (box.children.length > 2) box.firstElementChild.remove();
  let tm = setTimeout(kill, ms || (undo ? 5000 : 2600));
  t.onmouseenter = () => clearTimeout(tm);
  t.onmouseleave = () => { tm = setTimeout(kill, 1600); };
}

// ── 数字滚动：变大往上滚，变小往下滚 ──
function rollTo(el, n) {
  if (!el) return;
  const cur = el.querySelector('.roll:not(.out)'); const old = cur ? cur.textContent : null;
  if (old === String(n)) return;
  el.classList.toggle('rev', parseFloat(n) < parseFloat(old));
  el.querySelectorAll('.roll.out').forEach((x) => x.remove());
  if (cur) { cur.className = 'roll out'; setTimeout(() => cur.remove(), 360); }
  const s = document.createElement('span'); s.className = 'roll' + (old === null ? '' : ' in'); s.textContent = n; el.appendChild(s);
}

// ── 分段控件：滑块连续移动 ──
function segSet(seg, i, still) {
  if (!seg) return;
  const bs = $$('button', seg); if (!bs[i]) return;
  bs.forEach((b, k) => b.classList.toggle('on', k === i));
  let th = $('.thumb', seg); if (!th) { th = document.createElement('i'); th.className = 'thumb'; seg.prepend(th); still = true; }
  if (still) seg.classList.add('still');
  th.style.left = bs[i].offsetLeft + 'px'; th.style.width = bs[i].offsetWidth + 'px';
  if (still) { void th.offsetWidth; seg.classList.remove('still'); }
}

// ── 列表重排的连续动画（FLIP）：mutate 前后按 data-id 对位 ──
function flip(container, mutate, { enter = true } = {}) {
  const first = new Map($$('[data-id]', container).map((e) => [e.dataset.id, e.getBoundingClientRect()]));
  mutate();
  $$('[data-id]', container).forEach((e) => {
    const a = first.get(e.dataset.id), b = e.getBoundingClientRect();
    if (!a) { if (enter) e.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { ...MORPH, delay: 80, fill: 'backwards' }); return; }
    const dx = a.left - b.left, dy = a.top - b.top; if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    e.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], MORPH);
  });
}

// ── 把一个元素飞向目标（比如侧栏某一项） ──
function flyTo(el, target, { scale = 0.18 } = {}) {
  if (!el || !target) return null;
  const a = el.getBoundingClientRect(), b = target.getBoundingClientRect();
  const f = el.cloneNode(true); f.classList.add('flyer'); f.classList.remove('on');
  Object.assign(f.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px', height: a.height + 'px', margin: 0 });
  document.body.appendChild(f);
  const tx = b.left + b.width / 2 - a.left - a.width * scale / 2, ty = b.top + b.height / 2 - a.top - a.height * scale / 2;
  const an = f.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${tx * 0.55}px,${ty * 0.55 - 18}px) scale(${(1 + scale) / 2})`, opacity: 0.95, offset: 0.55 }, { transform: `translate(${tx}px,${ty}px) scale(${scale})`, opacity: 0 }], { duration: 620, easing: 'cubic-bezier(.45,.05,.25,1)' });
  an.onfinish = () => f.remove();
  return an;
}
function collapse(el) {
  return new Promise((r) => { if (!el || !el.isConnected) return r(); el.style.height = el.offsetHeight + 'px'; void el.offsetWidth; el.classList.add('collapsing'); setTimeout(() => { el.remove(); r(); }, 310); });
}

// ── 小菜单 ──
function menu(anchor, items, onPick) {
  $$('.menu').forEach((m) => m.remove());
  const m = document.createElement('div'); m.className = 'menu';
  m.innerHTML = items.map((it, i) => `<button data-i="${i}" class="${it.on ? 'on' : ''}${it.danger ? ' danger' : ''}">${it.label}${it.small ? `<small>${it.small}</small>` : ''}</button>`).join('');
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 12)) + 'px';
  const below = r.bottom + 6 + m.offsetHeight < innerHeight - 8;
  m.style.top = (below ? r.bottom + 6 : r.top - 6 - m.offsetHeight) + 'px';
  if (!below) m.style.transformOrigin = 'bottom left';
  m.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; m.remove(); onPick(items[+b.dataset.i], +b.dataset.i); };
  setTimeout(() => document.addEventListener('click', function h(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('click', h); } }), 0);
  return m;
}

// ── 优先级 ──
const pNum = (p) => { const m = /^P([0-3])$/.exec(p || ''); return m ? +m[1] : null; };
// auto：没手动设、按内容自动算出的档位，亮的格子画成淡色空心，和手动定的区分开
function pIcon(p, auto = false) {
  if (typeof p === 'string') p = pNum(p);
  if (p === 0) return '<svg class="pi p0" viewBox="0 0 16 16"><rect class="bg" x="1" y="1" width="14" height="14" rx="4"/><rect x="7.1" y="4" width="1.8" height="5.2" rx=".9" fill="#fff"/><rect x="7.1" y="10.4" width="1.8" height="1.8" rx=".9" fill="#fff"/></svg>';
  const n = { 1: 3, 2: 2, 3: 1 }[p] ?? 0;
  return `<svg class="pi${auto ? ' auto' : ''}" viewBox="0 0 16 16">${[0, 1, 2].map((i) => `<rect class="${i < n ? 'f' : ''}" x="${2 + i * 4.5}" y="${11 - i * 3.5}" width="3" height="${3 + i * 3.5}" rx="1"/>`).join('')}</svg>`;
}
const PN = { 0: 'P0 紧急', 1: 'P1 高', 2: 'P2 中', 3: 'P3 低', null: '未设优先级' };
const PS = { 0: '紧急', 1: '高', 2: '中', 3: '低', null: '未设' };
// 信号格旁边的字：自动算的写「自动 · 高」，自动算出 0 格写「不急」
const pLabel = (p, auto) => auto ? (p == null ? '不急' : `自动 · ${PS[p]}`) : PS[p ?? null];

// ── 来源（Agent 或别的） ──
// 先认更具体的名字（豆包工作在豆包前、Gemini 在 Antigravity 前）；认不出的用灰底首字
const SRCS = [
  [/豆包工作|doubaowork/i, '#1F6FEB', '工'], [/gemini/i, '#1A73E8', 'G'],
  [/workbuddy/i, '#0052D9', 'W'], [/codebuddy/i, '#6C4CF5', 'CB'], [/qoder/i, '#2F54EB', 'Q'], [/qwen/i, '#615CED', '千'],
  [/kiro/i, '#7B3FE4', 'K'], [/trae/i, '#E8483B', 'T'], [/扣子|coze/i, '#4D53E8', '扣'], [/stepcode|阶跃/i, '#155EEF', 'S'],
  [/zcode/i, '#0F172A', 'Z'], [/t3 ?code/i, '#A855F7', 'T3'], [/^pi$/i, '#2D2D2D', 'π'], [/openclaw/i, '#E5484D', 'OC'],
  [/纳米|namiwork/i, '#18A058', '纳'], [/grok/i, '#000', 'Gk'], [/orca/i, '#0EA5E9', 'Or'], [/deepseek/i, '#4D6BFE', 'D'], [/gugu/i, '#F59E0B', '咕'],
  [/claude/i, '#D97757', 'C'], [/codex/i, '#111', 'X'], [/antigravity/i, '#4F7BF7', 'A'], [/豆包|doubao/i, '#3C8CFF', '豆'],
  [/chatgpt|openai/i, '#10A37F', 'G'], [/opencode/i, '#6B6BF0', 'O'], [/cursor/i, '#222', 'Cu'], [/微信|wechat/i, '#2BAE66', '微'], [/飞书|feishu/i, '#3370FF', '飞'],
];
function srcDot(name) {
  if (!name) return '<i class="srcdot" style="background:#8E8E88">✓</i>';
  const s = SRCS.find(([re]) => re.test(name));
  // 本机装了对应应用就盖上它的真实图标（服务端按应用版本缓存，应用更新后图标跟着换）；没装或取不到就留字母小方块
  // 已经确认有图标的直接按图标画，免得每次重画先闪一下字母
  const ic = name === '待办' ? '' : `<img src="/api/appicon?name=${encodeURIComponent(name)}" alt="" data-n="${esc(name)}" onload="srcIconOk(this)" onerror="srcIconBad(this)">`;
  return `<i class="srcdot${ICON_OK.has(name) ? ' ic' : ''}" style="background:${s ? s[1] : '#8E8E88'}">${s ? s[2] : esc(String(name).slice(0, 1))}${ic}</i>`;
}
const ICON_OK = new Set();
function srcIconOk(img) {
  ICON_OK.add(img.dataset.n);
  img.parentNode.classList.add('ic');
}
function srcIconBad(img) {
  ICON_OK.delete(img.dataset.n);
  img.parentNode.classList.remove('ic');
  img.remove();
}

// ── 时间 ──
function agoMin(ms) { return ms ? Math.max(0, Math.round((Date.now() - ms) / 60000)) : 0; }
function agoShort(ms) { const m = agoMin(ms); if (!ms) return ''; if (m < 1) return '刚刚'; if (m < 60) return m + 'm'; if (m < 1440) return Math.round(m / 60) + 'h'; return Math.round(m / 1440) + 'd'; }
function ago(ms) {
  if (!ms) return '';
  const m = agoMin(ms);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  if (m < 1440) return `${Math.floor(m / 60)} 小时前`;
  const d = Math.round(m / 1440);
  if (d < 7) return `${d} 天前`;
  const t = new Date(ms); return `${t.getMonth() + 1} 月 ${t.getDate()} 日`;
}
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const WK = '日一二三四五六';

// ── 稍后：几个常用的时间点，算成「多少小时后」交给服务端 ──
function snoozeOpts() {
  const now = new Date();
  const at = (d) => Math.max(0.05, (d - now) / 3600000);
  const tonight = new Date(now); tonight.setHours(21, 0, 0, 0);
  const tmr = new Date(now); tmr.setDate(now.getDate() + 1); tmr.setHours(9, 0, 0, 0);
  const mon = new Date(now); mon.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7)); mon.setHours(9, 0, 0, 0);
  const in30 = new Date(+now + 30 * 60000), in2h = new Date(+now + 2 * 3600000), d30 = new Date(+now + 30 * 86400000);
  const L = [
    { k: '30m', label: '30 分钟后', when: hhmm(in30), h: 0.5 },
    { k: '2h', label: '2 小时后', when: hhmm(in2h), h: 2, def: true },
    tonight > now ? { k: 'tonight', label: '今晚', when: '21:00', h: at(tonight) } : null,
    { k: 'tmr', label: '明天上午', when: `周${WK[tmr.getDay()]} 09:00`, h: at(tmr) },
    { k: 'mon', label: '下周一', when: `${mon.getMonth() + 1}/${mon.getDate()} 09:00`, h: at(mon) },
    { k: '30d', label: '30 天后', when: `${d30.getMonth() + 1}/${d30.getDate()}`, h: 720 },
  ].filter(Boolean);
  return L;
}

// ── 等我：一件事的「为什么在等」 ──
const WHY = { ask: '待决定', chk: '待验收', err: '执行出错', cut: '已中断', info: '有更新', due: '今天到期', todo: '今天要做', reply: '待回复' };
function whyOf(e) {
  const w = (e.card && e.card.why) || '';
  // 自己的事：tag 是「12-05 前」= 到期；「今天」或优先级 = 今天要做；别的是来源（微信建议等）= 要回复
  if (e.type === 'item') return /前$/.test(e.tag || '') ? 'due' : (!e.tag || /^今天$|^P[0-3]$/.test(e.tag)) ? 'todo' : 'reply';
  if (/问题|回话/.test(w)) return 'ask';
  if (/验收/.test(w)) return 'chk';
  if (/出错/.test(w)) return 'err';
  if (/打断/.test(w)) return 'cut';
  return 'info';
}
function splitTitle(e) {
  const proj = e.projectName || '';
  let t = String(e.title || '');
  if (proj && t.startsWith(proj + ' · ')) t = t.slice(proj.length + 3);
  return { proj, t };
}

// ── 页面注册：每页 { mount(el,arg), refresh(), unmount(), keys(e), esc(), palette() } ──
const PAGES = {};
const APP = { state: null };
const ICON = {
  go: '<path d="M6 3h7v7M13 3L5 11"/>', done: '<path d="M3 8.5l3 3 7-7"/>', snooze: '<circle cx="8" cy="8.5" r="5.5"/><path d="M8 6v2.5l1.8 1.2"/>',
  undo: '<path d="M5 4L2 7l3 3"/><path d="M2 7h7a4 4 0 0 1 0 8H7"/>', jump: '<path d="M3 8h10M9 4l4 4-4 4"/>', page: '<rect x="2.5" y="2.5" width="11" height="11" rx="2"/>',
  ask: '<path d="M8 1.5l1.6 3.9 3.9 1.6-3.9 1.6L8 12.5 6.4 8.6 2.5 7l3.9-1.6z"/>', drop: '<path d="M4 4l8 8M12 4l-8 8"/>', plus: '<path d="M8 3v10M3 8h10"/>',
};
const svg = (k) => `<svg viewBox="0 0 16 16">${ICON[k] || ''}</svg>`;
async function copyText(t, btn) {
  try { await navigator.clipboard.writeText(t); } catch { const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); }
  if (btn) { const o = btn.textContent; btn.textContent = '已复制 ✓'; setTimeout(() => (btn.textContent = o), 1400); }
}
