// 谛听 v2 · 没有单独设计稿的页面：计划 / 回顾 / 对话 / 设置 / 菜单栏说明 / 飞书汇总 / 速记小窗
// 功能照旧版（web/legacy/app.js），外观换成新令牌：单栏文档 + 右侧信息栏。
'use strict';
(() => {
  const LNAME = { day: '今天', week: '本周', month: '本月', year: '今年' };
  const RNAME = { daily: '每日回顾', weekly: '周回顾', monthly: '月回顾' };
  const mon = (v) => (v == null ? '—' : typeof v === 'number' ? '$' + (v >= 10 ? Math.round(v) : v.toFixed(2)) : esc(v));

  // ── 通用页：读数据 → 拼 HTML → 委托事件；数据变了且没在打字时重画，保留滚动位置 ──
  function make(def) {
    let root = null, data = null, arg = '', sig = '', ui = def.ui ? def.ui() : {};
    const S = {
      get root() { return root; }, get data() { return data; }, ui,
      async reload(force) {
        if (!root) return;
        const d = await def.load(arg, ui); if (!root) return;
        const s = JSON.stringify(d);
        if (!force && s === sig) return;
        if (!force && root.contains(document.activeElement) && document.activeElement.matches('input,textarea,select')) return;
        data = d; sig = s; paint();
      },
      paint: () => paint(),
      set(d) { data = d; sig = JSON.stringify(d); paint(); },
    };
    function paint(anim) {
      const sc = $('.scroll', root)?.scrollTop || 0;
      const h = def.html(data, ui, S);
      root.innerHTML = `<main class="main pg-${def.id}"><div class="bar"><div class="crumb">${h.crumb}</div><div class="pos">${h.tool || ''}</div></div>
        <div class="scroll"><div class="doc ${h.split ? 'split' : 'pg'}${anim ? ' ' + anim : ''}">${h.body}</div></div>${h.foot || ''}</main>`;
      $('.scroll', root).scrollTop = anim ? 0 : sc;
      $$('.seg', root).forEach((s) => { const i = $$('button', s).findIndex((b) => b.classList.contains('on')); if (i >= 0) segSet(s, i, true); });
      def.after && def.after(data, ui, S);
    }
    async function mount(el, a) {
      root = el; arg = a || ''; el.innerHTML = '<div class="loading" style="padding:80px">正在读取…</div>';
      data = await def.load(arg, ui); if (root !== el) return; sig = JSON.stringify(data); paint();
      el.addEventListener('click', async (e) => {
        const t = e.target.closest('[data-act]'); if (!t || !root || !root.contains(t)) return;
        if (t.tagName === 'A' && !t.getAttribute('href')?.startsWith('#/')) e.preventDefault();
        const fn = def.acts?.[t.dataset.act]; if (!fn) return;
        if (t.tagName === 'BUTTON') { t.classList.add('press'); setTimeout(() => t.classList.remove('press'), 140); }
        try { await fn(t.dataset, t, S); } catch (err) { toast('出错了：' + err.message, { kind: 'warn' }); }
      });
      el.addEventListener('change', (e) => { const c = e.target.dataset?.change; if (c && def.change?.[c]) def.change[c](e.target, S); });
      el.addEventListener('focusout', (e) => { const b = e.target.dataset?.blur; if (b && def.blur?.[b] && e.target.value !== e.target.defaultValue) { const was = e.target.defaultValue; e.target.defaultValue = e.target.value; def.blur[b](e.target, S, was); } });
      el.addEventListener('submit', (e) => { e.preventDefault(); const f = e.target, k = f.dataset.form; if (def.submit?.[k]) def.submit[k](Object.fromEntries(new FormData(f)), f, S); });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.target.matches('input[data-enter]')) { e.preventDefault(); def.enter?.[e.target.dataset.enter]?.(e.target, S); } });
    }
    return {
      mount, unmount: () => { root = null; }, refresh: () => S.reload(), title: def.title,
      keys: (e) => (def.keys ? def.keys(e, S) : false), esc: () => (def.esc ? def.esc(S) : false),
      palette: (has) => (def.palette ? def.palette(has, S) : { items: [] }),
      route: async (a) => { if (a === arg) return; arg = a || ''; data = await def.load(arg, ui); sig = JSON.stringify(data); paint('in-side'); },
      S, paint: (anim) => paint(anim),
    };
  }
  const seg = (pairs, cur, act) => `<div class="seg sm">${pairs.map(([v, l]) => `<button class="${v === cur ? 'on' : ''}" data-act="${act}" data-v="${v}">${l}</button>`).join('')}</div>`;
  const blk = (title, right, inner, cls = '') => `<div class="blk ${cls}"><div class="bh"><b>${title}</b>${right ? `<span class="r">${right}</span>` : ''}</div>${inner}</div>`;
  const kv = (rows) => `<dl class="kvs">${rows.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
  // 删除这种收不回的动作：点第一下变成「确认删除」，三秒内再点才删
  function twice(btn, label = '确认删除') {
    if (btn.dataset.armed) return true;
    btn.dataset.armed = '1'; const old = btn.innerHTML; btn.innerHTML = label; btn.classList.add('armed');
    setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.innerHTML = old; btn.classList.remove('armed'); } }, 3000);
    return false;
  }

  // ════════ 计划 ════════
  const certSel = (t) => `<div class="cert">${['确定', '模糊', '待讨论'].map((c) => `<button class="${c === (t.certainty || '模糊') ? 'on ' + (c === '确定' ? 'ok' : c === '待讨论' ? 'q' : '') : ''}" data-act="cert" data-id="${t.id}" data-v="${c}">${c}</button>`).join('')}</div>`;
  const tmeta = (t) => [t.projectName && `<span class="tg acc">${esc(t.projectName)}</span>`, t.due && `<span class="tg">${esc(t.due.slice(5))} 截止</span>`, t.est && `<span class="tg">预计 ${t.est}h</span>`, t.origin && `<span class="tg">${esc(t.origin)}</span>`].filter(Boolean).join('');
  function planRow(t, key, i) {
    return `<div class="it${key ? ' key' : ''}" data-id="${t.id}">
      <button class="ck" data-act="itemdone" data-id="${t.id}" title="完成"><svg viewBox="0 0 16 16"><path d="M4.5 8.3l2.3 2.3 4.7-5"/></svg></button>
      <div class="it-b"><div class="it-t">${key ? `<em>${i + 1}</em>` : ''}${esc(t.title)}</div>
        <div class="it-m">${tmeta(t)}${t.doneLooks ? `<span class="dl">完成标准：${esc(t.doneLooks)}</span>` : `<a class="dl add" data-act="donelooks" data-id="${t.id}">补一句完成标准</a>`}</div></div>
      <div class="it-r">${certSel(t)}<div class="it-a">
        ${key ? `<button class="btn sm ghost" data-act="itemkey" data-id="${t.id}" data-v="">移出重点</button>` : `<button class="btn sm ghost" data-act="itemkey" data-id="${t.id}" data-v="1">设为重点</button>`}
        <button class="btn sm ghost danger" data-act="itemdel" data-id="${t.id}">删除</button></div></div></div>`;
  }
  PAGES.plan = make({
    id: 'plan', title: '计划',
    ui: () => ({ layer: 'day', ideas: null, ideasBusy: false }),
    load: async (arg, ui) => { if (LNAME[arg]) ui.layer = arg; return get('/api/plan?layer=' + ui.layer); },
    html(p, ui) {
      const L = LNAME[p.layer], fit = p.fit, full = p.key.length >= 3;
      const ideas = ui.ideasBusy ? '<div class="ideas"><span class="typing">AI 在看你手上的事</span></div>'
        : ui.ideas ? `<div class="ideas"><div class="ih">AI 推荐<button class="x" data-act="closeideas">收起</button></div>${ui.ideas.map((x, i) => `<div class="idea"><div><b>${esc(x.title)}</b><small>${esc(x.doneLooks || '')}${x.est ? ' · ' + x.est + 'h' : ''}</small></div><button class="btn sm" data-act="planaccept" data-i="${i}">采纳</button></div>`).join('') || '<small>没有推荐。</small>'}</div>` : '';
      const main = `<div class="dmain">
        <div class="dhead"><div class="sub"><span>${esc(periodText(p.layer, p.period))}</span></div><h2>${L}的重点</h2><p class="lead">最多 3 件。其余放进「待安排」，不占重点名额。</p></div>
        ${blk(`重点 <small class="cnt">${p.key.length} / 3</small>`, `<button class="btn sm" data-act="plansuggest">AI 推荐重点</button>`, `${ideas}<div class="its" id="keyList">${p.key.map((t, i) => planRow(t, true, i)).join('') || `<div class="none">还没定${L}的重点，从下面挑，或者直接新建一件。</div>`}</div>`)}
        ${blk('待安排', `${p.rest.length} 件`, `<div class="its">${p.rest.map((t) => planRow(t, false)).join('') || '<div class="none">没有待安排的事。</div>'}</div>
          <form class="addf" data-form="plan"><input class="inp" name="title" placeholder="新建${L}的事，回车添加" autocomplete="off"><input class="inp est" name="est" placeholder="小时" inputmode="decimal">
            <select class="inp" name="project"><option value="">不关联项目</option>${p.projects.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
            ${p.upper.length ? `<select class="inp" name="parent"><option value="">不对应上层目标</option>${p.upper.map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join('')}</select>` : ''}
            <label class="kchk"><input type="checkbox" name="key" ${full ? 'disabled' : ''}> 设为重点</label><button class="btn pri sm">添加</button></form>`)}
        ${p.unsorted.length ? blk('还没排到哪一层', `${p.unsorted.length} 件`, `<div class="its">${p.unsorted.map((t) => `<div class="it"><div class="it-b"><div class="it-t">${esc(t.title)}</div></div><div class="it-r">${seg(Object.entries(LNAME), '', 'itemlayer').replace(/data-v="/g, `data-id="${t.id}" data-v="`)}</div></div>`).join('')}</div>`) : ''}
        ${p.done.length ? blk('做完的', `${p.done.length} 件`, `<div class="its done">${p.done.map((t) => `<div class="it" data-id="${t.id}"><button class="ck on" data-act="itemreopen" data-id="${t.id}" title="重新打开"><svg viewBox="0 0 16 16"><path d="M4.5 8.3l2.3 2.3 4.7-5"/></svg></button><div class="it-b"><div class="it-t">${esc(t.title)}</div></div></div>`).join('')}</div>`) : ''}
      </div>`;
      const rail = `<aside class="rail">
        ${p.upperLayer ? `<h6>上层目标 · ${LNAME[p.upperLayer]}</h6>${p.upper.map((g) => `<div class="goal"><div><span>${esc(g.title)}</span><small>${g.kids ? `${g.kidsDone}/${g.kids}` : g.pct + '%'}</small></div><i><b style="width:${Math.max(2, g.pct)}%"></b></i></div>`).join('') || `<p class="note">${LNAME[p.upperLayer]}还没定目标。<a data-act="layer" data-v="${p.upperLayer}">去定</a></p>`}<hr>` : ''}
        ${fit ? `<h6>今天的时间</h6><dl class="pr"><dt>可用</dt><dd>约 ${fit.free} 小时${fit.meet ? `<small>· 扣掉 ${fit.meet}h 日程</small>` : ''}</dd></dl><dl class="pr"><dt>已排</dt><dd>${fit.need ? `预计 ${fit.need} 小时` : '没填预估'}</dd></dl>${fit.unknown ? `<dl class="pr"><dt>没估</dt><dd>${fit.unknown} 件</dd></dl>` : ''}
          ${fit.need ? `<p class="note ${fit.ok ? '' : 'w'}">${fit.ok ? '时间够。' : '排多了，挪一件到明天。'}</p>` : ''}${fit.calendar ? '' : '<p class="note">没接日历，按 19:00 前可用时间估。</p>'}
          <hr><h6>今天的日程</h6>${p.events.map((e) => `<dl class="pr"><dt>${esc(e.time)}</dt><dd>${esc(e.title)}</dd></dl>`).join('') || '<p class="note">没有日程。</p>'}` : ''}
      </aside>`;
      return { crumb: `计划 <span>/</span> <b>${L}</b>`, tool: seg(Object.entries(LNAME), p.layer, 'layer'), body: main + rail, split: true };
    },
    acts: {
      async layer(d, _, S) { S.ui.layer = d.v; S.ui.ideas = null; history.replaceState(null, '', '#/plan/' + d.v); await S.reload(true); $('.doc', S.root)?.classList.add('in-side'); },
      async itemdone(d, b, S) {
        const row = b.closest('.it'); b.classList.add('on'); row.classList.add('leaving');
        await sleep(260); await collapse(row);
        const r = await post('/api/item/' + d.id, { status: 'done' });
        if (r.ok !== false) toast('做完了', { undo: async () => { await post('/api/item/' + d.id, { status: 'open' }); S.reload(true); } });
        S.reload(true);
      },
      async itemreopen(d, _, S) { await post('/api/item/' + d.id, { status: 'open' }); toast('已重新打开'); S.reload(true); },
      async itemdel(d, b, S) { if (!twice(b)) return; await collapse(b.closest('.it')); await post('/api/item/' + d.id, { remove: true }); toast('已删除'); S.reload(true); },
      async itemkey(d, b, S) {
        if (d.v && S.data.key.length >= 3) return toast('重点最多 3 件，先移出一件', { kind: 'warn' });
        const r = await post('/api/item/' + d.id, { key: !!d.v }); if (r.ok === false) return;
        const d2 = await get('/api/plan?layer=' + S.ui.layer);
        flip(S.root, () => S.set(d2), { enter: false });
        toast(d.v ? '已设为重点' : '已移回待安排');
      },
      async itemlayer(d, _, S) { const r = await post('/api/item/' + d.id, { layer: d.v }); if (r.ok !== false) toast(`已移到${LNAME[d.v]}`); S.reload(true); },
      async cert(d, b, S) { $$('button', b.parentElement).forEach((x) => (x.className = '')); b.className = 'on ' + (d.v === '确定' ? 'ok' : d.v === '待讨论' ? 'q' : ''); await post('/api/item/' + d.id, { certainty: d.v }); },
      donelooks(d, a) {
        const sp = document.createElement('input'); sp.className = 'inp sm'; sp.placeholder = '怎样算做完，一句话'; sp.dataset.enter = 'dl'; sp.dataset.id = d.id;
        a.replaceWith(sp); sp.focus(); sp.addEventListener('blur', () => PAGES.plan.S.reload(true));
      },
      async plansuggest(_, __, S) { S.ui.ideasBusy = true; S.paint(); const r = await post('/api/plan/suggest', { layer: S.ui.layer }); S.ui.ideasBusy = false; S.ui.ideas = r.items || []; if (!r.ok) toast('AI 没给出来：' + (r.error || ''), { kind: 'warn' }); S.paint(); },
      closeideas(_, __, S) { S.ui.ideas = null; S.paint(); },
      async planaccept(d, _, S) { const x = S.ui.ideas[+d.i]; const r = await post('/api/plan', { title: x.title, doneLooks: x.doneLooks, est: x.est, project: x.project, certainty: x.certainty, layer: S.ui.layer, key: true, origin: 'AI 建议' }); if (r.ok !== false) { S.ui.ideas.splice(+d.i, 1); toast('已加入重点'); S.reload(true); } },
    },
    enter: { async dl(i, S) { const v = i.value.trim(); if (v) await post('/api/item/' + i.dataset.id, { doneLooks: v }); i.blur(); } },
    submit: {
      async plan(v, f, S) {
        if (!String(v.title || '').trim()) return;
        const r = await post('/api/plan', { ...v, key: !!v.key, layer: S.ui.layer }); if (r.ok === false) return;
        toast(`已加到${LNAME[S.ui.layer]}`); await S.reload(true); $('.addf input[name=title]', S.root)?.focus();
      },
    },
    keys(e, S) { const i = { 1: 'day', 2: 'week', 3: 'month', 4: 'year' }[e.key]; if (i) { $(`.bar [data-v="${i}"]`, S.root)?.click(); return true; } if (e.key === 'n') { e.preventDefault(); $('.addf input[name=title]', S.root)?.focus(); return true; } return false; },
    palette(has, S) { return { items: Object.entries(LNAME).filter(([k, l]) => k !== S.ui.layer && has(l + '计划')).map(([k, l]) => ({ g: '计划', ic: 'jump', t: `看${l}的计划`, run: () => $(`.bar [data-v="${k}"]`, S.root)?.click() })) }; },
  });
  function periodText(layer, period) {
    const m = /(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(String(period || '')); if (!m) return '';
    const md = (dt) => `${dt.getMonth() + 1} 月 ${dt.getDate()} 日`;
    if (m[3]) { const a = new Date(+m[1], +m[2] - 1, +m[3]); if (layer !== 'week') return md(a) + ' · 周' + '日一二三四五六'[a.getDay()]; const b = new Date(a); b.setDate(a.getDate() + 6); return `${md(a)} 至 ${md(b)}`; }
    return m[2] ? `${m[1]} 年 ${+m[2]} 月` : `${m[1]} 年`;
  }

  // ════════ 回顾 ════════
  PAGES.review = make({
    id: 'review', title: '回顾',
    ui: () => ({ kind: 'daily', notesBusy: false, ask: null }),
    load: async (arg, ui) => { if (RNAME[arg]) ui.kind = arg; return get('/api/review?kind=' + ui.kind); },
    html(r, ui) {
      const step = r.steps[r.step] || r.steps[0], s = r.stats, isLook = /回看$/.test(step);
      const look = kv([['会话', `${s.sessions} 个，涉及 ${s.projects} 个项目`], ['切换', `项目间切换 ${s.switches} 次<small>上期 ${r.prev.switches}</small>`], ['Agent 运行', esc(s.agentText)], ['花费', `${esc(s.costText)}<small>上期 ${esc(r.prev.cost)}</small>`], ['它等你', `平均 ${esc(s.waitAvgText)}`], s.done.length && ['做完的事', s.done.map(esc).join('；')]]);
      const top = s.top.length ? `<div class="tops">${s.top.map((t) => `<div><span>${esc(t.name)}</span><small>${esc(t.time)} · ${esc(t.cost)} · ${t.turns} 轮</small></div>`).join('')}</div>` : '<div class="none">这段时间没有会话。</div>';
      const pend = r.stale.filter((p) => !r.decisions[p.id]), first = pend[0], nDec = Object.keys(r.decisions).length;
      const decide = (p) => ['继续', '停放', '放弃'].map((x) => `<button class="btn ${x === '停放' ? 'pri' : x === '放弃' ? 'ghost danger' : ''}" data-act="rdecide" data-pid="${p.id}" data-name="${esc(p.name)}" data-d="${x}">${x}</button>`).join('');
      const askBox = ui.ask ? `<div class="rask"><b>${ui.ask.d}「${esc(ui.ask.name)}」，写一句理由</b><input class="inp" id="rwhy" data-enter="rwhy" placeholder="回顾时会看到" autocomplete="off"><div class="bs"><button class="btn ghost" data-act="rcancel">取消</button><button class="btn pri" data-act="rconfirm">${ui.ask.d}</button></div></div>` : '';
      const staleBox = `${first ? `<div class="decide"><div class="bh"><b><a href="#/project/${first.id}">${esc(first.name)}</a></b><span class="r">第 ${nDec + 1} / ${nDec + pend.length} 个</span></div>
        ${kv([['停在', esc(first.stoppedAt || '没有记下来')], ['已投入', `${first.sessions ? first.sessions + ' 个会话，' : ''}${mon(first.cost)}`], ['方向', esc(first.direction || '未归属')], ['没动', first.days + ' 天']])}
        ${askBox || `<div class="bs">${decide(first)}</div>`}</div>
        ${pend.slice(1, 8).map((p) => `<div class="srow"><a href="#/project/${p.id}">${esc(p.name)}</a><small>${p.days} 天没动</small></div>`).join('')}${pend.length > 8 ? `<p class="note">还有 ${pend.length - 8} 个</p>` : ''}` : '<div class="none">都处理完了。</div>'}`;
      const planStep = { 定今天三件: 'day', 定本周三件: 'week', 定本月目标: 'month' }[step];
      const map = {
        清收件箱: blk('清空收件箱', '', `${kv([['我记的', r.inbox.capture + ' 条'], ['AI 建议', r.inbox.suggestion + ' 条'], ['想法', r.inbox.idea + ' 个']])}<div class="bs"><a class="btn pri" href="#/inbox">去收件箱</a></div>`),
        清想法池: blk('清想法池', '', `<p class="para">池子里有 ${r.inbox.idea} 个想法。每个定一下：转成项目、先放着、不做。</p><div class="bs"><a class="btn pri" href="#/inbox/idea">去想法池</a></div>`),
        处理久未动: blk(pend.length ? `这 ${pend.length} 个项目超过 ${r.staleDays} 天没动，逐个决定` : `超过 ${r.staleDays} 天没动的项目`, '', staleBox),
        方向还对吗: blk('方向还对吗', '', '<p class="para">看一眼上个月的投入是不是落在你写的方向上。</p><div class="bs"><a class="btn pri" href="#/projects">去项目页看方向</a></div>'),
      };
      const body = isLook ? blk(`${esc(r.period.name)}回看 <small class="cnt">${esc(r.period.label)}</small>`, '', look) + blk('时间花在哪些项目上', s.top.length ? s.top.length + ' 个' : '', top)
        : planStep ? blk(esc(step), '', `<p class="para">在做 ${r.wip.doing} / ${r.wip.limit}。去计划页定好，再回来点「做完这次回顾」。</p><div class="bs"><a class="btn" href="#/plan/${planStep}">去计划页定</a></div>`)
          + blk('想留一句话给自己吗', '选填，写进回顾文件', `<textarea class="inp" data-blur="rtext" placeholder="比如：这周别再开新项目">${esc(r.text)}</textarea><div class="bs"><button class="btn pri" data-act="rfinish">做完这次回顾</button>${r.done ? '<span class="tag st-active"><i></i>这次已经做完</span>' : ''}</div>`)
          : map[step] || '';
      const notes = Array.isArray(r.notes) ? r.notes : null;
      const rail = `<aside class="rail">
        ${isLook ? '' : `<h6>${esc(r.period.name)}回看 · ${esc(r.period.label)}</h6>${look}<hr>`}
        <h6>AI 注意到的 <button class="lk" data-act="rnotes">${r.notes ? '重看' : '让 AI 看'}</button></h6>
        ${ui.notesBusy ? '<p class="note"><span class="typing">AI 在看数据</span></p>' : notes ? notes.map((n) => `<p class="note ai">${esc(n)}</p>`).join('') : r.notes?.error ? `<p class="note w">AI 没给出来：${esc(r.notes.error)}</p>` : '<p class="note">点上面让 AI 看一遍这段时间的数据。</p>'}
        ${r.past.length ? `<hr><h6>以前的${esc(r.label)}回顾</h6>${r.past.map((x) => `<dl class="pr"><dt>${esc(x.created)}</dt><dd>${esc(x.title)}</dd></dl>`).join('')}` : ''}
      </aside>`;
      const main = `<div class="dmain"><div class="dhead"><div class="sub"><span>${esc(r.schedule)}</span>${r.done ? '<span class="tag st-active"><i></i>已做完</span>' : ''}</div><h2>${RNAME[ui.kind]}</h2></div>
        <div class="rsteps">${r.steps.map((x, i) => `<button class="${i === r.step ? 'on' : i < r.step || r.done ? 'past' : ''}" data-act="rstep" data-i="${i}"><i>${i < r.step || r.done ? '<svg viewBox="0 0 16 16"><path d="M4.5 8.3l2.3 2.3 4.7-5"/></svg>' : i + 1}</i>${esc(x)}</button>`).join('')}</div>
        ${body}
        <div class="stepnav">${r.step > 0 ? `<button class="btn ghost" data-act="rstep" data-i="${r.step - 1}">← 上一步</button>` : '<span></span>'}${r.step < r.steps.length - 1 ? `<button class="btn" data-act="rstep" data-i="${r.step + 1}">${isLook ? '下一步 →' : '跳过这一步 →'}</button>` : ''}</div></div>`;
      return { crumb: `回顾 <span>/</span> <b>${RNAME[ui.kind]}</b>`, tool: seg([['daily', '每日'], ['weekly', '每周'], ['monthly', '每月']], ui.kind, 'rkind'), body: main + rail, split: true };
    },
    acts: {
      async rkind(d, _, S) { S.ui.kind = d.v; S.ui.ask = null; history.replaceState(null, '', '#/review/' + d.v); await S.reload(true); $('.doc', S.root)?.classList.add('in-side'); },
      async rstep(d, _, S) { await post('/api/review', { kind: S.ui.kind, action: 'step', step: +d.i }); S.ui.ask = null; await S.reload(true); $('.doc', S.root)?.classList.add('in-down'); },
      async rnotes(_, __, S) { S.ui.notesBusy = true; S.paint(); await post('/api/review', { kind: S.ui.kind, action: 'notes', force: true }); S.ui.notesBusy = false; S.reload(true); },
      async rdecide(d, _, S) {
        if (d.d === '继续') { await post('/api/review', { kind: S.ui.kind, action: 'decide', project: d.pid, decision: d.d, reason: '' }); toast(`「${d.name}」继续做`); return S.reload(true); }
        S.ui.ask = { pid: d.pid, name: d.name, d: d.d }; S.paint(); $('#rwhy', S.root)?.focus();
      },
      rcancel(_, __, S) { S.ui.ask = null; S.paint(); },
      async rconfirm(_, __, S) { const v = $('#rwhy', S.root)?.value.trim(); if (!v) return $('#rwhy', S.root)?.focus(); const a = S.ui.ask; S.ui.ask = null; await post('/api/review', { kind: S.ui.kind, action: 'decide', project: a.pid, decision: a.d, reason: v }); toast(`「${a.name}」已${a.d}`); S.reload(true); },
      async rfinish(_, __, S) { const r = await post('/api/review', { kind: S.ui.kind, action: 'finish' }); if (r.ok) toast('已写进回顾文件'); S.reload(true); },
    },
    enter: { rwhy: (_, S) => $('[data-act=rconfirm]', S.root)?.click() },
    blur: { async rtext(el, S) { await post('/api/review', { kind: S.ui.kind, action: 'text', text: el.value }); toast('已保存'); } },
    esc(S) { if (S.ui.ask) { S.ui.ask = null; S.paint(); return true; } return false; },
    keys(e, S) {
      if (e.key === 'ArrowRight' || e.key === 'l') { $('.stepnav .btn:not(.ghost)', S.root)?.click(); return true; }
      if (e.key === 'ArrowLeft' || e.key === 'h') { $('.stepnav .btn.ghost', S.root)?.click(); return true; }
      return false;
    },
  });

  // ════════ 对话 ════════
  PAGES.chat = make({
    id: 'chat', title: '问谛听',
    ui: () => ({ wait: '' }),
    load: () => get('/api/chat'),
    html(c, ui) {
      const off = !c.ai?.enabled, turns = (c.turns || []).slice(-20), base = (c.turns || []).length - turns.length;
      const log = turns.map((t, i) => `<div class="msg me"><div class="bub">${esc(t.q)}</div></div>
        <div class="msg ai"><span class="av">听</span><div class="bub"><div class="pre">${esc(t.a)}</div>${t.actions?.length ? `<div class="acts">${t.actions.map((a, j) => `<button class="btn sm ${j === 0 ? 'pri' : ''}" data-act="chatact" data-t="${base + i}" data-j="${j}">${esc(a.label)}</button>`).join('')}</div>` : ''}</div></div>`).join('')
        + (ui.wait ? `<div class="msg me"><div class="bub">${esc(ui.wait)}</div></div><div class="msg ai"><span class="av">听</span><div class="bub"><span class="typing">在想</span></div></div>` : '');
      const empty = !turns.length && !ui.wait;
      const body = `<div class="chatw">${empty ? `<div class="chat-empty"><b>${off ? '内置 AI 现在关着' : '问问你手上的事'}</b><span>${off ? '去设置里打开「用内置 AI」。' : '它只读会话和项目；要改什么，会在回答下面给你按钮，你点了才做。'}</span></div>` : `<div class="log">${log}</div>`}
        ${!ui.wait && (c.suggested || []).length ? `<div class="csugg">${empty ? '' : '<small>接着可以问</small>'}${c.suggested.map((q) => `<button class="chip" data-act="chatq" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : ''}</div>`;
      const foot = `<form class="dock" data-form="chat"><input class="inp" name="q" placeholder="问项目进度、优先级，或让它帮你记一件事" autocomplete="off" ${ui.wait || off ? 'disabled' : ''}><button class="btn pri" ${ui.wait || off ? 'disabled' : ''}>问 <kbd>↵</kbd></button></form>`;
      return { crumb: '<b>问谛听</b> <span>·</span> 只读，不会擅自动手', body, foot };
    },
    after(c, ui, S) { const sc = $('.scroll', S.root); sc.scrollTop = sc.scrollHeight; if (!ui.wait) $('.dock input', S.root)?.focus(); },
    acts: {
      chatq: (d, _, S) => ask(d.q, S),
      async chatact(d, b, S) { const a = S.data.turns[+d.t].actions[+d.j]; const r = await post('/api/chat/act', { action: a }); if (r.go) location.hash = r.go; else if (r.ok) { toast('已执行：' + a.label); S.reload(true); } },
    },
    submit: { chat: (v, f, S) => { const q = String(v.q || '').trim(); if (q) ask(q, S); } },
  });
  async function ask(q, S) {
    S.ui.wait = q; S.paint();
    await post('/api/chat', { q });
    S.ui.wait = ''; await S.reload(true);
  }

  // ════════ 设置 ════════
  const sw = (path, v, label) => `<label class="sw" title="${esc(label)}"><input type="checkbox" data-change="set" data-path="${path}" ${v ? 'checked' : ''}><i></i></label>`;
  const row = (label, right = '', desc = '') => `<div class="sr"><div class="sl">${label}${desc ? `<small>${desc}</small>` : ''}</div>${right ? `<div class="sc">${right}</div>` : ''}</div>`;
  const field = (id, label, input, desc = '') => `<div class="sr f"><label class="sl" for="${id}">${label}${desc ? `<small>${desc}</small>` : ''}</label><div class="sc">${input}</div></div>`;
  const group = (t, inner, meta = '') => `<section class="sg"><div class="sgh"><b>${t}</b>${meta ? `<span>${meta}</span>` : ''}</div><div class="sgc">${inner}</div></section>`;
  PAGES.settings = make({
    id: 'settings', title: '设置',
    load: () => get('/api/settings'),
    html(d) {
      const s = d.settings, f = s.feishu, oa = s.ai.format === 'openai';
      // 开关键：飞书两项改了名，其余（各 Agent 信源、微信、闪念、白泽）就用信源编号
      const srcKey = (id) => ({ feishu: 'feishuMessages', calendar: 'feishuCalendar' })[id] || (/^[\w-]+$/.test(id || '') ? id : '');
      const num = (id, label, attrs, w = 80) => field(id, label, `<input id="${id}" class="inp" style="width:${w}px;text-align:right" ${attrs}>`);
      const mark = { unknown: ['还没实测', ''], no: ['实测不会', 'ok'], yes: ['实测会', 'w'] }[f.readMarksRead] || ['', ''];
      const dis = f.consent ? '' : 'disabled';
      const nav = [['src', '信源'], ['ai', '内置 AI'], ['filter', '消息过滤'], ['pace', '节奏与上限'], ['keys', '快捷键'], ['push', '飞书'], ['lan', '手机访问'], ['data', '数据']];
      const body = `<div class="dmain">
        <div class="dhead"><h2>设置</h2><p class="lead">改完自动保存。谛听只读你的东西，不会替你回复或改动任何会话。</p></div>
        <div id="s-src">${group('信源', d.sources.map((x) => `<div class="sr src">${srcDot(x.name)}<div class="sl">${esc(x.name)}<small>${esc(x.reads)}${x.note ? ' · ' + esc(x.note) : ''}</small></div><div class="sc"><span class="tg ${x.ok ? 'ok' : /关/.test(x.tag) ? '' : 'w'}" title="${esc(x.tag)}">${esc(x.tag)}</span>${srcKey(x.id) ? sw('sources.' + srcKey(x.id), s.sources[srcKey(x.id)], '启用 ' + x.name) : ''}</div></div>`).join('')
          + field('doubao-ssh', '豆包远程主机', `<input id="doubao-ssh" class="inp" data-blur="doubaossh" value="${esc((s.doubao?.ssh || []).join(', '))}" placeholder="~/.ssh/config 里的别名，逗号分开">`), `${d.sessions} 个会话 · ${d.projects} 个项目`)}</div>
        <div id="s-ai">${group('内置 AI', row('用内置 AI', sw('ai.enabled', s.ai.enabled, '启用内置 AI'), '摘要、归类、回顾分析都靠它。只读，不会替你动手。')
          + row('接口格式', seg([['anthropic', 'Anthropic'], ['openai', 'OpenAI 兼容']], s.ai.format || 'anthropic', 'aiformat'))
          + field('ab', '接口地址', `<input id="ab" class="inp" data-blur="aistr" data-k="baseUrl" value="${esc(s.ai.baseUrl || '')}" placeholder="${oa ? '例如 https://api.deepseek.com/v1' : `留空用本机 ${esc(s.ai.bin || '')} 的配置`}" spellcheck="false">`)
          + field('ak', 'API Key', `<input id="ak" class="inp" type="password" data-blur="aistr" data-k="apiKey" value="" placeholder="${s.ai.apiKeyTail ? `已保存（尾号 ${esc(s.ai.apiKeyTail)}）` : oa ? 'sk- 开头' : '留空用本机配置'}" autocomplete="off">`)
          + field('am', '模型', `<input id="am" class="inp" data-blur="aistr" data-k="model" value="${esc(s.ai.model || '')}" placeholder="${oa ? '例如 deepseek-chat' : '例如 sonnet'}" spellcheck="false">`)
          + row('本月用量', `<span class="v">${d.ai.monthCalls} 次${d.ai.monthCost ? `，约 $${d.ai.monthCost.toFixed(2)}` : ''}</span>`, d.ai.lastError ? '上次出错：' + esc(d.ai.lastError) : '')
          + `<div class="sr a"><button class="btn sm" data-act="aitest">测试连接</button>${s.ai.apiKeyTail ? '<button class="btn sm ghost" data-act="aiclearkey">清除 Key</button>' : ''}</div>`)
          + group('哪些内容可以发给 AI', row('Agent 会话的末尾片段', sw('sendToAI.sessions', s.sendToAI.sessions, ''), '用来写「做了什么、要你做什么」') + row('飞书群消息', sw('sendToAI.feishu', s.sendToAI.feishu, '')) + row('微信助手摘要', sw('sendToAI.wechat', s.sendToAI.wechat, '')) + row('闪念速记', sw('sendToAI.flash', s.sendToAI.flash, '')))}</div>
        <div id="s-filter">${group('消息过滤', [['keyGroups', '重点群聊', '群名关键词，逗号分开'], ['keyPeople', '重点联系人', '姓名，逗号分开'], ['blockGroups', '屏蔽群聊', '这些群的消息直接忽略，不送给 AI']].map(([k, l, ph]) => field('f-' + k, l, `<input id="f-${k}" class="inp" data-blur="filter" data-k="${k}" value="${esc(s.filter[k] || '')}" placeholder="${ph}">`)).join('')
          + field('f-urgent', '什么算紧急', `<textarea id="f-urgent" class="inp" data-blur="filter" data-k="urgentRule" placeholder="例如：老板直接 @ 我；线上故障告警">${esc(s.filter.urgentRule || '')}</textarea>`, '用大白话写')
          + s.nudges.map((m) => row(esc(m.text), `<button class="btn sm ghost" data-act="dropnudge" data-id="${m.id}">删除</button>`, '纠正过的偏好')).join('')
          + `<form class="sr f" data-form="nudge"><span class="sl">纠正 AI 的判断<small>比如「周报提醒不用告诉我」</small></span><div class="sc"><input class="inp" name="text" placeholder="写一句，回车添加"></div></form>`
          + s.muted.map((m) => row(esc(m.label), `<button class="btn sm" data-act="unmute" data-id="${m.id}">恢复</button>`, '已屏蔽的提醒')).join(''))}</div>
        <div id="s-pace">${group('节奏与上限', num('wip', '同时在做的项目上限', `type="number" min="1" max="9" data-blur="num" data-k="wipLimit" value="${s.wipLimit}"`) + num('stale', '多少天没动算「长期未动」', `type="number" min="1" max="60" data-blur="num" data-k="staleDays" value="${s.staleDays}"`) + num('d1', '每日回顾时间', `data-blur="str" data-k="dailyReview" value="${esc(s.dailyReview)}"`) + num('d2', '每周回顾时间', `data-blur="str" data-k="weeklyReview" value="${esc(s.weeklyReview)}"`, 120))}</div>
        <div id="s-keys">${group('快捷键', (d.hotkeyActions || []).map((a) => hkRow(a, s.hotkeys?.[a.id] || '', d.hotkeyStatus?.[a.id])).join(''), '在哪个程序里按都管用')}</div>
        <div id="s-push">${group('飞书推送', row('每天发一份汇总，最要紧的卡住了即时提醒', sw('push.enabled', s.push.enabled, ''), '只发给你自己') + num('pd', '每日汇总时间', `data-blur="pushstr" data-k="daily" value="${esc(s.push.daily)}"`) + field('pu', '接收人', `<input id="pu" class="inp" data-blur="pushstr" data-k="userId" value="${esc(s.push.userId || '')}" placeholder="你的飞书 open_id（ou_ 开头）">`) + `<div class="sr a"><a class="btn sm" href="#/digest">预览推送内容</a><button class="btn sm ghost" data-act="pushdry">试发一次（不真发）</button></div>`)
          + group('飞书群读取', (f.consent ? '' : row('还没同意读取飞书消息', '<button class="btn sm pri" data-act="fsconsent">同意只读</button>', '同意后只读你在下面填的群。'))
            + field('fschats', '读哪些群', `<textarea id="fschats" class="inp" data-blur="fschats" placeholder="每行一个：群 ID|群名" ${dis}>${esc(f.chats.join('\n'))}</textarea>${f.consent ? '<div class="tail"><button class="btn sm ghost" data-act="fslist">列出我的群</button><span id="fslist"></span></div>' : ''}`)
            + row('读了会不会标已读', `<span class="tg ${mark[1]}">${mark[0]}</span>`, f.readMarksRead === 'unknown' ? '测出来之前不会自动读任何群。' : '')
            + (f.readMarksRead === 'yes' ? row('标已读也照样读', sw('feishu.readAnyway', f.readAnyway, ''), '群里的未读红点会被消掉') : '')
            + field('fstest', '拿一个群测一下', `<div class="inl"><input class="inp" id="fstest" placeholder="一个有未读、不重要的群 ID" value="${esc(f.testChat || '')}" ${dis}><button class="btn sm" data-act="fstest" ${dis}>开始</button></div>`)
            + row('测完看一眼飞书', '<button class="btn sm ghost" data-act="fsresult" data-v="no">红点还在</button><button class="btn sm ghost" data-act="fsresult" data-v="yes">红点没了</button>'))}</div>
        <div id="s-lan">${group('手机访问', row('同一个局域网里的手机也能打开', sw('lan', s.lan, ''), '改完要重启服务。地址里带口令，别外传。') + (d.lan.map((u) => row(`<span class="mono">${esc(u)}</span>`, `<button class="btn sm ghost" data-act="copy" data-text="${esc(u)}">复制</button>`)).join('') || row('<span class="v">没找到局域网地址</span>')))}</div>
        <div id="s-data">${group('外观与说明', `<a class="sr go" href="#/menubar"><div class="sl">菜单栏图标的四种状态<small>踏云图标旁的数字和颜色代表什么</small></div></a><a class="sr go" href="#/digest"><div class="sl">飞书每日汇总长什么样<small>预览并试发</small></div></a>`)
          + group('数据', row('数据文件夹', REMOTE ? '' : `<button class="btn sm ghost" data-act="reveal" data-file="${esc(d.data)}">在访达里打开</button>`, `<span class="mono">${esc(d.data)}</span>`))
          + group('谛听绝不会碰的', d.untouched.map((x) => row(esc(x))).join(''))}</div>
      </div>
      <aside class="rail snav">${nav.map(([k, l]) => `<a data-act="jump" data-k="${k}">${l}</a>`).join('')}</aside>`;
      return { crumb: '<b>设置</b>', body, split: true };
    },
    change: {
      async set(el) { const b = {}; let o = b; const parts = el.dataset.path.split('.'); parts.forEach((p, i) => { if (i === parts.length - 1) o[p] = el.checked; else o = o[p] = {}; }); const j = await post('/api/settings', b); if (j.ok !== false) toast(el.checked ? '已打开' : '已关闭'); else el.checked = !el.checked; },
    },
    blur: {
      filter: (el, S, was) => save({ filter: { [el.dataset.k]: el.value } }, el, was),
      num: (el, S, was) => save({ [el.dataset.k]: Number(el.value) }, el, was),
      str: (el, S, was) => save({ [el.dataset.k]: el.value.trim() }, el, was),
      doubaossh: (el, S, was) => save({ doubao: { ssh: el.value.split(/[,，\s]+/).filter(Boolean) } }, el, was),
      pushstr: (el, S, was) => save({ push: { [el.dataset.k]: el.value.trim() } }, el, was),
      fschats: (el, S, was) => save({ feishu: { chats: el.value.split('\n').map((x) => x.trim()).filter(Boolean) } }, el, was),
      async aistr(el, S, was) {
        if (el.dataset.k === 'apiKey' && !el.value.trim()) { el.value = el.defaultValue = ''; return; }
        const ok = await save({ ai: { [el.dataset.k]: el.value.trim() } }, el, was, el.dataset.k === 'apiKey' ? 'Key 已保存' : '');
        if (ok && el.dataset.k === 'apiKey') { el.value = el.defaultValue = ''; S.reload(true); }
      },
    },
    acts: {
      hkrec(d, b, S) { hkRecord(b, d.k, S); },
      async hkclear(d, _, S) { const r = await post('/api/settings', { hotkeys: { [d.k]: '' } }); if (r.ok !== false) { toast('已清除'); S.reload(true); } },
      jump(d, _, S) { $('#s-' + d.k, S.root)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
      async aiformat(d, b, S) { segSet(b.parentElement, $$('button', b.parentElement).indexOf(b)); const r = await post('/api/settings', { ai: { format: d.v } }); if (r.ok !== false) toast(d.v === 'openai' ? '已切到 OpenAI 格式' : '已切回 Anthropic 格式'); S.reload(true); },
      async aitest(_, b, S) { b.disabled = true; const t = b.textContent; b.textContent = '测试中…'; const r = await post('/api/aitest'); b.disabled = false; b.textContent = t; if (r?.ok) toast(r.msg); S.reload(true); },
      async aiclearkey(_, b, S) { if (!twice(b, '确认清除')) return; const r = await post('/api/settings', { ai: { apiKey: '' } }); if (r?.ok !== false) { toast('已清掉 Key'); S.reload(true); } },
      async dropnudge(d, _, S) { await post('/api/settings', { dropNudge: d.id }); S.reload(true); },
      async unmute(d, _, S) { await post('/api/settings', { unmute: d.id }); toast('已恢复'); S.reload(true); },
      async pushdry() { const r = await post('/api/push/dry'); showText(r.ok ? '空跑通过（没有真发）' : '空跑没通过', r.text || r.msg || r.markdown || JSON.stringify(r, null, 2)); },
      copy: (d, b) => copyText(d.text, b),
      reveal: (d) => post('/api/reveal', { file: d.file, folder: true }),
      async fsconsent(_, b, S) { if (!twice(b, '确认同意只读')) return; await post('/api/feishu/consent', { ok: true }); toast('已同意'); S.reload(true); },
      async fslist(_, __, S) { const el = $('#fslist', S.root); el.textContent = '在列…'; const r = await post('/api/feishu/chats'); el.innerHTML = r.ok ? `<div class="mono pre">${(r.chats || []).slice(0, 80).map((c) => esc(c.id + '|' + c.name)).join('\n')}</div>` : esc(r.msg || '没列出来'); },
      async fstest(_, __, S) { const id = $('#fstest', S.root).value.trim(); if (!id) return toast('先填一个群 ID', { kind: 'warn' }); await post('/api/settings', { feishu: { testChat: id } }); const r = await post('/api/feishu/test', { chatId: id }); if (r.msg) showText('测试已开始', r.msg); },
      async fsresult(d, _, S) { await post('/api/feishu/result', { value: d.v }); S.reload(true); },
    },
    submit: { async nudge(v, f, S) { if (String(v.text || '').trim()) { await post('/api/settings', { addNudge: v.text }); toast('记下了'); S.reload(true); } } },
  });
  // ── 全局快捷键：点一下录制，按下组合键就存 ──
  const HK_MOD = [['ctrl', '⌃'], ['alt', '⌥'], ['shift', '⇧'], ['cmd', '⌘']];
  const HK_NAME = { space: '空格', return: '回车', tab: 'Tab', left: '←', right: '→', up: '↑', down: '↓' };
  const hkKeys = (s) => String(s || '').split('+').filter(Boolean).map((p) => HK_MOD.find((m) => m[0] === p)?.[1] || HK_NAME[p] || p.toUpperCase());
  const hkKbd = (s) => hkKeys(s).map((k) => `<kbd>${esc(k)}</kbd>`).join('');
  const HK_STATE = { taken: '被别的程序占了，换一个', bad: '谛听认不出这个写法' };
  function hkRow(a, v, st) {
    const warn = v && HK_STATE[st];
    const desc = esc(a.hint) + (warn ? ` · <span class="hk-warn">${warn}</span>` : '');
    return row(esc(a.label), `<button class="hk" data-act="hkrec" data-k="${esc(a.id)}" title="点一下，再按新的组合键">${v ? hkKbd(v) : '<span class="hk-none">未设置</span>'}</button>`
      + `<button class="btn sm ghost" data-act="hkclear" data-k="${esc(a.id)}"${v ? '' : ' style="visibility:hidden" tabindex="-1"'}>清除</button>`, desc); // 没设也占位，几行的按钮才对得齐
  }
  // 浏览器的物理键位 → 设置里的写法（和 src/hotkeys.ts 认的键一致）
  const HK_CODE = { Space: 'space', Enter: 'return', NumpadEnter: 'return', Tab: 'tab', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Quote: "'", Backquote: '`', Semicolon: ';', Comma: ',', Period: '.', Slash: '/' };
  const hkFromCode = (c) => HK_CODE[c] || (/^Key[A-Z]$/.test(c) ? c.slice(3).toLowerCase() : /^Digit\d$/.test(c) ? c.slice(5) : /^F([1-9]|1[0-2])$/.test(c) ? c.toLowerCase() : '');
  let hkStop = null;
  function hkRecord(btn, id, S) {
    if (hkStop) hkStop();
    const old = btn.innerHTML;
    btn.classList.add('rec');
    const show = (m) => { btn.innerHTML = m.length ? hkKbd(m.join('+')) + '<span class="hk-none">…</span>' : '<span class="hk-none">按下组合键 · Esc 取消 · ⌫ 清除</span>'; };
    show([]);
    const FLAG = { ctrl: 'ctrlKey', alt: 'altKey', shift: 'shiftKey', cmd: 'metaKey' };
    const mods = (e) => HK_MOD.map((m) => m[0]).filter((m) => e[FLAG[m]]);
    const done = () => { removeEventListener('keydown', onKey, true); removeEventListener('keyup', onUp, true); removeEventListener('mousedown', onAway, true); btn.classList.remove('rec'); hkStop = null; };
    const cancel = () => { done(); btn.innerHTML = old; };
    async function put(v) {
      done();
      const r = await post('/api/settings', { hotkeys: { [id]: v } });
      if (r.ok === false) { btn.innerHTML = old; return; }
      toast(v ? '已保存，几秒内生效' : '已清除');
      S.reload(true);
      setTimeout(() => S.reload(true), 4000); // 壳注册完会写回结果（比如被别的程序占了），再取一次
    }
    function onKey(e) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.isComposing) return;
      const m = mods(e);
      if (e.key === 'Escape' && !m.length) return cancel();
      if ((e.key === 'Backspace' || e.key === 'Delete') && !m.length) return put('');
      const k = hkFromCode(e.code);
      if (!k) { show(m); return; } // 只按了修饰键：先显示出来，等下一个键
      if (!m.some((x) => x !== 'shift') && !/^f\d+$/.test(k)) { toast('至少要带 ⌃ ⌥ ⌘ 里的一个（F1–F12 可以单独用）', { kind: 'warn' }); show([]); return; }
      put([...m, k].join('+'));
    }
    function onUp(e) { e.preventDefault(); e.stopImmediatePropagation(); if (btn.classList.contains('rec')) show(mods(e)); }
    function onAway(e) { if (!btn.contains(e.target)) cancel(); }
    addEventListener('keydown', onKey, true); addEventListener('keyup', onUp, true); addEventListener('mousedown', onAway, true);
    hkStop = cancel;
  }
  async function save(b, el, was, msg) { const j = await post('/api/settings', b); if (j && j.ok === false) { el.value = el.defaultValue = was; return false; } toast(msg || '已保存'); return true; }
  // 文字结果用底部弹层看
  function showText(title, text) {
    const v = $('#veil'), sh = document.createElement('div');
    sh.className = 'textbox'; sh.innerHTML = `<h3>${esc(title)}<button class="btn sm ghost">关闭 <kbd>esc</kbd></button></h3><div class="pre mono">${esc(text)}</div>`;
    document.body.appendChild(sh); v?.classList.add('open');
    const close = () => { sh.remove(); v?.classList.remove('open'); removeEventListener('keydown', k, true); };
    const k = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    addEventListener('keydown', k, true); $('button', sh).onclick = close; v?.addEventListener('click', close, { once: true });
  }

  // ════════ 菜单栏说明 ════════
  PAGES.menubar = make({
    id: 'menubar', title: '菜单栏状态',
    load: () => get('/api/state'),
    html(st) {
      const m = st.menubar || {};
      const rows = [['idle', '0', '没有事在等你', '灰色，数字是 0。继续做手上的事。'], ['wait', '2', '有事在等，不急', '蓝色，数字是等你的件数。不弹窗，不响。'], ['over', '4', '在做的项目超过上限', '琥珀色。提醒你先停放或放弃一个。'], ['p0', '1 !', '最要紧的项目卡住了', '红色加叹号。唯一会即时推到手机的情况。']];
      return { crumb: `<a href="#/settings">设置</a> <span>/</span> <b>菜单栏状态</b>`, body: `<div class="dhead"><h2>菜单栏上的「踏云」</h2><p class="lead">数字表示等待处理的件数，颜色区分四种状态。</p></div>
        <div class="mbs">${rows.map(([k, n, t, l]) => `<div class="mb${m.state === k ? ' on' : ''}"><span class="mi ${k}"><img src="/icons/diting-64.png" width="22" height="22" alt="">${m.state === k ? esc(m.title || n) : n}</span><div><b>${t}</b><small>${l}</small></div>${m.state === k ? '<span class="tag st-active"><i></i>现在</span>' : ''}</div>`).join('')}</div>
        <p class="note">现在：${esc(m.label || '')} · 在做 ${st.wip?.doing} / ${st.wip?.limit} · 在跑 ${(st.running || []).length} 个。</p>` };
    },
  });

  // ════════ 飞书汇总预览 ════════
  PAGES.digest = make({
    id: 'digest', title: '飞书每日汇总',
    load: () => get('/api/digest'),
    html(d) {
      return { crumb: `<a href="#/settings">设置</a> <span>/</span> <b>飞书每日汇总</b>`, body: `<div class="dhead"><h2>飞书每日汇总</h2><p class="lead">${d.push.enabled ? `每天 ${esc(d.push.daily)} 发到你的飞书。` : '推送现在关着。下面是打开后会发的内容。'}</p></div>
        <div class="dg">
          <div class="dgc"><b class="t">今天先做这三件</b>${d.fromPlan ? '' : '<small>计划里没定，按等你最久的排。</small>'}
            <ol>${d.three.map((t) => `<li><div>${esc(t.title)}${t.tag ? `<span class="tg ${t.tag === 'P0' ? 'p0' : ''}">${esc(t.tag)}</span>` : ''}</div>${t.detail ? `<small>${esc(t.detail)}</small>` : ''}</li>`).join('') || '<li><small>今天还没定。</small></li>'}</ol>
            ${kv([['等你', d.waiting + ' 件'], ['在跑', d.running + ' 个'], ['在做', `${d.doing} / 上限 ${d.limit}`], ['AI 建议', d.suggestions + ' 条'], ['没归类', d.captures + ' 条'], ['久未动', d.stale + ' 个']])}</div>
          ${d.p0.map((p) => `<div class="dgc bad"><b>最要紧的卡住了：${esc(p.title)}</b><span class="tg p0">即时</span><p>等了 ${esc(p.waited)}。${esc(p.need)}</p></div>`).join('')}
          <details class="dgc"><summary>实际发出的文本</summary><div class="pre mono">${esc(d.markdown)}</div></details>
          <div class="bs"><button class="btn" data-act="pushdry">试发一次（不真发）</button><button class="btn pri" data-act="pushnow" ${d.push.enabled ? '' : 'disabled'}>现在发一次</button></div>
        </div>` };
    },
    acts: {
      async pushdry() { const r = await post('/api/push/dry'); showText(r.ok ? '空跑通过（没有真发）' : '空跑没通过', r.text || r.msg || r.markdown || JSON.stringify(r, null, 2)); },
      async pushnow(_, b) { if (!twice(b, '确认发送')) return; const r = await post('/api/push/now'); if (r.ok) toast('已发送'); },
    },
  });

  // ════════ 速记小窗（壳里的独立窗口） ════════
  PAGES.capture = {
    title: '记一件事',
    mount(el) {
      el.innerHTML = `<div class="capwin"><form class="capcard" id="capF"><div class="caph"><svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg><input id="capq" placeholder="记一件事，回车保存" autocomplete="off"></div>
        <div class="capf"><span id="capres">不用分类，谛听会先猜一个，稍后在收件箱确认。</span><span><kbd>↵</kbd> 保存　<kbd>esc</kbd> 关闭</span></div></form></div>`;
      const i = $('#capq', el); setTimeout(() => i.focus(), 30);
      requestAnimationFrame(() => tell({ height: $('.capcard', el).offsetHeight + 24 }));
      $('#capF', el).addEventListener('submit', async (e) => {
        e.preventDefault(); const t = i.value.trim(); if (!t) return;
        i.disabled = true;
        const r = await post('/api/capture', { text: t });
        if (!r.ok) { i.disabled = false; return; }
        $('#capres', el).innerHTML = `已记下 · 看着像 <b>${esc(r.guessLabel || '待办')}</b>`;
        $('.capcard', el).classList.add('saved');
        setTimeout(() => { i.value = ''; i.disabled = false; $('.capcard', el).classList.remove('saved'); tell({ close: true }); }, 650);
      });
    },
    unmount() {}, refresh() {}, keys: () => false, esc: () => false,
  };
})();
