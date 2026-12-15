// 谛听的界面（重构版：温润极简 × 瑞士网格 + 键盘优先工作流）
// 一套前端，三处共用：菜单栏面板（#/panel）、桌面窗口、手机（#/m）。
'use strict';

const root = document.getElementById('root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shell = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.diting;
const tell = (m) => { if (shell) shell.postMessage(m); };

const getPref = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const setPref = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} };

const ui = {
  menu: '',
  expand: '',
  ctx: '',
  moreDirs: false,
  focus: '',
  inboxTab: 'capture',
  inboxSel: { capture: '', suggestion: '', idea: '' },
  layer: 'day',
  rkind: 'daily',
  mtab: 'wait',
  openInfo: null,
  planIdeas: null,
  busy: false,
  chatWait: false,
  chats: null,
  moreStale: false,
  moreParked: false,
  moreHidden: false,
  moreTl: false,
  moreNotes: false,
  moreRStale: false,
  inspOpen: getPref('dt_insp', '1') !== '0',
  theme: getPref('dt_theme', 'auto'),
  aiDrawer: false,
  aiCache: null,
  lastQueue: [],
  lastInbox: null,
  lastProjects: [],
  routeName: '',
};

// ---------- 主题切换（默认跟随系统，支持手动切换） ----------
const THEME_CYCLE = ['auto', 'light', 'dark'];
const THEME_LABEL = { auto: '外观：跟随系统', light: '外观：浅色', dark: '外观：深色' };
const THEME_SHORT = { auto: '自动', light: '浅色', dark: '深色' };
function applyTheme(mode) {
  ui.theme = THEME_CYCLE.includes(mode) ? mode : 'auto';
  setPref('dt_theme', ui.theme === 'auto' ? null : ui.theme);
  if (ui.theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', ui.theme);
}
applyTheme(ui.theme);

// ---------- 网络请求 ----------
async function get(p) { const r = await fetch(p); return r.json(); }
async function post(p, b) {
  const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
  let j = {}; try { j = await r.json(); } catch {}
  if (j && j.ok === false && j.msg) toast(j.msg);
  return j;
}

// ---------- Toast（右下角固定，悬停暂停消失，支持一键撤销） ----------
let toastT = null;
let toastDur = 3200;
const toastEl = document.getElementById('toast');
if (toastEl) {
  toastEl.addEventListener('mouseenter', () => { if (toastT) clearTimeout(toastT); });
  toastEl.addEventListener('mouseleave', () => {
    if (toastEl.classList.contains('on')) {
      restartCount(toastEl, 1800);
      toastT = setTimeout(() => toastEl.classList.remove('on'), 1800);
    }
  });
}
// 撤销倒计时细线：重设时长并让动画从头再走一遍
function restartCount(t, ms) {
  t.style.setProperty('--toast-dur', ms + 'ms');
  if (!t.classList.contains('has-undo')) return;
  t.classList.remove('has-undo'); void t.offsetWidth; t.classList.add('has-undo');
}
function toast(m, undo) {
  const t = document.getElementById('toast');
  t.innerHTML = `<span>${esc(m)}</span>`;
  t.classList.toggle('has-undo', !!undo);
  if (undo) {
    const b = document.createElement('button');
    b.className = 'toast-undo';
    b.textContent = '撤销';
    b.onclick = async () => {
      t.classList.remove('on');
      try { await undo(); toast('已撤回'); } catch (e) { toast('没撤回：' + e.message); }
    };
    t.append(b);
  }
  toastDur = undo ? 6000 : 3000;
  t.classList.add('on');
  restartCount(t, toastDur);
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), toastDur);
}

// ---------- 对话框与确认面板 ----------
function confirmSheet(title, sub, okLabel) {
  return new Promise((resolve) => {
    const d = document.getElementById('dlg');
    d.innerHTML = `<form method="dialog" class="msheet"><h2 class="sm-sheet__title"><span class="clip1">${esc(title)}</span><button class="btn sm ghost" value="">取消</button></h2>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}<div class="sm-sheet__body"><button class="sm-sheet__btn sm-sheet__btn--danger" value="ok">${esc(okLabel)}</button></div></form>`;
    d.onclose = () => resolve(d.returnValue === 'ok');
    d.returnValue = '';
    d.showModal();
  });
}

function laterArg(kind) {
  if (kind !== 'tomorrow') return 2;
  const t = new Date();
  t.setDate(t.getDate() + 1);
  t.setHours(9, 0, 0, 0);
  return Math.max(0.1, (t - Date.now()) / 3600000);
}

function askText(title, hint, okLabel = '确定', need = true, danger = false) {
  return new Promise((resolve) => {
    const d = document.getElementById('dlg');
    d.innerHTML = `<form method="dialog" class="stack"><div class="title">${esc(title)}</div><textarea class="inp" id="dlgt" placeholder="${esc(hint)}"></textarea>
      <div class="rowx" style="justify-content:flex-end"><button class="btn ghost" value="no">取消</button><button class="btn ${danger ? 'danger' : 'pri'}" value="ok">${esc(okLabel)}</button></div></form>`;
    d.returnValue = '';
    d.onclose = () => {
      const v = d.querySelector('#dlgt').value.trim();
      if (d.returnValue !== 'ok') return resolve(null);
      if (need && !v) { toast('写一句理由，以后回看用得上。'); return resolve(null); }
      resolve(v);
    };
    d.showModal();
    d.querySelector('#dlgt').focus();
  });
}

// ---------- 极简线性图标（16px） ----------
const IC = {
  overview: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M5 6.5h6M5 9.5h4"/></svg>',
  inbox: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 9.5l1.6-5.5h7.8l1.6 5.5v3.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9.5z"/><path d="M2.5 9.5h3l1 1.8h3l1-1.8h3"/></svg>',
  plan: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="10.5" rx="2"/><path d="M5.5 2v2M10.5 2v2M2.5 6.5h11"/></svg>',
  projects: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7.5z"/></svg>',
  review: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2.2 1.3"/></svg>',
  pin: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5l4 4-2 1-2.5 2.5.5 2.5-1 1-6-6 1-1 2.5.5L8.5 4.5z"/><path d="M5.5 10.5L2.5 13.5"/></svg>',
  chat: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-2.8 2v-2H4.5A1.5 1.5 0 0 1 3 9.5v-5z"/></svg>',
  settings: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9"/></svg>',
  search: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L13.5 13.5"/></svg>',
  panel: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M10 2.5v11"/></svg>',
};

// ---------- 导航与骨架 ----------
const ptag = (p) => (p ? `<span class="tag ${p === 'P0' ? 'p0' : p === 'P1' ? 'p1' : ''}">${esc(p)}</span>` : '');
const NAV = [
  ['overview', '前台'],
  ['inbox', '收件箱'],
  ['plan', '计划'],
  ['projects', '项目'],
  ['review', '回顾'],
];
const NARROW = new Set(['chat', 'settings', 'menubar', 'digest']);
const BAR_END = '<!--/bar-->';

const bar = (title, left = '', right = '') => {
  const isBack = /sm-bar-btn|data-back/.test(left);
  return `<header class="topbar"><div class="topbar-l">${isBack ? left : ''}<h1 class="topbar-title">${title}</h1>${!isBack && left ? `<span class="topbar-sub">${left}</span>` : ''}</div><div class="topbar-r">${right}</div></header>${BAR_END}`;
};

function frame(cur, body, st) {
  const waitN = st ? (st.menubar?.count || 0) : 0;
  const inboxN = st ? ((st.inboxCounts?.capture || 0) + (st.inboxCounts?.suggestion || 0) + (st.inboxCounts?.idea || 0)) : 0;
  const cnt = { overview: waitN || '', inbox: inboxN || '' };
  const dotCls = st?.menubar?.state === 'p0' ? 'p0' : st?.menubar?.state === 'over' ? 'over' : waitN ? '' : 'idle';
  const i = body.indexOf(BAR_END);
  const head = i >= 0 ? body.slice(0, i) : '';
  const rest = i >= 0 ? body.slice(i + BAR_END.length) : body;
  const row = ([k, v]) => `<a href="#/${k}" class="nav-item${cur === k ? ' on' : ''}"${cur === k ? ' aria-current="page"' : ''}><span class="nav-l"><span class="nav-ic">${IC[k] || ''}</span><span>${v}</span></span>${cnt[k] ? `<span class="nav-cnt">${cnt[k]}</span>` : ''}</a>`;
  const narrow = NARROW.has(cur);
  return `<div class="app">
    <nav class="side" aria-label="主导航">
      <div class="side-head">
        <a href="#/overview" class="brand"><img src="/icons/diting-64.png" width="28" height="28" alt=""><span>谛听</span><span class="brand-dot ${dotCls}"></span></a>
        <a href="#/panel" class="icon-mini" title="打开菜单栏小面板模式">小面板</a>
      </div>
      <button class="side-cmd" data-act="cmdk" title="搜索、跳转或速记 (⌘K)">
        <span class="rowx nowrap" style="gap:6px">${IC.search}<span>搜索或速记…</span></span>
        <kbd class="kbd">⌘K</kbd>
      </button>
      <div class="nav-grp">${NAV.map(row).join('')}</div>
      <div class="side-foot">
        <button class="nav-item${cur === 'chat' ? ' on' : ''}" data-act="aidrawer" title="随时呼出问 AI (⌘J)">
          <span class="nav-l"><span class="nav-ic">${IC.chat}</span><span>问 AI</span></span>
          <kbd class="kbd">⌘J</kbd>
        </button>
        <a href="#/settings" class="nav-item${cur === 'settings' || cur === 'menubar' || cur === 'digest' ? ' on' : ''}">
          <span class="nav-l"><span class="nav-ic">${IC.settings}</span><span>设置</span></span>
        </a>
        <div class="side-meta">
          <button class="icon-mini" data-act="theme" title="点击切换外观（跟随系统 / 浅色 / 深色）">${THEME_SHORT[ui.theme]}</button>
          <button class="icon-mini" data-act="kbdhelp" title="查看快捷键 (?)">快捷键 <kbd class="kbd">?</kbd></button>
        </div>
      </div>
    </nav>
    <main class="main-col">${head}<div class="page-body${narrow ? ' narrow' : ''}">${rest}</div></main>
  </div>`;
}

// ---------- 小组件 ----------
const seg = (items, cur, k) => `<span class="sm-segment" role="tablist">${items.map(([v, label]) => `<button class="sm-btn" role="tab" aria-selected="${cur === v}" aria-pressed="${cur === v}" data-act="tab" data-k="${k}" data-v="${v}">${label}</button>`).join('')}</span>`;
const sec = (title, right, style) => `<div class="rowx sp sech"${style ? ` style="${style}"` : ''}><h2 class="h2">${title}</h2>${right ? `<span class="sub">${right}</span>` : ''}</div>`;
const cut = (arr, k, n) => (ui[k] ? arr : arr.slice(0, n));
const moreRow = (arr, k, n, unit = '个') => (arr.length > n ? `<div class="li"><span class="sub">${ui[k] ? `一共 ${arr.length} ${unit}` : `另外 ${arr.length - n} ${unit}`}</span><button class="btn ghost sm" data-act="more" data-k="${k}">${ui[k] ? '收起' : '展开'}</button></div>` : '');

// WIP 容量指示器 (Level Indicator)
function wipTag(w) {
  if (!w) return '';
  const lim = Math.max(1, Math.min(9, w.limit || 3));
  const doing = w.doing || 0;
  const total = Math.max(lim, Math.min(doing, lim + 3));
  let bars = '';
  for (let i = 0; i < total; i++) {
    const cls = i < lim ? (i < doing ? 'on' : '') : 'extra';
    bars += `<i class="${cls}"></i>`;
  }
  if (w.over) {
    return `<button class="wip-pill over" data-act="wippick" title="进行中项目超过上限，点击批量搁置"><span class="wip-bars">${bars}</span><span>进行中 ${doing}/${lim} · 整理 ›</span></button>`;
  }
  return `<button class="wip-pill" data-act="wipinfo" data-doing="${doing}" data-limit="${lim}" title="当前并行项目容量"><span class="wip-bars">${bars}</span><span>进行中 ${doing}/${lim}</span></button>`;
}

const money = (v) => '$' + v.toFixed(v < 10 ? 2 : 0);

function cardKV(c) {
  if (!c) return '';
  return `<dl class="kv"><dt>上次指令</dt><dd>${esc(c.asked)}</dd><dt>已完成</dt><dd>${esc(c.did)}</dd><dt>待确认</dt><dd><b>${esc(c.need)}</b></dd></dl>`;
}

function openBox() {
  const o = ui.openInfo; if (!o) return '';
  if (o.jumped) return `<div class="open-box"><div>${esc(o.msg)}</div></div>`;
  // 没有辅助功能权限：在谛听窗口里给个按钮叫出引导（能拖的图标）；浏览器里只能照文字去系统设置
  if (o.axGuide && shell) return `<div class="open-box"><div>${esc(o.msg)}</div><div><button class="btn sm pri" data-act="axguide">开启直达</button></div></div>`;
  return `<div class="open-box"><div>${esc(o.msg)}</div>${o.cmd ? `<div class="mono">${esc(o.cmd)}</div><div><button class="btn sm" data-act="copy" data-text="${esc(o.cmd)}">复制续接命令</button></div>` : ''}</div>`;
}

function seenBox(list) {
  const o = ui.openInfo; if (!o || !o.seen || list.some((e) => e.key === o.key)) return '';
  return `<div class="card stack" style="gap:8px"><div class="rowx sp nowrap"><span class="title clip1">${esc(o.title || '这件事')}</span><span class="tag ok">已打开</span></div>${openBox()}<div><button class="btn sm ghost" data-act="closeopen">知道了</button></div></div>`;
}

