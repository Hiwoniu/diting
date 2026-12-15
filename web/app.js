// 谛听 v2 · 外壳：侧栏、路由、实时同步、⌘K、快捷键
'use strict';
(() => {
  const rootEl = $('#root');
  // 外壳（菜单栏 App）用的地址都保留：overview inbox plan projects review chat settings capture，再加 project/:id menubar digest
  const ROUTES = { '': 'wait', overview: 'wait', search: 'wait', inbox: 'inbox', projects: 'projects', project: 'projects', plan: 'plan', review: 'review', chat: 'chat', settings: 'settings', menubar: 'menubar', digest: 'digest', capture: 'capture' };
  const SOLO = new Set(['capture']);          // 独立小窗：没有侧栏
  const TWO = new Set(['wait', 'inbox', 'projects']);  // 左列表 + 右详情
  let page = null, pageName = '', view = null;

  function parse() {
    const h = location.hash.replace(/^#\/?/, '');
    const [a, b] = h.split('/');
    return { name: ROUTES[a] ?? 'wait', key: a || 'overview', arg: b ? decodeURIComponent(b) : '' };
  }

  // ───── 侧栏 ─────
  const NAV = [
    ['wait', '#/overview', '等我', '<circle cx="8" cy="8" r="6"/><path d="M8 5v3l2 1.5"/>'],
    ['inbox', '#/inbox', '收件箱', '<path d="M2 9l2-6h8l2 6v4H2z"/><path d="M2 9h3.5l1 1.5h3l1-1.5H14"/>'],
    ['projects', '#/projects', '项目', '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M6 2.5v11"/>'],
    ['plan', '#/plan', '计划', '<rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/>'],
    ['review', '#/review', '回顾', '<path d="M3 8a5 5 0 1 0 1.5-3.5"/><path d="M3 2.5v2.5h2.5"/>'],
  ];
  function shell() {
    rootEl.innerHTML = `<div class="app" id="app">
      <aside class="side" id="side">
        <div class="brand"><img src="/icons/diting-64.png" width="30" height="30" alt="谛听"><b aria-hidden="true">谛听</b></div>
        ${NAV.map(([k, href, label, ic]) => `<a class="nav" data-nav="${k}" href="${href}"><svg viewBox="0 0 16 16">${ic}</svg><span>${label}</span><em class="n" id="n-${k}"></em></a>`).join('')}
        <h6 id="runH">在跑</h6>
        <div class="runs" id="runs"></div>
        <div class="foot">
          <a class="nav" id="openSrch"><svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg><span>搜会话</span><kbd>⌘F</kbd></a>
          <a class="nav" id="openPal"><svg viewBox="0 0 16 16">${ICON.ask}</svg><span>问一句</span><kbd>⌘K</kbd></a>
          <a class="nav" data-nav="settings" href="#/settings"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/></svg><span>设置</span></a>
          <a class="nav" id="openSheet"><svg viewBox="0 0 16 16"><rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4 7h1M7 7h2M11 7h1M5 9.5h6"/></svg><span>快捷键</span><kbd>?</kbd></a>
        </div>
      </aside>
      <div id="view"></div>
    </div>
    <div class="veil" id="veil"></div>
    <div class="pal" id="pal"><div class="ctx" id="palCtx"></div><input id="palIn" placeholder="输入命令、记一笔，或直接问谛听一句…" autocomplete="off"><div class="res" id="palRes"></div></div>
    <div class="sheet" id="sheet">
      <h3>快捷键 <kbd>Esc</kbd></h3>
      <h6>全局</h6>
      <div class="k">问一句 / 命令 / 速记<span><kbd>⌘</kbd><kbd>K</kbd></span></div>
      <div class="k">切换页面<span><kbd>G</kbd> 然后 <kbd>W</kbd><kbd>I</kbd><kbd>P</kbd><kbd>L</kbd><kbd>R</kbd></span></div>
      <div class="k">搜全部会话<span><kbd>⌘</kbd><kbd>F</kbd> 或 <kbd>/</kbd></span></div>
      <div class="k">快捷键<span><kbd>?</kbd></span></div>
      <h6>列表里走</h6>
      <div class="k">下一件<span><kbd>J</kbd><kbd>↓</kbd></span></div>
      <div class="k">上一件<span><kbd>K</kbd><kbd>↑</kbd></span></div>
      <h6>等我</h6>
      <div class="k">打开会话<span><kbd>↵</kbd></span></div>
      <div class="k">完成<span><kbd>E</kbd></span></div>
      <div class="k">稍后<span><kbd>H</kbd></span></div>
      <div class="k">选稍后时长<span><kbd>1</kbd>–<kbd>6</kbd></span></div>
      <div class="k">不做了（只限自己的事）<span><kbd>⌫</kbd></span></div>
      <div class="k">撤销<span><kbd>Z</kbd></span></div>
      <h6>收件箱</h6>
      <div class="k">接受 / 转成待办<span><kbd>A</kbd></span></div>
      <div class="k">忽略 / 不要<span><kbd>X</kbd></span></div>
      <h6>项目</h6>
      <div class="k">改优先级<span><kbd>0</kbd>–<kbd>3</kbd></span></div>
      <div class="k">停放 / 恢复<span><kbd>P</kbd></span></div>
    </div>`;
    $('#openPal').onclick = openPal;
    $('#openSrch').onclick = () => { closeAll(); SEARCH.open(); };
    $('#openSheet').onclick = () => $('#sheet').classList.add('open');
    $('#veil').onclick = closeAll;
    $('#palIn').addEventListener('input', (e) => palQuery(e.target.value));
    $('#palRes').addEventListener('click', palClick);
    $('#runs').addEventListener('click', async (e) => {
      const r = e.target.closest('.run[data-key]'); if (!r) return;
      if (REMOTE) { location.hash = '#/project/' + r.dataset.pid; return; }
      const j = await post('/api/open', { key: r.dataset.key });
      if (j.ok) toast(j.msg || '已打开', { kind: 'go', ms: 4200 });
    });
  }
  const navVals = {};
  APP.nav = (k, v, cls) => {
    const el = $('#n-' + k); if (!el) return;
    const s = v === '' || v == null ? '' : String(v);
    el.classList.toggle('warn', cls === 'warn');
    if (navVals[k] === s) return;
    const had = navVals[k] != null; navVals[k] = s;
    if (!s) { el.innerHTML = ''; return; }
    if (had && /^\d+$/.test(s)) rollTo(el, s); else el.textContent = s;
  };
  function paintSide() {
    const S = APP.state; if (!S || !$('#side')) return;
    $$('#side [data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === (pageName === 'projects' ? 'projects' : pageName)));
    if (pageName !== 'wait') APP.nav('wait', (S.waiting || []).length || '');
    const ic = S.inboxCounts || {};
    APP.nav('inbox', (ic.capture || 0) + (ic.suggestion || 0) + (ic.idea || 0) || '');
    const w = S.wip || {};
    APP.nav('projects', w.limit ? `${w.doing} / ${w.limit}` : '', w.over ? 'warn' : '');
    APP.nav('review', S.reviewDue ? '待做' : '');
    const runs = S.running || [];
    $('#runH').textContent = runs.length ? `在跑 · ${runs.length}` : '在跑';
    const box = $('#runs');
    const html = runs.length ? runs.map((r) => `<div class="run${r.mayBlock ? ' amber' : ''}" data-key="${esc(r.key)}" data-pid="${esc(r.projectId || '')}" title="${esc(r.detail || '')}"><i class="pulse"></i><b>${esc(r.title)}</b><time data-since="${r.since || ''}"></time></div>`).join('') : '<div class="none">没有在跑的会话</div>';
    if (box.dataset.h !== html) { box.dataset.h = html; box.innerHTML = html; tick(); }
  }
  function tick() {
    $$('#runs time[data-since]').forEach((t) => {
      const s = Math.max(0, Math.floor((Date.now() - +t.dataset.since) / 1000));
      t.textContent = s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    });
  }

  // ───── 路由 ─────
  function route() {
    if (/^#\/m(\/|$)/.test(location.hash)) { location.reload(); return; } // 手机版是另一套
    const { name, arg, key } = parse();
    // 悬浮窗的「搜索」开 #/search，聚焦搜索的「在谛听里搜索」开 #/search/<词>（带着词）：落到等我页，再弹出搜会话。地址换回 overview，免得刷新又弹一次
    if (key === 'search') { history.replaceState(null, '', '#/overview'); route(); setTimeout(() => (arg ? SEARCH.open(arg) : SEARCH.open()), 0); return; }
    const solo = SOLO.has(name);
    if (!page || solo !== SOLO.has(pageName) || !$('#view')) {
      if (page && page.unmount) page.unmount();
      page = null;
      if (solo) rootEl.innerHTML = '<div id="view" class="solo"></div>'; else shell();
      document.body.classList.toggle('solo', solo);
    }
    view = $('#view');
    const P = PAGES[name];
    if (page === P && P.route) { P.route(arg, key); paintSide(); return; }
    // 提示条先放回 body，免得被换页一起清掉
    const ts = $('#toasts'); if (ts && ts.parentElement !== document.body) document.body.appendChild(ts);
    if (page && page.unmount) page.unmount();
    page = P; pageName = name;
    const app = $('#app'); if (app) app.classList.toggle('one', !TWO.has(name));
    view.innerHTML = '';
    if (!P) { view.innerHTML = '<main class="main"><div class="loading">没有这个页面</div></main>'; return; }
    P.mount(view, arg, key);
    const m = $('.main', view); if (m && ts) m.appendChild(ts);
    document.title = '谛听 · ' + (P.title || '');
    paintSide();
  }

  // ───── 数据 ─────
  let loading = null;
  async function loadState() {
    if (loading) return loading;
    loading = (async () => {
      try { APP.state = await get('/api/state'); } catch { return; } finally { loading = null; }
      paintSide();
      if (page && page.refresh) page.refresh();
      if (pageName === 'menubar') return;
    })();
    return loading;
  }
  APP.reload = loadState;
  function live() {
    const es = new EventSource('/api/events');
    let t;
    es.addEventListener('change', () => { clearTimeout(t); t = setTimeout(loadState, 200); });
    es.addEventListener('web', () => location.reload());
    es.onerror = () => { es.close(); setTimeout(live, 3000); };
  }

  // ───── ⌘K ─────
  let palHl = 0, palItems = [];
  const GOTO = [['等我', '#/overview'], ['收件箱', '#/inbox'], ['项目', '#/projects'], ['计划', '#/plan'], ['回顾', '#/review'], ['问 AI（完整对话）', '#/chat'], ['设置', '#/settings'], ['今日摘要', '#/digest']];
  function openPal() {
    if (!$('#pal')) return;
    $('#veil').classList.add('open'); $('#pal').classList.add('open');
    const ctx = page && page.palette ? page.palette(() => true).ctx : '';
    $('#palCtx').innerHTML = ctx ? `<span>${esc(ctx)}</span>` : '';
    $('#palCtx').style.display = ctx ? '' : 'none';
    $('#palIn').value = ''; palQuery(''); setTimeout(() => $('#palIn').focus(), 30);
  }
  APP.openPal = openPal;
  function closeAll() {
    if (!$('#veil')) return false;
    const was = $('#pal').classList.contains('open') || $('#sheet').classList.contains('open');
    $('#veil').classList.remove('open'); $('#pal').classList.remove('open'); $('#sheet').classList.remove('open');
    $('#palIn').blur();
    return was;
  }
  function palQuery(q) {
    const has = (s) => !q || String(s).toLowerCase().includes(q.toLowerCase());
    const L = [];
    if (page && page.palette) page.palette(has).items.forEach((x) => L.push({ ...x, run: () => { closeAll(); x.run(); } }));
    L.push({ g: '前往', ic: 'page', t: q.trim() ? `搜会话：「${q.trim()}」` : '搜全部会话', k: '⌘F', run: () => { closeAll(); SEARCH.open(q.trim()); } });
    GOTO.forEach(([t, h]) => has(t) && L.push({ g: '前往', ic: 'page', t, run: () => { closeAll(); location.hash = h; } }));
    if (q.trim()) {
      L.push({ g: '记一笔', ic: 'plus', t: `记进收件箱：「${q.trim()}」`, run: () => capture(q.trim()) });
      L.push({ g: '问谛听', ic: 'ask', t: `问：「${q.trim()}」`, run: () => answer(q.trim()) });
    } else {
      const sq = (APP.suggested || ['现在最该做哪件？为什么？', '这周钱和时间都花在哪了？']).slice(0, 3);
      sq.forEach((t) => L.push({ g: '问谛听', ic: 'ask', t, run: () => answer(t) }));
    }
    palItems = L.slice(0, 14); palHl = 0; drawPal();
  }
  function drawPal() {
    let h = '', g = '';
    palItems.forEach((x, i) => {
      if (x.g !== g) { g = x.g; h += `<div class="gh">${g}</div>`; }
      h += `<div class="it${i === palHl ? ' hl' : ''}" data-i="${i}">${svg(x.ic)}<span>${esc(x.t)}${x.sm ? `<small>${esc(x.sm)}</small>` : ''}</span>${x.k ? `<span class="sp"><kbd>${x.k}</kbd></span>` : ''}</div>`;
    });
    $('#palRes').innerHTML = h || '<div class="gh">没有匹配的</div>';
    $('#palRes .hl')?.scrollIntoView({ block: 'nearest' });
  }
  async function capture(text) {
    closeAll();
    const r = await post('/api/capture', { text });
    if (r.ok) toast(`已记进收件箱${r.guessLabel ? ' · 看着像' + r.guessLabel : ''}`);
  }
  let acts = [];
  async function answer(q) {
    const S = APP.state || {};
    $('#palRes').innerHTML = `<div class="ans"><div class="who"><i></i>谛听 · 看了等我 ${(S.waiting || []).length} 件、在跑 ${(S.running || []).length} 个、本周计划</div><p><span class="typing" id="typed"></span></p><div class="sugg" id="sugg"></div></div>`;
    const r = await post('/api/chat', { q });
    const el = $('#typed'); if (!el) return;
    const text = r.answer || r.msg || '没有回答';
    acts = r.actions || [];
    let i = 0;
    const step = () => {
      if (!el.isConnected) return;
      el.textContent = text.slice(0, i += 2);
      if (i < text.length) setTimeout(step, 16);
      else {
        el.classList.remove('typing');
        const sg = $('#sugg');
        sg.innerHTML = acts.map((a, j) => `<button data-sa="${j}">${esc(a.label)}</button>`).join('') + (acts.length ? '<span class="note">点了才生效</span>' : '') + '<button data-sa="more" style="border-style:solid;color:var(--tx2);border-color:var(--line2);background:none">去完整对话</button>';
        sg.classList.add('show');
      }
    };
    step();
  }
  async function palClick(e) {
    const sa = e.target.closest('[data-sa]');
    if (sa) {
      if (sa.dataset.sa === 'more') { closeAll(); location.hash = '#/chat'; return; }
      if (sa.classList.contains('done')) return;
      const a = acts[+sa.dataset.sa]; if (!a) return;
      const r = await post('/api/chat/act', { action: a });
      if (r.go) { closeAll(); location.hash = r.go; return; }
      if (r.ok) { sa.classList.add('done'); sa.textContent = a.label + ' ✓'; }
      return;
    }
    const it = e.target.closest('.it'); if (it) palItems[+it.dataset.i].run();
  }

  // ───── 键盘 ─────
  let gPending = 0;
  document.addEventListener('keydown', (e) => {
    // 搜会话：⌘F 任何时候都能拉起；/ 只在没在打字时拉起。开着时按键都交给它
    if (SEARCH.keys(e)) return;
    if (!SOLO.has(pageName) && (((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing(e) && !e.metaKey && !e.ctrlKey))) {
      e.preventDefault(); closeAll(); SEARCH.open(); return;
    }
    const palOpen = $('#pal')?.classList.contains('open'), sheetOpen = $('#sheet')?.classList.contains('open');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !SOLO.has(pageName)) { e.preventDefault(); palOpen ? closeAll() : openPal(); return; }
    if (e.key === 'Escape') {
      if (closeAll()) return;
      if ($('.menu')) { $$('.menu').forEach((m) => m.remove()); return; }
      if (page && page.esc && page.esc(e)) return;
      if (typing(e)) { e.target.blur(); return; }
      if (pageName === 'capture') tell({ close: true });
      return;
    }
    if (palOpen) {
      if (e.key === 'ArrowDown') { e.preventDefault(); palHl = Math.min(palItems.length - 1, palHl + 1); drawPal(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); palHl = Math.max(0, palHl - 1); drawPal(); }
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); palItems[palHl]?.run(); }
      return;
    }
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'z' && window._undo && !(page && page.ownsUndo)) { e.preventDefault(); window._undo(); return; }
    if (e.key === '?' && !SOLO.has(pageName)) { $('#sheet').classList.toggle('open'); return; }
    if (sheetOpen) return;
    if (gPending && Date.now() - gPending < 1200) {
      gPending = 0;
      const h = { w: '#/overview', i: '#/inbox', p: '#/projects', l: '#/plan', r: '#/review', s: '#/settings', c: '#/chat' }[e.key];
      if (h) { location.hash = h; return; }
    }
    if (page && page.keys && page.keys(e)) return;
    if (e.key === 'g' && !SOLO.has(pageName)) gPending = Date.now();
  });

  addEventListener('hashchange', route);
  loadState().then(route);
  live();
  setInterval(tick, 1000);
  get('/api/chat').then((c) => { APP.suggested = c.suggested; }).catch(() => {});
})();
