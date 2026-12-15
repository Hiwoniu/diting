// 谛听的手机端。只看状态、做轻量处理：稍后、停放、完成、调优先级。挂在 app.js 的 routes.m 上。
// 四个页：#/m 下一件、#/m/all 全景、#/m/inbox 收件箱、#/m/plan 计划。
'use strict';
(() => {
const { routes, ui, esc, toast, askText, laterArg, ptag, cardKV, render, A, agentBadge, ago, entryTs, splitTitle, needOf, queueOf } = window.diting;

const TABS = [['next', '下一件', '#/m'], ['all', '全景', '#/m/all'], ['inbox', '收件箱', '#/m/inbox'], ['plan', '计划', '#/m/plan']];
const LAYERS = [['day', '今天'], ['week', '本周'], ['month', '本月'], ['year', '今年']];
const PRIOS = [['P0', 'P0 · 最要紧，卡住了会提醒'], ['P1', 'P1 · 重要'], ['P2', 'P2 · 一般'], ['P3', 'P3 · 不急'], ['', '先不定']];
const NET = '连不上电脑上的谛听。看看手机和电脑是不是连着同一个网络，电脑上的谛听是不是还开着。';
const m = { cache: {}, at: 0, err: '', open: {}, layer: 'day' };
// 闪念速记的 iPhone 版注册了 flashkeep:// 这个地址（见它的 Info.plist），打开它就进 App 首页。
// Mac 版没有注册地址，安卓和电脑浏览器也打不开，所以只在 iPhone / iPad 上给按钮，别处保留说明文字。
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const FLASH = IOS ? 'flashkeep://' : '';

const onMobile = () => location.hash.split('/')[1] === 'm';
function curTab() { const t = location.hash.split('/')[2] || 'next'; return TABS.some((x) => x[0] === t) ? t : 'next'; }
// 手机页打开时，让 Safari 的地址栏和状态栏跟着页面底色走（深色模式下也一样）
function mark() {
  const on = onMobile();
  document.documentElement.classList.toggle('is-m', on);
  for (const [media, color] of [['(prefers-color-scheme: light)', '#F3F4F6'], ['(prefers-color-scheme: dark)', '#111317']]) {
    let t = document.querySelector(`meta[name="theme-color"][media="${media}"]`);
    if (on && !t) { t = document.createElement('meta'); t.name = 'theme-color'; t.media = media; t.content = color; document.head.appendChild(t); }
    if (!on && t) t.remove();
  }
}
const hhmm = (t) => { const d = new Date(t); return isNaN(d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const mdhm = (t) => { const d = new Date(t); return isNaN(d) ? '' : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hhmm(d)}`; };

// ---------- 取数和改状态：失败时给中文说明，不抛英文 ----------
async function call(path, opt) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
  let r;
  try { r = await fetch(path, { ...opt, signal: ctl.signal }); } catch { throw new Error(NET); } finally { clearTimeout(timer); }
  let j = null; try { j = await r.json(); } catch {}
  if (r.status === 401) throw new Error('访问口令不对，或者已经换过了。回电脑上打开“设置”，用“手机访问”里的地址重新打开一次。');
  if (r.status === 403 && !j) throw new Error('电脑上没有打开手机访问。到电脑的“设置”里打开它。');
  if (!j) throw new Error('电脑上的谛听没有正常回应，等一下再试。');
  return j;
}
const load = (path) => call(path);
async function send(path, body) {
  let j;
  try { j = await call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); } catch (e) { toast('没改成。' + e.message); return { ok: false }; }
  if (j.ok === false) toast(j.msg || '没改成，再试一次。');
  else if (j.error) { toast('没改成，再试一次。'); return { ok: false }; }
  return j;
}
function busy(el) { if (el && el.classList) { el.classList.add('busy'); el.disabled = true; } }

// 从底下升起来的选择面板。返回选中的值；取消返回 null
function sheet(title, sub, options) {
  return new Promise((resolve) => {
    const d = document.getElementById('dlg');
    const kind = (cls) => (cls === 'cur' || cls === 'pri' ? ' sm-sheet__btn--primary' : cls === 'warn' ? ' sm-sheet__btn--danger' : '');
    d.innerHTML = `<form method="dialog" class="msheet"><h2 class="sm-sheet__title"><span class="clip1">${esc(title)}</span><button class="sm-btn sm-bar-btn" value="">取消</button></h2>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
      <div class="sm-sheet__body">${options.map(([v, label, cls]) => `<button class="sm-sheet__btn${kind(cls)}" value="v:${esc(v)}">${esc(label)}</button>`).join('')}</div></form>`;
    d.returnValue = '';
    d.onclose = () => resolve(d.returnValue.startsWith('v:') ? d.returnValue.slice(2) : null);
    d.showModal(); if (document.activeElement) document.activeElement.blur();
  });
}

// ---------- 各块 ----------
const dot = (k) => `<span class="dot ${k}"></span>`;
function row(main, sub, right, attrs = '') {
  return `<div class="li mrow" ${attrs}><div class="mrow-main"><div class="clip1">${main}</div>${sub ? `<div class="sub clip1">${sub}</div>` : ''}</div>${right || ''}</div>`;
}
const tapAttrs = (act, data) => `data-act="${act}" role="button" tabindex="0" ${Object.entries(data).map(([k, v]) => `data-${k}="${esc(v ?? '')}"`).join(' ')}`;
const more = '<span class="mchev" aria-hidden="true">›</span>';
const emptyCard = (title, sub) => `<div class="card mempty"><div class="title">${title}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;

function banners(st, tab) {
  let h = '';
  if (m.err) h += `<div class="banner bad mbanner"><span>${esc(m.err)}${m.at ? ` 下面是 ${hhmm(m.at)} 的内容。` : ''}</span><button class="btn" data-act="mrefresh">再试一次</button></div>`;
  if (!st.ready) h += '<div class="banner info mbanner"><span>还在读记录…</span></div>';
  if (tab === 'next' || tab === 'all') {
    if (st.menubar.state === 'p0') {
      const e = queueOf(st).find((x) => x.priority === 'P0' && x.type === 'session');
      h += `<div class="banner bad mbanner" ${e ? tapAttrs('mgo', { key: e.key }) : ''}><span>最要紧的卡住了${e ? `：${esc(splitTitle(e).t)}` : ''}</span></div>`;
    }
  }
  if (tab === 'next' && st.reviewDue) h += `<div class="banner info mbanner"><span>${esc(st.reviewDue.label)}</span></div>`;
  return h;
}

// 一行一条：Agent 徽标、项目·标题、相对时间
function qrow(e, act = 'mgo') {
  const { proj, t } = splitTitle(e);
  return `<div class="qline mq" ${tapAttrs(act, { key: e.key })} title="${esc(needOf(e))}">${agentBadge(e.agent)}<span class="qt clip1">${proj ? `<b>${esc(proj)}</b><span class="sep">·</span>` : ''}${esc(t)}</span>${ptag(e.priority)}<span class="qtime">${esc(ago(entryTs(e)))}</span></div>`;
}
function runrow(r) {
  const proj = r.projectName || (String(r.title).includes(' · ') ? String(r.title).split(' · ')[0] : '');
  const { t } = splitTitle({ ...r, projectName: proj });
  return `<div class="qline mq"><span class="pulse" aria-hidden="true"></span>${agentBadge(r.agent)}<span class="qt clip1">${proj ? `<b>${esc(proj)}</b><span class="sep">·</span>` : ''}${esc(t)}</span>${r.mayBlock ? '<span class="tag p1">可能卡住</span>' : ''}<span class="qtime">${esc(r.detail || ago(entryTs(r)))}</span></div>`;
}
function ctx(e) {
  const c = e.card; if (!c || (!c.asked && !c.did)) return '';
  if (ui.ctx === e.key) return `<button class="ctx open" data-act="ctx" data-key="${esc(e.key)}" aria-expanded="true"><dl class="kv"><dt>你让它</dt><dd>${esc(c.asked)}</dd><dt>它做了</dt><dd>${esc(c.did)}</dd></dl></button>`;
  return `<button class="ctx clip1" data-act="ctx" data-key="${esc(e.key)}" aria-expanded="false">${c.asked ? '你让它：' + esc(c.asked) : ''}${c.asked && c.did ? '　·　' : ''}${c.did ? '它做了：' + esc(c.did) : ''}</button>`;
}
function topCard(e) {
  const { proj, t } = splitTitle(e);
  const act = `data-key="${esc(e.key)}"`;
  const pd = `data-pid="${esc(e.projectId || '')}" data-name="${esc(e.projectName || '')}" data-prio="${esc(e.priority || '')}" data-type="${esc(e.type)}"`;
  return `<section class="card hero mcard" aria-label="下一件"><div class="hero-k">下一件</div>
    <div class="hero-need mwrap">${esc(needOf(e))}</div>
    <div class="meta">${agentBadge(e.agent)}${proj ? `<span class="meta-p">${esc(proj)}</span><span class="sep">·</span>` : ''}<span class="clip1">${esc(t)}</span><span class="qtime">${esc(ago(entryTs(e)))}</span>${ptag(e.priority)}</div>
    ${ctx(e)}
    <div class="macts"><button class="btn pri" data-act="mdone" ${act} data-type="${e.type}">完成</button><button class="btn icon" data-act="mmore" ${act} ${pd} aria-label="更多操作">⋯</button></div>
  </section>`;
}

function vNext(st) {
  const list = queueOf(st);
  const cur = list.find((e) => e.key === ui.focus) || list[0];
  const others = list.filter((e) => e !== cur);
  const run = st.running.length;
  const caps = st.inboxCounts.capture;
  return `${cur ? topCard(cur) : emptyCard('没有事在等你', run ? `${run} 个 Agent 在跑，停下来会出现在这里。` : '专心做手上的事。')}
    ${others.length ? `<section class="stack msec"><div class="sh"><span>还在等</span><b>${others.length}</b></div><div class="card qlist">${others.map((e) => qrow(e)).join('')}</div></section>` : ''}
    ${run ? fold('run', '在跑', run, `<div class="card qlist">${st.running.map(runrow).join('')}</div>`, false) : ''}
    ${st.snoozed.length ? `<a class="sub mlink" href="#/m/all">稍后再说的 ${st.snoozed.length} 件 ›</a>` : ''}
    ${FLASH ? `<a class="btn mfull" href="${FLASH}">记一件事 · 打开闪念速记</a>` : ''}
    ${caps ? `<a class="sub mlink" href="#/m/inbox">已经记下 ${caps} 条 ›</a>` : ''}`;
}

function fold(key, title, n, body, openByDefault) {
  const open = key in m.open ? m.open[key] : openByDefault;
  return `<section class="stack msec"><button class="fold mfoldx" data-act="mfold" data-k="${key}" data-v="${open ? '' : '1'}" aria-expanded="${open}"><span>${title}</span><b>${n}</b><span class="chev">${open ? '⌄' : '›'}</span></button>${open ? body : ''}</section>`;
}
function projRow(p, kind) {
  const state = kind === 'parked' ? '已停放' : kind === 'stale' ? '很久没动' : [p.waiting ? `${p.waiting} 件在等你` : '', p.running ? `${p.running} 个在跑` : ''].filter(Boolean).join(' · ') || '在做';
  return row(`${dot(kind === 'doing' ? (p.waiting ? 'wait' : p.running ? 'run' : '') : 'park')}${esc(p.name)}`, `${state} · ${p.lastTs ? esc(p.last) + '动过' : '还没有记录'}`, `${ptag(p.priority)}${more}`, tapAttrs('mproj', { pid: p.id, name: p.name, status: p.status, prio: p.priority || '' }));
}
function vAll(st, d) {
  const ps = d.projects;
  const doing = ps.filter((p) => p.status === 'active' && !p.stale && (p.sessions > 0 || p.manual));
  const stale = ps.filter((p) => p.status === 'active' && p.stale);
  const parked = ps.filter((p) => p.status === 'parked');
  const sec = (title, n, body) => `<section class="stack msec"><h2 class="h2">${title} <span class="sub">${n}</span></h2>${body}</section>`;
  const list = (rows, empty) => (rows.length ? `<div class="card mlist">${rows.join('')}</div>` : `<div class="empty">${empty}</div>`);
  const q = queueOf(st);
  const qlist = (rows, empty) => (rows.length ? `<div class="card qlist">${rows.join('')}</div>` : `<div class="empty">${empty}</div>`);
  return `${sec('等我', q.length, qlist(q.map((e) => qrow(e)), '没有事在等你。'))}
    ${st.snoozed.length ? sec('稍后再说', st.snoozed.length, list(st.snoozed.map((e) => row(esc(splitTitle(e).t), '', `<button class="btn" data-act="munsnooze" data-key="${esc(e.key)}">现在看</button>`)), '')) : ''}
    ${sec('在跑', st.running.length, qlist(st.running.map(runrow), '没有 Agent 在跑。'))}
    ${sec('在做的项目', `${doing.length} 个，上限 ${st.wip.limit}`, list(doing.map((p) => projRow(p, 'doing')), '没有在做的项目。'))}
    ${stale.length ? fold('stale', '久未动', stale.length, list(stale.map((p) => projRow(p, 'stale')), ''), false) : ''}
    ${parked.length ? fold('parked', '已停放', parked.length, list(parked.map((p) => projRow(p, 'parked')), ''), false) : ''}
`;
}

function vInbox(st, d) {
  const cap = (n, arr, f) => arr.slice(0, n).map(f).join('') + (arr.length > n ? `<div class="sub">还有 ${arr.length - n} 条，回电脑上看。</div>` : '');
  const sec = (title, n, body, empty) => `<section class="stack msec"><h2 class="h2">${title} <span class="sub">${n}</span></h2>${n ? body : `<div class="empty">${empty}</div>`}</section>`;
  if (!d.captures.length && !d.suggestions.length && !d.ideas.length) return emptyCard('收件箱是空的', '在“闪念速记”里记的话、AI 从消息里挑出来的事，会出现在这里。');
  return `${sec('我记的', d.captures.length, cap(20, d.captures, (c) => `<div class="card mitem"><div class="mwrap mclamp">${esc(c.text)}</div><div class="sub">${esc(c.via)}${c.created ? ' · ' + mdhm(c.created) : ''} · 先当作${esc(c.guessLabel)}</div></div>`), '没有新记的。')}
    ${sec('AI 建议', d.suggestions.length, cap(20, d.suggestions, (s) => `<div class="card mitem"><div class="mhead"><div class="title mwrap">${esc(s.title)}</div><span class="tag ${s.urgent ? 'p0' : s.cls === '知道就行' ? '' : 'acc'}">${esc(s.urgent ? '急' : s.cls || '')}</span></div>
      <div class="sub">${[esc(s.source), esc(s.who), s.due ? esc(s.due.slice(5)) + ' 前' : ''].filter(Boolean).join(' · ')}</div>${s.quote ? `<div class="quote mwrap mclamp">${esc(s.quote)}</div>` : ''}${s.ask ? `<div class="mwrap"><span class="sub">要你做　</span>${esc(s.ask)}</div>` : ''}</div>`), '没有新的建议。')}
    ${sec('想法池', d.ideas.length, cap(20, d.ideas, (i) => `<div class="card mitem"><div class="title mwrap">${esc(i.title)}</div>${i.opinion ? `<div class="mwrap mclamp"><span class="sub">AI 看法　</span>${esc(i.opinion)}</div>` : `<div class="sub">${i.evalState === 'done' ? '' : 'AI 还在评估'}</div>`}${i.later ? `<div class="sub">先放到 ${esc(i.later.slice(5))}</div>` : ''}</div>`), '池子是空的。')}`;
}

function vPlan(st, p) {
  const L = (LAYERS.find((x) => x[0] === p.layer) || LAYERS[0])[1];
  const meta = (t) => [t.projectName, t.est ? `约 ${t.est} 小时` : '', t.due ? `${t.due.slice(5)} 前` : '', t.doneLooks ? `做完的样子：${t.doneLooks}` : ''].filter(Boolean).map(esc).join(' · ');
  const todo = (t) => `<div class="li mrow"><div class="mrow-main"><div class="mwrap">${esc(t.title)}</div>${meta(t) ? `<div class="sub mwrap">${meta(t)}</div>` : ''}</div><button class="btn" data-act="mitem" data-id="${esc(t.id)}" data-v="done">完成</button></div>`;
  const none = !p.key.length && !p.rest.length && !p.done.length;
  return `<div class="mseg" role="tablist">${LAYERS.map(([k, v]) => `<button role="tab" aria-selected="${p.layer === k}" class="${p.layer === k ? 'on' : ''}" data-act="mlayer" data-v="${k}">${v}</button>`).join('')}</div>
    ${p.events && p.events.length ? `<section class="card mlist">${p.events.map((e) => row(esc(e.title), '', `<span class="tag">${esc(e.time)}</span>`)).join('')}</section>` : ''}
    ${none ? emptyCard(`${L}还没有排事情`, '排计划回电脑上做。排好后，这里可以勾掉做完的。') : ''}
    ${p.key.length ? `<section class="stack msec"><h2 class="h2">${L}最要紧的</h2><div class="card mlist">${p.key.map(todo).join('')}</div></section>` : ''}
    ${p.rest.length ? `<section class="stack msec"><h2 class="h2">${p.key.length ? '其他' : L + '要做的'}</h2><div class="card mlist">${p.rest.map(todo).join('')}</div></section>` : ''}
    ${p.done.length ? `<section class="stack msec"><h2 class="h2">做完的 <span class="sub">${p.done.length}</span></h2><div class="card mlist">${p.done.map((t) => `<div class="li mrow"><div class="mrow-main sub mwrap"><s>${esc(t.title)}</s></div><button class="btn ghost" data-act="mitem" data-id="${esc(t.id)}" data-v="open">没做完</button></div>`).join('')}</div></section>` : ''}
    ${p.upper && p.upper.length ? `<section class="stack msec"><h2 class="h2">${(LAYERS.find((x) => x[0] === p.upperLayer) || ['', ''])[1]}的目标</h2><div class="card stack">${p.upper.map((g) => `<div><div class="mhead"><span class="mwrap">${esc(g.title)}</span><span class="sub">${g.kids ? `${g.kidsDone}/${g.kids}` : g.pct + '%'}</span></div><div class="meter" role="progressbar" aria-valuenow="${g.pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${g.pct}%"></i></div></div>`).join('')}</div></section>` : ''}
`;
}

const extraPath = (tab) => (tab === 'all' ? '/api/projects' : tab === 'inbox' ? '/api/inbox' : tab === 'plan' ? '/api/plan?layer=' + m.layer : '');
const TAB_ICON = {
  next: 'M6 3h12v18H6zm3 4v2h6V7zm0 4v2h6v-2zm0 4v2h4v-2z',
  all: 'M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z',
  inbox: 'M7 4h10l4 9v7H3v-7zm1.3 2-2.9 7H9l1.5 2.5h3L15 13h3.6l-2.9-7z',
  plan: 'M7 3h2v2h6V3h2v2h3v16H4V5h3zm-1 7v9h12v-9z',
};
function nav(tab, st) {
  const n = st ? { next: queueOf(st).length, inbox: st.inboxCounts.capture + st.inboxCounts.suggestion + st.inboxCounts.idea } : {};
  return `<nav class="mnav" aria-label="底部导航"><div class="mnav-in">${TABS.map(([k, v, h]) => `<a href="${h}" class="${tab === k ? 'on' : ''}" ${tab === k ? 'aria-current="page"' : ''}>${TAB_ICON[k] ? `<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="${TAB_ICON[k]}"/></svg>` : ''}${v}${n[k] ? `<b>${n[k]}</b>` : ''}</a>`).join('')}</div></nav>`;
}

async function vMobile() {
  mark();
  const tab = curTab(); const xp = extraPath(tab);
  let st; let x;
  try {
    [st, x] = await Promise.all([load('/api/state'), xp ? load(xp) : null]);
    if (x && x.error) throw new Error('电脑上的谛听没有正常回应，等一下再试。');
    m.cache.state = st; if (xp) m.cache[xp] = x; m.at = Date.now(); m.err = '';
  } catch (e) { m.err = e.message; st = m.cache.state; x = xp ? m.cache[xp] : null; }
  setTimeout(() => { if (onMobile()) document.title = '谛听 · ' + TABS.find((t) => t[0] === tab)[1]; }, 0);
  const title = TABS.find((t) => t[0] === tab)[1];
  if (!st || (xp && !x)) {
    return `<div class="mob"><header class="mtop sm-titlebar"><span></span><h1 class="sm-titlebar__title"><img src="/icons/diting-64.png" width="26" height="26" alt="谛听">${title}</h1><span></span></header>
      <div class="mbody"><div class="card stack mempty"><div class="title">现在看不到内容</div><div class="mwrap">${esc(m.err)}</div><button class="btn pri mfull" data-act="mrefresh">再试一次</button></div></div></div>${nav(tab, st)}`;
  }
  const body = tab === 'all' ? vAll(st, x) : tab === 'inbox' ? vInbox(st, x) : tab === 'plan' ? vPlan(st, x) : vNext(st);
  const run = st.running.length;
  const wait = queueOf(st).length;
  return `<div class="mob"><header class="mtop">
      <div class="sm-titlebar"><button class="sm-btn sm-bar-btn mrefresh" data-act="mrefresh" aria-label="刷新，上次更新在 ${hhmm(m.at)}" title="刷新">刷新</button><h1 class="sm-titlebar__title"><img src="/icons/diting-64.png" width="26" height="26" alt="谛听">${title}</h1><span></span></div>
      <div class="pstat rowx sp nowrap"><span class="rowx nowrap" style="gap:8px"><span class="lamp ${st.menubar.state === 'p0' ? 'p0' : wait ? 'wait' : 'idle'}"></span><span class="pstat-n">等我 ${wait} 件${run ? `<span class="sub"> · 在跑 ${run} 个</span>` : ''}</span></span><button class="tag ${st.wip.over ? 'p1' : ''}" data-act="wipinfo" data-doing="${st.wip.doing}" data-limit="${st.wip.limit}">${st.wip.over ? `<span class="lamp over"></span>在做 ${st.wip.doing}，多了 ${st.wip.doing - st.wip.limit} 个` : `在做 ${st.wip.doing} / 上限 ${st.wip.limit}`}</button></div>
    </header>
    <div class="mbody">${banners(st, tab)}${body}</div></div>${nav(tab, st)}`;
}

// ---------- 动作 ----------
const undoOf = (key) => async () => { await send('/api/entry', { key, action: 'undo' }); render(true); };
Object.assign(A, {
  async mrefresh(d, el) { busy(el); await render(true); if (!onMobile()) return; toast(m.err ? '还是连不上。' : `刷新了，${hhmm(m.at)} 的内容。`); },
  mgo(d) { ui.focus = d.key; if (curTab() === 'next') { render(false); } else location.hash = '#/m'; },
  mfold(d) { m.open[d.k] = !!d.v; render(true); },
  mlayer(d) { m.layer = d.v; render(true); },
  async mlater(d, el, when) { busy(el); const r = await send('/api/entry', { key: d.key, action: 'later', arg: laterArg(when) }); if (r.ok) { if (ui.focus === d.key) ui.focus = ''; toast(when === 'tomorrow' ? '好，明早 9 点再放回来。' : '好，两小时后再放回来。', undoOf(d.key)); } render(true); },
  async mdone(d, el) { busy(el); const r = await send('/api/entry', { key: d.key, action: 'done' }); if (r.ok) { if (ui.focus === d.key) ui.focus = ''; toast(d.type === 'item' ? '做完了。' : '划掉了。它下次停下来等你时还会出现。', undoOf(d.key)); } render(true); },
  async mmore(d, el) {
    const session = d.type === 'session';
    const opts = [['later', '两小时后再说'], ['tomorrow', '明天再说']].concat(session && d.pid ? [['park', '停放这个项目'], ['prio', `调优先级（现在：${d.prio || '没定'}）`]] : []);
    if (!session) opts.push(['drop', '不做了', 'warn']);
    const v = await sheet(d.name || '更多操作', '', opts);
    if (v === 'later' || v === 'tomorrow') return A.mlater(d, el, v);
    if (v === 'park') return A.mpark(d, el);
    if (v === 'prio') return A.mprio(d, el);
    if (v === 'drop') { const r = await send('/api/entry', { key: d.key, action: 'drop' }); if (r.ok) toast('不做了，划掉了。', undoOf(d.key)); render(true); }
  },
  async munsnooze(d, el) { busy(el); const r = await send('/api/entry', { key: d.key, action: 'unsnooze' }); if (r.ok) toast('拿回来了，在“等我”里。'); render(true); },
  async mpark(d, el) {
    if (!d.pid) return toast('这件事不属于哪个项目，没法停放。');
    const reason = await askText(`停放“${d.name || '这个项目'}”`, '为什么先放下（可以不写）', '停放', false); if (reason === null) return;
    busy(el); const r = await send('/api/project/' + d.pid, { action: 'park', reason });
    if (r.ok) toast('停放了，在“全景”里可以恢复。'); render(true);
  },
  async mresume(d, el) { busy(el); const r = await send('/api/project/' + d.pid, { action: 'resume' }); if (r.ok) toast('恢复了。'); render(true); },
  async mprio(d, el) {
    if (!d.pid) return toast('这件事不属于哪个项目，没法调优先级。');
    const cur = d.prio || '';
    const v = await sheet(`“${d.name || '这个项目'}”的优先级`, '越靠前越先排到你面前。', PRIOS.map(([k, label]) => [k, label + (k === cur ? '（现在）' : ''), k === cur ? 'cur' : '']));
    if (v === null || v === cur) return;
    busy(el); const r = await send('/api/project/' + d.pid, { action: 'priority', value: v });
    if (r.ok) toast(v ? `改成 ${v} 了。` : '优先级去掉了。'); render(true);
  },
  async mproj(d, el) {
    const parked = d.status === 'parked';
    const v = await sheet(d.name || '这个项目', parked ? '已经停放。' : '', [['prio', `调优先级（现在：${d.prio || '没定'}）`], parked ? ['resume', '恢复，接着做', 'pri'] : ['park', '停放，先放下']]);
    if (v === 'prio') return A.mprio(d, el);
    if (v === 'park') return A.mpark(d, el);
    if (v === 'resume') return A.mresume(d, el);
  },
  async mitem(d, el) { busy(el); const r = await send('/api/item/' + d.id, { status: d.v }); if (r.ok) toast(d.v === 'done' ? '标成做完了。' : '放回去了。'); render(true); },
});

// 手机上习惯点外面的灰底关掉弹出面板：点在面板框外面时当作取消
document.getElementById('dlg').addEventListener('click', (e) => {
  const d = e.currentTarget;
  if (!onMobile() || e.target !== d || !d.open) return;
  const r = d.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close('');
});

// 让按下的反馈在手机上生效；离开手机页时去掉手机页专用的样式开关
document.addEventListener('touchstart', () => {}, { passive: true });
addEventListener('hashchange', mark);
mark();

// 窄屏上打开了电脑版的页面时，给一个回手机版的入口（菜单栏里的小窗不显示）
if (!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.diting)) {
  const back = document.createElement('a');
  back.className = 'mback'; back.href = '#/m'; back.textContent = '回手机版';
  document.body.appendChild(back);
}

routes.m = vMobile;
})();
