// 来源的真实应用图标。按来源名字（"Claude Code"、"豆包"、"微信"……）找到本机装的那个 .app，
// 借系统（NSWorkspace）画出它此刻的图标，存成 PNG 给网页和悬浮窗用。
// 缓存文件名里带着 Info.plist 的修改时间：应用一更新 Info.plist 就变，下次取就会重新画，旧的那张顺手删掉。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { CACHE, HOME } from './config.ts';
import { SOURCES } from './sources/registry.ts';

const DIR = path.join(CACHE, 'appicon');
const PX = 40; // 点数；系统按 2 倍画，出来是 80×80 像素
const TTL = 10 * 60 * 1000;

// 不是 Agent 信源、但会出现在来源里的应用
const EXTRA: { re: RegExp; names: string[]; bundles: string[] }[] = [
  { re: /^(微信|wechat)$/i, names: ['WeChat', '微信'], bundles: ['com.tencent.xinWeChat'] },
  { re: /^企业微信$/, names: ['企业微信', 'WeCom'], bundles: ['com.tencent.WeWorkMac'] },
  { re: /^(飞书|feishu|lark)$/i, names: ['Feishu', 'Lark', '飞书'], bundles: ['com.bytedance.macos.feishu', 'com.electron.lark'] },
  { re: /^(chatgpt|openai)$/i, names: ['ChatGPT'], bundles: ['com.openai.chat'] },
];

const APP_DIRS = ['/Applications', path.join(HOME, 'Applications'), '/System/Applications'];

function byName(n: string): string {
  if (!n || n.includes('/')) return '';
  for (const d of APP_DIRS) {
    const p = path.join(d, n + '.app');
    if (fs.existsSync(p)) return p;
  }
  return '';
}

const bundleMemo = new Map<string, { p: string; at: number }>();
function byBundle(id: string, now: number): Promise<string> {
  const m = bundleMemo.get(id);
  if (m && now - m.at < TTL && (!m.p || fs.existsSync(m.p))) return Promise.resolve(m.p);
  return new Promise((resolve) => {
    execFile('mdfind', [`kMDItemCFBundleIdentifier == "${id.replace(/["\\]/g, '')}"`], { timeout: 4000 }, (_e, out) => {
      const hits = String(out || '').split('\n').filter((l) => l.endsWith('.app') && fs.existsSync(l));
      // 优先装在应用程序文件夹里的那份，不要拿到某个安装包或备份里的
      const p = hits.find((h) => APP_DIRS.some((d) => h.startsWith(d + '/'))) || hits[0] || '';
      bundleMemo.set(id, { p, at: now });
      resolve(p);
    });
  });
}

// 来源名字 → 候选（先按应用名，再按包标识）
function candidates(label: string): { names: string[]; bundles: string[] } {
  const low = label.toLowerCase();
  const names = [label], bundles: string[] = [];
  for (const x of EXTRA) if (x.re.test(label)) { names.push(...x.names); bundles.push(...x.bundles); }
  // 名字最长的先比，免得"豆包工作"被"豆包"抢走
  const srcs = [...SOURCES].sort((a, b) => b.name.length - a.name.length);
  const s = srcs.find((s) => low === s.name.toLowerCase() || low.startsWith(s.name.toLowerCase()) || low.includes(s.id));
  if (s) {
    try { const a = s.open?.app?.({ agentLabel: label, entrypoint: '', origin: '' } as any); if (a) names.push(a); } catch {}
    names.push(s.name, ...(s.notice?.names || []));
    bundles.push(...(s.notice?.bundles || []));
  }
  return { names: [...new Set(names)], bundles: [...new Set(bundles)] };
}

const pathMemo = new Map<string, { p: string; at: number }>();
export async function appPathFor(label: string, now = Date.now()): Promise<string> {
  const m = pathMemo.get(label);
  if (m && now - m.at < TTL && (!m.p || fs.existsSync(m.p))) return m.p;
  const c = candidates(label);
  let p = '';
  for (const n of c.names) if ((p = byName(n))) break;
  if (!p) for (const b of c.bundles) if ((p = await byBundle(b, now))) break;
  pathMemo.set(label, { p, at: now });
  return p;
}

// 系统画图标：外圈的透明留白（1024 里四周各 100）裁掉，让圆角方块撑满
const JXA = `ObjC.import('AppKit');
function run(argv) {
  const px = Number(argv[2]);
  const img = $.NSWorkspace.sharedWorkspace.iconForFile(argv[0]);
  const s = px * 1024 / 824, o = (px - s) / 2;
  const out = $.NSImage.alloc.initWithSize($.NSMakeSize(px, px));
  out.lockFocus;
  img.drawInRectFromRectOperationFraction($.NSMakeRect(o, o, s, s), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  out.unlockFocus;
  const rep = $.NSBitmapImageRep.imageRepWithData(out.TIFFRepresentation);
  const data = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  return data.writeToFileAtomically(argv[1], true) ? 'ok' : 'fail';
}`;

const busy = new Map<string, Promise<Buffer | null>>();
function render(app: string, file: string): Promise<Buffer | null> {
  let p = busy.get(file);
  if (p) return p;
  p = new Promise<Buffer | null>((resolve) => {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp.png';
    execFile('osascript', ['-l', 'JavaScript', '-e', JXA, app, tmp, String(PX)], { timeout: 8000 }, (e) => {
      try {
        if (e || !fs.existsSync(tmp)) return resolve(null);
        // 同一个应用的旧版本图标删掉
        const pre = path.basename(file).split('-')[0] + '-';
        for (const f of fs.readdirSync(DIR)) if (f.startsWith(pre) && f.endsWith('.png') && !f.includes('.tmp.')) fs.rmSync(path.join(DIR, f), { force: true });
        fs.renameSync(tmp, file);
        resolve(fs.readFileSync(file));
      } catch { resolve(null); }
    });
  }).finally(() => busy.delete(file));
  busy.set(file, p);
  return p;
}

export type AppIcon = { png: Buffer; tag: string } | null;
export async function appIcon(label: string): Promise<AppIcon> {
  if (os.platform() !== 'darwin' || !label) return null;
  const app = await appPathFor(label);
  if (!app) return null;
  let mt = 0;
  try { mt = Math.floor(fs.statSync(path.join(app, 'Contents', 'Info.plist')).mtimeMs); } catch { try { mt = Math.floor(fs.statSync(app).mtimeMs); } catch { return null; } }
  const tag = crypto.createHash('sha1').update(app).digest('hex').slice(0, 12) + '-' + mt;
  const file = path.join(DIR, tag + '.png');
  try { return { png: fs.readFileSync(file), tag }; } catch {}
  const png = await render(app, file);
  return png ? { png, tag } : null;
}
