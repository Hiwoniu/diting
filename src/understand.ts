// 理解层：消息分类、捕捉归类、想法评估、对话。都交给同一个内置 AI；AI 不可用时退回规则。
import { loadSettings, loadState, saveState, saveSettings } from './config.ts';
import { clip, dayKey, fmtDur, fmtMoney, DAY } from './util.ts';
import { ask, SYS_JSON } from './ai.ts';
import * as store from './store.ts';
import { getWorld } from './sense.ts';
import { snapshot } from './queue.ts';
import { pullFeishu, pullFlash, pullWechat, pullBaize, pullCalendar, ruleDrop, isKey, calendarEvents } from './sources/inputs.ts';
import type { RawMsg } from './sources/inputs.ts';

export const CLASSES = ['需要我回复', '需要我做', '需要我决定', '知道就行', '无关'];

function bump(field: string, n = 1) {
  const st = loadState();
  const d = (st.stats[dayKey()] ||= { read: 0, irrelevant: 0, suggested: 0 });
  d[field] = (d[field] || 0) + n;
  saveState();
}

function nudgeText() {
  const s = loadSettings();
  const n = s.nudges.slice(-12).map((x) => '- ' + x.text).join('\n');
  return n ? `\n用户以前给过的纠正（要照做）：\n${n}\n` : '';
}

