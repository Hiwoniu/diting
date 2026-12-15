// 局部更新：把新的 HTML 和页面上现有的 DOM 逐个比对，只改变了的地方。
// 这样数据刷新时，打开的菜单不会重放动画，滚动位置、输入框里的字和焦点都留在原地。
// 带 id 或 data-key 的元素按 key 认领（列表换了顺序也能对上），其余按位置和标签名对。
'use strict';
(function () {
  const keyOf = (n) => n.nodeType === 1 ? (n.id || n.getAttribute('data-key') || '') : '';
  const isField = (n) => n.nodeName === 'INPUT' || n.nodeName === 'TEXTAREA' || n.nodeName === 'SELECT';

  function syncAttrs(a, b) {
    for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
    for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  }
  // 表单控件的“当前值”是属性之外的状态：用户正在操作的那个不动，其余跟着新 HTML 走
  function syncField(a, b) {
    if (a === document.activeElement) return;
    if (a.nodeName === 'INPUT') {
      if (a.type === 'checkbox' || a.type === 'radio') a.checked = b.hasAttribute('checked');
      else { const v = b.getAttribute('value') || ''; if (a.value !== v) a.value = v; }
    } else if (a.nodeName === 'TEXTAREA') { const v = b.textContent; if (a.value !== v) a.value = v; }
  }

  function patchNode(a, b) {
    if (a.nodeType === 3 || a.nodeType === 8) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
    syncAttrs(a, b);
    if (a.nodeName === 'TEXTAREA') { syncField(a, b); return; }
    patchChildren(a, b);
    if (a.nodeName === 'SELECT' && a !== document.activeElement) {
      const sel = [...b.options].findIndex((o) => o.hasAttribute('selected'));
      a.selectedIndex = sel < 0 ? 0 : sel;
    } else if (isField(a)) syncField(a, b);
  }

  // data-key 也被当作按钮的参数用，同一层里常有几个元素带同一个 key（比如一件事的“去处理”和“你让它”）。
  // 只有在新旧两边都只出现一次的 key 才拿来认领，重复的退回按位置对，免得把后面的兄弟整片重建。
  function uniqueKeys(list) {
    const n = new Map(); for (const c of list) { const k = keyOf(c); if (k) n.set(k, (n.get(k) || 0) + 1); }
    return new Set([...n].filter(([, v]) => v === 1).map(([k]) => k));
  }
  function patchChildren(a, b) {
    const news = [...b.childNodes];
    const ok = uniqueKeys(news); const oldOk = uniqueKeys(a.childNodes);
    const kOf = (n) => { const k = keyOf(n); return k && ok.has(k) && oldOk.has(k) ? k : ''; };
    const keyed = new Map();
    for (const c of a.childNodes) { const k = kOf(c); if (k) keyed.set(k, c); }
    let cur = a.firstChild;
    for (const nb of news) {
      const k = kOf(nb);
      let match = null;
      if (k) {
        match = keyed.get(k) || null;
        if (match && match.nodeName !== nb.nodeName) match = null;
        if (match) keyed.delete(k);
      } else if (cur && !kOf(cur) && cur.nodeName === nb.nodeName) match = cur;
      if (match) {
        if (match === cur) cur = cur.nextSibling; else a.insertBefore(match, cur);
        patchNode(match, nb);
      } else a.insertBefore(nb, cur);
    }
    while (cur) { const n = cur.nextSibling; a.removeChild(cur); cur = n; }
  }

  window.morph = function morph(root, html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    patchChildren(root, t.content);
  };
})();