// ---------- Agent 徽标、相对时间、标题拆分 ----------
const AGENTS = [
  [/claude/i, 'claude', 'C'],
  [/chatgpt|openai/i, 'chatgpt', 'G'],
  [/codex/i, 'codex', 'Cx'],
  [/antigravity|gemini/i, 'antigravity', 'A'],
  [/豆包|doubao/i, 'doubao', '豆'],
  [/opencode/i, 'opencode', 'O'],
  [/cursor/i, 'cursor', 'Cu'],
];
function agentBadge(name) {
  if (!name) return '<span class="ab ab-item" title="自己的事" aria-hidden="true">事</span>';
  const a = AGENTS.find(([re]) => re.test(name));
  return `<span class="ab ab-${a ? a[1] : 'other'}" title="${esc(name)}" aria-label="${esc(name)}">${a ? a[2] : esc(String(name).slice(0, 1).toUpperCase())}</span>`;
}
const entryTs = (e) => e.lastTs || e.since || 0;
function ago(ms) {
  if (!ms) return '';
  const d = Math.max(0, Date.now() - ms);
  const m = Math.floor(d / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const t = new Date(ms);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (t >= today) return `${Math.floor(m / 60)} 小时前`;
  const days = Math.ceil((today - t) / 86400000);
  if (days <= 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  return `${t.getMonth() + 1} 月 ${t.getDate()} 日`;
}
function splitTitle(e) {
  const proj = e.projectName || '';
  let t = String(e.title || '');
  if (proj && t.startsWith(proj + ' · ')) t = t.slice(proj.length + 3);
  return { proj, t };
}
const NO_NEED = /^(无需|无须|不需要|没有需要|暂无)|^只是告诉你一声，看一眼就行$/;
const needOf = (e) => (e.card && NO_NEED.test(e.card.need || '') ? (e.card.did ? `仅需知晓：${e.card.did}` : '仅需知晓，无需额外操作') : (e.card && e.card.need) || e.detail || e.title);

function menuBtn(id, items, label) {
  const btn = label
    ? `<button class="btn" data-act="menu" data-id="${esc(id)}" aria-haspopup="menu" aria-expanded="${ui.menu === id}">${label}</button>`
    : `<button class="btn icon" data-act="menu" data-id="${esc(id)}" aria-haspopup="menu" aria-expanded="${ui.menu === id}" aria-label="更多操作" title="更多操作">⋯</button>`;
  return `<div class="menuw">${btn}${ui.menu === id ? `<div class="menu" role="menu">${items}</div>` : ''}</div>`;
}

const PRIO_OPTS = [['P0', 'P0'], ['P1', 'P1'], ['P2', 'P2'], ['P3', 'P3'], ['', '不定']];

// 重构后的续接卡动作栏：主次分明（主蓝色 = 去处理 ↵，次级 = 处理完了 E，组合按钮 = 稍后 ▾ H）
function entryActs(e, compact = false) {
  const k = `data-key="${esc(e.key)}"`;
  const pd = `data-pid="${esc(e.projectId || '')}" data-name="${esc(e.projectName || '')}"`;
  const mi = (act, label, extra = '') => `<button role="menuitem" data-act="${act}" ${extra}>${label}</button>`;
  const kbd = (ch) => (compact ? '' : `<kbd class="kbd">${ch}</kbd>`);

  const laterMenuId = 'later:' + e.key;
  const laterCombo = `<div class="combo">
    <button class="btn" data-act="entry" data-a="later" ${k} title="2 小时后再提醒 (H)">稍后 ${kbd('H')}</button>
    <button class="btn combo-arr" data-act="menu" data-id="${esc(laterMenuId)}" aria-haspopup="menu" aria-expanded="${ui.menu === laterMenuId}" aria-label="选择稍后时间">▾</button>
    ${ui.menu === laterMenuId ? `<div class="menu left" role="menu">${mi('entry', '2 小时后', `data-a="later" ${k}`)}${mi('entry', '明早 9 点', `data-a="later" data-when="tomorrow" ${k}`)}</div>` : ''}
  </div>`;

  if (e.type === 'item') {
    const more = menuBtn(e.key, mi('entry', '取消此项', `data-a="drop" ${k} class="danger"`));
    return `<div class="hero-acts">
      <button class="btn pri" data-act="entry" data-a="done" ${k}>完成 ${kbd('↵')}</button>
      ${laterCombo}
      <div class="acts-r">${more}</div>
    </div>`;
  }

  const prio = e.projectId ? `<div class="menu-prio" role="group" aria-label="项目优先级"><span>优先级</span>${PRIO_OPTS.map(([v, l]) => `<button class="${(e.priority || '') === v ? 'on' : ''}" data-act="prio" data-v="${v}" ${pd}>${l}</button>`).join('')}</div>` : '';
  const projMenu = e.projectId ? mi('park', '搁置此项目', pd) + mi('drop', '放弃此项目', pd + ' class="danger"') + prio : '';

  // 所有卡片按钮一样：去处理 / 挂起 / 稍后。"只是告诉你一声"的卡，看完按挂起就行，不再换成另一套按钮
  return `<div class="hero-acts">
    <button class="btn pri" data-act="open" ${k} title="跳转到该 Agent 会话 (Enter)">去处理 ${kbd('↵')}</button>
    <button class="btn" data-act="entry" data-a="done" ${k} title="移出当前队列，有新动静再提醒 (E)">挂起 ${kbd('E')}</button>
    ${laterCombo}
    <div class="acts-r">${projMenu ? menuBtn(e.key, projMenu) : ''}</div>
  </div>`;
}

// 渐进披露上下文区（上次指令 / 已完成）
function ctxLine(e, compact = false) {
  const c = e.card;
  if (!c || (!c.asked && !c.did)) return '';
  const open = ui.ctx === e.key;
  return `<button class="ctx-box${open ? ' open' : ''}" data-act="ctx" data-key="${esc(e.key)}" aria-expanded="${open}" title="${open ? '收起上下文 (Space)' : '展开全文 (Space)'}">
    ${c.asked ? `<div class="ctx-row"><span class="ctx-k">上次指令</span><span class="ctx-v">${esc(c.asked)}</span></div>` : ''}
    ${c.did ? `<div class="ctx-row"><span class="ctx-k">已完成</span><span class="ctx-v">${esc(c.did)}</span></div>` : ''}
    ${!compact ? `<div class="ctx-hint"><span>${open ? '收起上下文' : '展开全文'}</span><kbd class="kbd">Space</kbd></div>` : ''}
  </button>`;
}

function heroCard(e, idx = 0, total = 1, compact = false) {
  const { proj, t } = splitTitle(e);
  const p0 = e.priority === 'P0';
  return `<section class="hero-card${p0 ? ' is-p0' : ''}" aria-label="当前这一件">
    <div class="hero-top">
      ${agentBadge(e.agent)}
      ${proj ? `${e.projectId ? `<a class="hero-proj" href="#/project/${esc(e.projectId)}">${esc(proj)}</a>` : `<span class="hero-proj">${esc(proj)}</span>`}<span class="hero-sep">·</span>` : ''}
      <span class="clip1">${esc(t)}</span>
      ${ptag(e.priority)}
      <span class="hero-time">${esc(ago(entryTs(e)))}${total > 1 ? ` · ${idx + 1}/${total}` : ''}</span>
    </div>
    <div class="hero-need">${esc(needOf(e))}</div>
    ${ctxLine(e, compact)}
    ${ui.openInfo && ui.openInfo.key === e.key ? openBox() : ''}
    ${entryActs(e, compact)}
  </section>`;
}

function emptyHero(running, ic) {
  const n = ic ? ic.capture + ic.suggestion : 0;
  const go = n
    ? `<a class="btn pri" href="#/inbox" data-shell="inbox">去清收件箱（${n} 条）</a>`
    : '<a class="btn" href="#/plan" data-shell="plan">看看今天的计划</a>';
  return `<section class="hero-card" aria-label="下一件">
    <div class="hero-top"><span class="lamp run"></span><span class="sub">当前队列已清空</span></div>
    <div class="hero-need">没有事在等你</div>
    <div class="hero-sub">${running ? `${running} 个 Agent 正在后台运行，停下来时会出现在这里。` : '节奏很好，专心做手上的事。'}</div>
    <div class="hero-acts">${go}</div>
  </section>`;
}

function qRow(e, curKey) {
  const { proj, t } = splitTitle(e);
  const on = curKey === e.key;
  return `<div class="q-item${on ? ' on' : ''}" data-act="focus" data-key="${esc(e.key)}" role="button" tabindex="0" aria-current="${on}" title="${esc(needOf(e))}">
    ${agentBadge(e.agent)}
    <div class="q-item-t clip1">
      <div class="clip1">${proj ? `<b>${esc(proj)}</b><span class="hero-sep"> · </span>` : ''}${esc(t)}</div>
      <div class="q-item-need clip1">${esc(needOf(e))}</div>
    </div>
    ${ptag(e.priority)}
    <span class="q-item-time">${esc(ago(entryTs(e)))}</span>
  </div>`;
}

function runRow(r) {
  const proj = r.projectName || (String(r.title).includes(' · ') ? String(r.title).split(' · ')[0] : '');
  const { t } = splitTitle({ ...r, projectName: proj });
  const tagName = r.projectId ? 'a' : 'div';
  return `<${tagName} class="q-item" ${r.projectId ? `href="#/project/${esc(r.projectId)}"` : ''} title="${esc(r.detail || '')}">
    <span class="pulse" aria-hidden="true"></span>
    ${agentBadge(r.agent)}
    <span class="q-item-t clip1">${proj ? `<b>${esc(proj)}</b><span class="hero-sep"> · </span>` : ''}${esc(t)}</span>
    ${r.mayBlock ? '<span class="tag p1">可能卡住</span>' : ''}
    <span class="q-item-time">${esc(r.detail || ago(entryTs(r)))}</span>
  </${tagName}>`;
}

const foldBtn = (k, label, n) => `<button class="fold-btn" data-act="more" data-k="${k}" aria-expanded="${!!ui[k]}"><span>${label}</span><b>${n}</b><span class="chev">›</span></button>`;
const queueOf = (st) => (st.waiting || []).concat(st.hidden || []);

function captureRow(ph = '记一件事，回车保存…') {
  return `<form data-form="capture" class="rowx nowrap" style="gap:8px"><input id="quick-cap" class="inp" name="text" placeholder="${ph}" aria-label="记一件事" autocomplete="off"><button class="btn">记下</button></form>`;
}

// ---------- 菜单栏小面板 (#/panel) ----------
async function vPanel() {
  const st = await get('/api/state');
  const list = queueOf(st);
  ui.lastQueue = list;
  const idx = Math.max(0, list.findIndex((e) => e.key === ui.focus));
  const cur = list[idx] || list[0];
  if (cur) ui.focus = cur.key;
  const others = list.filter((e) => e !== cur);
  const sug = st.inboxCounts.suggestion;
  const lamp = st.menubar.state === 'p0' ? 'p0' : list.length ? 'wait' : 'run';
  const meta = st.running.length || st.wip;
  return `<div class="panel">
    <header class="panel-bar">
      <span class="pb-side">
        <a class="pb-ic" href="#/overview" data-shell="overview" title="打开主窗口" aria-label="打开主窗口">${IC.overview}</a>
        ${shell ? `<button class="pb-ic pin-btn" data-act="pin" title="钉在桌面上：点别处不收起，按住“待处理”可以拖动；再点一下取消" aria-label="钉住">${IC.pin}</button>` : ''}
      </span>
      <span class="panel-title"><span class="grip" aria-hidden="true"></span>待处理${list.length ? `<span class="pt-n lamp-${lamp}">${list.length}</span>` : ''}</span>
      <span class="pb-side r">
        <a class="pb-ic" href="#/chat" data-shell="chat" title="问 AI" aria-label="问 AI">${IC.chat}</a>
      </span>
    </header>
    ${meta ? `<div class="panel-stat">
      <span>${st.running.length ? `<span class="pulse" aria-hidden="true"></span>${st.running.length} 个在跑` : ''}</span>
      ${wipTag(st.wip)}
    </div>` : ''}
    <div class="pbody">
      ${!st.ready ? '<div class="sub">正在同步本机会话…</div>' : ''}
      ${seenBox(list)}
      ${st.menubar.state === 'p0' ? '<div class="card badc">高优先级（P0）项目等待响应，建议优先处理。</div>' : ''}
      ${cur ? heroCard(cur, idx, list.length, true) : emptyHero(st.running.length, st.inboxCounts)}
      ${others.length ? `<section class="stack" style="gap:8px"><div class="sec-h"><span class="sec-title">排队中 <span class="sec-cnt">${others.length}</span></span></div><div class="q-list" aria-label="排队中">${others.slice(0, 8).map((e) => qRow(e, cur?.key)).join('')}${others.length > 8 ? `<a class="q-item" href="#/overview" data-shell="overview"><span class="sub">还有 ${others.length - 8} 项，打开主窗口查看全部 ›</span></a>` : ''}</div></section>` : ''}
      ${st.reviewDue ? `<a class="card infoc rowx sp nowrap" href="#/review" data-shell="review"><span>${esc(st.reviewDue.label)}</span><span>开始回顾 ›</span></a>` : ''}
    </div>
    <div class="pfoot">
      <form data-form="capture" class="pcap">
        <input id="cap" name="text" placeholder="记一件事，回车保存" aria-label="快速记一件事" autocomplete="off">
        ${sug ? `<a class="pcap-sug" href="#/inbox" data-shell="inbox">${sug} 条建议 ›</a>` : ''}
      </form>
    </div>
  </div>`;
}

function localDay(t) {
  if (!t) return '';
  if (!/T/.test(t)) return String(t).slice(0, 10);
  const d = new Date(t);
  if (isNaN(d)) return String(t).slice(0, 10);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

// ---------- 前台（原全景页重塑：聚焦主卡 + 可折叠右侧检查器） ----------
async function vOverview() {
  const o = await get('/api/overview');
  const list = queueOf(o);
  ui.lastQueue = list;
  const idx = Math.max(0, list.findIndex((e) => e.key === ui.focus));
  const cur = list[idx] || list[0];
  if (cur) ui.focus = cur.key;
  const others = list.filter((e) => e !== cur);
  const inWait = new Set(list.map((e) => e.key));
  const nonAgent = (o.nonAgent || []).filter((t) => !inWait.has('item:' + t.id));

  const dirs = `<div class="q-list">${o.directions.map((d) => `<div class="q-item" style="cursor:default"><span class="q-item-t clip1">${esc(d.title)}</span><span class="q-item-time">${d.doing} 进行中</span><button class="xbtn" data-act="dirdel" data-id="${d.id}" data-name="${esc(d.title)}" aria-label="删除方向" title="删除">×</button></div>`).join('')}
    <form data-form="direction" class="q-item" style="gap:6px;cursor:default"><input class="inp sm" name="title" placeholder="新增目标方向…" aria-label="新增目标方向"><button class="btn sm">添加</button></form></div>`;

  const inspBtn = `<button class="btn sm ghost" data-act="toggleinsp" title="${ui.inspOpen ? '收起右侧边栏进入专注模式' : '展开右侧运行状态与边栏'}">${IC.panel}<span>${ui.inspOpen ? '专注' : '边栏'}</span></button>`;
  const topRight = `${wipTag(o.wip)}<span class="topbar-sub" ${o.unpriced ? 'title="Codex 会话无价格数据，未计入"' : ''}>本周 ${money(o.spendWeek)}</span>${inspBtn}`;

  return frame('overview', `${bar('前台', `待处理 ${list.length} · 运行中 ${o.running.length}`, topRight)}
    ${o.reviewDue ? `<a class="card infoc rowx sp nowrap" href="#/review"><span>${esc(o.reviewDue.label)}</span><span>开始回顾 ›</span></a>` : ''}
    <div class="desk${ui.inspOpen ? '' : ' solo'}">
      <section class="desk-main">
        ${seenBox(list)}
        ${cur ? heroCard(cur, idx, list.length, false) : emptyHero(o.running.length, o.inboxCounts)}
        ${others.length ? `<div class="stack" style="gap:8px">
          <div class="sec-h">
            <span class="sec-title">排队中 <span class="sec-cnt">${others.length}</span></span>
            <span class="sub"><kbd class="kbd">J</kbd> / <kbd class="kbd">K</kbd> 切换</span>
          </div>
          <div class="q-list">${others.map((e) => qRow(e, cur?.key)).join('')}</div>
        </div>` : ''}
        ${o.snoozed.length ? `<div class="sub">已延后提醒：${o.snoozed.map((e) => `<a href="#" data-act="entry" data-a="unsnooze" data-key="${esc(e.key)}" title="立即恢复至队列">${esc(splitTitle(e).t)}</a>`).join('、')}</div>` : ''}
      </section>
      ${ui.inspOpen ? `<aside class="desk-insp">
        ${captureRow('快速记一件事 (C)')}
        <div class="stack" style="gap:8px">
          <div class="sec-h"><span class="sec-title">运行中 <span class="sec-cnt">${o.running.length}</span></span></div>
          ${o.running.length ? `<div class="q-list">${o.running.map(runRow).join('')}</div>` : '<div class="card empty" style="padding:14px">当前没有运行中的 Agent。</div>'}
        </div>
        ${nonAgent.length ? `<div class="stack" style="gap:8px"><div class="sec-h"><span class="sec-title">个人待办 <span class="sec-cnt">${nonAgent.length}</span></span></div><div class="q-list">${nonAgent.map((t) => `<div class="q-item" style="cursor:default">${agentBadge('')}<span class="q-item-t clip1" title="${esc(t.next || '')}">${esc(t.title)}</span><button class="btn sm subtle hov" data-act="itemdone" data-id="${t.id}">完成</button></div>`).join('')}</div></div>` : ''}
        <div class="stack" style="gap:6px">
          ${foldBtn('moreStale', '长期未动', o.stale.length)}
          ${ui.moreStale ? `<div class="q-list">${o.stale.map((p) => `<div class="q-item"><span class="dot park"></span><a class="q-item-t clip1" href="#/project/${p.id}" title="${esc(p.stoppedAt ? '停留在：' + p.stoppedAt : '')}">${esc(p.name)}</a><span class="q-item-time">${p.days}天</span><button class="btn sm ghost hov" data-act="park" data-pid="${p.id}" data-name="${esc(p.name)}">搁置</button></div>`).join('') || '<div class="q-item"><span class="sub">暂无长期未动项目。</span></div>'}</div>` : ''}
          ${foldBtn('moreParked', '已搁置', o.parked.length)}
          ${ui.moreParked ? `<div class="q-list">${o.parked.map((p) => `<div class="q-item"><span class="dot park"></span><a class="q-item-t clip1" href="#/project/${p.id}" title="${esc(p.reason || '')}">${esc(p.name)}</a><span class="q-item-time">${esc(localDay(p.at).slice(5) || '')}</span><button class="btn sm subtle hov" data-act="resume" data-pid="${p.id}">恢复</button></div>`).join('') || '<div class="q-item"><span class="sub">暂无已搁置项目。</span></div>'}</div>` : ''}
          ${foldBtn('moreDirs', '目标方向', o.directions.length)}
          ${ui.moreDirs ? dirs : ''}
        </div>
      </aside>` : ''}
    </div>`, o);
}

// ---------- 收件箱（左右分诊台 Triage：键盘极速清空） ----------
async function vInbox() {
  const [d, st] = await Promise.all([get('/api/inbox'), get('/api/state')]);
  ui.lastInbox = d;
  ui.lastProjects = d.projects || [];
  const when = (t) => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const tab = ['capture', 'suggestion', 'idea'].includes(ui.inboxTab) ? ui.inboxTab : 'capture';
  const items = tab === 'capture' ? d.captures : tab === 'suggestion' ? d.suggestions : d.ideas;

  // 确保选中项有效（处理完上一条后自动落到下一条）
  let cur = items.find((x) => x.id === ui.inboxSel[tab]) || items[0] || null;
  ui.inboxSel[tab] = cur ? cur.id : '';

  const tabBtn = (k, label, len) => `${label}${len ? `<span class="seg-cnt">${len}</span>` : ''}`;
  const topInput = tab === 'capture'
    ? captureRow('快速记一件事，回车加入收件箱…')
    : tab === 'idea'
      ? '<form data-form="idea" class="rowx nowrap" style="gap:8px"><input id="quick-cap" class="inp" name="text" placeholder="记录一个新想法，交给 AI 评估…" aria-label="新想法" autocomplete="off"><button class="btn">加入池子</button></form>'
      : `<div class="rowx sp" style="width:100%"><span class="sub">今日已读 ${d.today.read || 0} 条消息，过滤无关 ${d.today.irrelevant || 0} 条</span><button class="btn sm" data-act="pull">立即拉取</button></div>`;

  let listHtml = '';
  let detailHtml = '';

  if (tab === 'capture') {
    listHtml = items.map((c) => `<button class="triage-row${cur && cur.id === c.id ? ' on' : ''}" data-act="insel" data-tab="capture" data-id="${c.id}">
      <div class="triage-row-title clip2">${esc(c.text)}</div>
      <div class="triage-row-meta"><span class="tag acc">${esc(c.guessLabel)}</span>${c.guessProjectName ? `<span class="tag">${esc(c.guessProjectName)}</span>` : ''}<span style="margin-left:auto">${esc(when(c.created))}</span></div>
    </button>`).join('');
    detailHtml = cur ? `<div class="triage-detail">
      <div class="rowx sp"><div class="rowx" style="gap:6px"><span class="tag acc">${esc(cur.guessLabel)}</span>${cur.guessProjectName ? `<span class="tag">${esc(cur.guessProjectName)}</span>` : ''}${cur.guessDue ? `<span class="tag">${esc(cur.guessDue)} 截止</span>` : ''}</div><span class="sub">${esc(cur.via)} · ${esc(when(cur.created))}</span></div>
      <div class="triage-body">${esc(cur.text)}</div>
      <div class="sub">建议归类仅供参考（${cur.guessBy === 'ai' ? 'AI 预判' : '规则预判'}），点击下方按钮或按数字键确认归档。</div>
      <div class="triage-acts">
        <button class="btn ${cur.guess === 'todo' ? 'pri' : ''}" data-act="file" data-id="${cur.id}" data-kind="todo" data-layer="day">加入今天 <kbd class="kbd">1</kbd></button>
        <button class="btn" data-act="file" data-id="${cur.id}" data-kind="todo" data-layer="week">移入本周 <kbd class="kbd">2</kbd></button>
        <button class="btn ${cur.guess === 'idea' ? 'pri' : ''}" data-act="file" data-id="${cur.id}" data-kind="idea">转入想法池 <kbd class="kbd">3</kbd></button>
        ${cur.guess === 'note' && cur.guessProject ? `<button class="btn pri" data-act="file" data-id="${cur.id}" data-kind="note" data-project="${cur.guessProject}">归入 ${esc(cur.guessProjectName)}</button>` : ''}
        <select class="inp selbtn" data-change="filenote" data-id="${cur.id}" aria-label="归入指定项目"><option value="">归入项目…</option>${d.projects.map((p) => `<option value="${p.id}" ${p.id === cur.guessProject && cur.guess === 'note' ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <button class="btn ghost" style="margin-left:auto" data-act="file" data-id="${cur.id}" data-kind="drop">删除</button>
      </div>
    </div>` : '<div class="card empty">收件箱已清空，没有待处理的速记。</div>';
  } else if (tab === 'suggestion') {
    listHtml = items.map((s) => `<button class="triage-row${cur && cur.id === s.id ? ' on' : ''}" data-act="insel" data-tab="suggestion" data-id="${s.id}">
      <div class="triage-row-title clip2">${esc(s.title)}</div>
      <div class="triage-row-meta">${s.urgent ? '<span class="tag p0">紧急</span>' : ''}<span class="tag ${s.cls === '知道就行' ? '' : 'p1'}">${esc(s.cls)}</span><span class="clip1">${esc(s.who || s.source || '')}</span></div>
    </button>`).join('');
    detailHtml = cur ? `<div class="triage-detail">
      <div class="rowx sp"><h2 class="h1" style="font-size:17px">${esc(cur.title)}</h2><div class="rowx nowrap" style="gap:6px">${cur.urgent ? '<span class="tag p0">紧急</span>' : ''}<span class="tag ${cur.cls === '知道就行' ? '' : 'p1'}">${esc(cur.cls)}</span></div></div>
      <dl class="kv"><dt>来源</dt><dd>${esc([cur.who, cur.source].filter(Boolean).join(' · ') || '—')}</dd><dt>原话</dt><dd><div class="quote pre said">${esc(cur.quote)}</div></dd><dt>待办事项</dt><dd><b>${esc(cur.ask)}</b>${cur.due ? ` <span class="tag">${esc(cur.due)} 截止</span>` : ''}</dd></dl>
      <div class="triage-acts">
        ${cur.cls === '知道就行'
          ? `<button class="btn pri" data-act="sug" data-a="ack" data-id="${cur.id}">已知晓 <kbd class="kbd">1</kbd></button>`
          : `<button class="btn pri" data-act="sug" data-a="accept" data-id="${cur.id}">采纳进计划 <kbd class="kbd">1</kbd></button><button class="btn" data-act="sug" data-a="ignore" data-id="${cur.id}">忽略 <kbd class="kbd">2</kbd></button>`}
        <button class="btn ghost" style="margin-left:auto" data-act="sug" data-a="mute" data-id="${cur.id}">不再提醒此类</button>
      </div>
    </div>` : '<div class="card empty">暂无新的消息建议。</div>';
  } else {
    listHtml = items.map((i) => `<button class="triage-row${cur && cur.id === i.id ? ' on' : ''}" data-act="insel" data-tab="idea" data-id="${i.id}">
      <div class="triage-row-title clip2">${esc(i.title)}</div>
      <div class="triage-row-meta"><span class="tag ${i.evalState === 'done' ? 'ok' : ''}">${i.evalState === 'done' ? '已评估' : i.evalState === 'running' ? '评估中…' : '待评估'}</span>${i.later ? `<span>延后至 ${esc(i.later.slice(5))}</span>` : ''}</div>
    </button>`).join('');
    detailHtml = cur ? `<div class="triage-detail">
      <h2 class="h1" style="font-size:17px">${esc(cur.title)}</h2>
      ${cur.text && cur.text !== cur.title ? `<div class="triage-body">${esc(cur.text)}</div>` : ''}
      ${cur.evalState === 'done'
        ? `<dl class="kv" style="grid-template-columns:72px minmax(0,1fr)"><dt>匹配方向</dt><dd>${esc(cur.direction)}</dd><dt>预估投入</dt><dd>${esc(cur.effort)}</dd><dt>不做影响</dt><dd>${esc(cur.ifNot)}</dd><dt>已有方案</dt><dd>${esc(cur.existing)}</dd></dl><div class="quote">AI 评估：${esc(cur.opinion)}</div>`
        : cur.evalState === 'running'
          ? '<div class="sub">AI 正在评估此想法…</div>'
          : `<div class="sub">${cur.evalState === 'failed' ? '评估失败：' + esc(cur.error) : '尚未评估。'} <a href="#" data-act="idea" data-a="reeval" data-id="${cur.id}">立即 AI 评估</a></div>`}
      <div class="triage-acts">
        <button class="btn pri" data-act="idea" data-a="project" data-id="${cur.id}">转为项目 <kbd class="kbd">1</kbd></button>
        <button class="btn" data-act="idea" data-a="later" data-id="${cur.id}">延后再看${cur.later ? '（至 ' + esc(cur.later.slice(5)) + '）' : ''} <kbd class="kbd">2</kbd></button>
        <button class="btn ghost" style="margin-left:auto" data-act="idea" data-a="drop" data-id="${cur.id}">放弃</button>
      </div>
    </div>` : '<div class="card empty">想法池暂无内容。</div>';
  }

  return frame('inbox', `${bar('收件箱', `共 ${d.captures.length + d.suggestions.length + d.ideas.length} 条待处理`, `<span class="sub"><kbd class="kbd">J</kbd>/<kbd class="kbd">K</kbd> 切换 · <kbd class="kbd">1</kbd><kbd class="kbd">2</kbd><kbd class="kbd">3</kbd> 快速归档</span>`)}
    <div class="triage-bar">
      ${seg([['capture', tabBtn('capture', '速记', d.captures.length)], ['suggestion', tabBtn('suggestion', '消息建议', d.suggestions.length)], ['idea', tabBtn('idea', '想法池', d.ideas.length)]], tab, 'inboxTab')}
      <div style="flex:1;max-width:440px;min-width:240px">${topInput}</div>
    </div>
    ${items.length ? `<div class="triage"><div class="triage-list">${listHtml}</div>${detailHtml}</div>` : detailHtml}`, st);
}

// ---------- 计划（已解除 720px 单栏限制，恢复左右双栏对照） ----------
const LNAME = { day: '今天', week: '本周', month: '本月', year: '今年' };
function periodText(layer, period) {
  const m = /(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(String(period || '')); if (!m) return '';
  const md = (dt) => `${dt.getMonth() + 1} 月 ${dt.getDate()} 日`;
  if (m[3]) { const a = new Date(+m[1], +m[2] - 1, +m[3]); if (layer !== 'week') return md(a); const b = new Date(a); b.setDate(a.getDate() + 6); return `${md(a)}至 ${md(b)}`; }
  return m[2] ? `${m[1]} 年 ${+m[2]} 月` : `${m[1]} 年`;
}
const certSel = (t) => `<select class="tagsel ${t.certainty === '确定' ? 'ok' : t.certainty === '待讨论' ? 'p1' : ''}" data-change="certainty" data-id="${t.id}" aria-label="确定程度" title="点一下改：确定、模糊、待讨论">${['确定', '模糊', '待讨论'].map((c) => `<option ${c === t.certainty ? 'selected' : ''}>${c}</option>`).join('')}</select>`;
const doneLooks = (t) => (t.doneLooks ? '完成标准：' + esc(t.doneLooks) : `<a href="#" data-act="donelooks" data-id="${t.id}">补充完成标准</a>`);
function planKey(t, i) {
  const meta = `${t.projectName ? `<span class="tag acc">${esc(t.projectName)}</span>` : ''}${t.due ? `<span class="tag">${esc(t.due.slice(5))} 截止</span>` : ''}${t.est ? `<span class="sub">预计 ${t.est}h</span>` : ''}`;
  return `<div class="card stack" style="gap:6px"><div class="chead"><span class="title clip2">${i + 1}. ${esc(t.title)}</span>${certSel(t)}</div>
    <div class="sub">${doneLooks(t)}</div>${meta ? `<div class="rowx" style="gap:6px">${meta}</div>` : ''}
    <div class="rowx" style="gap:8px;margin-top:4px"><button class="btn pri sm" data-act="itemdone" data-id="${t.id}">完成</button><button class="btn sm" data-act="itemkey" data-id="${t.id}" data-v="">移出重点</button><button class="btn ghost sm" data-act="itemdel" data-id="${t.id}">删除</button></div></div>`;
}
function planItem(t) {
  return `<div class="li wrap"><div class="grow" style="flex-basis:180px"><div class="rowx" style="gap:6px"><span class="wrapany">${esc(t.title)}</span>${t.projectName ? `<span class="tag acc">${esc(t.projectName)}</span>` : ''}${t.due ? `<span class="tag">${esc(t.due.slice(5))} 截止</span>` : ''}${t.est ? `<span class="sub">${t.est}h</span>` : ''}</div><div class="sub">${doneLooks(t)}</div></div>
    <span class="rowx nowrap" style="gap:6px">${certSel(t)}<button class="btn sm" data-act="itemkey" data-id="${t.id}" data-v="1">设为重点</button><button class="btn sm" data-act="itemdone" data-id="${t.id}">完成</button><button class="xbtn" data-act="itemdel" data-id="${t.id}" aria-label="删除" title="删除">×</button></span></div>`;
}
async function vPlan() {
  const [p, st] = await Promise.all([get('/api/plan?layer=' + ui.layer), get('/api/state')]);
  const L = LNAME[p.layer]; const fit = p.fit; const pt = periodText(p.layer, p.period);
  const side = `${p.upperLayer ? `<h2 class="h2">上层目标 · ${LNAME[p.upperLayer]}</h2><div class="card stack" style="gap:12px">${p.upper.map((g) => `<div><div class="rowx sp nowrap"><span class="wrapany">${esc(g.title)}</span><span class="sub num">${g.kids ? `${g.kidsDone}/${g.kids}` : g.pct + '%'}</span></div><div class="meter" role="progressbar" aria-valuenow="${g.pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${Math.max(2, g.pct)}%"></i></div></div>`).join('') || `<div class="empty">${LNAME[p.upperLayer]}暂未设定目标。<a href="#" data-act="tab" data-k="layer" data-v="${p.upperLayer}">前往设定</a></div>`}</div>` : ''}
    ${fit ? `<h2 class="h2">今日时间预算</h2><div class="card stack" style="gap:10px"><dl class="kv" style="grid-template-columns:84px minmax(0,1fr)"><dt>可用时长</dt><dd>约 ${fit.free} 小时${fit.meet ? `（已扣除 ${fit.meet}h 日程）` : ''}</dd><dt>已排事项</dt><dd>${fit.need ? `预计 ${fit.need} 小时` : '未填写预估时长'}</dd>${fit.unknown ? `<dt>未估算</dt><dd>${fit.unknown} 项</dd>` : ''}</dl>
      ${fit.need ? `<div class="quote ${fit.ok ? '' : 'warnq'}">${fit.ok ? '时间充足。' : '排期超载，建议移出一项或调整至明日。'}</div>` : ''}${fit.calendar ? '' : '<div class="sub">未连接日历，默认按 19:00 前可用时长估算。</div>'}</div>
    <h2 class="h2">今日日程</h2><div class="card list">${p.events.map((e) => `<div class="li"><span class="wrapany">${esc(e.title)}</span><span class="sub num">${esc(e.time)}</span></div>`).join('') || '<div class="li"><span class="sub">暂无日程记录。</span></div>'}</div>` : ''}`;
  return frame('plan', `${bar('计划', pt || '', seg(Object.entries(LNAME), ui.layer, 'layer'))}
    <div class="cols two">
      <section class="stack">
        <div class="rowx sp sech"><h2 class="h2">${L}重点（最多 3 项）</h2><button class="btn sm" data-act="plansuggest">AI 推荐重点</button></div>
        ${p.key.map(planKey).join('') || `<div class="card empty">暂未设定${L}重点，可从下方待安排中挑选或直接新建。</div>`}
        ${ui.planIdeas ? `<div class="card stack" style="gap:10px"><div class="sub">AI 推荐（点击“采纳”加入重点）</div>${ui.planIdeas.map((x, i) => `<div class="rowx sp nowrap"><div class="grow"><div class="wrapany">${esc(x.title)}</div><div class="sub">${esc(x.doneLooks || '')}${x.est ? ' · ' + x.est + 'h' : ''}</div></div><button class="btn sm" data-act="planaccept" data-i="${i}">采纳</button></div>`).join('') || '<div class="sub">暂无推荐。</div>'}</div>` : ''}
        ${sec('待安排', `不占用${L}重点名额`, 'margin-top:6px')}
        <div class="card list">${p.rest.map(planItem).join('') || '<div class="li"><span class="sub">暂无待安排事项。</span></div>'}</div>
        <form data-form="plan" class="card stack" style="gap:8px"><label class="sub" for="plan-title">新建${L}事项</label><div class="rowx nowrap" style="gap:8px"><input id="plan-title" class="inp" name="title" placeholder="输入事项标题…" aria-label="事项标题"><input class="inp" name="est" placeholder="小时" aria-label="预计小时" style="width:76px;flex:0 0 auto" inputmode="decimal"></div>
          <input class="inp" name="doneLooks" placeholder="完成标准（选填）" aria-label="完成标准">
          <div class="rowx" style="gap:8px"><select class="inp grow" name="project" aria-label="关联项目"><option value="">不关联项目</option>${p.projects.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>${p.upper.length ? `<select class="inp grow" name="parent" aria-label="对应上层目标"><option value="">不对应上层目标</option>${p.upper.map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join('')}</select>` : ''}<button class="btn pri">添加</button></div></form>
        ${p.unsorted.length ? `${sec('未排期', `${p.unsorted.length} 项`, 'margin-top:6px')}<div class="card list">${p.unsorted.map((t) => `<div class="li wrap"><div class="grow wrapany" style="flex-basis:160px">${esc(t.title)}</div><span class="rowx nowrap" style="gap:6px">${Object.entries(LNAME).map(([k, v]) => `<button class="btn sm" data-act="itemlayer" data-id="${t.id}" data-v="${k}">${v}</button>`).join('')}</span></div>`).join('')}</div>` : ''}
        ${p.done.length ? `${sec('已完成', `${p.done.length} 项`, 'margin-top:6px')}<div class="card list">${p.done.map((t) => `<div class="li"><div class="clip1 sub"><s>${esc(t.title)}</s></div><button class="btn sm ghost" data-act="itemreopen" data-id="${t.id}">重新打开</button></div>`).join('')}</div>` : ''}
      </section>
      ${side.trim() ? `<aside class="stack" style="position:sticky;top:calc(var(--bar-h) + 20px)">${side}</aside>` : ''}
    </div>`, st);
}

// ---------- 项目 ----------
async function vProjects() {
  const [d, st] = await Promise.all([get('/api/projects'), get('/api/state')]);
  ui.lastProjects = d.projects || [];
  const grpList = [
    ['进行中', (p) => p.status === 'active' && !p.stale, 'run'],
    ['长期未动', (p) => p.status === 'active' && p.stale, 'park'],
    ['已搁置', (p) => p.status === 'parked', 'park'],
    ['已完成 / 已放弃', (p) => p.status === 'done' || p.status === 'dropped', ''],
  ];
  if (location.hash.split('/')[2] === 'pick') {
    return frame('projects', `${bar('批量搁置项目', '<a class="btn sm ghost" data-back="1" href="#/projects">‹ 返回项目</a>', '')}${pickPark(d, st)}`, st);
  }
  return frame('projects', `${bar('项目', `${d.projects.length} 个`, `${wipTag(d.wip)}<form data-form="project" class="rowx nowrap" style="gap:6px"><input class="inp sm" name="title" placeholder="新建手动项目…" aria-label="新项目名" style="width:180px"><button class="btn sm">新建</button></form>`)}
    ${grpList.map(([name, f, dot]) => {
      const ps = d.projects.filter(f);
      return ps.length ? `<section class="stack">${sec(name, `${ps.length} 个`)}<div class="card list">${ps.map((p) => `<a class="li" href="#/project/${p.id}"><div class="clip1"><div class="rowx nowrap" style="gap:8px"><span class="clip1"><span class="dot ${p.waiting ? 'wait' : p.running ? 'run' : dot === 'run' ? '' : dot}" style="margin-right:6px"></span>${esc(p.name)}</span>${ptag(p.priority)}${p.direction ? `<span class="tag acc">${esc(p.direction)}</span>` : ''}</div><div class="sub clip1" style="margin-top:2px">${p.manual ? '无 Agent 会话' : `${p.sessions} 个会话 · ${esc(p.agents.join('、'))}`} · ${esc(p.last)}</div></div><span class="rowx nowrap" style="gap:8px">${p.waiting ? `<span class="tag p1">待处理 ${p.waiting}</span>` : ''}${p.running ? `<span class="tag ok">运行中 ${p.running}</span>` : ''}<span class="sub num">近 7 天 ${esc(p.cost7)}</span></span></a>`).join('')}</div></section>` : '';
    }).join('')}`, st);
}

function pickPark(d, st) {
  const w = d.wip; const byId = Object.fromEntries(d.projects.map((p) => [p.id, p]));
  const waitIn = new Set((st.waiting || []).map((e) => e.projectId));
  if (!ui.pick) ui.pick = w.admitted.slice(w.limit).filter((a) => !waitIn.has(a.id)).map((a) => a.id);
  const n = ui.pick.length; const left = w.doing - n; const hide = (st.waiting || []).filter((e) => ui.pick.includes(e.projectId)).length;
  return `<section class="stack">${sec(`当前进行中 ${w.doing} 个，上限 ${w.limit}`, left > w.limit ? `搁置所选 ${n} 个后仍剩 ${left} 个（超过上限）` : `搁置所选 ${n} 个后剩余 ${left} 个`)}
    <div class="card list">${w.admitted.map((a) => { const p = byId[a.id] || {}; return `<label class="li click rowx nowrap" style="gap:12px"><input class="sm-check" type="checkbox" data-change="pick" data-id="${esc(a.id)}" ${ui.pick.includes(a.id) ? 'checked' : ''} aria-label="搁置 ${esc(a.name)}"><div class="grow clip1"><div class="rowx nowrap" style="gap:8px"><span class="clip1">${esc(a.name)}</span>${ptag(a.priority)}</div><div class="sub clip1">${esc(p.last || '')}${p.sessions ? ` · ${p.sessions} 个会话` : ''}</div></div>${(() => { const wn = (st.waiting || []).filter((e) => e.projectId === a.id).length; return wn ? `<span class="tag p1">待处理 ${wn}</span>` : ''; })()}</label>`; }).join('')}</div>
    <div class="rowx" style="gap:8px;justify-content:flex-end"><a class="btn ghost" href="#/projects">取消</a><button class="btn pri" data-act="parkmany" ${n ? '' : 'disabled'}>搁置所选 ${n} 个</button></div>
    <div class="sub">搁置的项目不再计入并行上限，随时可在项目页恢复。${hide ? `所选项目中包含 ${hide} 条待处理事项，搁置后会暂时移出队列。` : ''}</div></section>`;
}

async function vProject(id) {
  const [p, st] = await Promise.all([get('/api/project/' + id), get('/api/state')]);
  if (p.error) return frame('projects', `<div class="card">${esc(p.error)} <a href="#/projects">回项目列表</a></div>`, st);
  const D = `data-pid="${p.id}" data-name="${esc(p.name)}"`;
  const dirs = (await get('/api/directions')).directions;
  const sLabel = p.status === 'parked' ? '已搁置' : p.status === 'done' ? '已完成' : p.status === 'dropped' ? '已放弃' : p.stuck ? '待处理' : p.stale ? '长期未动' : '进行中';
  const sCls = p.status !== 'active' ? '' : p.stuck ? 'p1' : p.stale ? '' : 'ok';
  const tl = cut(p.timeline, 'moreTl', 8);
  const pacts = `${p.status === 'active' ? `${p.stuck ? `<button class="btn pri sm" data-act="open" data-key="${esc(p.stuck.key)}">去处理</button>` : ''}${menuBtn('proj:' + p.id, `<button role="menuitem" data-act="park" ${D}>搁置项目</button><button role="menuitem" data-act="pdone" ${D}>标记完成</button><button role="menuitem" data-act="drop" ${D} class="danger">放弃项目</button><button role="menuitem" data-act="reveal" data-file="${esc(p.file)}">在访达显示文件</button>`)}` : `<button class="btn pri sm" data-act="resume" ${D}>恢复项目</button>${menuBtn('proj:' + p.id, `<button role="menuitem" data-act="reveal" data-file="${esc(p.file)}">在访达显示文件</button>`)}`}`;
  return frame('projects', `${bar(esc(p.name), '<a class="btn sm ghost" data-back="1" href="#/projects">‹ 所有项目</a>', `<span class="rowx nowrap" style="gap:8px">${pacts}</span>`)}
    <div class="stack" style="gap:6px">
      <div class="rowx" style="gap:8px">
        <select class="tagsel ${p.priority === 'P0' ? 'p0' : p.priority === 'P1' ? 'p1' : ''}" data-change="priority" ${D} aria-label="优先级">${['', 'P0', 'P1', 'P2', 'P3'].map((x) => `<option value="${x}" ${x === p.priority ? 'selected' : ''}>${x || '未定优先级'}</option>`).join('')}</select>
        <select class="tagsel ${p.direction ? 'acc' : ''}" data-change="pdirection" ${D} aria-label="方向"><option value="">未归属方向</option>${dirs.map((d) => `<option ${d.title === p.direction ? 'selected' : ''}>${esc(d.title)}</option>`).join('')}</select>
        <span class="tag ${sCls}">${sLabel}</span>
      </div>
      <div class="sub wrapany">${esc(p.root || '没有绑定文件夹')}${p.manual ? '' : ` · ${p.worktrees.length > 1 ? `${p.worktrees.length} 个工作区和 ` : ''}${esc(p.agents.join('、'))} 的会话合并在这里`}${p.lastText ? ' · 最后动静 ' + esc(p.lastText) : ''}</div>
    </div>
    ${p.status === 'parked' ? `<div class="card infoc">搁置于 ${esc(localDay(p.parkedAt))}。${p.parkReason ? '原因：' + esc(p.parkReason) : ''}</div>` : ''}
    <div class="cols two">
      <section class="stack">
        <h2 class="h2">当前待处理</h2>
        ${seenBox(p.stuck ? [p.stuck] : [])}<div class="card stack" style="gap:10px">${p.stuck ? `<div class="title wrapany">${esc(p.stuck.need || p.stuck.title)}</div>${ctxLine({ key: p.stuck.key, card: p.stuck })}<div class="sub">${esc(splitTitle(p.stuck).t)} · ${esc(ago(entryTs(p.stuck)) || '等待 ' + p.stuck.waited)}</div>${ui.openInfo && ui.openInfo.key === p.stuck.key ? openBox() : ''}<div><button class="btn sm" data-act="entry" data-a="done" data-key="${esc(p.stuck.key)}">挂起这一件</button></div>` : `<div class="empty">${p.week.running ? 'Agent 正在后台运行。' : '当前没有待处理会话。'}</div>`}</div>
        <h2 class="h2">下一步计划</h2>
        <form data-form="pnext" ${D} class="card stack" style="gap:8px"><label class="sub" for="next">下次继续时优先做什么</label><div class="rowx nowrap" style="gap:8px"><input id="next" class="inp" name="next" value="${esc(p.next)}" placeholder="写下恢复此项目时的第一步…"><button class="btn">保存</button></div></form>
        ${sec('会话时间线', p.timeline.length ? `${p.timeline.length} 个会话` : '')}
        <div class="card list">${tl.map((s) => `<div class="li tl"><div class="grow"><div class="clip1"><span class="dot ${s.state === 'running' ? 'run' : s.state === 'waiting' ? 'wait' : s.state === 'closed' ? '' : 'park'}" style="margin-right:6px"></span>${esc(s.title)}</div><div class="sub clip1">${s.need ? '待确认：' + esc(s.need) : esc(s.did || '')}</div></div>
          <span class="rowx nowrap" style="gap:8px;flex:0 0 auto"><span class="sub tr num">${esc(s.agent)}${s.worktree ? ' · ' + esc(s.worktree) : ''}${s.subagents ? ` · ${s.subagents} 子 Agent` : ''}<br>${esc(s.when)} · ${esc(s.stateLabel)} · ${s.unpriced ? '无价格' : esc(s.cost)}</span>${s.state !== 'closed' ? `<button class="btn sm" data-act="open" data-key="${esc(s.key)}">去处理</button>` : ''}</span></div>`).join('') || '<div class="li"><span class="sub">此项目暂无 Agent 会话。</span></div>'}${moreRow(p.timeline, 'moreTl', 8)}</div>
      </section>
      <section class="stack">
        <h2 class="h2">关联事项</h2>
        <div class="card list">${p.related.map((r) => `<div class="li"><span class="clip1">${esc(r.title)}</span><span class="tag">${esc(r.tag)}</span></div>`).join('') || '<div class="li"><span class="sub">计划与收件箱中暂无关联事项。</span></div>'}</div>
        <h2 class="h2">近 7 天投入</h2>
        <div class="card stack" style="gap:10px"><dl class="kv" style="grid-template-columns:84px minmax(0,1fr)"><dt>会话数</dt><dd>${p.week.sessions} 个</dd><dt>运行中</dt><dd>${p.week.running} 个</dd><dt>费用</dt><dd>${esc(p.week.cost)}（累计 ${esc(p.week.costAll)}）</dd><dt>等待耗时</dt><dd>${esc(p.week.youWait)}</dd><dt>待审耗时</dt><dd>${esc(p.week.itWaits)}</dd></dl>${p.week.unpriced ? '<div class="sub">Codex 会话无价格数据，未计入费用。</div>' : ''}</div>
        <h2 class="h2">项目动态记录</h2>
        <div class="card list">${p.log.map((l) => `<div class="li"><span class="wrapany">${esc(l)}</span></div>`).join('') || '<div class="li"><span class="sub">暂无记录。</span></div>'}
          <form data-form="pnote" ${D} class="li" style="gap:8px"><input class="inp sm" name="text" placeholder="添加一条备注…" aria-label="添加一条备注"><button class="btn sm">添加</button></form></div>
      </section>
    </div>`, st);
}

// ---------- 回顾（已恢复左右双栏对照） ----------
const RNAME = { daily: '每日回顾', weekly: '周回顾', monthly: '月回顾' };
async function vReview() {
  const [r, st] = await Promise.all([get('/api/review?kind=' + ui.rkind), get('/api/state')]);
  const step = r.steps[r.step] || r.steps[0];
  const s = r.stats; const isLook = step.endsWith('回看');
  const lookKV = `<dl class="kv" style="grid-template-columns:84px minmax(0,1fr)"><dt>会话</dt><dd>${s.sessions} 个，涉及 ${s.projects} 个项目</dd><dt>切换</dt><dd>项目间切换 ${s.switches} 次（上期 ${r.prev.switches} 次）</dd><dt>Agent 运行</dt><dd>${esc(s.agentText)}</dd><dt>花费</dt><dd>${esc(s.costText)}（上期 ${esc(r.prev.cost)}）</dd><dt>它等你</dt><dd>平均 ${esc(s.waitAvgText)}</dd>${s.done.length ? `<dt>做完的事</dt><dd>${s.done.map(esc).join('；')}</dd>` : ''}</dl>`;
  const topList = s.top.length ? `<div class="card list">${s.top.map((t) => `<div class="li"><span class="clip1">${esc(t.name)}</span><span class="sub num">${esc(t.time)} · ${esc(t.cost)} · ${t.turns} 轮</span></div>`).join('')}</div>` : '<div class="card empty">这段时间没有会话。</div>';
  const notes = Array.isArray(r.notes) ? r.notes : null;
  const aiBox = `<div class="rowx sp sech"><h2 class="h2">AI 注意到的</h2><button class="btn sm" data-act="rnotes">${r.notes ? '重新看一遍' : '让 AI 看一遍'}</button></div>
    ${notes ? cut(notes, 'moreNotes', 3).map((n) => `<div class="card wrapany">${esc(n)}</div>`).join('') + (notes.length > 3 ? `<div class="card list">${moreRow(notes, 'moreNotes', 3, '条')}</div>` : '') : r.notes && r.notes.error ? `<div class="card sub">AI 没给出来：${esc(r.notes.error)}</div>` : '<div class="card empty">点右上角让 AI 看一遍这段时间的数据。</div>'}`;
  const pendStale = r.stale.filter((p) => !r.decisions[p.id]);
  const first = pendStale[0]; const restStale = pendStale.slice(1); const nDec = Object.keys(r.decisions).length;
  const decideBtns = (p, big) => ['继续', '停放', '放弃'].map((x) => `<button class="btn ${big ? (x === '停放' ? 'pri' : x === '放弃' ? 'ghost' : '') : 'sm' + (x === '放弃' ? ' ghost' : '')}" data-act="rdecide" data-pid="${p.id}" data-name="${esc(p.name)}" data-d="${x}">${x}</button>`).join('');
  const staleBox = `<h2 class="h2">${pendStale.length ? `这 ${pendStale.length} 个项目超过 ${r.staleDays} 天没动，逐个决定` : `超过 ${r.staleDays} 天没动的项目`}</h2>
    ${first ? `<div class="card stack" style="gap:12px;padding:20px"><div class="chead"><a class="title clip2" href="#/project/${first.id}">${esc(first.name)}</a><span class="sub num">第 ${nDec + 1} / ${nDec + pendStale.length} 个</span></div>
      <dl class="kv" style="grid-template-columns:76px minmax(0,1fr)"><dt>停在</dt><dd>${esc(first.stoppedAt || '没有记下来')}</dd><dt>已投入</dt><dd>${first.sessions ? first.sessions + ' 个会话，' : ''}${money(first.cost)}</dd><dt>对上方向</dt><dd>${esc(first.direction || '未归属')}</dd><dt>没动</dt><dd>${first.days} 天</dd></dl>
      <div class="rowx" style="gap:8px">${decideBtns(first, true)}</div></div>` : '<div class="card empty">都处理完了。</div>'}
    ${cut(restStale, 'moreRStale', 5).map((p, i) => `<div class="card rowx sp nowrap"><span class="clip1"><span class="dot park" style="margin-right:6px"></span><a href="#/project/${p.id}">${esc(p.name)}</a> <span class="sub">${i === 0 ? '下一个 · ' : ''}${p.days} 天没动</span></span><span class="rowx nowrap" style="gap:6px">${decideBtns(p, false)}</span></div>`).join('')}
    ${restStale.length > 5 ? `<div class="card list">${moreRow(restStale, 'moreRStale', 5)}</div>` : ''}`;
  const map = {
    '清收件箱': `<h2 class="h2">清空收件箱</h2><div class="card stack"><dl class="kv" style="grid-template-columns:84px minmax(0,1fr)"><dt>我记的</dt><dd>${r.inbox.capture} 条</dd><dt>AI 建议</dt><dd>${r.inbox.suggestion} 条</dd><dt>想法</dt><dd>${r.inbox.idea} 个</dd></dl><div><a class="btn pri" href="#/inbox">去收件箱清掉</a></div></div>`,
    '清想法池': `<h2 class="h2">清想法池</h2><div class="card stack"><div>池子里有 ${r.inbox.idea} 个想法。每个定一下：变成项目、再放放、不做。</div><div><a class="btn pri" href="#/inbox" data-act="tab" data-k="inboxTab" data-v="idea" data-go="#/inbox">去想法池</a></div></div>`,
    '处理久未动': staleBox,
    '方向还对吗': `<h2 class="h2">方向还对吗</h2><div class="card stack"><div>看一眼上个月的投入是不是落在你写的方向上。方向在前台侧栏里改。</div><div><a class="btn pri" href="#/overview">去前台看方向</a></div></div>`,
  };
  const planStep = { '定今天三件': 'day', '定本周三件': 'week', '定本月目标': 'month' }[step];
  const body = isLook ? `<h2 class="h2">${esc(r.period.name)}回看 <span class="sub">${esc(r.period.label)}</span></h2><div class="card">${lookKV}</div>${sec('时间花在哪些项目上', s.top.length ? `${s.top.length} 个` : '')}${topList}`
    : planStep ? `<h2 class="h2">${esc(step)}</h2><div class="card stack"><div>${wipTag(r.wip)}</div><div>去计划页定好，再回来点“做完这次回顾”。</div><div><a class="btn pri" href="#/plan" data-act="tab" data-k="layer" data-v="${planStep}" data-go="#/plan">去计划页定</a></div></div>
      <h2 class="h2">想留一句话给自己吗</h2><div class="card stack"><label class="sub" for="rtext">选填，会写进这次回顾的文件里。</label><textarea id="rtext" class="inp" data-blur="rtext" placeholder="比如：这周别再开新项目">${esc(r.text)}</textarea><div class="rowx"><button class="btn pri" data-act="rfinish">做完这次回顾</button>${r.done ? '<span class="tag ok">这次已经做完</span>' : ''}</div></div>` : map[step] || '';
  return frame('review', `${bar(RNAME[ui.rkind] || '回顾', `共 ${r.steps.length} 步 · ${esc(r.schedule)}${r.done ? ' · 已做完' : ''}`, seg([['daily', '每日'], ['weekly', '每周'], ['monthly', '每月']], ui.rkind, 'rkind'))}
    <div class="card rsteps">${r.steps.map((x, i) => `<button class="rstep${i === r.step ? ' on' : ''}" data-act="rstep" data-i="${i}" ${i === r.step ? 'aria-current="step"' : ''}><span class="lamp ${i === r.step ? 'wait' : i < r.step || r.done ? 'run' : ''}"></span><span>${i + 1}. ${esc(x)}</span></button>`).join('')}</div>
    <div class="cols two">
      <section class="stack">${body}
        <div class="rowx sp">${r.step > 0 ? `<button class="btn ghost" data-act="rstep" data-i="${r.step - 1}">← 上一步</button>` : '<span></span>'}${r.step < r.steps.length - 1 ? `<button class="btn" data-act="rstep" data-i="${r.step + 1}">${isLook ? '下一步 →' : '跳过这一步 →'}</button>` : ''}</div></section>
      <section class="stack">${isLook ? '' : `<h2 class="h2">${esc(r.period.name)}回看 <span class="sub">${esc(r.period.label)}</span></h2><div class="card">${lookKV}</div>`}
        ${aiBox}
        ${r.past.length ? `<h2 class="h2">以前的${esc(r.label)}回顾</h2><div class="card list">${r.past.map((x) => `<div class="li"><span class="clip1">${esc(x.title)}</span><span class="sub num">${esc(x.created)}</span></div>`).join('')}</div>` : ''}</section>
    </div>`, st);
}

// ---------- 分组卡辅助 ----------
const grp = (t, rows, meta = '') => `<section class="grp">${t ? `<div class="grp-t"><h2>${t}</h2>${meta ? `<span>${meta}</span>` : ''}</div>` : ''}<div class="grp-c">${rows}</div></section>`;
const rw = (label, right = '', desc = '', cls = '') => `<div class="r${cls ? ' ' + cls : ''}"><div class="r-l">${label}${desc ? `<div class="r-d">${desc}</div>` : ''}</div>${right ? `<div class="r-c">${right}</div>` : ''}</div>`;
const rf = (id, label, input) => `<div class="r r--f"><label class="r-k" for="${id}">${label}</label><div class="r-in">${input}</div></div>`;
const rs = (id, label, input) => `<div class="r r--s"><label class="r-k" for="${id}">${label}</label>${input}</div>`;

// ---------- 对话（独立页 + 全局右侧抽屉共用） ----------
function chatLogHtml(c) {
  const turns = (c.turns || []).slice(-12);
  const log = turns.map((t, i) => `<div class="msg msg--me"><div class="msg-b">${esc(t.q)}</div></div>
    <div class="msg msg--ai"><div class="msg-b"><div class="pre">${esc(t.a)}</div>${t.actions && t.actions.length ? `<div class="msg-acts">${t.actions.map((a, j) => `<button class="btn sm ${j === 0 ? 'pri' : ''}" data-act="chatact" data-t="${c.turns.length - turns.length + i}" data-j="${j}">${esc(a.label)}</button>`).join('')}</div>` : ''}</div></div>`).join('');
  const wait = ui.chatWait ? `<div class="msg msg--me"><div class="msg-b">${esc(ui.chatWait)}</div></div><div class="msg msg--ai"><div class="msg-b sub">在想…</div></div>` : '';
  return { turns, log, wait, empty: !turns.length && !ui.chatWait };
}

async function vChat() {
  const [c, st] = await Promise.all([get('/api/chat'), get('/api/state')]);
  ui.chats = c.turns;
  ui.aiCache = c;
  const off = !c.ai.enabled;
  const { log, wait, empty } = chatLogHtml(c);
  const sugg = grp(empty ? '可以这样问' : '', c.suggested.map((q) => `<button class="r r--go" data-act="chatq" data-q="${esc(q)}"><span class="r-l">${esc(q)}</span></button>`).join(''));
  return frame('chat', `${bar('问 AI', '只读会话和项目，不会擅自动手')}<div class="chat">
    ${empty ? `<div class="chat-empty"><div class="chat-empty-t">${off ? '内置 AI 现在关着' : '问问你手上的事'}</div><div class="sub">${off ? '去设置里打开“用内置 AI”。' : '它只读你的会话和项目，要改什么会在回答下面给你按钮。'}</div></div>` : `<div class="chat-log">${log}${wait}</div>`}
    ${empty || !ui.chatWait ? sugg : ''}
    <form data-form="chat" class="chat-dock"><input class="inp" name="q" placeholder="问项目进度、优先级，或让它帮你记一件事…" aria-label="向 AI 提问" autocomplete="off" ${ui.chatWait || off ? 'disabled' : ''}><button class="btn pri" ${ui.chatWait || off ? 'disabled' : ''}>问</button></form>
  </div>`, st);
}

// 右侧滑出 AI 抽屉 (⌘J)
async function renderAiDrawer() {
  const scrim = document.getElementById('ai-scrim');
  const el = document.getElementById('ai-drawer');
  scrim.classList.toggle('on', ui.aiDrawer);
  el.classList.toggle('on', ui.aiDrawer);
  if (!ui.aiDrawer) return;
  const c = ui.aiCache || await get('/api/chat');
  ui.aiCache = c;
  ui.chats = c.turns;
  const off = !c.ai.enabled;
  const { log, wait, empty } = chatLogHtml(c);
  el.innerHTML = `<div class="ai-drawer-head">
      <span class="h2">问 AI</span>
      <div class="rowx nowrap" style="gap:6px"><a class="btn sm ghost" href="#/chat" data-act="closeai">全屏打开</a><button class="xbtn" data-act="closeai" aria-label="关闭">×</button></div>
    </div>
    <div class="ai-drawer-body">
      ${empty ? `<div class="sub" style="padding:12px 2px">${off ? '内置 AI 现在关着，去设置里打开。' : '随时问进度、优先级，不打断当前页面：'}</div>${grp('', c.suggested.map((q) => `<button class="r r--go" data-act="chatq" data-q="${esc(q)}"><span class="r-l">${esc(q)}</span></button>`).join(''))}` : `<div class="chat-log">${log}${wait}</div>`}
    </div>
    <form data-form="chat" class="ai-drawer-foot">
      <input id="ai-drawer-inp" class="inp" name="q" placeholder="问手上的事，回车发送…" autocomplete="off" ${ui.chatWait || off ? 'disabled' : ''}>
      <button class="btn pri" ${ui.chatWait || off ? 'disabled' : ''}>问</button>
    </form>`;
  const body = el.querySelector('.ai-drawer-body');
  if (body) body.scrollTop = body.scrollHeight;
  const inp = el.querySelector('#ai-drawer-inp');
  if (inp && !off && !ui.chatWait) inp.focus();
}

// ---------- 设置（含外观切换 + 菜单栏状态 / 飞书汇总入口） ----------
async function vSettings() {
  const [d, st] = await Promise.all([get('/api/settings'), get('/api/state')]);
  const s = d.settings; const f = s.feishu;
  const sw = (path, v, label) => `<input class="sw" type="checkbox" data-change="set" data-path="${path}" ${v ? 'checked' : ''} aria-label="${esc(label)}">`;
  const swr = (path, v, label, desc = '') => rw(label, sw(path, v, label), desc);
  const srcKey = { claude: 'claude', codex: 'codex', antigravity: 'antigravity', doubao: 'doubao', opencode: 'opencode', cursor: 'cursor', wechat: 'wechat', flash: 'flash', baize: 'baize', feishu: 'feishuMessages', calendar: 'feishuCalendar' };
  const oa = s.ai.format === 'openai';
  const small = (id, attrs, w = 88) => `<input id="${id}" class="inp r-num" style="width:${w}px" ${attrs}>`;
  const numr = (id, label, attrs, w) => `<div class="r"><label class="r-l" for="${id}">${label}</label><div class="r-c">${small(id, attrs, w)}</div></div>`;
  const srcRow = (x) => `<div class="r r--src">${AGENTS.some(([re]) => re.test(x.id) || re.test(x.name)) ? agentBadge(x.name) : `<span class="ab ab-item" aria-hidden="true">${esc(x.name.slice(0, 1))}</span>`}
    <div class="r-l">${esc(x.name)}<div class="r-d">${esc(x.reads)}${x.note ? ' · ' + esc(x.note) : ''}</div></div>
    <div class="r-c"><span class="tag clipt ${x.ok ? 'ok' : /关/.test(x.tag) ? '' : 'p1'}" title="${esc(x.tag)}">${esc(x.tag)}</span>${sw('sources.' + srcKey[x.id], s.sources[srcKey[x.id]], '启用 ' + x.name)}</div></div>`;
  const listRows = (arr, label, act, btn) => arr.map((m) => rw(`<span class="wrapany">${esc(m[label])}</span>`, `<button class="btn sm" data-act="${act}" data-id="${m.id}">${btn}</button>`)).join('');
  const mark = { unknown: ['还没实测', ''], no: ['实测不会', 'ok'], yes: ['实测会', 'p1'] }[f.readMarksRead];
  const dis = f.consent ? '' : 'disabled';

  const body = [
    grp('外观与视图',
      rw('主题外观', `<span class="sm-segment" role="radiogroup">${[['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([v, l]) => `<button class="sm-btn" role="radio" aria-checked="${ui.theme === v}" aria-pressed="${ui.theme === v}" data-act="settheme" data-v="${v}">${l}</button>`).join('')}</span>`, '默认跟随 macOS 系统深浅色自动切换')
      + `<a class="r r--go" href="#/menubar"><div class="r-l">菜单栏图标状态说明<div class="r-d">查看踏云图标四种状态的颜色与触发条件</div></div></a>`
      + `<a class="r r--go" href="#/digest"><div class="r-l">飞书每日汇总预览<div class="r-d">查看每日推送的内容样式并试发</div></div></a>`
    ),
    grp('信源', d.sources.map(srcRow).join('') + rf('doubao-ssh', '豆包远程主机', `<input id="doubao-ssh" class="inp" data-blur="doubaossh" value="${esc((s.doubao?.ssh || []).join(', '))}" placeholder="~/.ssh/config 里的别名，逗号分开">`), `${d.sessions} 个会话 · ${d.projects} 个项目`),
    grp('内置 AI', swr('ai.enabled', s.ai.enabled, '启用内置 AI', '统一负责摘要、归类与回顾分析，只读无副作用，不进入队列。')
      + rw('接口格式', `<span class="sm-segment" role="radiogroup">${[['anthropic', 'Anthropic'], ['openai', 'OpenAI 兼容']].map(([v, l]) => `<button class="sm-btn" role="radio" aria-checked="${oa === (v === 'openai')}" aria-pressed="${oa === (v === 'openai')}" data-act="aiformat" data-v="${v}">${l}</button>`).join('')}</span>`)
      + rf('ab', '接口地址', `<input id="ab" class="inp" data-blur="aistr" data-k="baseUrl" value="${esc(s.ai.baseUrl || '')}" placeholder="${oa ? '例如 https://api.deepseek.com/v1' : `留空默认使用本机 ${esc(s.ai.bin)} 配置`}" inputmode="url" autocomplete="off" spellcheck="false">`)
      + rf('ak', 'API Key', `<input id="ak" class="inp" type="password" data-blur="aistr" data-k="apiKey" value="" placeholder="${s.ai.apiKeyTail ? `已保存（尾号 ${esc(s.ai.apiKeyTail)}）` : oa ? 'sk- 开头' : '留空使用本机配置'}" autocomplete="off" spellcheck="false">`)
      + rf('am', '模型 ID', `<input id="am" class="inp" data-blur="aistr" data-k="model" value="${esc(s.ai.model)}" placeholder="${oa ? '例如 deepseek-chat' : '例如 sonnet'}" autocomplete="off" spellcheck="false">`)
      + rw('本月用量', `<span class="r-v">${d.ai.monthCalls} 次${d.ai.monthCost ? `，约 $${d.ai.monthCost.toFixed(2)}` : ''}</span>`, d.ai.lastError ? '上次错误：' + esc(d.ai.lastError) : '')
      + `<div class="r r--a"><button class="btn" data-act="aitest">测试连接</button>${s.ai.apiKeyTail ? '<button class="btn ghost" data-act="aiclearkey">清除 Key</button>' : ''}</div>`),
    grp('AI 数据授权范围', swr('sendToAI.sessions', s.sendToAI.sessions, 'Agent 会话末尾片段', '用于生成续接摘要') + swr('sendToAI.feishu', s.sendToAI.feishu, '飞书群消息') + swr('sendToAI.wechat', s.sendToAI.wechat, '微信助手摘要') + swr('sendToAI.flash', s.sendToAI.flash, '闪念速记')),
    grp('消息过滤规则', [['keyGroups', '重点群聊', '群名关键词，逗号分隔'], ['keyPeople', '重点联系人', '姓名，逗号分隔'], ['blockGroups', '屏蔽群聊', '这些群的消息直接忽略，不送交 AI']].map(([k, l, ph]) => rf('f-' + k, l, `<input id="f-${k}" class="inp" data-blur="filter" data-k="${k}" value="${esc(s.filter[k])}" placeholder="${ph}">`)).join('')
      + rs('f-urgent', '紧急判定规则（自然语言）', `<textarea id="f-urgent" class="inp" data-blur="filter" data-k="urgentRule" placeholder="例如：老板直接 @ 我；线上故障告警">${esc(s.filter.urgentRule)}</textarea>`)),
    grp('AI 偏好纠正', listRows(s.nudges, 'text', 'dropnudge', '删除') + `<form data-form="nudge" class="r r--f"><span class="r-k">新增规则</span><div class="r-in r-in--btn"><input class="inp" name="text" placeholder="例如：周报提醒无需通知" aria-label="新增纠正规则"><button class="btn">添加</button></div></form>`),
    s.muted.length ? grp('已屏蔽的提醒类别', listRows(s.muted, 'label', 'unmute', '恢复')) : '',
    grp('节奏与上限', numr('wip', '并行项目上限', `type="number" min="1" max="9" data-blur="num" data-k="wipLimit" value="${s.wipLimit}"`)
      + numr('stale', '长期未动判定天数', `type="number" min="1" max="60" data-blur="num" data-k="staleDays" value="${s.staleDays}"`)
      + numr('d1', '每日回顾时间', `data-blur="str" data-k="dailyReview" value="${esc(s.dailyReview)}"`)
      + numr('d2', '每周回顾时间', `data-blur="str" data-k="weeklyReview" value="${esc(s.weeklyReview)}"`, 120)
      + numr('hk', '全局速记快捷键', `data-blur="str" data-k="hotkey" value="${esc(s.hotkey)}"`, 160)),
    grp('飞书推送', swr('push.enabled', s.push.enabled, '开启飞书汇总与 P0 提醒', '仅发送给你本人，其他人不可见。')
      + numr('pd', '每日汇总时间', `data-blur="pushstr" data-k="daily" value="${esc(s.push.daily)}"`)
      + rf('pu', '接收人 ID', `<input id="pu" class="inp" data-blur="pushstr" data-k="userId" value="${esc(s.push.userId)}" placeholder="个人飞书 open_id（ou_ 开头）">`)
      + `<div class="r r--a"><a class="btn" href="#/digest">预览推送内容</a><button class="btn" data-act="pushdry">模拟发送（仅预览）</button></div>`),
    grp('飞书群读取', (f.consent ? '' : rw('尚未授权读取飞书消息', '<button class="btn pri" data-act="fsconsent">授权只读访问</button>', '授权后仅读取你在下方指定的群聊。'))
      + rs('fschats', '监听群列表（每行一个：群 ID|群名）', `<textarea id="fschats" class="inp" data-blur="fschats" placeholder="oc_xxx|项目群" ${dis}>${esc(f.chats.join('\n'))}</textarea>${f.consent ? `<div class="r-tail"><button class="btn sm" data-act="fslist">获取群列表</button><span id="fslist" class="sub"></span></div>` : ''}`)
      + rw('已读状态检测', `<span class="tag ${mark[1]}">${mark[0]}</span>`, f.readMarksRead === 'unknown' ? '完成检测前不会自动读取任何群聊。' : '')
      + (f.readMarksRead === 'yes' ? swr('feishu.readAnyway', f.readAnyway, '标已读仍继续读取', '注意：群内未读红点会被消除') : '')
      + `<div class="r r--f"><label class="r-k" for="fstest">测试群 ID</label><div class="r-in r-in--btn"><input class="inp" id="fstest" placeholder="填入一个带未读的非重要群 ID" value="${esc(f.testChat)}" ${dis}><button class="btn" data-act="fstest" ${dis}>开始测试</button></div></div>`
      + rw('检测结果确认', '<button class="btn sm" data-act="fsresult" data-v="no">未标已读（红点保留）</button><button class="btn sm" data-act="fsresult" data-v="yes">已标已读（红点消失）</button>')),
    grp('手机访问', swr('lan', s.lan, '允许同一局域网手机打开', '改完重启服务，地址含口令勿外传。')
      + (d.lan.map((u) => rw(`<span class="mono">${esc(u)}</span>`, `<button class="btn sm" data-act="copy" data-text="${esc(u)}">复制</button>`)).join('') || rw('<span class="sub">没找到局域网地址</span>'))),
    grp('数据', rw('数据文件夹', `<button class="btn sm" data-act="reveal" data-file="${esc(d.data)}" data-folder="1">在访达打开</button>`, `<span class="mono">${esc(d.data)}</span>`)),
    grp('谛听绝不会碰的', d.untouched.map((x) => rw(`<span class="wrapany">${esc(x)}</span>`, '', '', 'r--plain')).join('')),
  ].join('');
  return frame('settings', `${bar('设置')}${body}`, st);
}

// ---------- 菜单栏状态 & 飞书汇总预览 & 速记小窗 ----------
async function vMenubar() {
  const st = await get('/api/state'); const m = st.menubar;
  const rows = [['idle', '0', '没有事在等你', '灰色，数字为 0。继续做手上的事。'], ['wait', '2', '有事在等，不急', '蓝色，数字是等你的件数。不弹窗，不响。'], ['over', '4', '在做的项目超过上限', '琥珀色。提醒你先停放或放弃一个。'], ['p0', '1 !', '最要紧的项目卡住了', '红色加叹号。唯一会即时推送到手机的情况。']];
  return frame('menubar', `${bar('菜单栏状态', '<a class="btn sm ghost" data-back="1" href="#/settings">‹ 返回设置</a>')}
    <div class="sub">踏云图标旁的数字表示等待处理的件数，颜色区分四种状态。</div>
    <div class="stack" style="gap:10px">
      ${rows.map(([k, n, t, l]) => `<div class="card rowx nowrap" style="padding:14px 16px"><span class="mi ${k}"><img src="/icons/diting-64.png" width="22" height="22" alt="">${m.state === k ? esc(m.title) : n}</span><div class="grow"><div class="h2">${t}</div><div class="sub">${l}</div></div>${m.state === k ? '<span class="tag acc">当前</span>' : ''}</div>`).join('')}
      <div class="sub">现在：${esc(m.label)} · 在做 ${st.wip.doing}/${st.wip.limit} · 在跑 ${st.running.length} 个。</div>
    </div>`, st);
}

async function vDigest() {
  const [d, st] = await Promise.all([get('/api/digest'), get('/api/state')]);
  return frame('digest', `${bar('飞书每日汇总', '<a class="btn sm ghost" data-back="1" href="#/settings">‹ 返回设置</a>')}
    <div class="sub">${d.push.enabled ? `每天 ${esc(d.push.daily)} 发到你的飞书。` : '推送现在关着，下面是打开后会发的内容。'}</div>
    <div class="stack" style="max-width:460px">
      <div class="card stack" style="gap:14px;padding:20px"><div class="title">今天先做这三件</div>
        ${d.fromPlan ? '' : '<div class="sub" style="margin-top:-8px">计划里没定，按等你最久的排。</div>'}
        <div class="stack" style="gap:8px">${d.three.map((t, i) => `<div><div class="chead"><span class="clip2">${i + 1}. ${esc(t.title)}</span>${t.tag ? `<span class="tag ${t.tag === 'P0' ? 'p0' : t.tag === 'P1' ? 'p1' : ''}">${esc(t.tag)}</span>` : ''}</div>${t.detail ? `<div class="sub clip2">${esc(t.detail)}</div>` : ''}</div>`).join('') || '<div class="sub">今天还没定。</div>'}</div>
        <div class="hr"></div>
        <dl class="kv" style="grid-template-columns:80px minmax(0,1fr)"><dt>等你</dt><dd>${d.waiting} 件</dd><dt>在跑</dt><dd>${d.running} 个</dd><dt>在做</dt><dd>${d.doing} / 上限 ${d.limit}</dd><dt>AI 建议</dt><dd>${d.suggestions} 条</dd><dt>未归类</dt><dd>${d.captures} 条</dd><dt>久未动</dt><dd>${d.stale} 个</dd></dl>
      </div>
      ${d.p0.map((p) => `<div class="card badc stack" style="gap:6px"><div class="chead"><b>最要紧的卡住了：${esc(p.title)}</b><span class="tag p0">即时</span></div><div>等了 ${esc(p.waited)}。${esc(p.need)}</div></div>`).join('')}
      <details class="card"><summary style="cursor:pointer;font-weight:500">查看实际发出的文本</summary><div class="pre mono" style="user-select:text;margin-top:10px">${esc(d.markdown)}</div></details>
      <div class="rowx" style="gap:8px"><button class="btn" data-act="pushdry">试发一次（不真发）</button><button class="btn pri" data-act="pushnow" ${d.push.enabled ? '' : 'disabled'}>现在发一次</button></div>
    </div>`, st);
}

async function vCapture() {
  return `<div class="capwin"><form data-form="capture" data-close="1" class="card capcard"><label class="sub" for="capq">记一件事 · 回车保存，无需分类</label><input id="capq" class="inp" name="text" placeholder="比如：下周内训的案例换成真实流程" autocomplete="off" autofocus style="height:44px;font-size:15.5px">
    <div class="rowx sp nowrap"><span id="capres" class="sub clip1">AI 会先猜个归属，稍后在收件箱确认。</span><span class="sub"><kbd class="kbd">↵</kbd> 保存 · <kbd class="kbd">Esc</kbd> 关闭</span></div></form></div>`;
}

// ---------- 命令面板 (⌘K) ----------
let cmdIdx = 0;
let cmdItems = [];
function openCmdk() {
  const dlg = document.getElementById('cmdk');
  dlg.innerHTML = `<div class="cmdk-head">${IC.search}<input id="cmdk-q" class="cmdk-inp" placeholder="跳转页面、切换外观，或直接输入记一件事…" autocomplete="off"><kbd class="kbd">Esc</kbd></div>
    <div id="cmdk-list" class="cmdk-list"></div>
    <div class="cmdk-foot"><span><kbd class="kbd">↑</kbd><kbd class="kbd">↓</kbd> 选择 · <kbd class="kbd">↵</kbd> 执行</span><span>谛听命令面板</span></div>`;
  dlg.showModal();
  const inp = dlg.querySelector('#cmdk-q');
  cmdIdx = 0;
  updateCmdk('');
  inp.focus();
  inp.oninput = () => { cmdIdx = 0; updateCmdk(inp.value.trim()); };
  inp.onkeydown = (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); cmdIdx = (cmdIdx + 1) % Math.max(1, cmdItems.length); paintCmdk(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); cmdIdx = (cmdIdx - 1 + cmdItems.length) % Math.max(1, cmdItems.length); paintCmdk(); }
    else if (ev.key === 'Enter') { ev.preventDefault(); runCmdk(cmdIdx); }
  };
}
function updateCmdk(q) {
  const base = [
    { grp: '导航', label: '前台（下一件）', sub: 'G O', run: () => { location.hash = '#/overview'; } },
    { grp: '导航', label: '收件箱（分诊台）', sub: 'G I', run: () => { location.hash = '#/inbox'; } },
    { grp: '导航', label: '计划（日/周/月/年）', sub: 'G P', run: () => { location.hash = '#/plan'; } },
    { grp: '导航', label: '项目列表', sub: 'G J', run: () => { location.hash = '#/projects'; } },
    { grp: '导航', label: '回顾模式', sub: 'G R', run: () => { location.hash = '#/review'; } },
    { grp: '导航', label: '设置', sub: '', run: () => { location.hash = '#/settings'; } },
    { grp: '快捷操作', label: '打开问 AI 抽屉', sub: '⌘J', run: () => { ui.aiDrawer = true; renderAiDrawer(); } },
    { grp: '快捷操作', label: `切换外观（当前：${THEME_SHORT[ui.theme]}）`, sub: '', run: () => { A.theme(); } },
    { grp: '快捷操作', label: ui.inspOpen ? '切换前台专注模式（隐藏右侧栏）' : '展开前台右侧检查器', sub: '', run: () => { A.toggleinsp(); } },
    { grp: '快捷操作', label: '立即重新拉取消息信源', sub: '', run: () => { A.pull(); } },
  ];
  const lq = q.toLowerCase();
  const filtered = lq ? base.filter((x) => x.label.toLowerCase().includes(lq)) : base;
  cmdItems = q
    ? [{ grp: '快速录入', label: `记一件事：“${q}”`, sub: '回车直接保存', run: async () => { const r = await post('/api/capture', { text: q }); if (r.ok) { toast(`已记下（归类为${r.guessLabel}）`); render(true); } } }, ...filtered]
    : filtered;
  paintCmdk();
}
function paintCmdk() {
  const box = document.getElementById('cmdk-list');
  if (!box) return;
  let lastG = '';
  box.innerHTML = cmdItems.map((it, i) => {
    const gh = it.grp !== lastG ? `<div class="cmdk-grp">${esc(it.grp)}</div>` : '';
    lastG = it.grp;
    return `${gh}<button class="cmdk-item${i === cmdIdx ? ' on' : ''}" data-cmdi="${i}"><span>${esc(it.label)}</span>${it.sub ? `<span class="cmdk-item-sub">${esc(it.sub)}</span>` : ''}</button>`;
  }).join('');
  box.querySelectorAll('[data-cmdi]').forEach((b) => { b.onclick = () => runCmdk(+b.dataset.cmdi); });
}
function runCmdk(i) {
  const it = cmdItems[i];
  const dlg = document.getElementById('cmdk');
  if (dlg.open) dlg.close();
  if (it) Promise.resolve(it.run()).catch((e) => toast('出错了：' + e.message));
}

function showKbdHelp() {
  const d = document.getElementById('dlg');
  const rows = [
    ['⌘K', '打开命令与速记面板'],
    ['⌘J', '打开 / 收起右侧问 AI 抽屉'],
    ['C', '快速聚焦速记输入框'],
    ['J / K', '在前台队列或收件箱中上下切换'],
    ['Enter', '执行当前卡主动作（去处理 / 完成）'],
    ['E', '挂起当前卡（移出队列）'],
    ['H', '延后 2 小时再提醒'],
    ['Space', '展开 / 收起上下文全文'],
    ['1 / 2 / 3', '在收件箱中快速归档当前条'],
    ['?', '显示快捷键列表'],
  ];
  d.innerHTML = `<form method="dialog" class="stack"><div class="rowx sp"><span class="title">键盘快捷键</span><button class="btn sm ghost" value="">关闭</button></div>
    <div class="grp-c">${rows.map(([k, v]) => `<div class="r r--plain"><span class="r-l">${v}</span><span class="r-c"><kbd class="kbd">${k}</kbd></span></div>`).join('')}</div></form>`;
  d.showModal();
}

// ---------- 路由与渲染 ----------
const routes = { panel: vPanel, overview: vOverview, inbox: vInbox, plan: vPlan, projects: vProjects, review: vReview, chat: vChat, settings: vSettings, menubar: vMenubar, digest: vDigest, capture: vCapture };
let seq = 0;
async function render(keepScroll) {
  const [, name = '', arg = ''] = location.hash.split('/');
  if (!name) { location.replace(innerWidth < 700 ? '#/m' : '#/overview'); return; }
  ui.routeName = name;
  const my = ++seq;
  try {
    const html = name === 'project' ? await vProject(arg) : await (routes[name] || vOverview)();
    if (my !== seq) return;
    morph(root, html);
    fitSel();
    placeMenus();
    const titleMap = { overview: '前台', inbox: '收件箱', plan: '计划', projects: '项目', project: '项目', review: '回顾', chat: '问 AI', settings: '设置', menubar: '菜单栏状态', digest: '飞书汇总' };
    document.title = name === 'panel' || name === 'capture' ? '谛听' : '谛听 · ' + (titleMap[name] || '前台');
    if (!keepScroll) {
      scrollTo(0, 0);
      const nb = root.querySelector('.pbody');
      if (nb) nb.scrollTop = 0;
    }
    const af = root.querySelector('[autofocus]');
    if (af && (!keepScroll || !root.contains(document.activeElement))) af.focus();
  } catch (e) {
    if (my === seq) root.innerHTML = `<div class="main"><div class="card stack"><div>连不上谛听的服务。</div><div class="sub">${esc(e.message)}</div><div><button class="btn" onclick="location.reload()">再试</button></div></div></div>`;
  }
}

function placeMenus() {
  root.querySelectorAll('.menu').forEach((m) => {
    let top = 0, bottom = innerHeight, left = 0;
    for (let e = m.parentElement; e && e !== document.body; e = e.parentElement) {
      const o = getComputedStyle(e);
      if (o.overflowY === 'visible' && o.overflowX === 'visible') continue;
      const r = e.getBoundingClientRect();
      top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); left = Math.max(left, r.left);
    }
    const b = m.parentElement.getBoundingClientRect();
    const h = m.offsetHeight, w = m.offsetWidth;
    m.classList.toggle('up', b.bottom + 10 + h > bottom - 8 && b.top - top > h + 18);
    if (!m.classList.contains('left')) m.classList.toggle('left', b.right + 8 - w < left + 8);
  });
}

let selCtx;
function fitSel() {
  selCtx = selCtx || document.createElement('canvas').getContext('2d');
  root.querySelectorAll('.tagsel').forEach((el) => {
    selCtx.font = getComputedStyle(el).font || '12px sans-serif';
    const o = el.options[el.selectedIndex];
    el.style.width = Math.ceil(selCtx.measureText(o ? o.text : '').width) + 32 + 'px';
  });
}

const isEditing = () => {
  const a = document.activeElement;
  return !!(a && (/INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.type !== 'checkbox' || a.isContentEditable));
};
const typing = () => isEditing() || document.getElementById('dlg').open || document.getElementById('cmdk').open;
function soft() { if (!typing() && !ui.busy) render(true); }
addEventListener('hashchange', () => { ui.pick = null; ui.openInfo = null; ui.menu = ''; ui.expand = ''; ui.ctx = ''; render(false); });

// ---------- 动作注册 ----------
async function pact(pid, action, body) { return post('/api/project/' + pid, { action, ...body }); }
const A = {
  cmdk() { openCmdk(); },
  kbdhelp() { showKbdHelp(); },
  theme() {
    const next = THEME_CYCLE[(THEME_CYCLE.indexOf(ui.theme) + 1) % THEME_CYCLE.length];
    applyTheme(next);
    toast(THEME_LABEL[next]);
    render(true);
  },
  settheme(d) { applyTheme(d.v); toast(THEME_LABEL[ui.theme]); render(true); },
  toggleinsp() { ui.inspOpen = !ui.inspOpen; setPref('dt_insp', ui.inspOpen ? '1' : '0'); render(true); },
  aidrawer() { ui.aiDrawer = !ui.aiDrawer; renderAiDrawer(); },
  closeai() { ui.aiDrawer = false; renderAiDrawer(); },
  insel(d) { ui.inboxSel[d.tab] = d.id; render(true); },
  tab(d) { ui[d.k] = d.v; ui.planIdeas = null; if (d.go) location.hash = d.go; else render(true); },
  more(d) { ui[d.k] = !ui[d.k]; render(true); },
  focus(d) { ui.focus = d.key; ui.openInfo = null; render(true); },
  axguide() { tell({ axGuide: 1 }); },
  pin() { tell({ pin: 1 }); },
  async copy(d) { try { await navigator.clipboard.writeText(d.text); toast('已复制'); } catch { toast('复制失败，请手动选一下'); } },
  closeopen() { ui.openInfo = null; render(true); },
  menu(d) { ui.menu = ui.menu === d.id ? '' : d.id; render(true); },
  expand(d) { ui.expand = ui.expand === d.key ? '' : d.key; ui.menu = ''; render(true); },
  ctx(d) { ui.ctx = ui.ctx === d.key ? '' : d.key; render(true); },
  async prio(d) { if (!d.pid) return; const r = await pact(d.pid, 'priority', { value: d.v }); if (r.ok !== false) toast(d.v ? `${d.name || '项目'} 改为 ${d.v}` : '已取消优先级'); render(true); },
  wippick() { ui.pick = null; if (location.hash.startsWith('#/m')) { location.hash = '#/m/all'; return; } if (shell && location.hash.startsWith('#/panel')) tell({ open: 'projects/pick' }); else location.hash = '#/projects/pick'; },
  async parkmany() {
    const ids = (ui.pick || []).slice(); if (!ids.length) return;
    for (const id of ids) await pact(id, 'park', { reason: '超出并行上限，批量搁置' });
    ui.pick = null; location.hash = '#/projects';
    toast(`已搁置 ${ids.length} 个项目`, async () => { for (const id of ids) await pact(id, 'resume', { undo: true }); render(true); });
  },
  wipinfo(d) {
    const over = +d.doing > +d.limit; const dl = document.getElementById('dlg');
    const go = location.hash.startsWith('#/m') ? '#/m/all' : '#/projects';
    dl.innerHTML = `<form method="dialog" class="stack"><div class="title">当前进行中 ${esc(d.doing)} 个项目，上限 ${esc(d.limit)}</div><div class="sub">${over ? '仅作提醒，不阻塞任何会话。建议先搁置或收尾部分项目。' : '在合理并行容量内，节奏良好。'}上限可在设置中调整。</div><div class="rowx" style="justify-content:flex-end"><button class="btn ghost" value="no">知道了</button>${over ? '<button class="btn pri" value="go">去整理</button>' : ''}</div></form>`;
    dl.onclose = () => { if (dl.returnValue !== 'go') return; if (shell && location.hash.startsWith('#/panel')) tell({ open: 'projects' }); else location.hash = go; };
    dl.returnValue = ''; dl.showModal();
  },
  async open(d) { const r = await post('/api/open', { key: d.key }); if (r.ok) { ui.openInfo = { ...r, key: d.key }; render(true); } },
  async entry(d) {
    const later = d.a === 'later';
    const r = await post('/api/entry', { key: d.key, action: d.a, arg: later ? laterArg(d.when) : undefined });
    if (d.key === ui.focus) ui.focus = '';
    ui.openInfo = null;
    render(true);
    if (r.ok === false || d.a === 'unsnooze') return;
    const item = d.key.startsWith('item:');
    const msg = later ? (d.when === 'tomorrow' ? '已延后至明早 9 点提醒' : '已延后 2 小时提醒') : d.a === 'drop' ? '已取消此项' : item ? '已标记完成' : '已挂起，有新动静再提醒';
    toast(msg, async () => { await post('/api/entry', { key: d.key, action: 'undo' }); render(true); });
  },
  async park(d) { const reason = await askText(`搁置 ${d.name || '此项目'}`, '记录搁置原因或下次恢复时的切入点…', '确认搁置'); if (reason === null) return; await pact(d.pid, 'park', { reason }); toast('已搁置项目'); render(true); },
  async drop(d) { const reason = await askText(`放弃 ${d.name || '此项目'}`, '记录放弃原因（之后仍可在项目页恢复）…', '确认放弃', true, true); if (reason === null) return; const r = await pact(d.pid, 'drop', { reason }); if (r.ok !== false) toast('已放弃项目'); render(true); },
  async pdone(d) { const reason = await askText(`完成 ${d.name}`, '记录一句阶段结论（选填）', '标记完成', false); if (reason === null) return; const r = await pact(d.pid, 'done', { reason }); if (r.ok !== false) toast('项目已归档完成'); render(true); },
  async resume(d) { const r = await pact(d.pid, 'resume', {}); toast(r.ok ? '已恢复项目' : r.msg || '恢复失败'); render(true); },
  async itemdone(d) { const r = await post('/api/item/' + d.id, { status: 'done' }); render(true); if (r.ok !== false) toast('已标记完成', async () => { await post('/api/item/' + d.id, { status: 'open' }); render(true); }); },
  async itemreopen(d) { await post('/api/item/' + d.id, { status: 'open' }); toast('已重新打开'); render(true); },
  async itemdel(d) { if (!(await confirmSheet('删除此事项？', '删除后无法恢复。若只是暂缓，可先移出重点。', '确认删除'))) return; await post('/api/item/' + d.id, { remove: true }); toast('已删除'); render(true); },
  async itemkey(d) { const r = await post('/api/item/' + d.id, { key: !!d.v }); if (r.ok !== false) toast(d.v ? '已设为重点' : '已移回待安排'); render(true); },
  async itemlayer(d) { const r = await post('/api/item/' + d.id, { layer: d.v }); if (r.ok !== false) toast(`已移入${LNAME[d.v] || ''}`); render(true); },
  async donelooks(d) { const v = await askText('补充完成标准', '用一句话描述怎样算完成…', '保存'); if (v) { await post('/api/item/' + d.id, { doneLooks: v }); render(true); } },
  async file(d) {
    if (d.kind === 'drop' && !(await confirmSheet('删除这条速记？', '删除后无法恢复。', '确认删除'))) return;
    const r = await post('/api/capture/' + d.id, { kind: d.kind, layer: d.layer, project: d.project });
    render(true);
    if (r.ok) toast({ todo: `已加入${LNAME[d.layer] || '计划'}`, idea: '已转入想法池，AI 评估中', note: '已归入项目记录', drop: '已删除' }[d.kind] || '已归档');
  },
  async sug(d) { const r = await post('/api/suggestion/' + d.id, { action: d.a }); if (r.ok) toast({ mute: '已屏蔽此类提醒，可在设置恢复', accept: '已采纳进计划', ignore: '已忽略', ack: '已知晓' }[d.a] || '已处理'); render(true); },
  async idea(d) { let reason = ''; if (d.a === 'drop') { reason = await askText('不做这个想法', '为什么不做（选填）', '不做', false); if (reason === null) return; } const r = await post('/api/idea/' + d.id, { action: d.a, reason }); if (r.ok && d.a === 'project') { location.hash = '#/project/' + r.id; return; } if (d.a === 'reeval') toast('AI 正在评估…'); render(true); },
  async pull() { toast('正在拉取…'); await post('/api/pull'); render(true); },
  async dirdel(d) { if (!(await confirmSheet(`删掉方向“${d.name || ''}”？`, '下面的项目不会删，只是取消归属。', '删掉方向'))) return; await post('/api/direction', { id: d.id, remove: true }); toast('已删掉'); render(true); },
  async plansuggest() { toast('AI 在看你手上的事…'); ui.busy = true; const r = await post('/api/plan/suggest', { layer: ui.layer }); ui.busy = false; ui.planIdeas = r.items || []; if (!r.ok) toast('AI 没给出来：' + (r.error || '')); render(true); },
  async planaccept(d) { const x = ui.planIdeas[+d.i]; const r = await post('/api/plan', { title: x.title, doneLooks: x.doneLooks, est: x.est, project: x.project, certainty: x.certainty, layer: ui.layer, key: true, origin: 'AI 建议' }); if (r.ok) ui.planIdeas.splice(+d.i, 1); render(true); },
  async rstep(d) { await post('/api/review', { kind: ui.rkind, action: 'step', step: +d.i }); render(false); },
  async rnotes() { toast('AI 在看数据…'); ui.busy = true; await post('/api/review', { kind: ui.rkind, action: 'notes', force: true }); ui.busy = false; render(true); },
  async rdecide(d) { let reason = ''; if (d.d !== '继续') { reason = await askText(`${d.d} ${d.name}`, '写一句理由', d.d); if (reason === null) return; } await post('/api/review', { kind: ui.rkind, action: 'decide', project: d.pid, decision: d.d, reason }); render(true); },
  async rfinish() { const r = await post('/api/review', { kind: ui.rkind, action: 'finish' }); if (r.ok) toast('已写进回顾文件'); render(true); },
  async chatq(d) { askChat(d.q); },
  async chatact(d) { const a = ui.chats[+d.t].actions[+d.j]; const r = await post('/api/chat/act', { action: a }); if (r.go) { ui.aiDrawer = false; renderAiDrawer(); location.hash = r.go; } else if (r.ok) { toast('已执行：' + a.label); render(true); } },
  async reveal(d) { await post('/api/reveal', { file: d.file, folder: !!d.folder }); },
  async fsconsent() { const d = document.getElementById('dlg'); d.innerHTML = `<form method="dialog" class="stack"><div class="title">同意读取飞书消息</div><div class="sub">同意后，谛听会只读地读取你在设置里填的那些群的新消息。不会发消息，不会读未填的群。</div><div class="rowx" style="justify-content:flex-end"><button class="btn ghost" value="no">先不</button><button class="btn pri" value="ok">我同意</button></div></form>`; d.onclose = async () => { if (d.returnValue === 'ok') { await post('/api/settings', { feishu: { consent: true } }); render(true); } }; d.showModal(); },
  async fslist() { const el = document.getElementById('fslist'); el.textContent = '在列…'; const r = await post('/api/feishu/chats'); el.innerHTML = r.ok ? r.chats.slice(0, 80).map((c) => `<div class="mono">${esc(c.id)}|${esc(c.name)}</div>`).join('') || '没列出来' : esc(r.error || '失败'); },
  async fstest() { const id = document.getElementById('fstest').value.trim(); if (!id) return toast('先填一个群 ID'); await post('/api/settings', { feishu: { testChat: id } }); const r = await post('/api/feishu/test', { chatId: id }); if (r.msg) { const d = document.getElementById('dlg'); d.innerHTML = `<form method="dialog" class="stack"><div>${esc(r.msg)}</div><div class="rowx" style="justify-content:flex-end"><button class="btn pri">好</button></div></form>`; d.onclose = null; d.showModal(); } },
  async fsresult(d) { await post('/api/feishu/result', { value: d.v }); render(true); },
  async unmute(d) { await post('/api/settings', { unmute: d.id }); render(true); },
  async dropnudge(d) { await post('/api/settings', { dropNudge: d.id }); render(true); },
  async aitest(_, el) { el.disabled = true; const t = el.textContent; el.textContent = '测试中…'; const r = await post('/api/aitest'); el.disabled = false; el.textContent = t; if (r && r.ok) toast(r.msg); render(true); },
  async aiclearkey() { const r = await post('/api/settings', { ai: { apiKey: '' } }); if (r && r.ok !== false) { toast('已清掉 Key'); render(true); } },
  async aiformat(d) { const r = await post('/api/settings', { ai: { format: d.v } }); if (r && r.ok !== false) { toast(d.v === 'openai' ? '已切到 OpenAI 格式' : '已切回 Anthropic 格式'); render(true); } },
  async pushdry() { const r = await post('/api/push/dry'); const d = document.getElementById('dlg'); d.innerHTML = `<form method="dialog" class="stack"><div class="title">${r.ok ? '空跑通过（未真发）' : '空跑未通过'}</div><div class="pre mono" style="max-height:260px;overflow:auto">${esc(r.msg || '')}</div><div class="rowx" style="justify-content:flex-end"><button class="btn pri">好</button></div></form>`; d.onclose = null; d.showModal(); },
  async pushnow() { const r = await post('/api/push/now'); if (r.ok) toast('已发送'); },
};

async function askChat(q) {
  ui.chatWait = q; ui.busy = true;
  if (ui.aiDrawer) renderAiDrawer(); else render(true);
  await post('/api/chat', { q });
  ui.chatWait = false; ui.busy = false;
  ui.aiCache = await get('/api/chat');
  ui.chats = ui.aiCache.turns;
  if (ui.aiDrawer) renderAiDrawer();
  else { await render(true); scrollTo(0, document.body.scrollHeight); }
}

// ---------- 事件委托（支持主区域 + AI 抽屉） ----------
function handleClick(ev) {
  const sh = ev.target.closest('[data-shell]');
  if (sh && shell) { ev.preventDefault(); tell({ open: sh.dataset.shell }); return; }
  const el = ev.target.closest('[data-act]');
  if (ui.menu && (!el || el.dataset.act !== 'menu')) {
    ui.menu = '';
    if (!el) { render(true); return; }
    root.querySelectorAll('.menu').forEach((m) => m.remove());
  }
  if (!el) return;
  if (el.tagName === 'A' || el.tagName === 'BUTTON') ev.preventDefault();
  const fn = A[el.dataset.act];
  if (fn) Promise.resolve(fn(el.dataset, el)).catch((e) => toast('出错了：' + e.message));
}
root.addEventListener('click', handleClick);
document.getElementById('ai-drawer').addEventListener('click', handleClick);
document.getElementById('ai-scrim').addEventListener('click', () => A.closeai());
document.addEventListener('click', (ev) => { const el = ev.target.closest('.mnav [data-act]'); if (el && !root.contains(el)) A[el.dataset.act](el.dataset); });

root.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.matches('[role=button]')) ev.target.click(); });

// ---------- 全局键盘流引擎 ----------
addEventListener('keydown', (ev) => {
  if (ev.isComposing) return;
  const meta = ev.metaKey || ev.ctrlKey;

  // ⌘K 命令面板
  if (meta && ev.key.toLowerCase() === 'k') {
    ev.preventDefault();
    const dlg = document.getElementById('cmdk');
    if (dlg.open) dlg.close(); else openCmdk();
    return;
  }
  // ⌘J 问 AI 抽屉
  if (meta && ev.key.toLowerCase() === 'j') {
    ev.preventDefault();
    A.aidrawer();
    return;
  }
  // Esc 逐级关闭
  if (ev.key === 'Escape') {
    if (ui.menu) { ui.menu = ''; render(true); return; }
    if (ui.aiDrawer) { A.closeai(); return; }
    if (location.hash.startsWith('#/capture')) { tell({ close: true }); return; }
    return;
  }
  // 输入框/弹窗打开时不拦截单键
  if (typing() || ui.aiDrawer || meta || ev.altKey) return;

  const k = ev.key.toLowerCase();
  if (ev.key === '?') { ev.preventDefault(); showKbdHelp(); return; }
  if (k === 'c') {
    const inp = document.getElementById('quick-cap') || document.getElementById('cap');
    if (inp) { ev.preventDefault(); inp.focus(); }
    else { ev.preventDefault(); openCmdk(); }
    return;
  }

  // 前台 / 面板单手清队列
  if (ui.routeName === 'overview' || ui.routeName === 'panel') {
    const list = ui.lastQueue || [];
    if (!list.length) return;
    const idx = Math.max(0, list.findIndex((e) => e.key === ui.focus));
    const cur = list[idx] || list[0];
    if (k === 'j') { ev.preventDefault(); ui.focus = list[(idx + 1) % list.length].key; ui.openInfo = null; render(true); }
    else if (k === 'k') { ev.preventDefault(); ui.focus = list[(idx - 1 + list.length) % list.length].key; ui.openInfo = null; render(true); }
    else if (ev.key === ' ' && cur) { ev.preventDefault(); A.ctx({ key: cur.key }); }
    else if (ev.key === 'Enter' && cur) {
      ev.preventDefault();
      if (cur.type === 'item') A.entry({ key: cur.key, a: 'done' });
      else A.open({ key: cur.key });
    }
    else if (k === 'e' && cur) { ev.preventDefault(); A.entry({ key: cur.key, a: 'done' }); }
    else if (k === 'h' && cur) { ev.preventDefault(); A.entry({ key: cur.key, a: 'later' }); }
    return;
  }

  // 收件箱左右分诊台单键极速清理
  if (ui.routeName === 'inbox' && ui.lastInbox) {
    const tab = ui.inboxTab;
    const items = tab === 'capture' ? ui.lastInbox.captures : tab === 'suggestion' ? ui.lastInbox.suggestions : ui.lastInbox.ideas;
    if (!items || !items.length) return;
    const idx = Math.max(0, items.findIndex((x) => x.id === ui.inboxSel[tab]));
    const cur = items[idx] || items[0];
    if (k === 'j') { ev.preventDefault(); ui.inboxSel[tab] = items[(idx + 1) % items.length].id; render(true); }
    else if (k === 'k') { ev.preventDefault(); ui.inboxSel[tab] = items[(idx - 1 + items.length) % items.length].id; render(true); }
    else if (tab === 'capture' && cur) {
      if (k === '1') { ev.preventDefault(); A.file({ id: cur.id, kind: 'todo', layer: 'day' }); }
      else if (k === '2') { ev.preventDefault(); A.file({ id: cur.id, kind: 'todo', layer: 'week' }); }
      else if (k === '3') { ev.preventDefault(); A.file({ id: cur.id, kind: 'idea' }); }
    } else if (tab === 'suggestion' && cur) {
      if (k === '1') { ev.preventDefault(); A.sug({ id: cur.id, a: cur.cls === '知道就行' ? 'ack' : 'accept' }); }
      else if (k === '2' && cur.cls !== '知道就行') { ev.preventDefault(); A.sug({ id: cur.id, a: 'ignore' }); }
    } else if (tab === 'idea' && cur) {
      if (k === '1') { ev.preventDefault(); A.idea({ id: cur.id, a: 'project' }); }
      else if (k === '2') { ev.preventDefault(); A.idea({ id: cur.id, a: 'later' }); }
    }
  }
});

// ---------- 表单提交 ----------
async function handleSubmit(ev) {
  ev.preventDefault();
  const f = ev.target;
  const v = Object.fromEntries(new FormData(f));
  const k = f.dataset.form;
  if (k === 'capture') {
    if (!String(v.text || '').trim()) return;
    const r = await post('/api/capture', { text: v.text });
    if (r.ok) {
      f.reset();
      toast(`已记下（先当作${r.guessLabel}）`);
      if (f.dataset.close) {
        const c = document.getElementById('capres');
        if (c) c.innerHTML = `已记下 · AI 猜测 <span class="tag acc">${esc(r.guessLabel)}</span>`;
        setTimeout(() => tell({ close: true }), 500);
        return;
      }
    }
  } else if (k === 'direction') await post('/api/direction', v);
  else if (k === 'idea') { if (!v.text.trim()) return; await post('/api/idea', v); toast('已放进想法池，AI 评估中'); }
  else if (k === 'plan') await post('/api/plan', { ...v, layer: ui.layer });
  else if (k === 'project') { const r = await post('/api/project', v); if (r.ok) { if (r.msg) toast(r.msg); location.hash = '#/project/' + r.id; return; } }
  else if (k === 'pnext') { await pact(f.dataset.pid, 'set', { next: v.next }); toast('已保存'); }
  else if (k === 'pnote') await pact(f.dataset.pid, 'note', v);
  else if (k === 'nudge') { if (v.text.trim()) await post('/api/settings', { addNudge: v.text }); }
  else if (k === 'chat') { if (v.q && v.q.trim()) { f.reset(); return askChat(v.q.trim()); } return; }
  document.activeElement && document.activeElement.blur();
  render(true);
}
root.addEventListener('submit', handleSubmit);
document.getElementById('ai-drawer').addEventListener('submit', handleSubmit);

root.addEventListener('change', async (ev) => {
  const el = ev.target; const c = el.dataset.change; if (!c) return; const d = el.dataset;
  if (c === 'set') { const b = {}; let o = b; const parts = d.path.split('.'); parts.forEach((p, i) => { if (i === parts.length - 1) o[p] = el.checked; else o = o[p] = {}; }); await post('/api/settings', b); toast('已保存'); }
  else if (c === 'pick') { const set = new Set(ui.pick || []); if (el.checked) set.add(d.id); else set.delete(d.id); ui.pick = [...set]; render(true); return; }
  else if (c === 'priority') await pact(d.pid, 'priority', { value: el.value });
  else if (c === 'pdirection') await pact(d.pid, 'set', { direction: el.value });
  else if (c === 'certainty') await post('/api/item/' + d.id, { certainty: el.value });
  else if (c === 'filenote') { if (el.value) await post('/api/capture/' + d.id, { kind: 'note', project: el.value }); }
  el.blur(); render(true);
});

root.addEventListener('focusout', async (ev) => {
  const el = ev.target; const b = el.dataset && el.dataset.blur;
  if (!b || el.value === el.defaultValue) return;
  const was = el.defaultValue; el.defaultValue = el.value;
  let j = {};
  if (b === 'filter') j = await post('/api/settings', { filter: { [el.dataset.k]: el.value } });
  else if (b === 'num') j = await post('/api/settings', { [el.dataset.k]: Number(el.value) });
  else if (b === 'str') j = await post('/api/settings', { [el.dataset.k]: el.value.trim() });
  else if (b === 'doubaossh') j = await post('/api/settings', { doubao: { ssh: el.value.split(/[,，\s]+/).filter(Boolean) } });
  else if (b === 'pushstr') j = await post('/api/settings', { push: { [el.dataset.k]: el.value.trim() } });
  else if (b === 'aistr') {
    if (el.dataset.k === 'apiKey' && !el.value.trim()) { el.value = el.defaultValue = ''; return; }
    j = await post('/api/settings', { ai: { [el.dataset.k]: el.value.trim() } });
    if (j && j.ok !== false && el.dataset.k === 'apiKey') { el.value = el.defaultValue = ''; render(true); toast('Key 已保存'); return; }
  }
  else if (b === 'fschats') j = await post('/api/settings', { feishu: { chats: el.value.split('\n').map((x) => x.trim()).filter(Boolean) } });
  else if (b === 'rtext') { await post('/api/review', { kind: ui.rkind, action: 'text', text: el.value }); return; }
  if (j && j.ok === false) { el.value = el.defaultValue = was; return; }
  toast('已保存');
});

// 服务端 SSE 实时同步
function live() {
  const es = new EventSource('/api/events');
  let t;
  es.addEventListener('change', () => { clearTimeout(t); t = setTimeout(soft, 250); });
  es.onerror = () => { es.close(); setTimeout(live, 3000); };
}

// 暴露给 mobile.js
window.diting = { routes, ui, get, post, esc, toast, askText, laterArg, confirmSheet, ptag, cardKV, render, A, pact, agentBadge, ago, entryTs, splitTitle, needOf, queueOf };
addEventListener('DOMContentLoaded', () => { render(false); live(); });