// ---------- 消息分类 ----------
export async function classifyMessages(msgs: RawMsg[]) {
  const s = loadSettings();
  const keep: RawMsg[] = [];
  for (const m of msgs) {
    if (store.list(undefined, (i) => i.srcKey === m.key).length) continue;
    bump('read');
    if (ruleDrop(m.group, m.who, m.text)) { bump('irrelevant'); continue; }
    keep.push(m);
  }
  if (!keep.length) return 0;
  let made = 0;
  const canAi = s.ai.enabled && s.sendToAI.feishu;
  for (let i = 0; i < keep.length; i += 25) {
    const batch = keep.slice(i, i + 25);
    let verdicts: any[] = [];
    if (canAi) {
      const prompt = `下面是用户所在群里的新消息。判断每一条和用户本人的关系，分成五类之一：${CLASSES.join('、')}。
"需要我回复/做/决定"只在消息明确点到用户、问用户、或者落在用户负责的事情上时才用。闲聊、和用户无关的通知一律"无关"。
重点群：${s.filter.keyGroups || '（没设）'}；重点人：${s.filter.keyPeople || '（没设）'}。
紧急规则：${s.filter.urgentRule || '（没设）'}
${nudgeText()}
消息：
${batch.map((m, j) => `#${j} 群「${m.group}」 ${m.who}：${clip(m.text, 400)}`).join('\n')}

输出 JSON：{"items":[{"i":序号,"cls":"五类之一","title":"一句话说清是什么事，20 字以内","ask":"要用户做什么，25 字以内","urgent":true或false}]}。无关的也要列出。`;
      const r = await ask('classify', SYS_JSON, prompt);
      verdicts = Array.isArray(r.json?.items) ? r.json.items : [];
    }
    batch.forEach((m, j) => {
      const v = verdicts.find((x) => Number(x.i) === j);
      let cls = v && CLASSES.includes(v.cls) ? v.cls : '';
      if (!cls) cls = isKey(m.group, m.who) || /@所有人|@_all/.test(m.text) ? '知道就行' : (canAi ? '无关' : (isKey(m.group, m.who) ? '知道就行' : '无关'));
      if (cls === '无关') { bump('irrelevant'); return; }
      store.create('suggestion', {
        title: clip(v?.title || m.text, 40), source: m.source, who: `${m.who}${m.group ? ' · ' + m.group : ''}`,
        quote: clip(m.text, 600), ask: clip(v?.ask || (cls === '知道就行' ? '知道就行' : '看一眼要不要处理'), 80),
        cls, urgent: !!v?.urgent, srcKey: m.key, by: v ? 'ai' : 'rule',
      });
      made++;
    });
  }
  if (made) bump('suggested', made);
  return made;
}

// ---------- 捕捉归类 ----------
export function ruleGuess(text: string): { kind: string; projectId: string; layer: string } {
  const w = getWorld();
  const low = text.toLowerCase();
  const p = w.projects.find((x) => x.name.length > 1 && low.includes(x.name.toLowerCase()));
  if (/想法|点子|要不要做|可以做一个|能不能做|以后可以|也许可以/.test(text)) return { kind: 'idea', projectId: p?.id || '', layer: '' };
  if (p && /让它|告诉|接着|继续|改成|别用|记得/.test(text)) return { kind: 'note', projectId: p.id, layer: '' };
  return { kind: 'todo', projectId: p?.id || '', layer: /今天|马上|下班前|现在/.test(text) ? 'day' : /本周|这周|周[一二三四五六日]/.test(text) ? 'week' : '' };
}
export const KIND_LABEL: Record<string, string> = { todo: '待办', idea: '想法', note: '给项目的话' };

export function capture(text: string, via = '手记') {
  text = text.trim();
  if (!text) return null;
  const g = ruleGuess(text);
  const it = store.create('capture', { title: clip(text, 40), text: clip(text, 4000), via, guess: g.kind, guessProject: g.projectId, guessLayer: g.layer, guessBy: 'rule' });
  void refineCapture(it.id).catch(() => {});
  return it;
}

export async function refineCapture(id: string) {
  const s = loadSettings();
  const it = store.get(id);
  if (!it || !s.ai.enabled) return;
  if (it.via === '闪念速记' && !s.sendToAI.flash) return;
  const w = getWorld();
  const names = w.projects.filter((p) => p.status === 'active').slice(0, 40).map((p) => p.name).join('、');
  const r = await ask('capture', SYS_JSON, `用户随手记了一句话。判断它是什么。
这句话：${clip(it.text || it.title, 800)}
用户现有的项目：${names}
今天是 ${dayKey()}。
${nudgeText()}
输出 JSON：{"kind":"todo|idea|note","project":"对应的项目名，没有就空","layer":"day|week|month|空","due":"YYYY-MM-DD 或空","title":"整理成一句清楚的话，25 字以内"}
todo 是要做的事；idea 是还没决定做不做的想法；note 是要交代给某个项目里 Agent 的话。`);
  const j = r.json;
  const cur = store.get(id);
  if (!j || !cur || cur.kind !== 'capture' || cur.status !== 'open') return;
  const p = w.projects.find((x) => x.name === j.project);
  store.update(id, { guess: ['todo', 'idea', 'note'].includes(j.kind) ? j.kind : cur.guess, guessProject: p?.id || cur.guessProject || '', guessLayer: j.layer || cur.guessLayer || '', guessDue: /^\d{4}-\d\d-\d\d$/.test(j.due || '') ? j.due : '', guessTitle: clip(j.title || '', 50), guessBy: 'ai' });
}

// 用户确认"我记的"归到哪
export function fileCapture(id: string, kind: string, extra: any = {}) {
  const it = store.get(id);
  if (!it) return null;
  const LAYERS = ['day', 'week', 'month', 'year'];
  const s = (v: any, n: number) => (typeof v === 'string' && v.trim() ? clip(v, n) : '');
  const date = (v: any) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? v : '');
  const title = s(extra.title, 80) || s(it.guessTitle, 80) || it.title;
  const layer = LAYERS.includes(extra.layer) ? extra.layer : LAYERS.includes(it.guessLayer) ? it.guessLayer : 'week';
  if (kind === 'idea') {
    const r = store.move(id, 'idea', { title, status: 'open', text: it.text });
    void evaluateIdea(id).catch(() => {});
    return r;
  }
  if (kind === 'note') {
    const pid = s(extra.project, 40) || s(it.guessProject, 40);
    if (pid && store.get(pid)?.kind === 'project') { store.appendLog(pid, `你记的：${clip(it.text || it.title, 200)}`); store.update(id, { status: 'filed', filedTo: pid }); return store.get(id); }
    kind = 'todo';
  }
  if (kind === 'drop') return store.update(id, { status: 'dropped' });
  return store.move(id, 'todo', {
    title, status: 'open', layer, day: layer === 'day' ? dayKey() : undefined,
    due: date(extra.due) || date(it.guessDue) || undefined, project: s(extra.project, 40) || s(it.guessProject, 40) || undefined,
    certainty: extra.certainty === '确定' ? '确定' : '模糊', accepted: new Date().toISOString(), origin: '我记的',
  });
}

// ---------- AI 建议的处理 ----------
export function acceptSuggestion(id: string, extra: any = {}) {
  const it = store.get(id);
  if (!it) return null;
  return store.move(id, 'todo', {
    status: 'open', layer: extra.layer || (it.urgent || it.cls === '需要我回复' ? 'day' : 'week'), day: dayKey(),
    certainty: '确定', accepted: new Date().toISOString(), origin: 'AI 建议', next: it.ask,
  });
}
export function muteLike(id: string) {
  const it = store.get(id);
  if (!it) return null;
  const s = loadSettings();
  const who = String(it.who || '');
  const group = who.includes(' · ') ? who.split(' · ').pop()! : '';
  const pattern = group || who || it.source;
  s.muted.push({ id: 'm' + Date.now().toString(36), label: `${it.source}：${pattern}`, pattern, at: dayKey() });
  s.nudges.push({ id: 'n' + Date.now().toString(36), text: `像"${clip(it.title, 30)}"（来自 ${pattern}）这类不用再提`, at: dayKey() });
  saveSettings(s);
  return store.update(id, { status: 'ignored', muted: true });
}

// ---------- 想法评估 ----------
export async function evaluateIdea(id: string) {
  const it = store.get(id);
  if (!it) return;
  const w = getWorld();
  const dirs = store.list('direction', (d) => d.status === 'open').map((d) => d.title).join('、') || '（还没写方向）';
  const doing = w.projects.filter((p) => p.status === 'active' && !p.stale).map((p) => `${p.name}${p.priority ? '(' + p.priority + ')' : ''}`).join('、');
  const all = w.projects.map((p) => p.name).join('、');
  store.update(id, { evalState: 'running' });
  const r = await ask('idea', SYS_JSON, `用户有个新想法，还没决定做不做。帮他冷静地评估，不要鼓励也不要泼冷水，说事实。
想法：${clip(it.text || it.title, 1000)}
用户写下的方向：${dirs}
用户正在做的项目（上限 ${loadSettings().wipLimit} 个）：${doing}
用户所有项目名：${all}
输出 JSON：{"direction":"对得上哪个方向，对不上就说对不上，15 字以内","effort":"大概投入，如 2 到 3 天","ifNot":"不做的话会怎样，25 字以内","existing":"已有的项目或工具里有没有能覆盖的，25 字以内","opinion":"你的看法，一两句，要有立场"}`);
  const j = r.json;
  if (!j) { store.update(id, { evalState: 'failed', evalError: clip(r.error || '没有返回', 120) }); return; }
  store.update(id, { evalState: 'done', evalDirection: clip(j.direction, 60), evalEffort: clip(j.effort, 40), evalIfNot: clip(j.ifNot, 80), evalExisting: clip(j.existing, 80), evalOpinion: clip(j.opinion, 240) });
}

export function ideaToProject(id: string) {
  const it = store.get(id);
  if (!it) return null;
  const p = store.create('project', { title: it.title, status: 'active', priority: 'P2', activeSince: new Date().toISOString(), body: `- ${dayKey()} 从想法池变成项目：${clip(it.text || it.title, 200)}`, direction: it.evalDirection && !/对不上/.test(it.evalDirection) ? it.evalDirection : '' });
  store.update(id, { status: 'promoted', projectId: p.id });
  return p;
}

// ---------- 上下文快照：对话和回顾都用 ----------
export function contextText() {
  const q = snapshot();
  const w = getWorld();
  const lines: string[] = [];
  lines.push(`现在：${new Date().toLocaleString('zh-CN', { hour12: false })}，周${'日一二三四五六'[new Date().getDay()]}`);
  lines.push(`在做的项目 ${q.wip.doing} 个，上限 ${q.wip.limit}${q.wip.over ? '（超了）' : ''}。等用户的事 ${q.waiting.length} 件。`);
  lines.push('等用户处理（按顺序）：');
  for (const e of q.waiting.slice(0, 12)) lines.push(`- [${e.priority || '未定级'}] ${e.title}，等了 ${e.waited}。${e.card ? `让它：${e.card.asked}；它做了：${e.card.did}；要定：${e.card.need}` : e.detail || ''}`);
  if (q.hidden.length) lines.push(`因为超过上限被挡在外面的等待：${q.hidden.slice(0, 8).map((e) => e.title).join('；')}`);
  lines.push('正在跑：' + (q.running.map((r: any) => `${r.title}（${r.detail}）`).join('；') || '没有'));
  lines.push('项目（名字 / 状态 / 优先级 / 最后动静 / 近 7 天花费 / id）：');
  for (const p of w.projects.slice(0, 40)) lines.push(`- ${p.name} / ${p.status === 'parked' ? '已停放' : p.stale ? '久未动' : p.status === 'active' ? '在做' : p.status} / ${p.priority || '未定'} / ${p.lastTs ? fmtDur(Date.now() - p.lastTs) + '前' : '没有会话'} / ${fmtMoney(p.cost7)} / ${p.id}`);
  const todos = store.list('todo', (i) => i.status === 'open');
  if (todos.length) { lines.push('计划里没做完的：'); for (const t of todos.slice(0, 25)) lines.push(`- [${t.layer || '未排'}] ${t.title}${t.due ? '（' + t.due + ' 前）' : ''} / ${t.id}`); }
  const dirs = store.list('direction', (d) => d.status === 'open');
  if (dirs.length) lines.push('方向：' + dirs.map((d) => d.title).join('、'));
  const ev = calendarEvents();
  if (ev.length) lines.push('日程：' + ev.map((e) => `${new Date(e.start).toTimeString().slice(0, 5)} ${e.title}`).join('；'));
  lines.push(`本周 Agent 花费约 ${fmtMoney(q.spendWeek)}。收件箱：我记的 ${q.inboxCounts.capture}，AI 建议 ${q.inboxCounts.suggestion}，想法 ${q.inboxCounts.idea}。`);
  return lines.join('\n');
}

// ---------- 对话 ----------
export const ACTIONS = ['park', 'resume', 'priority', 'todo', 'open'];
export async function chat(question: string) {
  const day = dayKey();
  let doc = store.list('chat', (c) => c.day === day)[0];
  if (!doc) doc = store.create('chat', { title: `${day} 对话`, day, turns: [] });
  const turns: any[] = Array.isArray(doc.turns) ? doc.turns : [];
  const history = turns.slice(-6).map((t) => `用户：${t.q}\n你：${t.a}`).join('\n');
  const r = await ask('chat', SYS_JSON, `用户在问你关于他自己手上这些事的问题。只根据下面的现状回答，不知道就说不知道。回答要短，先给结论。
如果你的回答对应一个可以直接执行的动作，放进 actions，用户点按钮才会执行。可用动作：
- {"do":"park","project":"项目id","label":"停放 X"} 停放项目
- {"do":"resume","project":"项目id","label":"恢复 X"}
- {"do":"priority","project":"项目id","value":"P0|P1|P2|P3","label":"X 调成 P1"}
- {"do":"todo","title":"事情","layer":"day|week","label":"记进今天"}
- {"do":"open","page":"overview|inbox|plan|review|project","project":"项目id(仅 project)","label":"打开 X"}
最多 3 个动作，没有合适的就给空数组。
${nudgeText()}
【现状】
${contextText()}

【之前的对话】
${history || '（无）'}

【用户现在问】${clip(question, 1500)}

输出 JSON：{"answer":"回答，可以分行，不要用 Markdown 标题","actions":[...]}`, 180000);
  const answer = r.json?.answer ? String(r.json.answer) : (r.ok ? r.text : `内置 AI 现在答不了：${r.error || '没有返回'}`);
  const actions = (Array.isArray(r.json?.actions) ? r.json.actions : []).filter((a: any) => a && ACTIONS.includes(a.do) && a.label).slice(0, 3);
  turns.push({ q: clip(question, 1500), a: answer, actions, at: new Date().toISOString(), ok: r.ok });
  store.update(doc.id, { turns: turns.slice(-60) });
  return { answer, actions, ok: r.ok };
}
export function chatHistory() {
  const docs = store.list('chat').slice(0, 3).reverse();
  return docs.flatMap((d) => (Array.isArray(d.turns) ? d.turns : []));
}
export function suggestedQuestions() {
  const q = snapshot();
  const out = ['现在最该做哪件？为什么？'];
  if (q.wip.over) out.push('在做的项目超了，先停哪个最合适？');
  if (q.stale.length) out.push(`${q.stale[0].name} 这么久没动，还要不要留？`);
  out.push('这周钱和时间都花在哪了？');
  if (q.running.length) out.push('现在在跑的那些，哪个可能卡住了？');
  return out.slice(0, 4);
}

// ---------- 计划：时间够不够 ----------
export function timeFit(items: any[]) {
  const need = items.reduce((a, t) => a + (Number(t.est) || 0), 0);
  const ev = calendarEvents().filter((e) => dayKey(e.start) === dayKey());
  const meet = ev.reduce((a, e) => a + Math.max(0, (e.end || e.start + 3600000) - e.start), 0) / 3600000;
  const now = new Date();
  const left = Math.max(0, 19 - (now.getHours() + now.getMinutes() / 60));
  const free = Math.max(0, Math.min(8, left) - meet);
  const unknown = items.filter((t) => !t.est).length;
  return { need, free: Math.round(free * 10) / 10, meet: Math.round(meet * 10) / 10, unknown, ok: need <= free, calendar: ev.length > 0 };
}

export async function suggestPlan(layer: string) {
  const label: Record<string, string> = { day: '今天', week: '本周', month: '本月', year: '今年' };
  const upper: Record<string, string> = { day: 'week', week: 'month', month: 'year', year: '' };
  const up = store.list('todo', (i) => i.status === 'open' && i.layer === upper[layer]).map((t) => t.title).join('；') || '（上一层还没写）';
  const r = await ask('plan', SYS_JSON, `帮用户提${label[layer] || '今天'}最重要的三件事的建议。要具体到能判断"做完没有"。只从现状里选，不要编不存在的事。
上一层的目标：${up}
【现状】
${contextText()}
输出 JSON：{"items":[{"title":"事情，20 字以内","doneLooks":"做完的样子，25 字以内","est":预计小时数,"project":"项目id或空","certainty":"确定|模糊"}]}，最多 3 条。`);
  return { ok: !!r.json, items: Array.isArray(r.json?.items) ? r.json.items.slice(0, 3) : [], error: r.error };
}

// ---------- 周期拉取 ----------
let pulling = false;
export async function pullAll(force = false) {
  if (pulling) return;
  pulling = true;
  try {
    const st = loadState();
    const last = st.cursors.lastPull || 0;
    if (!force && Date.now() - last < 4 * 60000) return;
    st.cursors.lastPull = Date.now();
    // 一个来源出错不影响后面的来源
    try {
      for (const f of pullFlash()) { const it = store.get(f.id); if (it) { const g = ruleGuess(f.text); store.update(f.id, { guess: g.kind, guessProject: g.projectId, guessLayer: g.layer, guessBy: 'rule' }); void refineCapture(f.id).catch(() => {}); } }
    } catch (e) { console.error('闪念速记', e); }
    await pullWechat().catch(() => {});
    await pullBaize().catch(() => {});
    await pullCalendar().catch(() => {});
    const msgs = await pullFeishu().catch(() => [] as RawMsg[]);
    if (msgs.length) await classifyMessages(msgs);
    // 清掉 30 天前的每日统计
    const cut = dayKey(Date.now() - 40 * DAY);
    for (const k of Object.keys(st.stats)) if (k < cut) delete st.stats[k];
    saveState();
  } finally { pulling = false; }
}
