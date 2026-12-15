// 常驻服务：一套 HTTP 接口加静态网页，供菜单栏面板、全景窗口和手机浏览器共用。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA, CACHE, ensureDirs, loadSettings, patchSettings, loadState, isInsideData, normTime } from './config.ts';
import { clip, dayKey, pidAlive, run, startOfDay, startOfWeek, startOfMonth, startOfYear } from './util.ts';
import * as store from './store.ts';
import { getWorld, onWorld, scan, startWatching } from './sense.ts';
import { snapshot, actOnEntry } from './queue.ts';
import { onCards } from './cards.ts';
import { aiStatus, ask } from './ai.ts';
import * as U from './understand.ts';
import * as R from './review.ts';
import * as P from './projects.ts';
import * as push from './push.ts';
import { inputStatus, todayStats, feishuChats, feishuReadTest, setReadMarks, calendarEvents } from './sources/inputs.ts';
import { sshAliases } from './sources/doubao.ts';
import { addNotice, noteTap, noticeApps } from './sources/notices.ts';
import { appIcon } from './appicon.ts';
import { searchSessions, spotlightList, previewSession } from './search.ts';
import { HOTKEY_ACTIONS, mergeHotkeys } from './hotkeys.ts';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

// ---------- 入参整理：接口收到的东西不一定是界面发的 ----------
const str = (v: any, n: number) => clip(typeof v === 'string' || typeof v === 'number' ? String(v) : '', n);
const optStr = (v: any, n: number) => str(v, n) || undefined;
const optDate = (v: any) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v.trim()) ? v.trim() : undefined);
const num = (v: any, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : 0; };
const yes = (v: any) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';
const CERTAINTY = ['确定', '模糊', '待讨论'];
const REVIEW_KINDS = ['daily', 'weekly', 'monthly'];
const ITEM_STATUS = ['open', 'done', 'dropped'];
const PAGES = ['overview', 'inbox', 'plan', 'projects', 'project', 'review', 'chat', 'settings'];

// 这一层的"当前周期"从什么时候开始
export function periodStart(layer: string, now = Date.now()) {
  return layer === 'week' ? startOfWeek(now) : layer === 'month' ? startOfMonth(now) : layer === 'year' ? startOfYear(now) : startOfDay(now);
}
// 做完的事要不要还显示在这一层的"做完了"里：看它是不是在当前周期里做完的。
// 以前拿 doneAt（UTC 时间）的前 10 位和本地日期比，东八区早上 8 点前做完的事会立刻从今天的列表里消失；
// 昨天排的、今天才做完的也不显示。
export function doneInPeriod(it: { doneAt?: any; period?: any }, layer: string, pk: string, now = Date.now()) {
  const t = Date.parse(String(it.doneAt || ''));
  if (Number.isFinite(t)) return t >= periodStart(layer, now);
  return !!it.period && it.period === pk;
}

// "在访达里显示"只对谛听自己目录里的文件做。要先把 .. 和符号链接都解开再比，不然 ~/谛听/../.ssh 这种路径也能过。
export function revealTarget(file: any): string | null {
  if (typeof file !== 'string' || !file || file.includes('\0')) return null;
  const abs = path.resolve(file);
  return path.isAbsolute(file) && isInsideData(abs) ? abs : null;
}

