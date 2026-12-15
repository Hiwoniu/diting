// 谛听 v2 · 搜会话：在全部会话里按关键词找，不用选时间。⌘F 或 / 拉起。
// 左边是结果：最匹配的几条在最前，其余按今天、昨天、近 7 天…分组；每条带上命中那句话，标明是你说的还是 Agent 说的。
// 右边是预览：选中一条就显示命中那句前后的几句对话，不用急着打开会话。
'use strict';
const SEARCH = (() => {
  let el = null, q = '', hl = 0, hits = [], ctl = null, tm = 0, seq = 0, lastKey = '';
  let pvTm = 0, pvSeq = 0;
  const pvCache = new Map();
  const STATE = { running: '在跑', waiting: '等你', closed: '' };

  function build() {
    if (el) return;
    el = document.createElement('div');
    el.className = 'srch-wrap';
    el.innerHTML = `<div class="srch-veil"></div>
      <div class="srch" role="dialog" aria-label="搜会话">
        <div class="srch-in"><svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>
          <input id="srchIn" placeholder="搜全部会话：说过的话、Agent 的回复、项目… 拼音也行" autocomplete="off" spellcheck="false">
          <span class="srch-meta" id="srchMeta"></span><kbd>Esc</kbd></div>
        <div class="srch-body">
          <div class="srch-res" id="srchRes"></div>
          <div class="srch-pv" id="srchPv"></div>
        </div>
        <div class="srch-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 打开会话</span><span><kbd>⌘</kbd><kbd>↵</kbd> 去项目</span></div>
      </div>`;
    document.body.appendChild(el);
    $('.srch-veil', el).onclick = close;
    const inp = $('#srchIn', el);
    // 输入法组字时不查，组完（compositionend）再查
    inp.addEventListener('input', (e) => { q = inp.value; if (!e.isComposing) schedule(); });
    inp.addEventListener('compositionend', () => { q = inp.value; schedule(); });
    $('#srchRes', el).addEventListener('click', (e) => {
      const p = e.target.closest('[data-proj]'); if (p) { e.stopPropagation(); goProject(hits[+p.dataset.proj]); return; }
      const r = e.target.closest('.sq[data-i]'); if (!r) return;
      // 单击选中看预览，再点一次（或双击）打开
      const i = +r.dataset.i;
      if (i === hl) openHit(hits[hl]); else { hl = i; mark(false); }
    });
    $('#srchPv', el).addEventListener('click', (e) => {
      if (e.target.closest('[data-open]')) openHit(hits[hl]);
      else if (e.target.closest('[data-goproj]')) goProject(hits[hl]);
    });
  }

  const isOpen = () => !!el && el.classList.contains('open');
  // text：带进来的查询词（从聚焦搜索、⌘K 跳过来时）。第二个参数是旧版的时间范围，已经不用了
  function open(text) {
    build();
    el.classList.add('open');
    const inp = $('#srchIn', el);
    if (typeof text === 'string') { inp.value = text; q = text; }
    setTimeout(() => { inp.focus(); inp.select(); }, 20);
    run();
  }
  function close() { if (!isOpen()) return false; el.classList.remove('open'); $('#srchIn', el).blur(); if (ctl) ctl.abort(); return true; }
  // 本机查一次只要一两毫秒：第一个字、删空时立刻查，连着打字时只等一小会儿，免得每个键都发请求
  function schedule() { clearTimeout(tm); const t = q.trim(); tm = setTimeout(run, t.length <= 1 ? 0 : 40); }

  async function run() {
    clearTimeout(tm);
    const key = q.trim();
    if (ctl) ctl.abort();
    ctl = new AbortController();
    const my = ++seq;
    let j;
    try {
      const r = await fetch(`/api/sessions/search?q=${encodeURIComponent(key)}`, { signal: ctl.signal });
      j = await r.json();
    } catch (e) { if (e.name !== 'AbortError') $('#srchMeta', el).textContent = '没连上谛听'; return; }
    if (my !== seq) return; // 已经有更新的查询
    const keep = key === lastKey ? hits[hl]?.key : null;
    lastKey = key;
    hits = j.hits || [];
    hl = Math.max(0, keep ? hits.findIndex((h) => h.key === keep) : 0);
    $('#srchMeta', el).textContent = key
      ? `${j.total} 条${j.total > hits.length ? `，显示前 ${hits.length}` : ''}${j.ready === false ? ' · 还在读' : ''}`
      : `共 ${j.all} 条会话${j.ready === false ? ' · 还在读' : ''}`;
    $('#srchMeta', el).title = `谛听读取近 ${j.scanDays} 天的会话 · 这次查询 ${j.ms} 毫秒`;
    draw();
  }

  // 把关键词标出来（先转义再标，不会把用户的字当 HTML）。extra：拼音、近似词实际中的那几个字
  function hi(text, extra) {
    const s = esc(text);
    const words = [...q.trim().split(/\s+/), extra || ''].filter(Boolean);
    const terms = words.map((t) => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!terms.length) return s;
    return s.replace(new RegExp('(' + terms.join('|') + ')', 'gi'), '<mark>$1</mark>');
  }
  function when(ms) {
    const d = new Date(ms), now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay || Date.now() - ms < 3600000) return ago(ms);
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return '昨天 ' + hhmm(d);
    if (d.getFullYear() !== now.getFullYear()) return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(d)}`;
  }
  function draw() {
    const box = $('#srchRes', el);
    if (!hits.length) {
      box.innerHTML = `<div class="sq-empty"><b>${q.trim() ? '没找到' : '还没有会话'}</b>${q.trim() ? '<span>换个说法试试，拼音和英文拼错一个字母也能找</span>' : ''}</div>`;
      $('#srchPv', el).innerHTML = '';
      return;
    }
    let g = '', html = '';
    hits.forEach((h, i) => {
      if (h.group !== g) { g = h.group; html += `<div class="sq-g">${esc(g)}</div>`; }
      html += `<div class="sq${i === hl ? ' hl' : ''}" data-i="${i}">
        ${srcDot(h.agentLabel)}
        <div class="sq-b"><div class="sq-t"><span class="sq-tt">${hi(h.title)}</span>${STATE[h.state] ? `<span class="sq-st s-${h.state}">${STATE[h.state]}</span>` : ''}${h.fuzzy ? '<span class="sq-fz" title="靠拼音或近似拼写找到的">近似</span>' : ''}</div>
          ${h.snippet ? `<div class="sq-s">${h.who ? `<b class="w-${h.who === '你' ? 'u' : 'a'}">${h.who}</b>` : ''}${hi(h.snippet, h.mk)}</div>` : ''}
          <div class="sq-m"><span>${esc(h.agentLabel)}</span>${h.projectName ? `<span>·</span><button data-proj="${i}">${hi(h.projectName)}</button>` : ''}${h.branch ? `<span>·</span><span class="mono">${hi(h.branch)}</span>` : ''}</div></div>
        <time title="${esc(new Date(h.lastTs).toLocaleString())}">${when(h.lastTs)}</time>
      </div>`;
    });
    box.innerHTML = html;
    box.scrollTop = 0; mark();
  }
  function mark(scroll = true) {
    $$('#srchRes .sq', el).forEach((r) => r.classList.toggle('hl', +r.dataset.i === hl));
    if (scroll) $('#srchRes .sq.hl', el)?.scrollIntoView({ block: 'nearest' });
    preview();
  }

  // ---- 预览 ----
  // 上下键连着按时不每条都取，停一下再取；取过的记住
  function preview() {
    clearTimeout(pvTm);
    const h = hits[hl];
    if (!h) { $('#srchPv', el).innerHTML = ''; return; }
    const ck = `${h.key}\u0000${q.trim()}\u0000${h.at}`;
    const got = pvCache.get(ck);
    if (got) { drawPv(got, h); return; }
    $('#srchPv', el).classList.add('loading');
    pvTm = setTimeout(async () => {
      const my = ++pvSeq;
      let j;
      try { j = await (await fetch(`/api/sessions/preview?key=${encodeURIComponent(h.key)}&q=${encodeURIComponent(q.trim())}&at=${h.at}`)).json(); } catch { return; }
      if (my !== pvSeq || hits[hl] !== h) return;
      if (pvCache.size > 80) pvCache.clear();
      pvCache.set(ck, j);
      drawPv(j, h);
    }, 70);
  }
  function drawPv(j, h) {
    const box = $('#srchPv', el);
    box.classList.remove('loading');
    if (!j.ok) { box.innerHTML = `<div class="pv-empty">${esc(j.msg || '读不到这条会话')}</div>`; return; }
    const span = j.firstTs && j.lastTs && new Date(j.firstTs).toDateString() !== new Date(j.lastTs).toDateString()
      ? `${when(j.firstTs)} – ${when(j.lastTs)}` : when(j.lastTs || j.firstTs);
    box.innerHTML = `<div class="pv-h">
        <div class="pv-t">${hi(j.title)}</div>
        ${j.orig && j.orig !== j.title ? `<div class="pv-o" title="原标题">${hi(j.orig)}</div>` : ''}
        <div class="pv-m">${srcDot(j.agentLabel)}<span>${esc(j.agentLabel)}</span>${j.projectName ? `<span>·</span><span>${esc(j.projectName)}</span>` : ''}<span>·</span><span>${span}</span><span>·</span><span>你说了 ${j.prompts} 次</span></div>
      </div>
      <div class="pv-lines">
        ${j.before ? `<div class="pv-more">前面还有 ${j.before} 句</div>` : ''}
        ${j.lines.map((l) => `<div class="pv-l ${l.r === 'u' ? 'u' : 'a'}${l.hit ? ' hit' : ''}"><b>${l.r === 'u' ? '你' : esc(j.agentLabel || 'Agent')}</b><p>${hi(l.t, j.mk)}</p></div>`).join('')}
        ${j.after ? `<div class="pv-more">后面还有 ${j.after} 句</div>` : ''}
      </div>
      <div class="pv-act"><button class="btn sm pri" data-open>打开会话 <kbd>↵</kbd></button>${h.projectId ? '<button class="btn sm" data-goproj>去项目 <kbd>⌘↵</kbd></button>' : ''}</div>`;
    const hit = $('.pv-l.hit', box);
    const lines = $('.pv-lines', box);
    if (hit && lines) lines.scrollTop = Math.max(0, hit.offsetTop - lines.offsetTop - 40);
  }

  async function openHit(h) {
    if (!h) return;
    if (REMOTE) { goProject(h); return; }
    toast(`正在打开 ${h.agentLabel} · ${h.title}`, { kind: 'go' });
    const r = await post('/api/open', { key: h.key });
    if (!r.ok) return;
    close();
    // 没能调起程序（终端里的会话）：把续接命令放进剪贴板，贴到终端就能接上
    if (!r.opened && !r.jumped && r.cmd) { copyText(r.cmd); toast(r.msg + ' 续接命令已复制。', { kind: 'go', ms: 6000 }); }
    else toast(r.msg || '已打开', { kind: 'go', ms: 4200 });
  }
  function goProject(h) {
    if (!h || !h.projectId) { toast('这条会话没归到项目', { kind: 'warn' }); return; }
    close(); location.hash = '#/project/' + h.projectId;
  }

  // 浮层开着时吃掉所有按键；返回 true 表示处理过了
  function keys(e) {
    if (!isOpen()) return false;
    if (e.key === 'Escape') { close(); return true; }
    if (e.isComposing) return true;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { e.preventDefault(); hl = Math.min(hits.length - 1, hl + 1); mark(); return true; }
    if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { e.preventDefault(); hl = Math.max(0, hl - 1); mark(); return true; }
    if (e.key === 'Enter') { e.preventDefault(); (e.metaKey || e.ctrlKey) ? goProject(hits[hl]) : openHit(hits[hl]); return true; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#srchIn', el).select(); return true; }
    return true;
  }
  return { open, close, isOpen, keys };
})();
