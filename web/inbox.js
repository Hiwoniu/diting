// 谛听 v2 · 收件箱：我记的 / AI 建议 / 想法池。设计稿 design/mobbin/v2/inbox.html
'use strict';
PAGES.inbox = (() => {
  const IC = {
    todo: '<rect x="2.5" y="2.5" width="11" height="11" rx="3"/><path d="M5.5 8.2l1.8 1.8 3.2-3.8"/>',
    idea: '<path d="M8 1.8a4.2 4.2 0 0 0-2.5 7.6c.5.4.8 1 .8 1.6v.5h3.4V11c0-.6.3-1.2.8-1.6A4.2 4.2 0 0 0 8 1.8z"/><path d="M6.5 13.8h3"/>',
    note: '<path d="M2.5 3h11v7.5H7l-3 2.8v-2.8H2.5z"/>',
    mic: '<rect x="5.5" y="1.5" width="5" height="8" rx="2.5"/><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2"/>',
    key: '<rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4 7h1M7 7h2M11 7h1M5 9.5h6"/>',
    term: '<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M4.5 6l2 2-2 2M8 10h3.5"/>',
    ext: '<path d="M6 3h7v7M13 3L5 11"/>',
  };
  const TYPE = { todo: '待办', idea: '想法', note: '项目备注' };
  const LAYERS = [['day', '今天'], ['week', '本周'], ['month', '本月'], ['year', '今年']];
  const LN = Object.fromEntries(LAYERS);
  const CLS = (c) => /回复/.test(c) ? ['reply', '需要回复'] : /交办|别人/.test(c) ? ['task', '别人交办的事'] : /答应/.test(c) ? ['promise', '我答应的事'] : ['know', c || '知道就行'];
  const ORDER = ['cap', 'sug', 'idea'];
  const HEAD = { cap: ['条待确认', '分类已预填，确认后归档'], sug: ['条建议', '从微信助手等来源中筛出'], idea: ['个想法待决定', 'AI 会先评估一遍'] };
  let root = null, D = { cap: [], sug: [], idea: [] }, X = null, tab = 'cap', selId = null, edited = {}, neverOpen = false, convOpen = false, seenView = new Set();
  const pending = new Set(); // 正在离开的 id

  // ── 数据 ──
  const dayStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function dueOpts(cur) {
    const t = new Date(), tm = new Date(+t + 86400000), fri = new Date(t); fri.setDate(t.getDate() + ((5 - t.getDay() + 7) % 7));
    const L = [['今天', dayStr(t)], ['明天', dayStr(tm)], [t.getDay() === 5 ? '今天' : '周五', dayStr(fri)], ['不设', '']].filter((x, i, a) => a.findIndex((y) => y[1] === x[1]) === i);
    if (cur && !L.some((x) => x[1] === cur)) L.splice(L.length - 1, 0, [cur.slice(5).replace('-', '/'), cur]);
    return L;
  }
  const dueLabel = (d) => { if (!d) return ''; const o = dueOpts(d).find((x) => x[1] === d); return o ? o[0] : d.slice(5); };
  const projName = (id) => (X.projects || []).find((p) => p.id === id)?.name || '';
  function fromOf(via) { const v = String(via || ''); return /语音|闪念/.test(v) ? ['mic', v] : /命令|cli/i.test(v) ? ['term', v] : ['key', v || '手记']; }
  function capModel(c, old) {
    const g = old?.g || { type: TYPE[c.guess] ? c.guess : 'todo', proj: c.guessProject || '', layer: LN[c.guessLayer] ? c.guessLayer : 'week', due: c.guessDue || '' };
    return { id: c.id, kind: 'capture', text: c.text, title: c.guessTitle || '', created: Date.parse(c.created), fi: fromOf(c.via), via: c.via || '手记', g, guessing: !c.guessBy && !c.guess, by: c.guessBy };
  }
  function sugModel(s) { const [ck, cl] = CLS(s.cls); return { ...s, kind: 'suggestion', ck, cl, created: Date.parse(s.created), to: { layer: s.urgent || ck === 'reply' ? 'day' : 'week', proj: '' } }; }
  function ideaModel(i) { return { ...i, kind: 'idea', created: Date.parse(i.created) }; }
  async function load() {
    X = await get('/api/inbox');
    const old = new Map(D.cap.map((x) => [x.id, x]));
    D = {
      cap: (X.captures || []).filter((c) => !pending.has(c.id)).map((c) => capModel(c, edited[c.id] ? old.get(c.id) : null)),
      sug: (X.suggestions || []).filter((s) => !pending.has(s.id)).map(sugModel),
      idea: (X.ideas || []).filter((i) => !pending.has(i.id)).map(ideaModel),
    };
    // 先放着的想法排到后面
    D.idea.sort((a, b) => (a.later ? 1 : 0) - (b.later ? 1 : 0));
  }

  // ── 渲染 ──
  const list = () => D[tab];
  const idx = () => Math.max(0, list().findIndex((x) => x.id === selId));
  const total = () => D.cap.length + D.sug.length + D.idea.length;
  function renderHead() {
    rollTo($('#count', root), list().length);
    const [a, b0] = HEAD[tab];
    const t = X?.today || {};
    const b = tab === 'sug' && (t.read || t.irrelevant) ? `今天读了 ${t.read || 0} 条，筛掉 ${t.irrelevant || 0} 条` : b0;
    const hl = $('#hLab', root), hs = $('#hSub', root);
    if (hl.textContent !== a || hs.textContent !== b) { hl.textContent = a; hs.textContent = b; [hl, hs].forEach((e) => { e.classList.remove('swap'); void e.offsetWidth; e.classList.add('swap'); }); }
    ORDER.forEach((t) => rollTo($('#tn-' + t, root), D[t].length));
    APP.nav('inbox', total() || '');
  }
  function capMeta(it) {
    const g = it.g, pn = projName(g.proj);
    return g.type === 'todo' ? `${TYPE.todo}${pn ? ' · ' + pn : ''} · ${g.due ? dueLabel(g.due) + '到期' : LN[g.layer]}` : g.type === 'note' ? `${pn || '未选项目'} · 备注` : TYPE.idea;
  }
  function rowHTML(it) {
    const on = it.id === selId ? ' on' : '';
    if (tab === 'cap') {
      const g = it.g;
      return `<div class="row${on}${it.guessing ? ' guessing' : ''}" data-id="${it.id}"><span class="ty ${g.type}"><svg viewBox="0 0 16 16">${IC[g.type]}</svg></span>
        <div><div class="t">${esc(it.text)}</div><div class="m"><span class="k">${it.guessing ? '正在分类……' : esc(capMeta(it))}</span></div></div>
        <div class="r"><time>${agoShort(it.created)}</time><div class="qa"><button data-q="ok" title="确认 ↵">${svg('done')}</button></div></div></div>`;
    }
    if (tab === 'sug') {
      return `<div class="row${on}" data-id="${it.id}"><span style="margin-top:2px;display:flex">${srcDot(it.source)}</span>
        <div><div class="t">${esc(it.title)}</div><div class="m"><span class="t-${it.ck}">${esc(it.cl)}</span><span>·</span><span>${esc(it.who || it.source)}</span></div></div>
        <div class="r"><time>${agoShort(it.created)}</time><div class="qa"><button data-q="ok" title="接受 ↵">${svg('done')}</button><button data-q="no" title="忽略 E">${svg('drop')}</button></div></div></div>`;
    }
    const st = it.evalState === 'done' ? (it.direction ? esc(it.direction) : '已评估') : it.evalState === 'failed' ? '评估没成功' : '评估中';
    return `<div class="row${on}" data-id="${it.id}"><span class="ty idea"><svg viewBox="0 0 16 16">${IC.idea}</svg></span>
      <div><div class="t">${esc(it.title || it.text)}</div><div class="m"><span class="v-${it.evalState === 'done' ? 'try' : 'hold'}">${st}</span><span>·</span><span>${it.later ? '先放着' : ago(it.created) + '记下'}</span></div></div>
      <div class="r"><span class="hideh"></span><div class="qa"><button data-q="ok" title="转成项目 ↵">${svg('plus')}</button></div></div></div>`;
  }
  function renderRows() {
    const R = $('#rows', root);
    const capIn = $('#capIn', root), v = capIn ? capIn.value : '', focused = capIn && document.activeElement === capIn;
    R.innerHTML = (tab === 'cap' ? `<label class="capbox"><svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg><input id="capIn" placeholder="记一句，回车后自动分类" autocomplete="off"><kbd>⌘J</kbd></label>` : '')
      + (list().length ? list().map(rowHTML).join('') : `<div class="lempty"><b>${tab === 'cap' ? '都归档了' : tab === 'sug' ? '没有新的建议' : '想法池空了'}</b>${tab === 'sug' ? '有新消息时会再筛选一遍' : '有新想法就在上面记一句'}</div>`);
    const ni = $('#capIn', root); if (ni) { ni.value = v; if (focused) ni.focus(); }
  }
  const markSel = () => $$('#rows .row', root).forEach((r) => r.classList.toggle('on', r.dataset.id === selId));

  // ── 右侧 ──
  const RAIL = (groups) => groups.map((g) => (g.h ? `<h6>${g.h}</h6>` : '') + (g.rows || []).map((r) => `<dl class="pr"><dt>${r[0]}</dt><dd>${r[1]}</dd></dl>`).join('') + (g.html || '')).join('<hr>');
  const META = (cells) => `<dl class="meta only-narrow">${cells.map((c) => `<div><dt>${c[0]}</dt><dd>${c[1]}</dd></div>`).join('')}</dl>`;
  const pageHtml = (main, rail) => `<div class="dmain">${main}</div><aside class="rail">${rail}</aside>`;
  const crumb = (a, b) => { $('#crumb', root).innerHTML = `收件箱 <span>/</span> ${a} <span>/</span> <b>${esc(b)}</b>`; };
  function renderDoc(anim) {
    const it = list().find((x) => x.id === selId);
    const doc = $('#doc', root), empty = $('#empty', root);
    $('#pos', root).textContent = it ? `${idx() + 1} / ${list().length}` : '';
    if (!it) {
      doc.innerHTML = ''; doc.className = 'doc'; $('#actions', root).classList.add('hide');
      $('#crumb', root).innerHTML = `收件箱 <span>/</span> <b>${{ cap: '我记的', sug: 'AI 建议', idea: '想法池' }[tab]}</b>`;
      empty.innerHTML = !total() ? '<div class="big">收件箱清空了。<br><em>没有待处理的内容。</em></div>'
        : `<div class="big">${tab === 'idea' ? '想法池空了。' : '这一栏处理完了。'}<br><em>${tab === 'cap' ? (D.sug.length ? `还有 ${D.sug.length} 条 AI 建议，按 2 查看。` : '有事随时记一句。') : tab === 'sug' ? (D.cap.length ? `「我记的」还有 ${D.cap.length} 条，按 1 查看。` : '有新消息时会再筛一遍。') : '有新想法随时记一句。'}</em></div>`;
      empty.classList.add('show'); doc.dataset.key = ''; return;
    }
    empty.classList.remove('show'); $('#actions', root).classList.remove('hide');
    neverOpen = false; convOpen = false;
    doc.className = 'doc split'; doc.innerHTML = tab === 'cap' ? capDoc(it) : tab === 'sug' ? sugDoc(it) : ideaDoc(it);
    doc.dataset.key = it.id; doc.dataset.sig = sig(it);
    renderActions(it);
    if (tab === 'cap') syncGuess(it, true);
    if (tab === 'idea') revealIdea(it);
    if (anim) { doc.classList.remove('in-down', 'in-up', 'in-side'); void doc.offsetWidth; doc.classList.add(anim); $('#scroll', root).scrollTop = 0; }
  }
  const sig = (it) => JSON.stringify(it.kind === 'capture' ? [it.text, it.guessing, it.by] : it.kind === 'idea' ? [it.evalState, it.opinion, it.later] : [it.title, it.quote]);
  function capDoc(it) {
    crumb('我记的', ago(it.created));
    const [fi, via] = it.fi;
    const main = `<div class="dhead"><div class="sub"><span class="tag from"><svg viewBox="0 0 16 16">${IC[fi]}</svg>${esc(via)}</span><span>${ago(it.created)}</span></div>
      <h2>${esc(it.text)}</h2>
      ${META([['来源', esc(via)], ['记下', ago(it.created)]])}</div>
    <div class="decide guess${it.guessing ? ' wait-guess' : ''}" id="guess">
      <div class="bh"><b>归档方式</b><span class="r">${it.by === 'ai' ? 'AI 已预填' : '已预填'}，哪项不对直接改</span></div>
      <div class="field"><label>类型</label><div><div class="seg sm" id="fType">${Object.keys(TYPE).map((k) => `<button data-v="${k}">${TYPE[k]}</button>`).join('')}</div></div><span class="om" data-om="type"></span></div>
      <div class="field"><label>项目</label><div><button class="pick" id="fProj"><span></span><svg viewBox="0 0 10 10"><path d="M2 4l3 3 3-3"/></svg></button></div><span class="om" data-om="proj"></span></div>
      <div class="fold" id="todoOnly"><div>
        <div class="field"><label>计划</label><div><div class="seg sm" id="fLayer">${LAYERS.map(([k, l]) => `<button data-v="${k}">${l}</button>`).join('')}</div></div><span class="om" data-om="layer"></span></div>
        <div class="field"><label>到期</label><div class="chips" id="fDue">${dueOpts(it.g.due).map(([l, d]) => `<button class="chip" data-v="${d}">${l}</button>`).join('')}</div><span class="om" data-om="due"></span></div>
      </div></div>
      ${it.title && it.title !== it.text ? `<div class="field"><label>标题</label><div style="font-size:13px;color:var(--tx2)">${esc(it.title)}</div><span></span></div>` : ''}
      <div class="dest" id="dest"></div>
    </div>`;
    const rail = RAIL([{ h: '详情', rows: [['来源', esc(via)], ['记下', ago(it.created)], ['状态', '待确认']] },
      { h: '说明', html: '<p class="note">标着「预填」的是谛听自动判断的，改过的会标「已改」。确认后才会写进文件。</p>' }]);
    return pageHtml(main, rail);
  }
  function destOf(g) {
    if (g.type === 'todo') return [`计划 · ${LN[g.layer]}${g.due ? ' · ' + dueLabel(g.due) + '到期' : ''}`, '~/谛听/计划/'];
    if (g.type === 'note') return g.proj ? [`项目「${projName(g.proj)}」的记录`, `~/谛听/项目/${projName(g.proj)}.md`] : ['计划 · 本周（没选项目时按待办归档）', '~/谛听/计划/'];
    return ['想法池，稍后评估', '~/谛听/想法池/'];
  }
  function syncGuess(it, first) {
    const g = it.g, e = edited[it.id] || {};
    segSet($('#fType', root), Object.keys(TYPE).indexOf(g.type), first);
    segSet($('#fLayer', root), LAYERS.findIndex((l) => l[0] === g.layer), first);
    $$('#fDue .chip', root).forEach((c) => c.classList.toggle('on', c.dataset.v === (g.due || '')));
    $('#fProj span', root).textContent = projName(g.proj) || '不属于项目';
    $('#todoOnly', root).classList.toggle('open', g.type === 'todo');
    if (first) { const f = $('#todoOnly', root); f.style.transition = 'none'; void f.offsetWidth; f.style.transition = ''; }
    $$('[data-om]', root).forEach((o) => { const me = e[o.dataset.om]; o.textContent = me ? '已改' : '预填'; o.classList.toggle('me', !!me); });
    const [a, b] = destOf(g), d = $('#dest', root);
    const nh = `<span>归档到</span><span class="arr">→</span><b>${esc(a)}</b><code>${esc(b)}</code>`;
    if (d.dataset.k !== a) { d.innerHTML = nh; d.dataset.k = a; if (!first) { $('b', d).classList.add('swap'); $('code', d).classList.add('swap'); } }
  }
  function sugDoc(it) {
    crumb('AI 建议', `${it.source}${it.who ? ' · ' + it.who : ''}`);
    const main = `<div class="dhead"><div class="sub"><span class="tag c-${it.ck}"><i></i>${esc(it.cl)}</span>${it.urgent ? '<span style="color:var(--p0)">紧急</span>' : ''}<span>${esc(it.source)}${it.who ? ' · ' + esc(it.who) : ''}</span><span>${ago(it.created)}</span>${it.due ? `<span>${esc(it.due.slice(5))} 前</span>` : ''}</div>
      <h2>${esc(it.title)}</h2>
      ${META([['来源', esc(it.source)], ['整理者', esc(it.who || '—')], ['时间', ago(it.created)]])}</div>
    ${it.quote ? `<div class="blk"><div class="bh"><b>原话</b></div>
      <div class="said"><span class="av">${esc((it.who || it.source || '?').slice(0, 1))}</span><div><div class="who"><b>${esc(it.who || it.source)}</b><span>${ago(it.created)}</span></div><div class="bub">${esc(it.quote)}</div>
      ${it.link ? `<br><button class="orig" id="origB"><svg viewBox="0 0 16 16">${IC.ext}</svg>查看原文<small>只打开，不会代你回复</small></button>` : ''}</div></div></div>` : ''}
    ${it.ask ? `<div class="blk"><div class="bh"><b>建议怎么做</b></div><p class="para">${esc(it.ask)}</p></div>` : ''}
    ${it.ck !== 'know' ? `<div class="blk"><div class="bh"><b>接受后</b><span class="r">${it.to.layer === 'day' ? '进入「等我」' : '放进计划'}</span></div>
      <div class="becomes"><span class="lab">计划</span><button class="pick" data-pk="layer"><span>${LN[it.to.layer]}</span><svg viewBox="0 0 10 10"><path d="M2 4l3 3 3-3"/></svg></button><span class="lab">项目</span><button class="pick" data-pk="proj"><span>${esc(projName(it.to.proj) || '不属于项目')}</span><svg viewBox="0 0 10 10"><path d="M2 4l3 3 3-3"/></svg></button></div></div>` : ''}
    <div class="fold never" id="never"><div><div class="decide">
      <div class="bh"><b>不再推荐这类消息</b></div><p>之后来自「${esc(String(it.who || '').split(' · ').pop() || it.source)}」的同类消息不会出现在这里，可以在设置里恢复。</p>
      <div class="bs"><button class="btn pri" id="neverOk">确认</button><button class="btn ghost" id="neverNo">取消 <kbd>esc</kbd></button></div>
    </div></div></div>`;
    const rail = RAIL([{ h: '详情', rows: [['分类', esc(it.cl)], ['来源', `${srcDot(it.source)}${esc(it.source)}`], ['整理者', esc(it.who || '—')], ['时间', ago(it.created)]].concat(it.due ? [['期限', esc(it.due)]] : []) },
      ...(it.ck !== 'know' ? [{ h: '接受后', rows: [['计划', LN[it.to.layer]], ['项目', esc(projName(it.to.proj) || '不属于项目')]] }] : [])]);
    return pageHtml(main, rail);
  }
  function ideaDoc(it) {
    crumb('想法池', (it.title || it.text).slice(0, 14));
    const st = it.evalState === 'done' ? ['try', '已评估'] : it.evalState === 'failed' ? ['no', '评估没成功'] : ['hold', '评估中'];
    const S = APP.state || {}, w = S.wip || {};
    const full = w.limit && w.doing >= w.limit;
    const main = `<div class="dhead"><div class="sub"><span class="tag vt-${st[0]}"><i></i>${st[1]}</span><span>${ago(it.created)}记下</span>${it.later ? `<span>先放到 ${esc(it.later.slice(5))}</span>` : ''}</div>
      <h2>${esc(it.text || it.title)}</h2>
      ${META([['状态', st[1]], ['预计投入', esc(it.effort || '—')], ['记下', ago(it.created)]])}</div>
    ${it.evalState === 'done' ? `<div class="blk"><div class="bh"><b>评估</b></div>
      <div class="lines">
        <dl class="ev"><dt>方向匹配</dt><dd>${esc(it.direction || '—')}</dd></dl>
        <dl class="ev"><dt>预计投入</dt><dd class="cost">${esc(it.effort || '—')}</dd></dl>
        <dl class="ev"><dt>不做的影响</dt><dd>${esc(it.ifNot || '—')}</dd></dl>
        <dl class="ev"><dt>已有替代</dt><dd class="cover">${it.existing ? `<span>${esc(it.existing)}</span>` : '—'}</dd></dl>
      </div></div>
      <div class="blk"><div class="bh"><b>谛听的看法</b></div><p class="para view" id="view"></p></div>`
      : it.evalState === 'failed' ? `<div class="blk"><div class="bh"><b>评估</b></div><p class="para">没评估成功：${esc(it.error || '内置 AI 没有返回')}。</p><div style="margin-top:10px"><button class="btn sm" id="reeval">重新评估</button></div></div>`
        : `<div class="blk"><div class="bh"><b>评估</b></div><p class="para"><span class="typing">正在评估：方向对不对得上、要投入多少、现有项目能不能覆盖</span></p></div>`}
    <div class="fold conv" id="conv"><div><div class="decide">
      <div class="bh"><b>转成项目</b><span class="r">在做 ${w.doing ?? '—'} / ${w.limit ?? '—'}</span></div>
      <div class="cf"><label>名字</label><input class="inp" id="pName" value="${esc((it.title || it.text).slice(0, 30))}"></div>
      <div class="cf"><label>优先级</label><div><div class="seg sm" id="pPri"><button data-v="P1">P1 高</button><button data-v="P2">P2 中</button><button data-v="P3">P3 低</button></div></div></div>
      ${full ? `<div class="limit">在做的项目已有 <b>${w.doing} 个</b>，上限是 ${w.limit}。新项目会先放进「停放」，需要时再恢复。</div>`
        : `<div class="cf"><label>开始</label><div><div class="seg sm" id="pState"><button>直接开始</button><button>先停放</button></div></div></div>`}
      <div class="bs"><button class="btn pri" id="convOk">创建 <kbd>↵</kbd></button><button class="btn ghost" id="convNo">取消 <kbd>esc</kbd></button></div>
    </div></div></div>`;
    const rail = RAIL([{ h: '详情', rows: [['状态', st[1]], ['方向', `<span style="line-height:1.45">${esc(it.direction || '—')}</span>`], ['投入', esc(it.effort || '—')], ['记下', ago(it.created)]] }]);
    return pageHtml(main, rail);
  }
  function revealIdea(it) {
    const v = $('#view', root); if (!v || !it.opinion) return;
    if (seenView.has(it.id)) { v.textContent = it.opinion; return; }
    seenView.add(it.id); let k = 0; v.innerHTML = '<span class="typing"></span>'; const sp = $('.typing', v);
    (function t() { if (!sp.isConnected) return; k += 2; sp.textContent = it.opinion.slice(0, k); if (k < it.opinion.length) setTimeout(t, 22); else sp.classList.remove('typing'); })();
  }
  function renderActions(it) {
    const A = $('#actions', root);
    const ok = svg('done');
    if (tab === 'cap') A.innerHTML = `<button class="ab pri" data-a="ok">${ok}确认归档<kbd>↵</kbd></button><button class="ab" data-a="del"><svg viewBox="0 0 16 16"><path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5"/></svg>删掉<kbd>⌫</kbd></button><span class="sep"></span><button class="ab" data-a="next">下一条<kbd>J</kbd></button>`;
    if (tab === 'sug') A.innerHTML = it.ck === 'know'
      ? `<button class="ab pri" data-a="ack">${ok}知道了<kbd>↵</kbd></button><button class="ab" data-a="ok">还是放进计划</button><button class="ab" data-a="never">不再推荐</button><span class="sep"></span><button class="ab" data-a="next">下一条<kbd>J</kbd></button>`
      : `<button class="ab pri" data-a="ok">${ok}接受<kbd>↵</kbd></button><button class="ab" data-a="skip">忽略<kbd>E</kbd></button><button class="ab" data-a="never">不再推荐</button><span class="sep"></span><button class="ab" data-a="next">下一条<kbd>J</kbd></button>`;
    if (tab === 'idea') A.innerHTML = `<button class="ab pri" data-a="ok">${svg('plus')}转成项目<kbd>↵</kbd></button><button class="ab" data-a="skip">先放着<kbd>E</kbd></button><button class="ab" data-a="del">不做了<kbd>⌫</kbd></button>`;
  }

  // ── 选择 / 切栏 ──
  function select(id, anim) { if (!id || id === selId) return; const a = idx(); selId = id; const b = idx(); markSel(); renderDoc(anim || (b > a ? 'in-down' : 'in-up')); $(`#rows .row[data-id="${id}"]`, root)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  function step(d) { const L = list(); if (!L.length) return; const i = Math.min(L.length - 1, Math.max(0, idx() + d)); if (L[i].id === selId) return; select(L[i].id, d > 0 ? 'in-down' : 'in-up'); }
  function setTab(t, still) {
    if (t === tab && !still) return;
    const dir = ORDER.indexOf(t) > ORDER.indexOf(tab) ? 1 : -1;
    const wrap = $('#rowsWrap', root), old = $('#rows', root);
    if (!still) {
      const g = old.cloneNode(true); g.id = ''; g.style.cssText = 'position:absolute;inset:0;pointer-events:none'; g.scrollTop = old.scrollTop; wrap.appendChild(g);
      g.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${-dir * 28}px)` }], { duration: 220, easing: 'ease-in', fill: 'forwards' }).onfinish = () => g.remove();
    }
    tab = t; selId = list()[0]?.id; segSet($('#tabs', root), ORDER.indexOf(t), still);
    renderRows(); renderHead();
    if (!still) $('#rows', root).animate([{ opacity: 0, transform: `translateX(${dir * 28}px)` }, { opacity: 1, transform: 'none' }], { ...MORPH, delay: 60, fill: 'backwards' });
    renderDoc(still ? null : 'in-side');
    history.replaceState(null, '', '#/inbox/' + t);
  }

  // ── 处理 ──
  async function removeSel(fx) {
    const L = list(), i = idx(), it = L[i]; if (!it) return null;
    const row = $(`#rows .row[data-id="${it.id}"]`, root);
    const fromTab = tab;
    pending.add(it.id);
    L.splice(i, 1);
    selId = L[Math.min(i, L.length - 1)]?.id;
    if (row) {
      if (fx?.fly) { flyTo(row, fx.fly); row.style.transition = 'opacity .12s'; row.style.opacity = '0'; }
      else if (fx === 'right') await row.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateX(36%)', opacity: 0 }], { duration: 230, easing: 'ease-in', fill: 'forwards' }).finished;
      else if (fx === 'drop') await row.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(.96)', opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' }).finished;
    }
    markSel(); renderHead(); renderDoc('in-down');
    if (row) { row.removeAttribute('data-id'); await collapse(row); }
    if (tab === fromTab && root) { const st = $('#rows', root).scrollTop; renderRows(); $('#rows', root).scrollTop = st; }
    return { it, i, fromTab };
  }
  // 服务端失败：把这条放回去
  function putBack(r) { if (!r) return; pending.delete(r.it.id); D[r.fromTab].splice(r.i, 0, r.it); if (tab === r.fromTab) { selId = r.it.id; renderRows(); renderHead(); renderDoc('in-up'); } }
  async function restore(r, extra) {
    const j = await post('/api/inbox/undo', { id: r.it.id, kind: r.it.kind, ...extra });
    if (!j.ok) return;
    pending.delete(r.it.id);
    if (tab !== r.fromTab) setTab(r.fromTab);
    flip($('#rows', root), () => { D[r.fromTab].splice(Math.min(r.i, D[r.fromTab].length), 0, r.it); selId = r.it.id; renderRows(); });
    renderHead(); renderDoc('in-up');
  }
  async function done(r, req, msg, opt = {}) {
    if (!r) return;
    const j = await req();
    if (!j || !j.ok) { putBack(r); return; }
    pending.delete(r.it.id);
    toast(msg, { kind: opt.kind, undo: opt.noUndo ? null : () => restore(r, opt.undoExtra ? opt.undoExtra(j) : {}) });
    APP.reload && APP.reload();
  }
  const bump = (el) => { const n = el?.closest('.nav'); if (!n) return; n.classList.add('bump'); setTimeout(() => n.classList.remove('bump'), 700); };
  async function act(a) {
    const it = list().find((x) => x.id === selId); if (!it && a !== 'next') return;
    $$('.ab', root).forEach((b) => { if (b.dataset.a === a) { b.classList.add('press'); setTimeout(() => b.classList.remove('press'), 140); } });
    if (a === 'next') return step(1);
    if (tab === 'cap') {
      if (a === 'ok') {
        if (it.guessing) return;
        const g = it.g, kind = g.type === 'note' && !g.proj ? 'todo' : g.type;
        const target = kind === 'todo' ? $('[data-nav="plan"]') : kind === 'note' ? $('[data-nav="projects"]') : $('#tabs [data-t="idea"]', root);
        const dest = destOf(g)[0];
        const r = await removeSel({ fly: target }); bump(target);
        return done(r, () => post('/api/capture/' + it.id, { kind, title: it.title || undefined, layer: g.layer, due: g.due || undefined, project: g.proj || undefined }), `已归档到${dest}`);
      }
      if (a === 'del') { const r = await removeSel('drop'); return done(r, () => post('/api/capture/' + it.id, { kind: 'drop' }), '已删除'); }
    }
    if (tab === 'sug') {
      if (a === 'ok') {
        const to = it.to, target = to.layer === 'day' ? $('[data-nav="wait"]') : $('[data-nav="plan"]');
        const r = await removeSel({ fly: target }); bump(target);
        return done(r, async () => { const j = await post('/api/suggestion/' + it.id, { action: 'accept', layer: to.layer }); if (j.ok && to.proj) await post('/api/item/' + it.id, { project: to.proj }); return j; }, to.layer === 'day' ? '已加入「等我」' : `已放进计划 · ${LN[to.layer]}`);
      }
      if (a === 'ack') { const r = await removeSel('right'); return done(r, () => post('/api/suggestion/' + it.id, { action: 'ack' }), '知道了'); }
      if (a === 'skip') { const r = await removeSel('right'); return done(r, () => post('/api/suggestion/' + it.id, { action: 'ignore' }), '已忽略'); }
      if (a === 'never') { neverOpen = !neverOpen; $('#never', root).classList.toggle('open', neverOpen); if (neverOpen) setTimeout(() => $('#never', root)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 120); }
    }
    if (tab === 'idea') {
      if (a === 'ok') return openConv(!convOpen);
      if (a === 'skip') {
        const j = await post('/api/idea/' + it.id, { action: 'later' }); if (!j.ok) return;
        flip($('#rows', root), () => { D.idea.splice(idx(), 1); it.later = dayStr(new Date(Date.now() + 14 * 86400000)); D.idea.push(it); selId = D.idea[0].id === it.id && D.idea.length > 1 ? D.idea[1].id : D.idea[0].id; renderRows(); });
        renderHead(); renderDoc('in-down'); toast('先放两周，挪到想法池底部');
        return;
      }
      if (a === 'del') { const r = await removeSel('drop'); return done(r, () => post('/api/idea/' + it.id, { action: 'drop' }), '已从想法池移除'); }
    }
  }
  function openConv(o) {
    convOpen = o; $('#conv', root).classList.toggle('open', o); $('#actions', root).classList.toggle('hide', o);
    if (o) { segSet($('#pPri', root), 1, true); if ($('#pState', root)) segSet($('#pState', root), 0, true); setTimeout(() => { $('#conv', root).scrollIntoView({ block: 'nearest', behavior: 'smooth' }); $('#pName', root).focus(); $('#pName', root).select(); }, 140); }
  }
  async function createProject() {
    const it = list().find((x) => x.id === selId); if (!it) return;
    const name = $('#pName', root).value.trim();
    const priority = $('#pPri .on', root)?.dataset.v || 'P2';
    const park = !$('#pState', root) || $('#pState .on', root)?.textContent === '先停放';
    openConv(false);
    const r = await removeSel({ fly: $('[data-nav="projects"]') }); bump($('[data-nav="projects"]'));
    return done(r, () => post('/api/idea/' + it.id, { action: 'project', name, priority, park }), park ? `已创建「${name}」，放在停放` : `已创建「${name}」，开始做`, { undoExtra: (j) => ({ project: j.id }) });
  }
  async function capture(text) {
    const j = await post('/api/capture', { text }); if (!j.ok) return;
    if (tab !== 'cap') setTab('cap');
    await load();
    flip($('#rows', root), () => { selId = j.id; renderRows(); });
    renderHead(); renderDoc('in-up'); $('#capIn', root)?.focus();
    toast(`已记下${j.guessLabel ? ' · 看着像' + j.guessLabel : ''}`);
  }
  function refreshRow(it) { const row = $(`#rows .row[data-id="${it.id}"]`, root); if (!row) return; const n = document.createElement('div'); n.innerHTML = rowHTML(it); const nr = n.firstElementChild; row.replaceWith(nr); $('.k', nr)?.classList.add('swap'); }

  // ── 数据变了：重新取、按 id 对位 ──
  let busy = false;
  async function refresh() {
    if (!root || busy) return;
    busy = true;
    try {
      const before = JSON.stringify(ORDER.map((t) => D[t].map((x) => x.id + sig(x))));
      await load(); if (!root) return;
      if (JSON.stringify(ORDER.map((t) => D[t].map((x) => x.id + sig(x)))) === before) return;
      if (!list().some((x) => x.id === selId)) selId = list()[Math.min(idx(), list().length - 1)]?.id;
      flip($('#rows', root), () => renderRows());
      renderHead();
      const doc = $('#doc', root), it = list().find((x) => x.id === selId);
      if (!it || doc.dataset.key !== it.id) renderDoc(it ? 'in-down' : null);
      else if (doc.dataset.sig !== sig(it) && !convOpen && !neverOpen) { renderDoc(null); if (tab === 'cap' && !it.guessing) $$('#guess .seg,#guess .pick,#guess .chips,#dest', root).forEach((e, k) => e.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { ...MORPH, delay: k * 40, fill: 'backwards' })); }
    } finally { busy = false; }
  }

  // ── 挂载 ──
  async function mount(el, arg) {
    root = el;
    el.innerHTML = `<section class="list">
      <div class="lhead"><div class="count" id="count"></div><div class="sub"><b id="hLab"></b><small id="hSub"></small></div></div>
      <div class="tabs"><div class="seg" id="tabs">
        <button data-t="cap">我记的 <em id="tn-cap"></em></button>
        <button data-t="sug">AI 建议 <em id="tn-sug"></em></button>
        <button data-t="idea">想法池 <em id="tn-idea"></em></button>
      </div></div>
      <div class="rowsWrap" id="rowsWrap"><div class="rows" id="rows"><div class="loading">正在读取…</div></div></div>
    </section>
    <main class="main">
      <div class="bar"><div class="crumb" id="crumb">收件箱</div>
        <div class="pos"><span id="pos"></span>
          <button id="prevB" title="上一条 K"><svg viewBox="0 0 16 16"><path d="M4 10l4-4 4 4"/></svg></button>
          <button id="nextB" title="下一条 J"><svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg></button></div></div>
      <div class="scroll" id="scroll"><div class="doc" id="doc"></div></div>
      <div class="empty" id="empty"></div>
      <div class="actions hide" id="actions"></div>
    </main>`;
    await load(); if (root !== el) return;
    tab = ORDER.includes(arg) ? arg : (D.cap.length || !D.sug.length ? 'cap' : 'sug');
    selId = list()[0]?.id;
    setTab(tab, true);

    $('#tabs', el).addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) setTab(b.dataset.t); });
    $('#rows', el).addEventListener('click', (e) => {
      const q = e.target.closest('[data-q]'), row = e.target.closest('.row[data-id]'); if (!row) return;
      const was = row.dataset.id === selId;
      if (!was) select(row.dataset.id);
      if (q) { e.stopPropagation(); setTimeout(() => act(q.dataset.q === 'ok' ? 'ok' : 'skip'), was ? 0 : 60); }
    });
    $('#rows', el).addEventListener('keydown', (e) => { if (e.target.id === 'capIn' && e.key === 'Enter' && !e.isComposing && e.target.value.trim()) { const v = e.target.value.trim(); e.target.value = ''; capture(v); } });
    $('#actions', el).addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) act(b.dataset.a); });
    $('#prevB', el).onclick = () => step(-1); $('#nextB', el).onclick = () => step(1);
    $('#doc', el).addEventListener('click', docClick);
    $('#doc', el).addEventListener('keydown', (e) => { if (e.target.id === 'pName' && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); createProject(); } });
  }
  async function docClick(e) {
    const it = list().find((x) => x.id === selId); if (!it) return;
    const projOpts = (cur) => [{ label: '不属于项目', v: '', on: !cur }].concat((X.projects || []).map((p) => ({ label: esc(p.name), v: p.id, on: p.id === cur })));
    if (tab === 'cap' && !it.guessing) {
      const e2 = edited[it.id] = edited[it.id] || {};
      const tb = e.target.closest('#fType button'); if (tb) { it.g.type = tb.dataset.v; e2.type = 1; syncGuess(it); refreshRow(it); return; }
      const lb = e.target.closest('#fLayer button'); if (lb) { it.g.layer = lb.dataset.v; e2.layer = 1; syncGuess(it); refreshRow(it); return; }
      const dc = e.target.closest('#fDue .chip'); if (dc) { it.g.due = dc.dataset.v; e2.due = 1; syncGuess(it); refreshRow(it); return; }
      const pk = e.target.closest('#fProj'); if (pk) { menu(pk, projOpts(it.g.proj), (p) => { it.g.proj = p.v; e2.proj = 1; syncGuess(it); refreshRow(it); }); return; }
    }
    if (tab === 'sug') {
      const pk = e.target.closest('[data-pk]');
      if (pk) {
        const k = pk.dataset.pk;
        const opts = k === 'layer' ? LAYERS.slice(0, 3).map(([v, l]) => ({ label: l, v, on: v === it.to.layer })) : projOpts(it.to.proj);
        menu(pk, opts, (o) => { it.to[k] = o.v; const sp = $('span', pk); sp.textContent = k === 'layer' ? LN[o.v] : (projName(o.v) || '不属于项目'); sp.classList.remove('swap'); void pk.offsetWidth; sp.classList.add('swap'); });
        return;
      }
      if (e.target.closest('#origB')) { window.open(it.link, '_blank'); return; }
      if (e.target.closest('#neverNo')) return act('never');
      if (e.target.closest('#neverOk')) { const r = await removeSel('right'); return done(r, () => post('/api/suggestion/' + it.id, { action: 'mute' }), '之后不再推荐这类消息', { noUndo: true }); }
    }
    if (tab === 'idea') {
      const sb = e.target.closest('.seg button'); if (sb) { const s = sb.parentElement; segSet(s, $$('button', s).indexOf(sb)); return; }
      if (e.target.closest('#convNo')) return openConv(false);
      if (e.target.closest('#convOk')) return createProject();
      if (e.target.closest('#reeval')) { const j = await post('/api/idea/' + it.id, { action: 'reeval' }); if (j.ok) { it.evalState = 'running'; renderDoc(null); toast('重新评估中'); } }
    }
  }
  function unmount() { root = null; }
  function keys(e) {
    const k = e.key;
    if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (k === '1' || k === '2' || k === '3') setTab(ORDER[+k - 1]);
    else if (k === 'Enter') { e.preventDefault(); if (convOpen) createProject(); else if (tab === 'sug' && list().find((x) => x.id === selId)?.ck === 'know') act('ack'); else act('ok'); }
    else if (k === 'a') act('ok');
    else if (k === 'e' || k === 'x') act(tab === 'cap' ? (k === 'x' ? 'del' : 'next') : 'skip');
    else if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); if (tab !== 'sug') act('del'); }
    else return false;
    return true;
  }
  function esc_(e) { if (convOpen) { openConv(false); return true; } if (neverOpen) { act('never'); return true; } return false; }
  function palette(has) {
    const it = root && list().find((x) => x.id === selId), L = [];
    if (it) {
      has('确认 接受') && L.push({ g: '这一条', ic: 'done', t: tab === 'cap' ? '确认归档' : tab === 'sug' ? '接受' : '转成项目', k: '↵', run: () => act('ok') });
      tab !== 'cap' && has('忽略 先放着') && L.push({ g: '这一条', ic: 'snooze', t: tab === 'sug' ? '忽略' : '先放着', k: 'E', run: () => act('skip') });
    }
    ORDER.forEach((t, i) => { const n = ['我记的', 'AI 建议', '想法池'][i]; if (t !== tab && has(n)) L.push({ g: '切到', ic: 'jump', t: n, k: String(i + 1), run: () => setTab(t) }); });
    return { ctx: it ? (it.text || it.title || '').slice(0, 40) : '', items: L };
  }
  // ⌘J：在任何页都能记一句（收件箱里直接聚焦输入框）
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j' && !document.body.classList.contains('solo')) {
      e.preventDefault();
      if (!root) { location.hash = '#/inbox/cap'; setTimeout(() => $('#capIn')?.focus(), 360); return; }
      if (tab !== 'cap') setTab('cap');
      setTimeout(() => $('#capIn', root)?.focus(), tab === 'cap' ? 0 : 260);
    }
  });
  return { mount, unmount, refresh, keys, esc: esc_, palette, route: (arg) => { if (ORDER.includes(arg) && arg !== tab) setTab(arg); }, title: '收件箱' };
})();
