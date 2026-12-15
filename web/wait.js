// 谛听 v2 · 等我：左边队列，右边续接卡。设计稿 design/mobbin/v2/index.html
'use strict';
PAGES.wait = (() => {
  let root = null, items = [], cur = 0, hist = [], shown = null, popHl = 1, snz = [], snzOpen = false;
  const opened = {};          // key → /api/open 的结果（命令、提示）
  const leaving = new Set();  // 正在离开的（动画中），刷新时别又画回来
  let seen = null;            // 见过的 key，新来的打一个小蓝点
  const fresh = new Set();
  const GL = { 0: '紧急', 1: '高', 2: '中', 3: '低', 4: '不急 · 未设' };
  const okIcon = '<svg class="pi ok" viewBox="0 0 16 16"><rect class="bg" x="1" y="1" width="14" height="14" rx="7"/><path d="M5 8.2l2 2 4-4.2" stroke="#fff" stroke-width="1.8" fill="none"/></svg>';

  function model(e) {
    const { proj, t } = splitTitle(e);
    const p = pNum(e.priority);          // 手动设的（优先级菜单用）
    const ep = pNum(e.prio ?? e.priority); // 实际档位：没手动设就是自动算的
    const auto = !!e.prioAuto;
    const agent = e.type === 'session';
    const src = agent ? (e.agent || '会话') : (e.tag && !/前$|^今天$|^P[0-3]$/.test(e.tag) ? e.tag : '待办');
    return { id: e.key, e, p, ep, auto, g: ep ?? 4, proj: proj || (agent ? '' : '自己的事'), pid: e.projectId || '', t: t || '（没有标题）', why: whyOf(e), agent, src, since: e.since, card: e.card || {} };
  }
  function build(S) {
    const L = (S.waiting || []).filter((e) => !leaving.has(e.key)).map(model);
    // 服务端已按优先级 + 最近动静排好；这里只把同组的放在一起（稳定排序）
    L.sort((a, b) => a.g - b.g);
    if (!seen) seen = new Set(L.map((x) => x.id));
    L.forEach((x) => { if (!seen.has(x.id)) { seen.add(x.id); fresh.add(x.id); } });
    snz = (S.snoozed || []).map(model);
    return L;
  }

  // ───── 列表 ─────
  const rowHtml = (it, on, arrive) => `<div class="row${on ? ' on' : ''}${arrive ? ' arrive' : ''}" data-id="${esc(it.id)}">
      <span class="pic">${pIcon(it.ep, it.auto)}</span>
      <div><div class="t">${esc(it.t)}</div>
        <div class="m">${it.proj ? `<span>${esc(it.proj)}</span><span>·</span>` : ''}<span class="why w-${it.why}">${WHY[it.why]}</span></div></div>
      <div class="r"><time>${agoShort(it.since)}</time>
        <div class="qa"><button data-q="done" title="完成 E">${svg('done')}</button><button data-q="snooze" title="稍后 H">${svg('snooze')}</button></div></div>
      ${fresh.has(it.id) ? '<i class="new"></i>' : ''}
    </div>`;
  function snzHtml() {
    if (!snz.length) return '';
    return `<div class="lsnz${snzOpen ? ' open' : ''}" data-id="snzbox"><div class="grp" data-snz><svg viewBox="0 0 10 10"><path d="M3 1.5L6.5 5 3 8.5"/></svg>已稍后 <span class="c">${snz.length}</span></div>
      ${snzOpen ? snz.map((it) => `<div class="row" data-sid="${esc(it.id)}"><span class="pic">${pIcon(it.ep, it.auto)}</span><div><div class="t">${esc(it.t)}</div><div class="m">${it.proj ? `<span>${esc(it.proj)}</span><span>·</span>` : ''}<span>${WHY[it.why]}</span></div></div><div class="r"><button class="btn sm" data-unsnz="${esc(it.id)}">现在处理</button></div></div>`).join('') : ''}</div>`;
  }
  function renderList(arrive) {
    const rows = $('#rows', root); if (!rows) return;
    if (!items.length) { rows.innerHTML = '<div class="lempty"><b>没有等你的事</b>Agent 停下来等你、或者今天要做的事，会出现在这里</div>' + snzHtml(); return; }
    let h = '', last = null;
    items.forEach((it, i) => {
      if (it.g !== last) { last = it.g; h += `<div class="grp" data-g="${it.g}" data-id="g${it.g}">${GL[it.g]} <span class="c">${items.filter((x) => x.g === it.g).length}</span></div>`; }
      h += rowHtml(it, i === cur, arrive && arrive.has(it.id));
    });
    rows.innerHTML = h + snzHtml();
  }
  function markSel() {
    $$('#rows .row[data-id]', root).forEach((r) => r.classList.toggle('on', r.dataset.id === items[cur]?.id));
    const on = $('#rows .row.on', root); if (on) on.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // ───── 续接卡 ─────
  const blk = (t, r, body, cls = '') => `<section class="blk ${cls}"><div class="bh"><b>${t}</b>${r ? `<span class="r">${r}</span>` : ''}</div>${body}</section>`;
  function openBox(it) {
    const o = opened[it.id]; if (!o) return '';
    return `<div class="openbox"><div>${esc(o.msg || '')}</div>
      ${o.cmd ? `<div class="cmd"><span>${esc(o.cmd)}</span><button class="btn sm" data-copy="${esc(o.cmd)}">复制</button></div>` : ''}
      ${o.axGuide ? '<div><button class="btn sm" data-ax>打开辅助功能设置</button></div>' : ''}</div>`;
  }
  function renderDoc(dir) {
    const it = items[cur];
    const doc = $('#doc', root);
    $('#empty', root).classList.toggle('show', !it);
    $('#actions', root).classList.toggle('hide', !it);
    $('#scroll', root).style.visibility = it ? 'visible' : 'hidden';
    if (!it) { $('#crumb', root).innerHTML = ''; $('#pos', root).textContent = ''; fillEmpty(); return; }
    if (fresh.has(it.id)) {
      fresh.delete(it.id);
      const nd = $(`.row[data-id="${CSS.escape(it.id)}"] .new`, root);
      if (nd) nd.animate([{ transform: 'scale(1)' }, { transform: 'scale(0)' }], { duration: 200, easing: 'ease-in' }).onfinish = () => nd.remove();
    }
    const c = it.card;
    $('#crumb', root).innerHTML = `${it.proj ? (it.pid ? `<a href="#/project/${esc(it.pid)}"><b>${esc(it.proj)}</b></a>` : `<b>${esc(it.proj)}</b>`) + '<span>/</span>' : ''}<span class="src">${srcDot(it.src)}${esc(it.src)}</span>`;
    $('#pos', root).textContent = `${cur + 1} / ${items.length}`;
    const goB = $('.ab[data-a="go"]', root), sep = $('#actions .sep', root);
    const canGo = it.agent && !REMOTE;
    goB.style.display = canGo ? '' : 'none'; sep.style.display = canGo ? '' : 'none';
    $('#dropB', root).style.display = it.agent ? 'none' : '';
    $('.ab[data-a="done"]', root).classList.toggle('pri', !canGo);

    const pv = `${pIcon(it.ep, it.auto)}${pLabel(it.ep, it.auto)}`;
    const cells = [['优先级', pv], ['项目', esc(it.proj || '—')], ['来源', esc(it.src)], [it.agent ? '等了' : '加入', esc(it.e.waited || ago(it.since))]];
    let h = `<div class="dhead"><div class="sub"><span class="why-tag w-${it.why}"><i></i>${WHY[it.why]}</span><span>${it.agent ? '停在' : '加入于'} ${ago(it.since)}</span></div>
      <h2>${esc(it.t)}</h2>
      <dl class="meta only-narrow">${cells.map((x) => `<div><dt>${x[0]}</dt><dd>${x[1]}</dd></div>`).join('')}</dl></div>`;
    if (it.agent) {
      if (c.asked) h += blk('任务', '', `<p class="ask-t">${esc(c.asked)}</p>`);
      if (c.did) h += blk('进展', '', `<p class="honest">${esc(c.did)}</p>`);
      if (c.need) {
        const r = c.by === 'ai' ? 'AI 根据会话末尾概括' : '按规则判断';
        h += it.why === 'info' ? blk('接下来', r, `<p class="honest">${esc(c.need)}</p>`) : blk('需要你做什么', r, `<p class="q">${esc(c.need)}</p>${openBox(it)}`, 'decide');
      }
      if (it.why === 'info' || !c.need) h += openBox(it);
      if (!c.asked && !c.did && !c.need) h += blk('说明', '', `<p class="honest">还没读懂这个会话。打开它看一眼最后几句。</p>`);
    } else {
      h += blk('内容', '', `<p class="ask-t">${esc(it.e.detail || it.t)}</p>`);
      h += blk('说明', '', `<p class="honest">${it.why === 'reply' ? `来自${esc(it.src)}，已经接受进计划。回完点「完成」。` : it.why === 'due' ? `今天到期。做完点「完成」，不打算做了点「不做了」。` : '这是你自己记下的事。做完点「完成」，不打算做了点「不做了」。'}</p>`);
    }
    let rail = `<h6>详情</h6>
      <dl class="pr"><dt>优先级</dt><dd>${it.pid ? `<button class="pl" data-pri>${pv}</button>` : pv}</dd></dl>
      <dl class="pr"><dt>项目</dt><dd>${it.pid ? `<a class="pl" href="#/project/${esc(it.pid)}">${esc(it.proj)}</a>` : esc(it.proj || '—')}</dd></dl>
      <dl class="pr"><dt>来源</dt><dd><span class="src">${srcDot(it.src)}${esc(it.src)}</span></dd></dl>
      <dl class="pr"><dt>${it.agent ? '等了' : '加入'}</dt><dd>${esc(it.e.waited || ago(it.since))}</dd></dl>`;
    if (it.agent && c.at) rail += `<hr><h6>卡片</h6><dl class="pr"><dt>写于</dt><dd>${ago(c.at)}</dd></dl><dl class="pr"><dt>由</dt><dd>${c.by === 'ai' ? 'AI 概括' : '规则'}</dd></dl>`;
    if (opened[it.id]?.cmd) rail += `<hr><h6>回到会话</h6><div class="rc">${esc(opened[it.id].cmd)}</div><div class="rcb"><button data-copy="${esc(opened[it.id].cmd)}">复制</button></div>`;
    doc.innerHTML = `<div class="dmain">${h}</div><aside class="rail">${rail}</aside>`;
    doc.dataset.key = it.id; doc.dataset.sig = sig(it);
    doc.classList.remove('in-down', 'in-up'); void doc.offsetWidth;
    if (dir) doc.classList.add(dir > 0 ? 'in-down' : 'in-up');
    if (dir !== 0) $('#scroll', root).scrollTop = 0;
  }
  const sig = (it) => JSON.stringify([it.card, it.p, it.proj, it.why, !!opened[it.id]]);
  function fillEmpty() {
    const S = APP.state || {};
    const m = $('#empty .meta', root); if (!m) return;
    m.innerHTML = `<div><b>${(S.running || []).length}</b><span>个会话在跑</span></div>
      <div><b>${S.reviewDue ? '待做' : '21:00'}</b><span>每日回顾</span></div>
      <div><b>¥${Math.round(S.spendWeek || 0)}</b><span>本周花费</span></div>`;
    $('#undoAll', root).style.visibility = hist.length ? 'visible' : 'hidden';
  }

  // ───── 计数 ─────
  function setCount() {
    const n = items.length, el = $('#count', root);
    APP.nav && APP.nav('wait', n || '');
    const st = $('#state', root);
    const n0 = items.filter((i) => i.p === 0).length, nErr = items.filter((i) => i.why === 'err').length;
    st.classList.toggle('alert', !!n0 || !!nErr); st.classList.toggle('calm', !n0 && !nErr);
    $('span', st).textContent = n === 0 ? '全部处理完了' : n0 ? `${n0} 件紧急` : nErr ? `${nErr} 件出错停下` : '没有紧急的';
    if (n === shown) return;
    if (shown == null) { el.innerHTML = `<span class="in">${n}</span>`; shown = n; return; }
    el.classList.toggle('rev', n > shown);
    el.innerHTML = `<span class="out">${shown}</span><span class="in">${n}</span>`;
    shown = n;
  }

  // ───── 动作 ─────
  function select(i, dir) {
    if (!items.length) return;
    i = Math.max(0, Math.min(items.length - 1, i));
    if (i === cur && dir) { nudge(); return; }
    const d = dir ?? (i > cur ? 1 : -1);
    cur = i; markSel(); renderDoc(d);
  }
  const nudge = () => $('#doc', root).animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-4px)' }, { transform: 'translateY(0)' }], { duration: 220, easing: 'ease-out' });
  function pressBtn(a) { const b = $(`.ab[data-a="${a}"]`, root); if (!b) return; b.classList.add('press'); setTimeout(() => b.classList.remove('press'), 120); }
  function shake(el) { el.animate([{ transform: 'translateX(-50%)' }, { transform: 'translateX(calc(-50% - 6px))' }, { transform: 'translateX(calc(-50% + 6px))' }, { transform: 'translateX(calc(-50% - 3px))' }, { transform: 'translateX(-50%)' }], { duration: 300 }); }

  function animateOut(it, kind) {
    const rows = $('#rows', root);
    const row = $(`.row[data-id="${CSS.escape(it.id)}"]`, rows);
    if (!row) return;
    if (kind === 'done') $('.pic', row).innerHTML = okIcon;
    row.classList.add(kind === 'done' ? 'done' : kind === 'later' ? 'snz' : 'drop');
    row.removeAttribute('data-id'); // 不参与之后的 FLIP 对位
    const g = $(`.grp[data-g="${it.g}"]`, rows);
    const left = items.filter((x) => x.g === it.g).length;
    setTimeout(() => {
      row.style.height = row.offsetHeight + 'px'; void row.offsetHeight; row.classList.add('collapse');
      if (g) { if (!left) { g.style.height = g.offsetHeight + 'px'; void g.offsetHeight; g.classList.add('collapse'); } else $('.c', g).textContent = left; }
      setTimeout(() => { row.remove(); if (g && !left) g.remove(); }, 280);
    }, kind === 'done' ? 260 : 200);
  }
  async function removeCurrent(kind, arg, msg) {
    const it = items[cur]; if (!it) return;
    const idx = cur;
    leaving.add(it.id);
    items.splice(idx, 1);
    if (cur >= items.length) cur = items.length - 1;
    animateOut(it, kind);
    setTimeout(() => { markSel(); renderDoc(1); setCount(); if (!items.length) setTimeout(() => renderList(), 320); }, 140);
    const r = await post('/api/entry', { key: it.id, action: kind, arg });
    leaving.delete(it.id);
    if (!r.ok) { refresh(true); return; }
    hist.push({ it, idx, kind });
    toast(msg, { undo: () => undo() });
  }
  async function undo() {
    const h = hist.pop(); if (!h) return;
    const r = await post('/api/entry', { key: h.it.id, action: 'undo' });
    if (!r.ok) return;
    items.splice(Math.min(h.idx, items.length), 0, h.it); cur = items.indexOf(h.it);
    renderList(new Set([h.it.id])); renderDoc(-1); setCount();
    toast('已退回「等我」');
  }
  async function go() {
    const it = items[cur]; if (!it || !it.agent || REMOTE) return;
    pressBtn('go');
    toast(`正在打开 ${it.src} · ${it.t}`, { kind: 'go' });
    const r = await post('/api/open', { key: it.id });
    if (!r.ok) return;
    if (r.jumped) { toast(r.msg, { kind: 'go' }); return; }
    opened[it.id] = r;
    if (items[cur] === it) renderDoc(0);
  }
  function act(a) {
    const it = items[cur]; if (!it && a !== 'undo') return;
    if (a !== 'snooze') pressBtn(a);
    if (a === 'go') return go();
    if (a === 'done') return removeCurrent('done', undefined, it.agent ? '已处理，等它下次停下再出现' : '已完成');
    if (a === 'snooze') { pressBtn('snooze'); return togglePop(); }
    if (a === 'drop') {
      if (it.agent) { shake($('#actions', root)); toast('Agent 的会话不能标「不做了」，可以先「稍后」', { kind: 'warn' }); return; }
      return removeCurrent('drop', undefined, '不做了');
    }
    if (a === 'undo') return undo();
  }

  // ───── 稍后 ─────
  let SNZ = [];
  function buildPop() {
    $('#pop', root).innerHTML = '<h6>稍后再提醒我</h6>' + SNZ.map((s, i) => `<button data-s="${i}" class="${i === popHl ? 'hl' : ''}"><b style="font-weight:500">${s.label}${s.def ? '<em class="def">默认</em>' : ''}</b><span>${s.when}</span><kbd>${i + 1}</kbd></button>`).join('');
  }
  function togglePop(force) {
    const p = $('#pop', root); if (!p) return;
    const open = force ?? !p.classList.contains('open');
    if (open) {
      SNZ = snoozeOpts(); popHl = Math.max(0, SNZ.findIndex((s) => s.def)); buildPop();
      const b = $('#snzB', root).getBoundingClientRect(), m = $('.main', root).getBoundingClientRect();
      p.style.left = (b.left - m.left + b.width / 2 - 134) + 'px';
    }
    p.classList.toggle('open', open);
  }
  function snooze(i) { const s = SNZ[i]; if (!s) return; togglePop(false); removeCurrent('later', s.h, `稍后 · ${s.when} 再出现`); }

  // ───── 刷新（数据变了）：按 key 对位，连续移动 ─────
  function refresh(force) {
    if (!root || !APP.state) return;
    const curKey = items[cur]?.id;
    const next = build(APP.state);
    const oldKeys = new Set(items.map((x) => x.id));
    const arrive = new Set(next.filter((x) => !oldKeys.has(x.id)).map((x) => x.id));
    const same = !force && next.length === items.length && next.every((x, i) => x.id === items[i].id && sig(x) === sig(items[i]));
    items = next;
    let k = items.findIndex((x) => x.id === curKey);
    if (k < 0) k = Math.min(cur, items.length - 1);
    cur = Math.max(0, k);
    if (!same) flip($('#rows', root), () => renderList(arrive), { enter: false });
    else { const box = $('.lsnz', root); if (box && +$('.c', box).textContent !== snz.length) renderList(); }
    const doc = $('#doc', root), it = items[cur];
    if (!it || doc.dataset.key !== it.id) renderDoc(it && doc.dataset.key ? 1 : 0);
    else if (doc.dataset.sig !== sig(it)) renderDoc(0);
    setCount();
    if (!it) fillEmpty();
  }

  // ───── 挂载 ─────
  function mount(el) {
    root = el;
    el.innerHTML = `<section class="list">
      <div class="lhead"><div class="count" id="count"></div><div class="sub"><b>件等你</b><div class="state" id="state"><i></i><span></span></div></div>
        <button class="srchB" id="srchB" title="搜全部会话（⌘F 或 /）"><svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>搜会话<kbd>⌘F</kbd></button></div>
      <div class="rows" id="rows"></div>
    </section>
    <main class="main">
      <div class="bar"><div class="crumb" id="crumb"></div>
        <div class="pos"><span id="pos"></span>
          <button id="prevB" title="上一件 K"><svg viewBox="0 0 16 16"><path d="M4 10l4-4 4 4"/></svg></button>
          <button id="nextB" title="下一件 J"><svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg></button></div></div>
      <div class="scroll" id="scroll"><article class="doc split" id="doc"></article></div>
      <div class="empty" id="empty">
        <div class="big">全部处理完了。<br><em>可以专心做自己的事。</em></div>
        <div class="meta"></div>
        <button class="back" id="undoAll"><kbd>Z</kbd> 撤销上一步</button>
      </div>
      <div class="actions" id="actions">
        <button class="ab pri" data-a="go">${svg('go')}<span>打开会话</span><kbd>↵</kbd></button>
        <div class="sep"></div>
        <button class="ab" data-a="done">${svg('done')}完成<kbd>E</kbd></button>
        <button class="ab" data-a="snooze" id="snzB">${svg('snooze')}稍后<kbd>H</kbd></button>
        <button class="ab" data-a="drop" id="dropB">${svg('drop')}不做了<kbd>⌫</kbd></button>
      </div>
      <div class="pop" id="pop"></div>
    </main>`;
    items = build(APP.state || {}); cur = 0; shown = null;
    renderList(); renderDoc(); setCount();

    $('#rows', el).addEventListener('click', async (e) => {
      if (e.target.closest('[data-snz]')) { snzOpen = !snzOpen; renderList(); return; }
      const un = e.target.closest('[data-unsnz]');
      if (un) { const r = await post('/api/entry', { key: un.dataset.unsnz, action: 'unsnooze' }); if (r.ok) toast('已放回队列'); return; }
      const row = e.target.closest('.row[data-id]'); if (!row) return;
      const i = items.findIndex((x) => x.id === row.dataset.id); if (i < 0) return;
      const q = e.target.closest('[data-q]');
      if (i !== cur) select(i);
      if (q) act(q.dataset.q);
    });
    $('#doc', el).addEventListener('click', (e) => {
      const cp = e.target.closest('[data-copy]'); if (cp) { copyText(cp.dataset.copy, cp); return; }
      if (e.target.closest('[data-ax]')) { tell({ axGuide: 1 }); return; }
      const pb = e.target.closest('[data-pri]');
      if (pb) {
        const it = items[cur];
        menu(pb, [0, 1, 2, 3, null].map((n) => ({ label: `${pIcon(n)} ${PN[n]}`, on: it.p === n, v: n == null ? '' : 'P' + n, small: n === 0 ? '整个项目' : '' })), async (m) => {
          const r = await post('/api/project/' + it.pid, { action: 'priority', value: m.v });
          if (r.ok) toast(`「${it.proj}」优先级改为 ${PN[m.v === '' ? null : pNum(m.v)]}`);
        });
      }
    });
    $$('.ab', el).forEach((b) => b.addEventListener('click', () => act(b.dataset.a)));
    $('#pop', el).addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (b) snooze(+b.dataset.s); });
    $('#srchB', el).onclick = () => SEARCH.open();
    $('#prevB', el).onclick = () => select(cur - 1, -1);
    $('#nextB', el).onclick = () => select(cur + 1, 1);
    $('#undoAll', el).onclick = () => undo();
    document.addEventListener('click', outside);
  }
  function outside(e) { const p = root && $('#pop', root); if (p && p.classList.contains('open') && !p.contains(e.target) && !e.target.closest('#snzB, .qa')) togglePop(false); }
  function unmount() { document.removeEventListener('click', outside); root = null; }

  function keys(e) {
    const p = $('#pop', root);
    if (p && p.classList.contains('open')) {
      if (/^[1-6]$/.test(e.key)) { snooze(+e.key - 1); return true; }
      if (e.key === 'ArrowDown' || e.key === 'j') { popHl = Math.min(SNZ.length - 1, popHl + 1); buildPop(); return true; }
      if (e.key === 'ArrowUp' || e.key === 'k') { popHl = Math.max(0, popHl - 1); buildPop(); return true; }
      if (e.key === 'Enter') { snooze(popHl); return true; }
      if (e.key.toLowerCase() === 'h') { togglePop(false); return true; }
      return true;
    }
    const k = e.key;
    if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); select(cur + 1, 1); }
    else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); select(cur - 1, -1); }
    else if (k === 'Enter') act('go');
    else if (k === 'e') act('done');
    else if (k === 'h') act('snooze');
    else if (k === 'z') act('undo');
    else if (k === 'Backspace' || k === '#') act('drop');
    else return false;
    return true;
  }
  function esc_() { const p = root && $('#pop', root); if (p && p.classList.contains('open')) { togglePop(false); return true; } return false; }
  function palette(has) {
    const it = items[cur], L = [];
    if (it) {
      if (it.agent && !REMOTE) has('打开会话') && L.push({ g: '这一件', ic: 'go', t: '打开会话', k: '↵', run: () => act('go') });
      has('完成') && L.push({ g: '这一件', ic: 'done', t: '完成', k: 'E', run: () => act('done') });
      has('稍后') && L.push({ g: '这一件', ic: 'snooze', t: '稍后…', k: 'H', run: () => act('snooze') });
    }
    if (hist.length && has('撤销')) L.push({ g: '这一件', ic: 'undo', t: '撤销上一步', k: 'Z', run: () => undo() });
    items.forEach((x, i) => { if (i !== cur && has(x.t + x.proj)) L.push({ g: '跳到', ic: 'jump', t: x.t, sm: x.proj, run: () => select(i) }); });
    return { ctx: it ? `${it.proj ? it.proj + ' · ' : ''}${it.t}` : '', items: L };
  }
  return { mount, unmount, refresh, keys, esc: esc_, palette, title: '等我' };
})();