// 本机请求的 Host 必须是本机名字。不然别的网站可以把自己的域名解析到 127.0.0.1，绕过同源限制来读这里的数据。
// 比口令用定长比较，不让响应时间泄露口令猜对了几位
export function same(a: string | null | undefined, b: string) {
  if (typeof a !== 'string' || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export function hostOk(host: string | undefined) {
  if (!host) return true; // HTTP/1.0 或者自己写的客户端
  const h = host.replace(/:\d+$/, '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
}
export function originOk(origin: string | undefined) {
  return !origin || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin);
}
// 静态文件：只给 web/ 里面的
export function staticFile(webRoot: string, urlPath: string): string | null {
  if (urlPath.includes('\0')) return null;
  const file = path.join(webRoot, urlPath === '/' ? 'index.html' : urlPath);
  return file === webRoot || file.startsWith(webRoot + path.sep) ? file : null;
}
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const LAYERS = ['day', 'week', 'month', 'year'];

export function lanUrls() {
  const s = loadSettings();
  const out: string[] = [];
  if (!s.lan) return out;
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${s.port}/?t=${s.token}#/m`);
  return out;
}

function stateView() {
  const q = snapshot();
  return { ...q, ai: aiStatus(), today: todayStats(), reviewDue: R.reviewDue(), data: DATA };
}

function overview() {
  const q = snapshot();
  const w = getWorld();
  const dirs = store.list('direction', (d) => d.status === 'open').map((d) => {
    const ps = w.projects.filter((p) => p.direction === d.title && (p.status === 'active'));
    return { id: d.id, title: d.title, note: d.note || '', projects: ps.length, doing: ps.filter((p) => !p.stale).length };
  });
  const loose = w.projects.filter((p) => p.status === 'active' && !p.stale && !p.direction && p.sessions.length).length;
  return { ...q, directions: dirs, noDirection: loose, sources: w.sources.concat(inputStatus()), reviewDue: R.reviewDue(), today: todayStats() };
}

function inbox() {
  const w = getWorld();
  const pn = (id: string) => w.projects.find((p) => p.id === id)?.name || '';
  return {
    captures: store.list('capture', (i) => i.status === 'open').map((i) => ({ id: i.id, text: i.text || i.title, via: i.via || '手记', created: i.created, guess: i.guess || 'todo', guessLabel: U.KIND_LABEL[i.guess] || '待办', guessProject: i.guessProject || '', guessProjectName: pn(i.guessProject), guessLayer: i.guessLayer || '', guessDue: i.guessDue || '', guessTitle: i.guessTitle || '', guessBy: i.guessBy || 'rule' })),
    suggestions: store.list('suggestion', (i) => i.status === 'open').map((i) => ({ id: i.id, title: i.title, source: i.source, who: i.who, quote: i.quote, ask: i.ask, cls: i.cls, urgent: !!i.urgent, due: i.due || '', link: i.link || '', created: i.created, by: i.by || '' })),
    ideas: store.list('idea', (i) => i.status === 'open').map((i) => ({ id: i.id, title: i.title, text: i.text || '', created: i.created, evalState: i.evalState || '', direction: i.evalDirection || '', effort: i.evalEffort || '', ifNot: i.evalIfNot || '', existing: i.evalExisting || '', opinion: i.evalOpinion || '', error: i.evalError || '', later: i.laterUntil || '' })),
    today: todayStats(),
    projects: w.projects.filter((p) => p.status === 'active').map((p) => ({ id: p.id, name: p.name })),
    sources: inputStatus(),
  };
}

function periodKey(layer: string) {
  const d = new Date();
  if (layer === 'day') return dayKey();
  if (layer === 'week') { const x = new Date(d); x.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return 'W' + dayKey(x); }
  if (layer === 'month') return dayKey().slice(0, 7);
  return String(d.getFullYear());
}

function plan(layer: string) {
  if (!LAYERS.includes(layer)) layer = 'day';
  const w = getWorld();
  const pk = periodKey(layer);
  const mine = store.list('todo', (i) => i.layer === layer && (i.status === 'open' || (i.status === 'done' && doneInPeriod(i, layer, pk))));
  const view = (t: store.Item) => ({ id: t.id, title: t.title, status: t.status, certainty: t.certainty || '模糊', doneLooks: t.doneLooks || '', est: Number(t.est) || 0, key: !!t.key, project: t.project || '', projectName: w.projects.find((p) => p.id === t.project)?.name || '', due: t.due || '', parent: t.parent || '', origin: t.origin || '', progress: Number(t.progress) || 0 });
  const open = mine.filter((t) => t.status === 'open').map(view);
  const key = open.filter((t) => t.key).slice(0, 3);
  const rest = open.filter((t) => !key.includes(t));
  const up = LAYERS[LAYERS.indexOf(layer) + 1];
  const upper = up ? store.list('todo', (i) => i.layer === up && i.status === 'open').map((g) => {
    const kids = store.list('todo', (i) => i.parent === g.id);
    const done = kids.filter((k) => k.status === 'done').length;
    return { ...view(g), kids: kids.length, kidsDone: done, pct: kids.length ? Math.round((done / kids.length) * 100) : (Number(g.progress) || 0) };
  }) : [];
  const ev = calendarEvents().filter((e) => dayKey(e.start) === dayKey()).map((e) => ({ title: e.title, time: new Date(e.start).toTimeString().slice(0, 5) }));
  return {
    layer, period: pk, key, rest, done: mine.filter((t) => t.status === 'done').map(view), upper, upperLayer: up || '',
    fit: layer === 'day' ? U.timeFit(key.concat(rest)) : null, events: ev,
    unsorted: store.list('todo', (i) => i.status === 'open' && !LAYERS.includes(i.layer)).map(view),
    projects: w.projects.filter((p) => p.status === 'active').map((p) => ({ id: p.id, name: p.name })),
  };
}

// 壳注册快捷键的结果（ok / taken 被别的程序占了 / bad 看不懂 / off 没设），壳写在 .cache/快捷键状态.json
function hotkeyStatus(): Record<string, string> {
  try { const j = JSON.parse(fs.readFileSync(path.join(CACHE, '快捷键状态.json'), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
function settingsView(remote: boolean) {
  const s = loadSettings();
  const w = getWorld();
  if (remote) return { wipLimit: s.wipLimit, staleDays: s.staleDays };
  return {
    hotkeyActions: HOTKEY_ACTIONS, hotkeyStatus: hotkeyStatus(),
    settings: { ...s, token: undefined, ai: { ...s.ai, apiKey: '', apiKeyTail: s.ai.apiKey ? s.ai.apiKey.slice(-4) : '' } }, /* Key 不回给网页，只给尾号 */ sources: w.sources.concat(inputStatus()), ai: aiStatus(), data: DATA, lan: lanUrls(), lanActive: boundLan,
    ignored: w.ignored, sessions: w.sessions.length, projects: w.projects.length,
    untouched: [
      '各个 Agent 的配置、钩子和 MCP 注册（包括 ~/.claude/settings.json、~/.codex/hooks.json）',
      '会话记录本身：只读，不改不删',
      '系统通知设置和其他应用的数据',
      '微信聊天库：只读助手整理好的结果',
      `除了 ${DATA} 之外的任何地方都不写`,
    ],
  };
}

// ---------- HTTP ----------
const clients = new Set<http.ServerResponse>();
export function clientCount() { return clients.size; }
let boundLan = false; // 服务启动时是不是真的开了局域网访问（设置改了要重启才生效）
let bTimer: any = null;
function writeSse(c: http.ServerResponse, data: string) {
  if (c.destroyed || c.writableEnded || c.writableLength > 1024 * 1024) {
    clients.delete(c);
    try { c.destroy(); } catch {}
    return false;
  }
  try { c.write(data); return true; } catch {
    clients.delete(c);
    try { c.destroy(); } catch {}
    return false;
  }
}
function broadcast() {
  if (bTimer) return;
  bTimer = setTimeout(() => {
    bTimer = null;
    let m = '';
    try { m = JSON.stringify(snapshot().menubar); } catch {}
    for (const c of clients) writeSse(c, `event: change\ndata: ${m}\n\n`);
  }, 300);
}

// web/ 里的文件改了，叫开着的页面重新载入，免得窗口一直显示改之前的界面
let webTimer: any = null;
try {
  fs.watch(WEB, () => {
    clearTimeout(webTimer);
    webTimer = setTimeout(() => { for (const c of clients) writeSse(c, 'event: web\ndata: {}\n\n'); }, 400);
  }).on('error', () => {});
} catch {}

function send(res: http.ServerResponse, code: number, body: any, headers: Record<string, string> = {}) {
  const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(buf);
}
export const BODY_LIMIT = 1024 * 1024;
// 返回 { body } 或 { error }。按字节攒完再整体解码：以前是一块一块拼字符串，长一点的中文正好跨在两块之间时会被切成乱码。
function readBody(req: http.IncomingMessage): Promise<{ body?: any; error?: string; code?: number }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []; let size = 0; let over = false;
    req.on('data', (d: Buffer) => { size += d.length; if (size > BODY_LIMIT) { over = true; chunks.length = 0; return; } chunks.push(d); });
    req.on('error', () => resolve({ error: '请求没收完', code: 400 }));
    req.on('aborted', () => resolve({ error: '请求没收完', code: 400 }));
    req.on('end', () => {
      if (over) return resolve({ error: '内容太长了（上限 1 MB）', code: 413 });
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({ body: {} });
      let j: any;
      try { j = JSON.parse(text); } catch { return resolve({ error: '发来的不是合法的 JSON', code: 400 }); }
      // 接口都按对象取字段；发来 null、数组、字符串的话当成空对象，不让它在后面抛错
      resolve({ body: j && typeof j === 'object' && !Array.isArray(j) ? j : {} });
    });
  });
}
const isLoop = (a = '') => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

// 外壳旁听器送来的系统通知和心跳。只收本机来的、带对口令（X-Diting-Token，就是设置里的 token）的 POST。
// 通知：{at, bundle, app, title, body}；心跳：{beat: true, trusted: true|false}
// 旁听接口的门：只认本机、只认指定方法、口令要对（口令空着谁也不放行）。过了返回 null
function tapGate(method: string, allow: string, remote: boolean, token: any, want: string): { code: number; out: any } | null {
  if (remote) return { code: 403, out: { ok: false, msg: '只收本机来的' } };
  if (method !== allow) return { code: 405, out: { ok: false, msg: `只支持 ${allow}` } };
  if (typeof want !== 'string' || want.length < 8 || !same(Array.isArray(token) ? token[0] : token, want)) return { code: 401, out: { ok: false, msg: '口令不对' } };
  return null;
}

// 外壳要的名单：注册表里声明了 notice 的包标识和应用名（归一化过：去空白、转小写）。外壳只转发名单内应用的通知
export function noticeAppsApi(method: string, remote: boolean, token: any, want: string): { code: number; out: any } {
  const no = tapGate(method === 'HEAD' ? 'GET' : method, 'GET', remote, token, want);
  if (no) return no;
  return { code: 200, out: { ok: true, ...noticeApps() } };
}

export function noticeApi(method: string, remote: boolean, token: any, b: any, want: string, now = Date.now()): { code: number; out: any } {
  const no = tapGate(method, 'POST', remote, token, want);
  if (no) return no;
  if (b.beat === true) { noteTap(typeof b.trusted === 'boolean' ? b.trusted : null, now); return { code: 200, out: { ok: true } }; }
  const n = { at: Number(b.at) || now, bundle: str(b.bundle, 200), app: str(b.app, 100), title: str(b.title, 400), body: str(b.body, 2000) };
  if (!n.app && !n.bundle) return { code: 400, out: { ok: false, msg: '缺应用名或包标识' } };
  if (!n.title && !n.body) return { code: 400, out: { ok: false, msg: '标题和正文都是空的' } };
  // 能送通知来，说明旁听器在跑、有权限
  noteTap(true, now);
  return { code: 200, out: { ok: true, kept: addNotice(n, undefined, now) } };
}

// 手机（非本机）只允许改状态
export function remoteAllowed(p: string, b: any) {
  if (p === '/api/entry') return ['done', 'later', 'unsnooze', 'drop', 'undo'].includes(b.action);
  if (/^\/api\/project\/[^/]+$/.test(p)) return ['park', 'resume', 'done', 'priority'].includes(b.action);
  if (/^\/api\/item\/[^/]+$/.test(p)) return Object.keys(b).every((k) => k === 'status') && ['done', 'open'].includes(b.status);
  return false;
}

async function api(method: string, p: string, q: URLSearchParams, b: any, remote: boolean): Promise<any> {
  let m: RegExpMatchArray | null;
  if (method === 'GET') {
    if (p === '/api/state') return stateView();
    if (p === '/api/overview') return overview();
    if (p === '/api/inbox') return inbox();
    if (p === '/api/plan') return plan(q.get('layer') || 'day');
    if (p === '/api/projects') return { projects: P.projectList(), wip: snapshot().wip };
    if ((m = p.match(/^\/api\/project\/([^/]+)$/))) return P.projectDetail(m[1]) || { error: '找不到这个项目' };
    if (p === '/api/review') { const k = q.get('kind') || 'daily'; return R.reviewData((REVIEW_KINDS.includes(k) ? k : 'daily') as R.RKind); }
    if (p === '/api/chat') return { turns: U.chatHistory(), suggested: U.suggestedQuestions(), ai: aiStatus() };
    if (p === '/api/settings') return settingsView(remote);
    if (p === '/api/digest') return { ...push.digestData(), markdown: push.digestMarkdown(), push: { ...loadSettings().push } };
    if (p === '/api/sessions/search') {
      const w = getWorld(), t0 = performance.now();
      const names = new Map(w.projects.map((x) => [x.id, x.name]));
      const r = searchSessions(w.sessions, (id) => names.get(id) || '', str(q.get('q'), 200));
      return { ...r, scanDays: loadSettings().scanDays, all: w.sessions.length, ready: w.ready, ms: Math.round((performance.now() - t0) * 10) / 10 };
    }
    if (p === '/api/sessions/preview') {
      const w = getWorld();
      const se = w.sessions.find((x) => x.key === str(q.get('key'), 300));
      if (!se) return { ok: false, msg: '这条会话已经不在了' };
      const name = w.projects.find((x) => x.id === se.projectId)?.name || '';
      return { ok: true, ...previewSession(se, name, str(q.get('q'), 200), Number(q.get('at') ?? -1)) };
    }
    if (p === '/api/sessions/spotlight') {
      const w = getWorld();
      const names = new Map(w.projects.map((x) => [x.id, x.name]));
      const items = spotlightList(w.sessions, (id) => names.get(id) || '');
      // lite：只要 key 和指纹，壳拿它比出哪些变了，再用 POST 只取变了的全文（全文加起来有几 MB）
      if (q.get('lite') === '1') return { ready: w.ready, items: items.map((x) => ({ key: x.key, sig: x.sig })) };
      return { ready: w.ready, items };
    }
    if (p === '/api/directions') return { directions: store.list('direction', (d) => d.status === 'open').map((d) => ({ id: d.id, title: d.title, note: d.note || '' })) };
    return undefined;
  }
  if (method !== 'POST') return undefined;
  if (remote && !remoteAllowed(p, b)) return { ok: false, msg: '手机上只能改状态。其他操作请在电脑上做。', status: 403 };

  if (p === '/api/entry') { const r = actOnEntry(String(b.key || ''), String(b.action || ''), b.arg); return r; }
  if (p === '/api/open') return P.openSession(String(b.key || ''));
  if (p === '/api/sessions/spotlight') {
    const want = new Set((Array.isArray(b.keys) ? b.keys : []).slice(0, 500).map(String));
    const w = getWorld();
    const names = new Map(w.projects.map((x) => [x.id, x.name]));
    return { ready: w.ready, items: spotlightList(w.sessions.filter((x) => want.has(x.key)), (id) => names.get(id) || '') };
  }
  if (p === '/api/capture') { const it = U.capture(str(b.text, 4000), str(b.via, 12) || '手记'); return it ? { ok: true, id: it.id, guess: it.guess, guessLabel: U.KIND_LABEL[it.guess] } : { ok: false, msg: '什么都没写' }; }
  if ((m = p.match(/^\/api\/capture\/([^/]+)$/))) {
    // 只处理"我记的"。以前不看类型：拿项目的 id 来，项目会被搬进计划变成一条待办。
    if (store.get(m[1])?.kind !== 'capture') return { ok: false, msg: '找不到这条记录' };
    const kind = ['todo', 'idea', 'note', 'drop'].includes(b.kind) ? b.kind : 'todo';
    const r = U.fileCapture(m[1], kind, { title: optStr(b.title, 80), layer: LAYERS.includes(b.layer) ? b.layer : undefined, due: optDate(b.due), project: optStr(b.project, 40), certainty: CERTAINTY.includes(b.certainty) ? b.certainty : undefined });
    return { ok: !!r };
  }
  if ((m = p.match(/^\/api\/suggestion\/([^/]+)$/))) {
    const id = m[1];
    if (store.get(id)?.kind !== 'suggestion') return { ok: false, msg: '找不到这条建议' };
    if (b.action === 'accept') return { ok: !!U.acceptSuggestion(id, { layer: LAYERS.includes(b.layer) ? b.layer : undefined }) };
    if (b.action === 'ignore' || b.action === 'ack') return { ok: !!store.update(id, { status: b.action === 'ack' ? 'acked' : 'ignored' }) };
    if (b.action === 'mute') return { ok: !!U.muteLike(id) };
    return { ok: false, msg: '不支持的动作' };
  }
  if ((m = p.match(/^\/api\/idea\/([^/]+)$/))) {
    const id = m[1];
    if (store.get(id)?.kind !== 'idea') return { ok: false, msg: '找不到这个想法' };
    if (b.action === 'project') {
      // park: true = 建好直接放进停放，不占在做名额，所以满了也可以
      const park = b.park === true;
      const w = P.wipFull();
      if (w.full && !park) return { ok: false, msg: `在做的已经有 ${w.doing} 个，上限是 ${w.limit}。先停放或做完一个，这个想法才能变成项目。` };
      const pr = U.ideaToProject(id);
      if (pr) {
        const name = str(b.name, 60);
        if (name) store.update(pr.id, { title: name });
        if (['P0', 'P1', 'P2', 'P3'].includes(b.priority)) store.update(pr.id, { priority: b.priority });
        if (park) await P.projectAction(pr.id, 'park', { reason: '从想法池建的，先停放' });
      }
      await scan(); return { ok: !!pr, id: pr?.id };
    }
    if (b.action === 'later') return { ok: !!store.update(id, { laterUntil: dayKey(Date.now() + 14 * 86400000) }) };
    if (b.action === 'drop') return { ok: !!store.update(id, { status: 'dropped', dropReason: str(b.reason, 200) }) };
    if (b.action === 'reeval') { void U.evaluateIdea(id).catch(() => {}); return { ok: true }; }
    return { ok: false, msg: '不支持的动作' };
  }
  // 收件箱的撤销：把刚归档 / 接受 / 忽略的那条原样放回去（归档时它会被搬成待办或想法，这里搬回来）
  if (p === '/api/inbox/undo') {
    const id = str(b.id, 40);
    const kind = ['capture', 'suggestion', 'idea'].includes(b.kind) ? b.kind : '';
    const it = id ? store.get(id) : null;
    if (!it || !kind || !['capture', 'suggestion', 'idea', 'todo'].includes(it.kind)) return { ok: false, msg: '找不到这条，没法撤回' };
    // 想法刚转成项目：那个新建的项目一起删掉
    if (kind === 'idea' && str(b.project, 40)) { const pr = store.get(str(b.project, 40)); if (pr?.kind === 'project') store.remove(pr.id); }
    if (it.kind !== kind) store.move(id, kind, { status: 'open', layer: null, day: null, accepted: null, origin: null });
    else store.update(id, { status: 'open', laterUntil: null, filedTo: null });
    return { ok: true };
  }
  if (p === '/api/idea') {
    const text = str(b.text, 2000);
    if (!text) return { ok: false, msg: '什么都没写' };
    const it = store.create('idea', { title: clip(text, 40), text }); void U.evaluateIdea(it.id).catch(() => {}); return { ok: true, id: it.id };
  }
  if (p === '/api/plan') {
    const layer = LAYERS.includes(b.layer) ? b.layer : 'day';
    if (!str(b.title, 80)) return { ok: false, msg: '要写是什么事' };
    b = { ...b, key: yes(b.key) };
    if (b.key && store.list('todo', (i) => i.status === 'open' && i.layer === layer && i.key).length >= 3) return { ok: false, msg: '关键的事最多三件。先把一件降下去。' };
    const it = store.create('todo', { title: str(b.title, 80), layer, day: layer === 'day' ? dayKey() : undefined, period: periodKey(layer), key: b.key, certainty: CERTAINTY.includes(b.certainty) ? b.certainty : '模糊', doneLooks: str(b.doneLooks, 120), est: num(b.est, 0, 999), project: optStr(b.project, 40), parent: optStr(b.parent, 40), due: optDate(b.due), accepted: new Date().toISOString(), origin: str(b.origin, 12) || '手记' });
    return { ok: true, id: it.id };
  }
  if (p === '/api/plan/suggest') return U.suggestPlan(LAYERS.includes(b.layer) ? b.layer : 'day');
  if ((m = p.match(/^\/api\/item\/([^/]+)$/))) {
    const it = store.get(m[1]);
    if (!it || it.kind === 'project') return { ok: false, msg: '找不到' };
    if (b.remove) return { ok: store.remove(m[1]) };
    // 每个字段按它该有的样子收：类型不对的直接不改。以前原样写进文件，一个 "due": {…} 就能让之后所有的 /api/state 都报 500。
    const patch: any = {};
    if ('title' in b && str(b.title, 80)) patch.title = str(b.title, 80);
    if ('status' in b && ITEM_STATUS.includes(b.status)) patch.status = b.status;
    if ('layer' in b && (LAYERS.includes(b.layer) || b.layer === '' || b.layer === null)) patch.layer = b.layer || null;
    if ('certainty' in b && CERTAINTY.includes(b.certainty)) patch.certainty = b.certainty;
    if ('doneLooks' in b) patch.doneLooks = str(b.doneLooks, 120);
    if ('note' in b) patch.note = str(b.note, 400);
    if ('est' in b) patch.est = num(b.est, 0, 999);
    if ('progress' in b) patch.progress = num(b.progress, 0, 100);
    if ('key' in b) patch.key = yes(b.key);
    if ('project' in b) patch.project = optStr(b.project, 40) ?? null;
    if ('parent' in b) patch.parent = optStr(b.parent, 40) ?? null;
    if ('due' in b) { const d = optDate(b.due); if (d || !b.due) patch.due = d ?? null; }
    if (!Object.keys(patch).length) return { ok: false, msg: '没有可以改的内容' };
    if (patch.key === true && !it.key && store.list('todo', (i) => i.status === 'open' && i.layer === (patch.layer || it.layer) && i.key).length >= 3) return { ok: false, msg: '关键的事最多三件。先把一件降下去。' };
    if (patch.status === 'done') patch.doneAt = new Date().toISOString();
    if (patch.layer === 'day') patch.day = dayKey();
    return { ok: !!store.update(m[1], patch) };
  }
  if (p === '/api/project') return P.createProject(str(b.title, 60), b);
  if ((m = p.match(/^\/api\/project\/([^/]+)$/))) return P.projectAction(m[1], String(b.action || ''), b);
  if (p === '/api/direction') {
    if (b.id) {
      if (store.get(String(b.id))?.kind !== 'direction') return { ok: false, msg: '找不到这个方向' };
      if (b.remove) return { ok: !!store.update(String(b.id), { status: 'closed' }) };
      const patch: any = {};
      if (str(b.title, 40)) patch.title = str(b.title, 40);
      if ('note' in b) patch.note = str(b.note, 200);
      return { ok: !!store.update(String(b.id), patch) };
    }
    if (!str(b.title, 40)) return { ok: false, msg: '要有个名字' };
    return { ok: true, id: store.create('direction', { title: str(b.title, 40), note: str(b.note, 200) }).id };
  }
  if (p === '/api/review') {
    const kind = (REVIEW_KINDS.includes(b.kind) ? b.kind : 'daily') as R.RKind;
    if (b.action === 'step') { R.reviewStep(kind, Number(b.step) || 0); return { ok: true }; }
    if (b.action === 'text') { R.reviewText(kind, String(b.text || '')); return { ok: true }; }
    if (b.action === 'notes') return { ok: true, notes: await R.reviewNotes(kind, !!b.force) };
    if (b.action === 'decide') {
      const map: Record<string, string> = { 继续: 'keep', 停放: 'park', 放弃: 'drop', 做完了: 'done' };
      if (typeof b.decision !== 'string' || !Object.hasOwn(map, b.decision)) return { ok: false, msg: '不支持的决定' };
      if (['停放', '放弃'].includes(b.decision) && !str(b.reason, 200)) return { ok: false, msg: '写一句理由，以后回看用得上。' };
      const r = await P.projectAction(String(b.project), map[b.decision], { reason: str(b.reason, 200) });
      if (r.ok) R.recordDecision(kind, String(b.project), b.decision, str(b.reason, 200));
      return r;
    }
    if (b.action === 'finish') { const it = R.finishReview(kind); return { ok: true, file: it?.file }; }
    return { ok: false, msg: '不支持的动作' };
  }
  if (p === '/api/chat') { if (!str(b.q, 1500)) return { ok: false, msg: '问点什么' }; return U.chat(str(b.q, 1500)); }
  if (p === '/api/chat/act') {
    const a = b.action && typeof b.action === 'object' ? b.action : {};
    if (a.do === 'park') return P.projectAction(String(a.project || ''), 'park', { reason: '在对话里决定的' });
    if (a.do === 'resume') return P.projectAction(String(a.project || ''), 'resume', {});
    if (a.do === 'priority') return P.projectAction(String(a.project || ''), 'priority', { value: a.value });
    if (a.do === 'todo') {
      if (!str(a.title, 80)) return { ok: false, msg: '要写是什么事' };
      const layer = a.layer === 'day' ? 'day' : 'week';
      const it = store.create('todo', { title: str(a.title, 80), layer, day: layer === 'day' ? dayKey() : undefined, period: periodKey(layer), certainty: '模糊', accepted: new Date().toISOString(), origin: '对话' });
      return { ok: true, id: it.id };
    }
    if (a.do === 'open') {
      // 这个地址会被界面直接放进 location.hash，只给认识的页面
      const page = PAGES.includes(a.page) ? a.page : 'overview';
      if (page === 'project') return /^[\w-]{1,40}$/.test(String(a.project || '')) && store.get(String(a.project))?.kind === 'project' ? { ok: true, go: `#/project/${a.project}` } : { ok: false, msg: '找不到这个项目' };
      return { ok: true, go: `#/${page}` };
    }
    return { ok: false, msg: '不支持的动作' };
  }
  if (p === '/api/aitest') {
    // 设置页“试一下”：用现在的接口、Key 和模型问一句最短的话，看通不通
    const r = await ask('aitest', '你是连通性测试。只回答两个字：通了', '测试', 60000);
    return r.ok ? { ok: true, msg: `通了，用时 ${(r.ms / 1000).toFixed(1)} 秒` } : { ok: false, msg: '没通：' + (r.error || '没有返回') };
  }
  if (p === '/api/settings') {
    const allow: any = {};
    // 类型不对的值在合并时会被丢掉（见 config.ts 的 merge），取值范围在 normalize 里收
    for (const k of ['wipLimit', 'staleDays', 'scanDays', 'dailyReview', 'weeklyReview', 'lan', 'sources', 'sendToAI', 'filter', 'ignorePaths', 'ai']) if (k in b) allow[k] = b[k];
    const cur = loadSettings();
    // 这几组只收已有的开关；多出来的键不存
    for (const k of ['sources', 'sendToAI', 'filter'] as const) {
      if (!(k in allow)) continue;
      const src = allow[k] && typeof allow[k] === 'object' && !Array.isArray(allow[k]) ? allow[k] : {};
      allow[k] = {};
      for (const kk of Object.keys(cur[k])) if (kk in src) allow[k][kk] = typeof (cur[k] as any)[kk] === 'string' ? str(src[kk], 500) : src[kk];
    }
    if ('ai' in allow) {
      // 用哪个命令当内置 AI、从哪读环境变量，只能直接改设置文件，不从接口收：不然往本机发一个请求就能让谛听去执行任意程序
      const src = allow.ai && typeof allow.ai === 'object' ? allow.ai : {};
      allow.ai = {};
      if ('enabled' in src) allow.ai.enabled = src.enabled;
      if ('cardsPerPass' in src) allow.ai.cardsPerPass = src.cardsPerPass;
      if ('format' in src) { if (src.format !== 'anthropic' && src.format !== 'openai') return { ok: false, msg: '接口格式只有 Anthropic 和 OpenAI 两种' }; allow.ai.format = src.format; }
      if (typeof src.model === 'string') {
        const m = src.model.trim();
        if (!/^[A-Za-z0-9][\w.\-:\/\[\]]{0,79}$/.test(m)) return { ok: false, msg: '模型名只能是字母、数字和 - _ . : / 这些' };
        allow.ai.model = m;
      }
      if (typeof src.baseUrl === 'string') {
        const u = src.baseUrl.trim().replace(/\/+$/, '');
        if (u) { let ok = false; try { const x = new URL(u); ok = (x.protocol === 'https:' || x.protocol === 'http:') && !x.username && !x.password; } catch {} if (!ok || u.length > 300) return { ok: false, msg: '接口地址要写成 https:// 开头的完整地址' }; }
        allow.ai.baseUrl = u;
      }
      if (typeof src.apiKey === 'string') {
        const k = src.apiKey.trim();
        if (k.length > 500 || /\s/.test(k)) return { ok: false, msg: 'API Key 里不能有空格或换行' };
        allow.ai.apiKey = k;
      }
    }
    if (b.doubao && typeof b.doubao === 'object') {
      allow.doubao = {};
      if (typeof b.doubao.local === 'boolean') allow.doubao.local = b.doubao.local;
      if (Array.isArray(b.doubao.ssh)) { const known = sshAliases(); allow.doubao.ssh = b.doubao.ssh.filter((h: any) => typeof h === 'string' && known.includes(h)).slice(0, 8); }
    }
    if ('ignorePaths' in allow) allow.ignorePaths = Array.isArray(allow.ignorePaths) ? allow.ignorePaths.filter((x: any) => typeof x === 'string' && x.trim()).map((x: string) => clip(x, 300)).slice(0, 200) : cur.ignorePaths;
    if ('wipLimit' in allow) allow.wipLimit = Math.max(1, Math.min(9, Math.round(Number(allow.wipLimit)) || cur.wipLimit));
    if ('staleDays' in allow) allow.staleDays = Math.max(1, Math.min(60, Math.round(Number(allow.staleDays)) || cur.staleDays));
    if ('scanDays' in allow) allow.scanDays = Math.max(1, Math.min(365, Math.round(Number(allow.scanDays)) || cur.scanDays));
    if ('dailyReview' in allow) allow.dailyReview = normTime(allow.dailyReview, cur.dailyReview);
    if ('weeklyReview' in allow) { if (typeof allow.weeklyReview !== 'string' || !R.parseWeekly(allow.weeklyReview)) return { ok: false, msg: '每周回顾的时间要写成"周日 20:00"这样' }; allow.weeklyReview = clip(allow.weeklyReview, 20); }
    // 快捷键：只收认得的动作和写法，重复的不收。老接口的 hotkey 当成改速记
    if ('hotkey' in b || 'hotkeys' in b) {
      const patch = 'hotkeys' in b ? b.hotkeys : { capture: b.hotkey };
      const r = mergeHotkeys(cur.hotkeys, patch);
      if (!r.ok) return { ok: false, msg: r.msg };
      allow.hotkeys = r.hotkeys; allow.hotkey = r.hotkeys.capture;
    }
    if (b.push && typeof b.push === 'object') {
      allow.push = {};
      for (const k of ['enabled', 'daily', 'userId']) if (k in b.push) allow.push[k] = b.push[k];
      if ('daily' in allow.push) allow.push.daily = normTime(allow.push.daily, cur.push.daily);
      if ('userId' in allow.push) {
        // 这个值会作为参数交给 lark-cli：只收像 ID 的东西，不能以 - 开头（会被当成命令行选项）
        const u = typeof allow.push.userId === 'string' ? allow.push.userId.trim() : '';
        if (u && !/^[A-Za-z0-9_][A-Za-z0-9_\-@.]{0,99}$/.test(u)) return { ok: false, msg: '接收人要填飞书的 open_id（ou_ 开头的那串）' };
        allow.push.userId = u;
      }
    }
    if (b.feishu && typeof b.feishu === 'object') {
      allow.feishu = {};
      for (const k of ['consent', 'testChat', 'chats', 'readAnyway']) if (k in b.feishu) allow.feishu[k] = b.feishu[k];
      if ('chats' in allow.feishu) allow.feishu.chats = (Array.isArray(allow.feishu.chats) ? allow.feishu.chats : []).filter((x: any) => typeof x === 'string' && /^[A-Za-z0-9_]/.test(x.trim())).map((x: string) => clip(x, 120)).slice(0, 50);
      if ('testChat' in allow.feishu) allow.feishu.testChat = /^[A-Za-z0-9_][\w\-]*$/.test(String(allow.feishu.testChat || '')) ? String(allow.feishu.testChat) : '';
    }
    if (b.unmute) allow.muted = cur.muted.filter((x) => x.id !== b.unmute);
    if (b.dropNudge) allow.nudges = cur.nudges.filter((x) => x.id !== b.dropNudge);
    if (str(b.addNudge, 200)) allow.nudges = (allow.nudges || cur.nudges).concat([{ id: 'n' + Date.now().toString(36), text: str(b.addNudge, 200), at: dayKey() }]);
    patchSettings(allow);
    scan().catch(() => {});
    if (b.sources || b.feishu) U.pullAll(true).catch(() => {});
    return { ok: true };
  }
  if (p === '/api/feishu/chats') return feishuChats();
  if (p === '/api/feishu/test') return feishuReadTest(str(b.chatId, 80));
  if (p === '/api/feishu/result') { setReadMarks(b.value === 'yes' ? 'yes' : b.value === 'no' ? 'no' : 'unknown'); return { ok: true }; }
  if (p === '/api/push/dry') return push.send(push.digestMarkdown(), 'dry:' + Date.now(), true);
  if (p === '/api/push/now') return push.sendDaily(true);
  if (p === '/api/pull') { await U.pullAll(true); await scan(); return { ok: true }; }
  if (p === '/api/reveal') {
    const f = revealTarget(b.file);
    if (!f) return { ok: false, msg: '只能打开谛听自己的文件' };
    if (!fs.existsSync(f)) return { ok: false, msg: '这个文件不在了' };
    // 一律是"在访达里显示"。folder 只对目录生效（打开那个文件夹）；对文件直接 open 等于运行它，不做。
    const asFolder = !!b.folder && fs.statSync(f).isDirectory();
    const r = await run('/usr/bin/open', asFolder ? [f] : ['-R', f], { timeout: 5000 });
    return { ok: r.ok };
  }
  return undefined;
}

export async function serve() {
  ensureDirs();
  store.loadAll();
  const s = loadSettings();
  loadState();
  onWorld(broadcast); onCards(broadcast); store.onStoreChange(broadcast);
  // 常驻服务：后台任务里漏接的错误记下来就行，不能让整个服务退出
  process.on('unhandledRejection', (e) => console.error('后台任务出错', e));
  process.on('uncaughtException', (e) => console.error('uncaughtException', e));
  // 菜单栏程序拉起的服务跟着它走：程序没了（正常退出之外，被强杀、崩溃也算），服务自己退
  const owner = Number(process.env.DITING_OWNER_PID || 0);
  if (owner > 1) setInterval(() => { if (process.ppid !== owner && !pidAlive(owner)) { console.log('菜单栏程序不在了，服务跟着退出'); process.exit(0); } }, 2000).unref();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://x');
      let p: string;
      try { p = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: '地址写得不对' }); }
      const remote = !isLoop(req.socket.remoteAddress || '');
      const cfg = loadSettings();
      const headers: Record<string, string> = {};
      if (remote) {
        if (!cfg.lan || !boundLan) return send(res, 403, '没有打开手机访问');
        // 口令是空的（设置文件被改坏了）时谁也不放行，不然 ?t= 就能进来
        const token = typeof cfg.token === 'string' && cfg.token.length >= 8 ? cfg.token : '';
        const cookie = /(?:^|;\s*)dt=([^;]+)/.exec(req.headers.cookie || '')?.[1];
        const t = url.searchParams.get('t');
        if (!token || (!same(t, token) && !same(cookie, token))) return send(res, 401, '需要带上访问口令。在电脑上打开"设置"，用里面的手机地址。');
        if (same(t, token)) {
          headers['Set-Cookie'] = `dt=${token}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`;
          // 口令换成 cookie 之后，从地址栏里拿掉，免得留在浏览记录和截图里
          if (req.method === 'GET' && !p.startsWith('/api/')) {
            url.searchParams.delete('t');
            res.writeHead(302, { ...headers, Location: url.pathname + (url.search || ''), 'Cache-Control': 'no-store' });
            return res.end();
          }
        }
      } else {
        if (!hostOk(req.headers.host)) return send(res, 403, '来源不对');
        // 防别的网页偷偷向本机发请求
        if (req.method !== 'GET' && req.method !== 'HEAD' && !originOk(req.headers.origin)) return send(res, 403, '来源不对');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') return send(res, 405, { error: '只支持 GET 和 POST' }, headers);
      if (p === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', ...headers });
        res.write(`event: change\ndata: ${JSON.stringify(snapshot().menubar)}\n\n`);
        clients.add(res);
        let gone = false;
        const bye = () => { if (gone) return; gone = true; clearInterval(ka); clients.delete(res); };
        const ka = setInterval(() => { if (!writeSse(res, ': k\n\n')) bye(); }, 25000);
        req.on('close', bye); req.on('error', bye); res.on('close', bye); res.on('finish', bye); res.on('error', bye);
        return;
      }
      if (p.startsWith('/api/')) {
        let body: any = {};
        if (req.method === 'POST') {
          const r = await readBody(req);
          if (r.error) return send(res, r.code || 400, { ok: false, msg: r.error, error: r.error }, { ...headers, Connection: 'close' });
          body = r.body;
        }
        // 来源的真实应用图标（PNG）。找不到对应应用就回 404，页面和悬浮窗退回字母小方块
        if (p === '/api/appicon' && req.method !== 'POST') {
          const ic = await appIcon(str(url.searchParams.get('name'), 60));
          if (!ic) return send(res, 404, '没有这个应用', { ...headers, 'Cache-Control': 'max-age=600' });
          if (req.headers['if-none-match'] === `"${ic.tag}"`) { res.writeHead(304, { ...headers, ETag: `"${ic.tag}"` }); return res.end(); }
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=300', ETag: `"${ic.tag}"`, ...headers });
          return res.end(req.method === 'HEAD' ? undefined : ic.png);
        }
        if (p === '/api/notice/apps') {
          const r = noticeAppsApi(req.method || '', remote, req.headers['x-diting-token'], cfg.token);
          return send(res, r.code, r.out, headers);
        }
        if (p === '/api/notice') {
          const r = noticeApi(req.method || '', remote, req.headers['x-diting-token'], body, cfg.token);
          if (r.code === 200 && r.out.kept) void scan().catch(() => {});
          return send(res, r.code, r.out, headers);
        }
        const out = await api(req.method === 'POST' ? 'POST' : 'GET', p, url.searchParams, body, remote);
        if (out === undefined) return send(res, 404, { error: '没有这个接口' }, headers);
        const code = out && out.status === 403 ? 403 : 200;
        return send(res, code, out, headers);
      }
      let file = staticFile(WEB, p);
      if (!file) return send(res, 403, '不行');
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...headers });
      res.end(fs.readFileSync(file));
    } catch (e: any) {
      console.error('http', e);
      try { if (!res.headersSent) send(res, 500, { error: String(e?.message || e) }); else res.end(); } catch {}
    }
  });
  server.on('clientError', (_e, socket) => { try { socket.destroy(); } catch {} });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(s.port, s.lan ? '0.0.0.0' : '127.0.0.1', () => {
      server.removeListener('error', reject);
      server.on('error', (e) => console.error('http server error', e));
      boundLan = !!s.lan; resolve();
    });
  });
  startWatching();
  push.startScheduler();
  // 用户直接用编辑器改了 ~/谛听 里的文件，20 秒内读回来
  setInterval(() => { try { if (store.refreshFromDisk()) scan().catch((e) => console.error('scan', e)); } catch {} }, 20000).unref?.();
  console.log(`谛听在跑： http://127.0.0.1:${s.port}/`);
  for (const u of lanUrls()) console.log(`手机： ${u}`);
  console.log(`数据： ${DATA}`);
  return server;
}
