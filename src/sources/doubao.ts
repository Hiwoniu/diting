// 豆包桌面版：读它自己缓存在本地的会话列表（标题、更新时间、未读数），本机和 SSH 能连上的机器都读。
// 解析在 doubao-idb.js 里；远程机器上是把那个文件原样通过 SSH 喂给对方的 node 跑，对方什么都不留下。
// 同一个豆包账号在几台机器上看到的是同一份会话（云端同步），按账号 + 会话编号去重，留更新的那份。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import type { Settings } from '../config.ts';
import type { Session } from '../types.ts';
import type { AgentSource } from './types.ts';
import { listSession, virtualRoot } from './common.ts';
// @ts-ignore 纯 JS，好原样送到别的机器上跑
import { readDoubaoList, defaultDir } from './doubao-idb.js';
import { claimsLocalTasks } from './doubaowork.ts';

export type DoubaoConv = { id: string; name: string; type: number; create: number; update: number; unread: number; pinned: boolean; status: number; task?: boolean };
export type DoubaoList = { ok: boolean; uid?: string; note?: string; conversations?: DoubaoConv[] };
export type DoubaoRead = { where: string; list: DoubaoList };

const READER = fileURLToPath(new URL('./doubao-idb.js', import.meta.url));
export const DOUBAO_LOCAL_DIR: string = defaultDir();
// 豆包对话没有工作目录。给一个不存在的绝对路径当"项目"，全部归到一个叫"豆包"的项目里
// （空目录会被当成临时会话略过；必须是绝对路径，不然找仓库根目录时会顺着当前目录往上找）
export const DOUBAO_ROOT = virtualRoot('豆包');

// 只认 ~/.ssh/config 里那种主机别名，防止设置里写进奇怪的参数
export const okHost = (h: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(h);

// ~/.ssh/config 里写了的主机别名（不含通配）。接口只收这里面的，免得一个本机请求就让谛听去连任意地址
export function sshAliases(file = path.join(os.homedir(), '.ssh', 'config')): string[] {
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*Host\s+(.+)$/gim)) for (const h of m[1].trim().split(/\s+/)) if (okHost(h) && !out.includes(h)) out.push(h);
  return out;
}

export function readLocal(dir = DOUBAO_LOCAL_DIR): DoubaoList {
  if (!fs.existsSync(dir)) return { ok: false, note: '本机没装豆包' };
  return readDoubaoList(dir);
}

const MAX_REMOTE_OUT = 8 * 1024 * 1024;
export function readRemote(host: string, timeoutMs = 25000): Promise<DoubaoList> {
  if (!okHost(host)) return Promise.resolve({ ok: false, note: '主机名不对' });
  let script = '';
  try { script = fs.readFileSync(READER, 'utf8') + '\nprocess.stdout.write(asciiJson(readDoubaoList(defaultDir())));\n'; }
  catch { return Promise.resolve({ ok: false, note: '读不到解析脚本' }); }
  return new Promise((resolve) => {
    let out = '', done = false;
    const p = spawn('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', host, 'node --input-type=module -'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let killTimer: any = null;
    const finish = (v: DoubaoList, timedOut = false) => {
      if (done) return;
      done = true; clearTimeout(t);
      if (timedOut) {
        try { p.stdout.destroy(); } catch {}
        try { p.kill('SIGTERM'); } catch {}
        killTimer = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 2000);
        killTimer.unref?.();
      } else {
        clearTimeout(killTimer);
        try { p.kill(); } catch {}
      }
      resolve(v);
    };
    const t = setTimeout(() => finish({ ok: false, note: '连不上或太慢' }, true), timeoutMs);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => { if (out.length < MAX_REMOTE_OUT) out += d.slice(0, MAX_REMOTE_OUT - out.length); });
    p.stdout.on('error', () => {});
    p.on('error', () => finish({ ok: false, note: '没法起 ssh' }));
    p.on('close', (code) => {
      clearTimeout(killTimer);
      const i = out.indexOf('{"ok"');
      if (i < 0) return finish({ ok: false, note: code === 255 ? '连不上' : '对方没装豆包或没装 node' });
      try { finish(JSON.parse(out.slice(i))); } catch { finish({ ok: false, note: '读回来的内容认不出' }); }
    });
    p.stdin.on('error', () => {});
    p.stdin.end(script);
  });
}

