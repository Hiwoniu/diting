// 谛听 v2 · 项目：在做 / 停放 / 已结束。设计稿 design/mobbin/v2/projects.html
'use strict';
PAGES.projects = (() => {
  const GROUPS = [['active', '在做'], ['park', '停放'], ['end', '已结束']];
  const WHY = {
    park: ['等别的项目先做完', '这周没精力', '要等别人', '先想清楚再做'],
    resume: ['等的事有结果了', '这周有空了', '优先级上来了', '突然有思路'],
    drop: ['不值得做了', '有现成的替代', '方向变了', '做下去成本太高'],
    reopen: ['还有一块没收尾', '需求回来了'],
  };
  const ASKQ = { park: '为什么停放', resume: '为什么现在恢复', drop: '为什么放弃', reopen: '为什么重新打开' };
  const ASKV = { park: '停放', resume: '恢复', drop: '放弃', reopen: '重新打开' };
  const chev = '<svg viewBox="0 0 10 10"><path d="M2.5 3.8L5 6.3l2.5-2.5"/></svg>';
  const extIc = '<svg viewBox="0 0 16 16"><path d="M6 3h7v7M13 3L5 11"/></svg>';
  let root = null, L = [], W = { doing: 0, limit: 3 }, det = {}, selId = null, open = { active: true, park: true, end: false };
  let ask = null, newOpen = false, prevBars = null, busy = false;

  // ── 数据 ──
  const grpOf = (p) => (p.status === 'parked' ? 'park' : p.status === 'done' || p.status === 'dropped' ? 'end' : 'active');
  const P = (id) => L.find((x) => x.id === id);
  const pri = (p) => { const n = pNum(p.priority); return n == null ? 4 : n; };
  const idleDays = (p) => (p.lastTs ? Math.floor((Date.now() - p.lastTs) / 86400000) : 0);
  const inG = (g) => L.filter((x) => grpOf(x) === g).sort((a, b) => (g === 'active' ? pri(a) - pri(b) || (b.lastTs || 0) - (a.lastTs || 0) : (b.lastTs || 0) - (a.lastTs || 0)));
  const visible = () => GROUPS.flatMap(([g]) => (open[g] ? inG(g) : []));
  const money = (v) => (v >= 100 ? '$' + Math.round(v) : v >= 10 ? '$' + v.toFixed(0) : '$' + v.toFixed(2).replace(/\.?0+$/, ''));
  const md = (s) => (s ? String(s).slice(5, 10) : '');
  async function loadList() {
    const j = await get('/api/projects');
    L = j.projects || []; W = j.wip || W;
  }
  async function loadDet(id) {
    const d = await get('/api/project/' + encodeURIComponent(id));
    if (d && !d.error) det[id] = d;
    return det[id];
  }
  // 项目文件里的经过："2026-11-30 停放：理由"
  function hist(d) {
    return (d.log || []).map((l) => {
      const m = /^(\d{4}-\d{2}-\d{2})\s+(.*)$/.exec(l) || [null, '', l];
      const body = m[2], i = body.indexOf('：');
      const text = i > 0 ? body.slice(0, i) : body, why = i > 0 ? body.slice(i + 1) : '';
      const k = /^停放/.test(text) ? 'park' : /^(恢复|重新打开)/.test(text) ? 'resume' : /^放弃/.test(text) ? 'drop' : /^完成/.test(text) ? 'done' : /^优先级/.test(text) ? 'pri' : /^(创建|新建)/.test(text) ? 'create' : '';
      return { t: md(m[1]), k, text: k ? text : body, why: k ? why : '' };
    });
  }
  const wipLeft = () => W.limit - W.doing;

  // ── 列表 ──
  function rowHTML(p) {
    const g = grpOf(p), sp = (p.spark || []), mx = Math.max(...sp, 0.01), idle = idleDays(p);
    let m = '';
    if (g === 'active') m = (p.waiting ? `<span class="bd acc">${p.waiting} 待处理</span>` : '') + (p.stale ? `<span class="bd warn">${idle} 天未动</span>` : '') + `<span class="nx">${esc(p.next || p.direction || (p.agents || []).join(' · '))}</span>`;
    else if (g === 'park') m = `<span class="bd mute">停放</span><span class="nx">${esc(det[p.id]?.parkReason || p.next || '')}</span>`;
    else m = `<span class="bd mute">${p.status === 'done' ? '完成' : '放弃'}</span><span class="nx">${esc(p.direction || '')}</span>`;
    const ic = g === 'end' ? `<svg class="pi" viewBox="0 0 16 16" style="stroke:var(--tx3);fill:none;stroke-width:1.6">${p.status === 'done' ? '<circle cx="8" cy="8" r="6"/><path d="M5.3 8.2l1.9 1.9 3.5-3.8"/>' : '<circle cx="8" cy="8" r="6"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"/>'}</svg>` : pIcon(p.priority);
    return `<div class="row prow ${g === 'end' ? 'ended' : ''}${p.id === selId ? ' on' : ''}" data-id="${p.id}">${ic}
      <div style="min-width:0"><div class="t">${esc(p.name)}${p.running ? '<i class="pulse"></i>' : ''}</div><div class="m">${m}</div></div>
      <div class="r"><time>${agoShort(p.lastTs) || '—'}</time>${g === 'end' ? '' : `<div class="spark">${sp.map((v) => `<i style="height:${v ? Math.max(2, (v / mx) * 14) : 1}px"></i>`).join('')}</div>`}</div></div>`;
  }
  function renderRows() {
    const R = $('#rows', root), st = R.scrollTop;
    R.innerHTML = GROUPS.map(([g, l]) => {
      const G = inG(g);
      return `<div class="grp${open[g] ? '' : ' closed'}" data-id="g-${g}" data-g="${g}"><span class="gt">${chev}</span>${l}<em class="c" id="gc-${g}"></em></div>
      <div class="fold gbody${open[g] ? ' open' : ''}" data-g="${g}"><div>${G.map(rowHTML).join('') || `<div class="gnone">${g === 'park' ? '没有停放的项目' : g === 'end' ? '还没有结束的项目' : '没有在做的项目'}</div>`}</div></div>`;
    }).join('');
    R.scrollTop = st;
    GROUPS.forEach(([g]) => rollTo($('#gc-' + g, root), inG(g).length));
  }
  const markSel = () => $$('#rows .row', root).forEach((r) => r.classList.toggle('on', r.dataset.id === selId));
  function renderHead() {
    const n = W.doing, lim = W.limit;
    rollTo($('#count', root), n);
    $('#hSub', root).textContent = `上限 ${lim} 个，超出时会提醒`;
    const m = $('#meter', root), want = Math.min(Math.max(lim, n), 12);
    if (!$('small', m)) m.insertAdjacentHTML('beforeend', '<small></small>');
    while ($$('i', m).length < want) { const i = document.createElement('i'); m.insertBefore(i, $('small', m)); i.animate([{ transform: 'scaleX(0)', opacity: 0 }, { transform: 'none', opacity: 1 }], MORPH); }
    $$('i', m).forEach((i, k) => {
      if (k >= want) { i.animate([{ opacity: 1 }, { opacity: 0, transform: 'scaleX(0)' }], { duration: 240, easing: 'ease-in' }).onfinish = () => i.remove(); return; }
      i.className = k < n ? (k >= lim ? 'over' : 'f') : '';
    });
    const sm = $('small', m), t = n > lim ? `超出 ${n - lim} 个${n > 12 ? '' : ''}` : n === lim ? '已满' : `还可加 ${lim - n} 个`;
    if (sm.textContent !== t) { sm.textContent = t; sm.classList.remove('swap'); void sm.offsetWidth; sm.classList.add('swap'); }
    sm.style.color = n > lim ? 'var(--warn)' : '';
    const park = L.filter((x) => grpOf(x) === 'park').length, idle = L.filter((x) => grpOf(x) === 'active' && x.stale).length;
    const cost = L.reduce((s, x) => s + (x.spark || []).reduce((a, b) => a + b, 0), 0), wait = L.reduce((s, x) => s + (grpOf(x) === 'active' ? x.waiting : 0), 0);
    $('#stats', root).innerHTML = `<span>停放 <b>${park}</b></span><span class="${idle ? 'w' : ''}">长期未动 <b>${idle}</b></span><span>近 7 天 <b>${money(cost)}</b></span><span>待处理 <b>${wait}</b></span>`;
  }

  // ── 详情 ──
  const PHINT = (n) => (n === 0 ? 'P0 只留给最紧急的事' : '修改后列表会重新排序');
  function renderDoc(anim) {
    const p = P(selId), doc = $('#doc', root);
    const V = visible();
    $('#pos', root).textContent = p ? `${V.findIndex((x) => x.id === p.id) + 1 || '–'} / ${V.length}` : '';
    if (!p) { doc.innerHTML = '<div class="lempty" style="padding-top:120px"><b>还没有项目</b>按 N 新建一个，或者在 Claude Code 里开个会话，会自动归进来</div>'; doc.className = 'doc'; $('#actions', root).innerHTML = ''; $('#crumb', root).innerHTML = '项目'; return; }
    const d = det[p.id] || { log: [], timeline: [], week: {}, days: [], related: [] };
    const g = grpOf(p), gl = GROUPS.find((x) => x[0] === g)[1], n = pNum(p.priority), idle = idleDays(p);
    $('#crumb', root).innerHTML = `项目 <span>/</span> ${gl} <span>/</span> <b>${esc(p.name)}</b>`;
    const stTxt = g === 'active' ? (p.stale ? `在做 · ${idle} 天未动` : '在做') : g === 'park' ? `停放${d.parkedAt ? ' · ' + md(d.parkedAt) + ' 起' : ''}` : `${p.status === 'done' ? '完成' : '放弃'}${d.endAt ? ' ' + md(d.endAt) : ''}`;
    const stTag = `<span class="tag st st-${g}" id="stTag"><i></i>${stTxt}</span>`;
    const H = hist(d), lastEnd = H.find((h) => h.k === 'done' || h.k === 'drop');
    let banner = '';
    if (g === 'active' && p.stale) banner = `<div class="banner idle"><span><b>${idle} 天没有动静。</b>停放后可以腾出一个在做名额。</span><button class="btn" data-do="park">停放…</button></div>`;
    if (g === 'park') banner = `<div class="banner parked"><span>停放于 ${md(d.parkedAt) || '—'}：<b>${esc(d.parkReason || '未填写理由')}</b></span><button class="btn" data-do="resume">恢复…</button></div>`;
    if (g === 'end') banner = `<div class="banner parked"><span>${p.status === 'done' ? '完成' : '放弃'}于 ${md(d.endAt) || lastEnd?.t || '—'}${(d.endReason || lastEnd?.why) ? `：<b>${esc(d.endReason || lastEnd.why)}</b>` : ''}</span><button class="btn" data-do="reopen">重新打开…</button></div>`;
    // 下一步：手写的优先，其次是停下等你的那个会话要你做的，再其次是最近会话的最后一句
    const top = d.stuck || null, last = (d.timeline || [])[0];
    const next = p.next ? [p.next, '手动填写'] : top ? [top.need || top.asked || top.title, `${top.agent || ''}「${top.title}」停下等你 ${top.waited || ''}`] : last ? [last.did || last.asked || last.title, `${last.agent}「${last.title}」的最近一次`] : ['还没有。开始第一个会话后会自动生成。', ''];
    const days = d.days || [], vals = days.map((x) => x.cost), mx = Math.max(...vals, 1);
    const sum7 = vals.slice(-7).reduce((a, b) => a + b, 0), prev7 = vals.slice(0, 7).reduce((a, b) => a + b, 0), dd = sum7 - prev7;
    const priSeg = `<div class="seg sm priSeg">${[0, 1, 2, 3].map((i) => `<button data-p="${i}">${pIcon(i)}P${i}</button>`).join('')}</div>`;
    const sess = (d.timeline || []).slice(0, 12);
    doc.className = 'doc split';
    doc.innerHTML = `<div class="dmain">
      <div class="dhead"><div class="sub">${stTag}${(p.agents || []).length ? `<span>${esc(p.agents.join(' · '))}</span>` : ''}<span>最近活动 ${esc(p.last)}</span></div>
        <h2>${esc(p.name)}</h2>
        <p class="lead" id="dirP" title="点一下修改方向">${p.direction ? esc(p.direction) : '<span style="color:var(--tx4)">还没写方向，点这里写一句</span>'}</p>
        <dl class="meta only-narrow"><div><dt>状态</dt><dd>${stTxt}</dd></div><div><dt>近 7 天</dt><dd>${esc(d.week?.cost || p.cost7)}</dd></div><div><dt>开始于</dt><dd>${md(d.since) || '—'}</dd></div><div><dt>最近活动</dt><dd>${esc(p.last)}</dd></div></dl>
        ${g !== 'end' ? `<div class="prirow only-narrow"><label>优先级</label>${priSeg}<small class="prihint">${PHINT(n)}</small></div>` : ''}</div>
      ${banner}
      ${g !== 'end' ? `<div class="decide"><div class="bh"><b>下一步</b><span class="r">${next[1] ? '来自 ' + esc(next[1]) : ''}</span></div><div class="next"><p id="nextP" title="点一下修改">${esc(next[0])}</p>${sess.length ? `<button class="btn" data-do="go">打开会话 <kbd>↵</kbd></button>` : ''}</div></div>` : ''}
      <div class="blk"><div class="bh"><b>本周</b><span class="r">根据会话记录统计${d.week?.unpriced ? '，部分会话没有价格' : ''}</span></div>
        <dl class="props">
          <div><dt>花费</dt><dd>${esc(d.week?.cost || p.cost7 || '$0')}</dd></div>
          <div><dt>会话</dt><dd>${d.week?.sessions ?? 0}<small>个</small></dd></div>
          <div><dt>Agent 干活</dt><dd>${esc(d.week?.youWait || '—')}</dd></div>
          <div><dt>等你</dt><dd style="font-size:13px">${esc(d.week?.itWaits || '—')}</dd></div>
        </dl>
        <div class="chart"><div class="ch"><span>近 14 天花费 · 本周 <b>${money(sum7)}</b></span><span>${Math.abs(dd) < 0.5 ? '和上周差不多' : dd > 0 ? `比上周多 ${money(dd)}` : `比上周少 ${money(-dd)}`}</span></div>
          <div class="bars" id="bars">${days.map((x, i) => `<div class="b${i === days.length - 1 ? ' today' : ''}${x.cost ? '' : ' zero'}" data-i="${i}"><i style="height:${x.cost ? Math.max(3, (x.cost / mx) * 100) : 2}%"></i></div>`).join('')}</div>
          <div class="xl"><span>${md(days[0]?.d)}</span><span>${md(days[7]?.d)}</span><span>今天</span></div>
          <div class="tip" id="tip"></div></div>
      </div>
      <div class="blk"><div class="bh"><b>会话</b><span class="r">${(d.timeline || []).length} 个${(d.timeline || []).length > 12 ? '，显示最近 12 个' : ''}</span></div><div class="sess">${sess.map((s) => `<div class="s" data-k="${esc(s.key)}">${srcDot(s.agent)}<div class="tt">${esc(s.title)}<small>${esc(s.agent)}</small></div><span class="ss ${s.state === 'waiting' ? 'wait' : ''}">${s.state === 'running' ? '<i class="pulse"></i>' : ''}${esc(s.stateLabel.split(' · ')[0])} · ${esc(s.when)}</span>${REMOTE ? '' : `<span class="go">打开${extIc}</span>`}</div>`).join('') || '<div class="none">还没有会话。在项目目录里开的会话会自动归到这里。</div>'}</div></div>
      ${(d.related || []).length ? `<div class="blk"><div class="bh"><b>相关的事</b><span class="r">${d.related.length} 条</span></div><div class="sess-l">${d.related.map((r) => `<div class="s"><span>${esc(r.title)}</span><span class="c">${esc(r.tag)}</span></div>`).join('')}</div></div>` : ''}
      <div class="blk"><div class="bh"><b>经过</b><span class="r">写在项目文件里</span></div><ol class="hist" id="hist">${H.map((h) => `<li class="k-${h.k || 'note'}"><div class="h1">${esc(h.text)}<time>${h.t}</time></div>${h.why ? `<div class="why">${esc(h.why)}</div>` : ''}</li>`).join('') || '<li class="k-create"><div class="h1">还没有记录<time></time></div></li>'}</ol></div>
    </div>
    <aside class="rail">
      <h6>详情</h6>
      <dl class="pr"><dt>状态</dt><dd>${stTxt}</dd></dl>
      <dl class="pr"><dt>开始于</dt><dd>${md(d.since) || '—'}</dd></dl>
      <dl class="pr"><dt>最近活动</dt><dd>${esc(p.last)}</dd></dl>
      <dl class="pr"><dt>会话</dt><dd>${p.sessions} 个${p.waiting ? `<small>· ${p.waiting} 个待处理</small>` : ''}</dd></dl>
      <dl class="pr"><dt>累计花费</dt><dd>${esc(d.week?.costAll || '—')}</dd></dl>
      ${g !== 'end' ? `<hr><h6>优先级</h6>${priSeg}<div class="prihint">${PHINT(n)}</div>` : ''}
      ${d.root ? `<hr><h6>目录</h6><div class="rc">${esc(d.root.replace(/^\/Users\/[^/]+/, '~'))}</div>` : ''}
      ${d.file ? `<hr><h6>项目文件</h6><div class="rc">${esc(d.file.replace(/^\/Users\/[^/]+/, '~'))}</div>` : ''}
    </aside>`;
    $$('.priSeg', doc).forEach((x) => (n == null ? $$('button', x).forEach((b) => b.classList.remove('on')) : segSet(x, n, true)));
    // 柱子从上一个项目的高度连续长到这个项目
    const bars = $$('#bars .b i', doc);
    if (prevBars && prevBars.length === bars.length) bars.forEach((b, i) => b.animate([{ height: prevBars[i] }, { height: b.style.height }], { ...MORPH, delay: i * 12, fill: 'backwards' }));
    prevBars = bars.map((b) => b.style.height);
    doc.dataset.sig = sigOf(p);
    if (anim) { doc.classList.remove('in-down', 'in-up'); void doc.offsetWidth; doc.classList.add(anim); }
    if (!ask) $('#actions', root).innerHTML = `<div class="bin">${barHTML(p)}</div>`;
  }
  const sigOf = (p) => JSON.stringify([p, det[p.id] && { l: det[p.id].log, t: (det[p.id].timeline || []).map((s) => s.key + s.state + s.when), w: det[p.id].week, s: det[p.id].stuck?.key }]);
  function barHTML(p) {
    if (!p) return '';
    const g = grpOf(p), hasS = (det[p.id]?.timeline || []).length && !REMOTE;
    const go = hasS ? `<button class="ab pri" data-do="go">${extIc}打开会话 <kbd>↵</kbd></button>` : '';
    const nx = `<span class="sep"></span><button class="ab" data-do="next">下一个 <kbd>J</kbd></button>`;
    if (g === 'active') return `${go}<button class="ab${hasS ? '' : ' pri'}" data-do="park">停放 <kbd>P</kbd></button><button class="ab" data-do="done">完成 <kbd>D</kbd></button><button class="ab" data-do="drop" style="color:#C4373C">放弃</button>${nx}`;
    if (g === 'park') return `<button class="ab pri" data-do="resume">恢复 <kbd>R</kbd></button><button class="ab" data-do="drop" style="color:#C4373C">放弃</button>${nx}`;
    return `<button class="ab pri" data-do="reopen">重新打开 <kbd>R</kbd></button>${nx}`;
  }
  // 动作条和理由框之间的连续变形：外框量前后尺寸补间，旧内容原地淡出，新内容晚一点淡入
  function morphActions(html) {
    const a = $('#actions', root), old = $('.bin', a), r0 = a.getBoundingClientRect();
    a.getAnimations().forEach((x) => x.cancel()); $$('.ghostc', a).forEach((g) => g.remove());
    if (old) { const g = old.cloneNode(true); g.className = 'ghostc'; a.appendChild(g); g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out', fill: 'forwards' }).onfinish = () => g.remove(); old.remove(); }
    const bin = document.createElement('div'); bin.className = 'bin'; bin.innerHTML = html; a.appendChild(bin);
    const r1 = a.getBoundingClientRect();
    a.classList.add('morphing');
    const an = a.animate([{ width: r0.width + 'px', height: r0.height + 'px' }, { width: r1.width + 'px', height: r1.height + 'px' }], MORPH);
    an.onfinish = an.oncancel = () => a.classList.remove('morphing');
    bin.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { ...MORPH, delay: 110, fill: 'backwards' });
    return bin;
  }

  // ── 状态变更 ──
  function openAsk(kind) {
    const p = P(selId); if (!p) return;
    const g = grpOf(p);
    if ((kind === 'park' && g !== 'active') || (kind === 'resume' && g !== 'park') || (kind === 'reopen' && g !== 'end') || (kind === 'drop' && g === 'end')) return;
    const needSlot = kind === 'resume' || kind === 'reopen';
    // 服务端只在恢复停放的项目时拦上限；重新打开已结束的不拦，但一样提醒
    const left = wipLeft();
    const victim = needSlot && left <= 0 ? inG('active').slice().sort((a, b) => pri(b) - pri(a) || (a.lastTs || 0) - (b.lastTs || 0))[0] : null;
    const tooMany = needSlot && left < 0; // 停一个也腾不出名额
    ask = { kind, victim: victim?.id, block: kind === 'resume' && tooMany };
    morphActions(`<div class="ask">
      <div class="q"><b>${ASKQ[kind]}「${esc(p.name)}」？</b><small>一句话即可，会写进项目文件</small></div>
      <input class="inp" id="why" placeholder="写一句理由" autocomplete="off">
      <div class="chips">${WHY[kind].map((w) => `<button class="chip" data-w="${w}">${w}</button>`).join('')}</div>
      ${needSlot && left <= 0 ? `<div class="limit"><b>在做的项目已有 ${W.doing} 个，上限是 ${W.limit}。</b>${tooMany ? (kind === 'resume' ? `停一个也腾不出名额，先在「在做」里停放 ${W.doing - W.limit + 1} 个再来恢复。` : '同时做得越多，每个推进越慢。') : `会先停放「${esc(victim.name)}」，腾出名额。`}</div>` : ''}
      <div class="bs"><button class="btn ghost" data-do="cancel">取消 <kbd>esc</kbd></button><button class="btn pri" data-do="confirm" id="askOk" disabled>${ASKV[kind]} <kbd>↵</kbd></button></div>
    </div>`);
    setTimeout(() => $('#why', root)?.focus(), 60);
  }
  function closeAsk() { ask = null; morphActions(barHTML(P(selId))); }
  function confirmAsk() {
    if (!ask || ask.block) return;
    const why = $('#why', root).value.trim(); if (!why) return;
    const { kind, victim } = ask; ask = null;
    const p = P(selId);
    change(p, kind, why, victim && wipLeft() === 0 ? P(victim) : null);
  }
  // 乐观更新：先在本地改状态、FLIP 列表，再告诉服务端；失败就退回
  async function change(p, kind, why, extra) {
    const before = { status: p.status, reason: det[p.id]?.parkReason || '' };
    const exBefore = extra && { status: extra.status };
    const local = () => {
      if (kind === 'park') { p.status = 'parked'; open.park = true; if (det[p.id]) { det[p.id].parkReason = why; det[p.id].parkedAt = new Date().toISOString(); } }
      if (kind === 'resume' || kind === 'reopen') p.status = 'active';
      if (kind === 'drop') { p.status = 'dropped'; open.end = true; }
      if (kind === 'done') { p.status = 'done'; open.end = true; }
      if (extra) { extra.status = 'parked'; open.park = true; }
      const t = new Date(), d = det[p.id];
      if (d) d.log = [`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${{ park: '停放', resume: '恢复', reopen: '恢复', drop: '放弃', done: '完成' }[kind]}${why ? '：' + why : ''}`].concat(d.log || []);
      if ((kind === 'resume' || kind === 'reopen') && !extra) W.doing++;
      if (kind === 'park' || ((kind === 'drop' || kind === 'done') && before.status === 'active')) W.doing--;
    };
    flip($('#rows', root), () => { local(); renderRows(); });
    flash(p.id); if (extra) flash(extra.id);
    renderHead(); refreshDoc(); morphActions(barHTML(p));
    bump();
    const send = async () => {
      if (extra) { const j = await post('/api/project/' + extra.id, { action: 'park', reason: `为「${p.name}」腾出名额` }); if (!j.ok) return j; }
      return post('/api/project/' + p.id, { action: kind === 'reopen' ? 'resume' : kind, reason: why, undo: kind === 'reopen' });
    };
    const j = await send();
    if (!j.ok) { await reload(); return; }
    const msg = { park: `已停放「${p.name}」`, resume: `已恢复「${p.name}」`, reopen: `已重新打开「${p.name}」`, drop: `已放弃「${p.name}」`, done: `已完成「${p.name}」` }[kind]
      + (extra ? `，「${extra.name}」已停放` : '') + (kind === 'resume' || kind === 'reopen' ? ` · 在做 ${W.doing} / ${W.limit}` : '');
    toast(msg, { kind: W.doing > W.limit && (kind === 'resume' || kind === 'reopen') ? 'warn' : '', undo: () => undoChange(p, before, extra, exBefore) });
    reload();
  }
  async function back(id, b) {
    if (b.status === 'parked') return post('/api/project/' + id, { action: 'park', reason: b.reason || '' });
    if (b.status === 'active') return post('/api/project/' + id, { action: 'resume', undo: true });
    return post('/api/project/' + id, { action: b.status === 'done' ? 'done' : 'drop' });
  }
  async function undoChange(p, before, extra, exBefore) {
    await back(p.id, before);
    if (extra) await back(extra.id, exBefore);
    selId = p.id; await reload(true);
    toast('已撤销');
  }
  const flash = (id) => { const r = $(`#rows .row[data-id="${id}"]`, root); if (!r) return; r.classList.remove('flash'); void r.offsetWidth; r.classList.add('flash'); setTimeout(() => r.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 440); };
  const bump = () => { const n = $('[data-nav="projects"]'); if (!n) return; n.classList.remove('bump'); void n.offsetWidth; n.classList.add('bump'); };
  // 同一个项目原地更新：状态标签、横幅、经过换掉，柱子和标题不动
  function refreshDoc() {
    const sc = $('#scroll', root).scrollTop, oldFirst = $('#hist li', root)?.textContent, oldSt = $('#stTag', root)?.textContent;
    const keep = ask; ask = ask || 'hold'; renderDoc(null); ask = keep;
    $('#scroll', root).scrollTop = sc;
    if ($('#stTag', root) && $('#stTag', root).textContent !== oldSt) $('#stTag', root).classList.add('swap');
    const li = $('#hist li', root);
    if (li && li.textContent !== oldFirst) li.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { ...MORPH, delay: 120, fill: 'backwards' });
  }

  // ── 优先级 / 方向 / 下一步 ──
  async function setPri(n) {
    const p = P(selId); if (!p || grpOf(p) === 'end') return;
    const o = p.priority || '', v = 'P' + n; if (o === v) return;
    $$('.priSeg', root).forEach((x) => segSet(x, n));
    flip($('#rows', root), () => { p.priority = v; renderRows(); });
    $$('.prihint', root).forEach((h) => { h.textContent = PHINT(n); h.classList.remove('swap'); void h.offsetWidth; h.classList.add('swap'); });
    const ol = $('#hist', root), li = document.createElement('li'); li.className = 'k-pri'; li.innerHTML = `<div class="h1">优先级 ${o || '未设'} → ${v}<time>${md(new Date().toISOString())}</time></div>`; ol?.prepend(li);
    li.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], MORPH);
    const j = await post('/api/project/' + p.id, { action: 'priority', value: v });
    if (!j.ok) return reload();
    toast(`「${p.name}」优先级改为 ${PN[n]}`, { undo: async () => { await post('/api/project/' + p.id, { action: 'priority', value: o }); selId = p.id; reload(true); } });
    reload();
  }
  function editText(el, field, ph) {
    const p = P(selId); if (!p || el.querySelector('input')) return;
    const cur = field === 'next' ? p.next : p.direction;
    const w = el.getBoundingClientRect().width;
    el.innerHTML = `<input class="inp" style="width:${Math.max(260, w)}px;font:inherit" placeholder="${ph}" value="${esc(cur || '')}">`;
    const i = $('input', el); i.focus(); i.select();
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      const v = i.value.trim();
      if (save && v !== (cur || '')) { p[field] = v; const j = await post('/api/project/' + p.id, { action: 'set', [field]: v }); if (j.ok) toast(field === 'next' ? '下一步已更新' : '方向已更新'); }
      refreshDoc();
    };
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); finish(true); } if (e.key === 'Escape') { e.stopPropagation(); finish(false); } });
    i.addEventListener('blur', () => finish(true));
  }

  // ── 打开会话 ──
  async function openSession(key) {
    if (REMOTE) return;
    const d = det[selId];
    const s = key ? (d?.timeline || []).find((x) => x.key === key) : (d?.stuck && (d.timeline || []).find((x) => x.key === d.stuck.key)) || (d?.timeline || []).find((x) => x.state === 'waiting') || (d?.timeline || [])[0];
    if (!s) return;
    toast(`正在打开 ${s.agent} · ${s.title}`, { kind: 'go' });
    const r = await post('/api/open', { key: s.key });
    if (!r.ok) return;
    if (r.jumped) return toast(r.msg, { kind: 'go' });
    if (r.cmd) { copyText(r.cmd); toast(`${r.msg || '没法直接跳过去'}，命令已复制`, { ms: 5000 }); }
    else if (r.msg) toast(r.msg, { ms: 5000 });
    if (r.axGuide) tell({ axGuide: 1 });
  }

  // ── 选择 ──
  async function select(id, anim) {
    if (!id || id === selId) return;
    if (ask) { ask = null; }
    const V = visible(), a = V.findIndex((x) => x.id === selId), b = V.findIndex((x) => x.id === id);
    selId = id; markSel();
    const g = grpOf(P(id)); if (!open[g]) toggleGroup(g);
    renderDoc(anim || (b > a ? 'in-down' : 'in-up')); $('#scroll', root).scrollTop = 0;
    $(`#rows .row[data-id="${id}"]`, root)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    history.replaceState(null, '', '#/project/' + id);
    const before = det[id] && sigOf(P(id));
    await loadDet(id);
    if (root && selId === id && sigOf(P(id)) !== before) refreshDoc();
  }
  function step(d) { const V = visible(), i = V.findIndex((x) => x.id === selId), j = Math.min(V.length - 1, Math.max(0, i + d)); if (V[j]) select(V[j].id, d > 0 ? 'in-down' : 'in-up'); }
  function toggleGroup(g) {
    open[g] = !open[g];
    $(`.grp[data-g="${g}"]`, root).classList.toggle('closed', !open[g]);
    $(`.gbody[data-g="${g}"]`, root).classList.toggle('open', open[g]);
    $('#pos', root).textContent = `${visible().findIndex((x) => x.id === selId) + 1 || '–'} / ${visible().length}`;
  }

  // ── 新建 ──
  function openNew(o) {
    newOpen = o; $('#newF', root).classList.toggle('open', o);
    if (o) { segSet($('#nState', root), wipLeft() <= 0 ? 1 : 0, true); hintNew(); setTimeout(() => $('#nName', root).focus(), 120); } else $('#nName', root).blur();
  }
  function hintNew() {
    const act = $('#nState .on', root)?.textContent === '在做', n = W.doing, h = $('#nHint', root);
    const full = n >= W.limit;
    h.className = 'hint' + (act && full ? ' w' : '');
    h.textContent = act ? (full ? `在做已经 ${n} / ${W.limit}，新项目会先放进停放。` : `在做 ${n + 1} / ${W.limit}`) : '先放进停放，需要时再恢复。';
  }
  async function createNew() {
    const ni = $('#nName', root), name = ni.value.trim();
    if (!name) { ni.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'none' }], { duration: 240 }); return; }
    const act = $('#nState .on', root)?.textContent === '在做';
    ni.value = ''; openNew(false);
    const j = await post('/api/project', { title: name, priority: 'P2' });
    if (!j.ok) return;
    if (!act && !j.msg) await post('/api/project/' + j.id, { action: 'park', reason: '建的时候先放着' });
    await loadList(); await loadDet(j.id);
    const p = P(j.id); if (p) open[grpOf(p)] = true;
    flip($('#rows', root), () => { selId = j.id; renderRows(); });
    flash(j.id); renderHead(); renderDoc('in-down'); bump();
    toast(j.msg ? `已创建「${name}」，在做已满，先放在停放` : act ? `已创建「${name}」，在做 ${W.doing} / ${W.limit}` : `已创建「${name}」，放在停放`, { undo: async () => { await post('/api/project/' + j.id, { action: 'unmake' }); reload(true); } });
    history.replaceState(null, '', '#/project/' + j.id);
  }

  // ── 刷新 ──
  async function reload(force) {
    if (!root || busy) return;
    busy = true;
    try {
      const before = JSON.stringify([L, W]);
      await loadList(); if (selId && P(selId)) await loadDet(selId);
      if (!root) return;
      if (!P(selId)) selId = visible()[0]?.id || L[0]?.id || null;
      if (force || JSON.stringify([L, W]) !== before) { flip($('#rows', root), () => renderRows()); renderHead(); }
      const p = P(selId);
      if (p && !ask && $('#doc', root).dataset.sig !== sigOf(p)) refreshDoc();
      else if (!p) renderDoc(null);
      if (force && !ask) morphActions(barHTML(p));
    } finally { busy = false; }
  }

  // ── 挂载 ──
  async function mount(el, arg) {
    root = el; ask = null; newOpen = false; prevBars = null;
    el.innerHTML = `<section class="list">
      <div class="lhead"><div class="count" id="count"></div><div class="sub"><b>个在做</b><small id="hSub"></small></div>
        <div class="tool"><button class="btn" id="newB" title="新建 N"><svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>新建</button></div></div>
      <div class="meter" id="meter"></div>
      <div class="stats" id="stats"></div>
      <div class="fold newf" id="newF"><div><div class="in">
        <div class="r1"><input class="inp" id="nName" placeholder="项目叫什么" autocomplete="off"><div class="seg sm" id="nState"><button>在做</button><button>停放</button></div></div>
        <div class="hint" id="nHint"></div></div></div></div>
      <div class="rows" id="rows"><div class="loading">正在读取…</div></div>
    </section>
    <main class="main">
      <div class="bar"><div class="crumb" id="crumb">项目</div>
        <div class="pos"><span id="pos"></span>
          <button id="prevB" title="上一个 K"><svg viewBox="0 0 16 16"><path d="M4 10l4-4 4 4"/></svg></button>
          <button id="nextB" title="下一个 J"><svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg></button></div></div>
      <div class="scroll" id="scroll"><div class="doc" id="doc"></div></div>
      <div class="actions" id="actions"></div>
    </main>`;
    await loadList(); if (root !== el) return;
    selId = arg && P(arg) ? arg : inG('active')[0]?.id || L[0]?.id || null;
    if (selId) { open[grpOf(P(selId))] = true; await loadDet(selId); }
    if (root !== el) return;
    renderRows(); renderHead(); renderDoc(null);

    $('#rows', el).addEventListener('click', (e) => { const g = e.target.closest('.grp'); if (g) return toggleGroup(g.dataset.g); const r = e.target.closest('.row[data-id]'); if (r) select(r.dataset.id); });
    $('#prevB', el).onclick = () => step(-1); $('#nextB', el).onclick = () => step(1);
    $('#newB', el).onclick = () => openNew(!newOpen);
    $('#nState', el).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; segSet($('#nState', el), $$('#nState button', el).indexOf(b)); hintNew(); });
    $('#nName', el).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) createNew(); });
    $('#actions', el).addEventListener('click', (e) => {
      const w = e.target.closest('[data-w]'); if (w) { $('#why', el).value = w.dataset.w; $$('.ask .chip', el).forEach((c) => c.classList.toggle('on', c === w)); $('#askOk', el).disabled = !!ask?.block; $('#why', el).focus(); return; }
      const b = e.target.closest('[data-do]'); if (b) { b.classList.add('press'); setTimeout(() => b.classList.remove('press'), 140); doAct(b.dataset.do); }
    });
    $('#actions', el).addEventListener('input', (e) => { if (e.target.id === 'why') { $('#askOk', el).disabled = !e.target.value.trim() || !!ask?.block; $$('.ask .chip', el).forEach((c) => c.classList.toggle('on', c.dataset.w === e.target.value)); } });
    $('#actions', el).addEventListener('keydown', (e) => { if (e.target.id === 'why' && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); confirmAsk(); } });
    $('#doc', el).addEventListener('click', (e) => {
      const pb = e.target.closest('.priSeg button'); if (pb) return setPri(+pb.dataset.p);
      const s = e.target.closest('.sess .s[data-k]'); if (s) return openSession(s.dataset.k);
      if (e.target.closest('#nextP')) return editText($('#nextP', el), 'next', '下一步要做什么');
      if (e.target.closest('#dirP')) return editText($('#dirP', el), 'direction', '这个项目为了什么');
      const b = e.target.closest('[data-do]'); if (b) doAct(b.dataset.do);
    });
    $('#doc', el).addEventListener('mousemove', (e) => {
      const b = e.target.closest('#bars .b'), tip = $('#tip', el); if (!tip) return;
      if (!b) { tip.classList.remove('on'); return; }
      const i = +b.dataset.i, x = det[selId]?.days?.[i]; if (!x) return;
      const cr = $('.chart', el).getBoundingClientRect(), br = b.getBoundingClientRect(), ir = $('i', b).getBoundingClientRect();
      tip.innerHTML = `${i === det[selId].days.length - 1 ? '今天' : md(x.d)} · <b>${money(x.cost)}</b>${x.cost ? '' : ' · 无活动'}`;
      tip.style.left = br.left - cr.left + br.width / 2 + 'px'; tip.style.top = ir.top - cr.top - 6 + 'px'; tip.classList.add('on');
    });
    $('#doc', el).addEventListener('mouseleave', () => $('#tip', el)?.classList.remove('on'));
  }
  function doAct(d) {
    const p = P(selId);
    if (d === 'go') return openSession();
    if (d === 'next') return step(1);
    if (d === 'done') return p && grpOf(p) === 'active' && change(p, 'done', '');
    if (d === 'cancel') return closeAsk();
    if (d === 'confirm') return confirmAsk();
    if (['park', 'resume', 'drop', 'reopen'].includes(d)) return openAsk(d);
  }
  function keys(e) {
    const k = e.key.toLowerCase(), p = P(selId);
    if (k === 'j' || e.key === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (k === 'k' || e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); ask ? confirmAsk() : doAct('go'); }
    else if (k === 'p') doAct('park');
    else if (k === 'r') doAct(p && grpOf(p) === 'end' ? 'reopen' : 'resume');
    else if (k === 'd') doAct('done');
    else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); doAct('drop'); }
    else if ('0123'.includes(e.key) && e.key.length === 1) setPri(+e.key);
    else if (k === 'n') { e.preventDefault(); openNew(true); }
    else return false;
    return true;
  }
  function esc_() { if (ask) { closeAsk(); return true; } if (newOpen) { openNew(false); return true; } return false; }
  function palette(has) {
    const p = root && P(selId), I = [];
    if (p) {
      const g = grpOf(p);
      if (g !== 'end' && has('打开会话')) I.push({ g: '这个项目', ic: 'go', t: '打开会话', k: '↵', run: () => openSession() });
      if (g === 'active' && has('停放')) I.push({ g: '这个项目', ic: 'snooze', t: '停放', k: 'P', run: () => openAsk('park') });
      if (g === 'park' && has('恢复')) I.push({ g: '这个项目', ic: 'undo', t: '恢复', k: 'R', run: () => openAsk('resume') });
      if (g === 'active' && has('完成')) I.push({ g: '这个项目', ic: 'done', t: '完成', k: 'D', run: () => doAct('done') });
    }
    if (has('新建项目')) I.push({ g: '项目', ic: 'plus', t: '新建项目', k: 'N', run: () => openNew(true) });
    L.filter((x) => x.id !== selId && has(x.name)).slice(0, 6).forEach((x) => I.push({ g: '跳到项目', ic: 'jump', t: x.name, run: () => select(x.id) }));
    return { ctx: p ? p.name : '', items: I };
  }
  return {
    mount, unmount: () => { root = null; }, refresh: () => reload(), keys, esc: esc_, palette, title: '项目',
    route: (arg) => { if (arg && P(arg) && arg !== selId) select(arg); },
  };
})();