// ---------- 会话 ----------
// 豆包回话是即时的：最近几天动过的对话，球都在你这边，算"等你"；有没看的新回复，在提示里说一声。
// claimTasks：本机读到的"任务"会话是否交给豆包工作信源列（见 doubaowork.ts 的 claimsLocalTasks）
export function doubaoSessions(reads: DoubaoRead[], s: Settings, now = Date.now(), claimTasks = s.sources?.doubaowork !== false): { sessions: Session[]; ok: boolean; note: string } {
  const best = new Map<string, { c: DoubaoConv; where: string[] }>();
  const notes: string[] = [];
  for (const r of reads) {
    if (!r.list.ok) { notes.push(`${r.where}：${r.list.note || '没读到'}`); continue; }
    for (const c of r.list.conversations || []) {
      const k = (r.list.uid || '') + ':' + c.id;
      const cur = best.get(k);
      if (!cur) best.set(k, { c, where: [r.where] });
      else { if (!cur.where.includes(r.where)) cur.where.push(r.where); if (c.update > cur.c.update || c.unread > cur.c.unread) cur.c = { ...c, unread: Math.max(c.unread, cur.c.unread) }; }
    }
  }
  const sessions: Session[] = [];
  for (const { c, where } of best.values()) {
    // 点了"新对话"还没开口时豆包先建的空草稿，开口后会自动起名
    if (!c.name || c.name.trim() === '新对话') continue;
    // "任务"模式的会话由豆包工作信源（doubaowork.ts）带着工作目录列，它只读本机：本机读到的任务在它开着、且读得到任务列表时这里跳过；
    // 它关了、这一轮读不到、或任务只在远程机器上读到，就还留在这里
    if (c.task && where.includes('本机') && claimTasks) continue;
    const se = listSession({ agent: 'doubao', agentLabel: '豆包', id: c.id, title: c.name, create: c.create, update: c.update, unread: c.unread, where: where.join('、'), root: DOUBAO_ROOT, settings: s, now });
    if (se) sessions.push(se);
  }
  sessions.sort((a, b) => b.lastTs - a.lastTs);
  const okWhere = reads.filter((r) => r.list.ok).map((r) => r.where);
  return {
    sessions,
    ok: okWhere.length > 0,
    note: (okWhere.length ? `${okWhere.join('、')} · ${sessions.length} 个对话` : '没读到') + (notes.length ? `（${notes.join('；')}）` : ''),
  };
}

// ---------- 缓存 ----------
// 本机每轮看一眼文件有没有变；远程机器在后台读，最多一分钟一次，扫描不等它
const remote = new Map<string, { at: number; busy: boolean; list: DoubaoList | null }>();
let localMemo: { key: string; list: DoubaoList } | null = null;

function localKey(dir: string) {
  let key = '';
  try { for (const n of fs.readdirSync(dir)) if (/\.(log|ldb)$/.test(n)) { const st = fs.statSync(dir + '/' + n); key += `${n}:${st.size}:${st.mtimeMs};`; } } catch {}
  return key;
}

export function scanDoubao(s: Settings, opts: { localDir?: string; read?: (h: string) => Promise<DoubaoList>; now?: number; claimTasks?: boolean } = {}) {
  const dir = opts.localDir || DOUBAO_LOCAL_DIR;
  const reads: DoubaoRead[] = [];
  if (s.doubao.local) {
    const key = localKey(dir);
    if (!localMemo || localMemo.key !== key) localMemo = { key, list: readLocal(dir) };
    if (localMemo.list.ok || fs.existsSync(dir)) reads.push({ where: '本机', list: localMemo.list });
  }
  const now = opts.now ?? Date.now();
  for (const h of s.doubao.ssh.filter(okHost)) {
    let m = remote.get(h);
    if (!m) { m = { at: 0, busy: false, list: null }; remote.set(h, m); }
    if (!m.busy && now - m.at > 60000) {
      m.busy = true;
      const mm = m;
      (opts.read || readRemote)(h).then((l) => { mm.list = l; }, () => { mm.list = { ok: false, note: '读失败' }; }).finally(() => { mm.at = Date.now(); mm.busy = false; });
    }
    reads.push({ where: h, list: m.list || { ok: false, note: '正在连' } });
  }
  return doubaoSessions(reads, s, now, opts.claimTasks ?? claimsLocalTasks(s, dir));
}

const source: AgentSource = {
  id: 'doubao', name: '豆包',
  reads: (s) => '读豆包自己缓存的会话列表' + (s.doubao.ssh.length ? `（本机和 ${s.doubao.ssh.join('、')}）` : ''),
  scan: (ctx) => {
    const c = scanDoubao(ctx.settings);
    return { sessions: c.sessions, ok: c.ok, tag: c.ok ? `已接上 · ${c.note}` : c.note };
  },
  // 豆包只对外开放了启动程序的链接，没有打开某条对话的
  open: { app: () => 'Doubao', appName: '豆包' },
  bodyless: true,
  // 豆包主程序（/Applications/Doubao.app，本机查实；中文本地化名"豆包"）。豆包工作（独立版）的包标识归 doubaowork 信源
  // 豆包里"任务"模式的会话归 doubaowork 读（claimsLocalTasks），任务完成的通知却是主程序发的：also 让它也去对那边的会话
  notice: { bundles: ['com.bot.pc.doubao'], names: ['豆包', 'Doubao'], also: ['doubaowork'] },
};
export default source;
