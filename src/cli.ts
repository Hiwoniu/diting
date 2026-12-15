// 命令行：diting serve 启动常驻服务；其他命令给人和别的 Agent 查用，加 --json 输出机器可读的结果。
import { loadSettings, ensureDirs } from './config.ts';

const args = process.argv.slice(2);
const json = args.includes('--json');
const rest = args.filter((a) => a !== '--json');
const cmd = rest[0] || 'help';

async function viaServer(method: string, p: string, body?: any) {
  const s = loadSettings();
  try {
    const r = await fetch(`http://127.0.0.1:${s.port}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(200000) });
    return await r.json();
  } catch { return null; }
}
// 服务没开时，在本进程里扫一遍再答
async function local<T>(fn: () => Promise<T> | T): Promise<T> {
  ensureDirs();
  // 一次性的命令不调内置 AI：进程马上就退，起了 claude -p 也等不到结果，白花钱
  (await import('./ai.ts')).setAiOffline(true);
  (await import('./store.ts')).loadAll();
  const { scan } = await import('./sense.ts');
  let w = await scan({ budgetMB: 512 });
  for (let i = 0, prev = Infinity; w.pendingFiles > 0 && i < 20 && w.pendingFiles < prev; i++) {
    prev = w.pendingFiles;
    w = await scan({ budgetMB: 512 });
  }
  return fn();
}
function out(data: any, text: () => string) { console.log(json ? JSON.stringify(data, null, 2) : text()); }

const HELP = `谛听

  diting serve                启动常驻服务（菜单栏壳会自动启动它）
  diting status [--json]      菜单栏上的数字和状态
  diting next [--json]        下一件要处理的事（续接卡）
  diting list [--json]        等我 / 在跑 / 久未动 / 已停放
  diting projects [--json]    所有项目
  diting inbox [--json]       收件箱
  diting plan [day|week|month|year] [--json]
  diting sources [--json]     各个信源接上没有
  diting capture "一句话"      记一件事
  diting feishu-read-test <chat_id>   实测读消息会不会标已读（要先在设置里同意）
`;

async function main() {
  if (cmd === 'serve') { const { serve } = await import('./server.ts'); await serve(); return; }
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); return; }

  if (cmd === 'status' || cmd === 'next' || cmd === 'list') {
    const st = (await viaServer('GET', '/api/state')) || (await local(async () => (await import('./queue.ts')).snapshot()));
    if (cmd === 'status') return out({ ...st.menubar, wip: st.wip, running: st.running.length, hidden: st.hidden.length }, () => `${st.menubar.title}  ${st.menubar.label}（在做 ${st.wip.doing}/${st.wip.limit}，在跑 ${st.running.length}）`);
    if (cmd === 'next') {
      const e = st.waiting[0] || null;
      return out({ next: e, remaining: Math.max(0, st.waiting.length - 1) }, () => !e ? '没有事在等你。' : `${e.title}  ${e.priority || ''}  等了 ${e.waited}\n` + (e.card ? `你让它：${e.card.asked}\n它做了：${e.card.did}\n要你定：${e.card.need}` : e.detail || '') + `\n后面还有 ${Math.max(0, st.waiting.length - 1)} 件`);
    }
    return out({ waiting: st.waiting, hidden: st.hidden, running: st.running, stale: st.stale, parked: st.parked, wip: st.wip }, () => [
      `等我（${st.waiting.length}）`, ...st.waiting.map((e: any) => `  ${e.priority || '  '} ${e.title}  ${e.waited}  ${e.card?.need || e.detail || ''}`),
      `在跑（${st.running.length}）`, ...st.running.map((e: any) => `  ${e.title}  ${e.detail}`),
      `久未动（${st.stale.length}）`, ...st.stale.map((e: any) => `  ${e.name}  ${e.days} 天`),
      `已停放（${st.parked.length}）`, ...st.parked.map((e: any) => `  ${e.name}  ${e.reason}`),
    ].join('\n'));
  }
  if (cmd === 'projects') {
    const r = (await viaServer('GET', '/api/projects')) || (await local(async () => ({ projects: (await import('./projects.ts')).projectList() })));
    return out(r.projects, () => r.projects.map((p: any) => `${(p.priority || '--').padEnd(3)} ${p.status === 'parked' ? '停放' : p.stale ? '久未动' : p.status === 'active' ? '在做' : p.status}\t${p.name}\t等 ${p.waiting} 跑 ${p.running}\t${p.last}\t${p.cost7}`).join('\n'));
  }
  if (cmd === 'inbox' || cmd === 'plan' || cmd === 'sources') {
    const p = cmd === 'inbox' ? '/api/inbox' : cmd === 'plan' ? `/api/plan?layer=${encodeURIComponent(rest[1] || 'day')}` : '/api/settings';
    const r = await viaServer('GET', p);
    if (!r) { console.error('服务没在跑。先运行 diting serve。'); process.exit(1); }
    if (cmd === 'sources') return out(r.sources, () => r.sources.map((s: any) => `${s.ok ? '✓' : '·'} ${s.name}\t${s.tag}\t${s.note || ''}`).join('\n'));
    if (cmd === 'inbox') return out(r, () => [`我记的（${r.captures.length}）`, ...r.captures.map((c: any) => `  ${c.text.slice(0, 60)}  → ${c.guessLabel}`), `AI 建议（${r.suggestions.length}）`, ...r.suggestions.map((c: any) => `  [${c.cls}] ${c.title}  ${c.who}`), `想法池（${r.ideas.length}）`, ...r.ideas.map((c: any) => `  ${c.title}`)].join('\n'));
    return out(r, () => [`关键`, ...r.key.map((t: any) => `  ${t.title}  ${t.certainty}  ${t.doneLooks}`), '其他', ...r.rest.map((t: any) => `  ${t.title}  ${t.certainty}`)].join('\n'));
  }
  if (cmd === 'capture') {
    const text = rest.slice(1).join(' ');
    let r = await viaServer('POST', '/api/capture', { text, via: '命令行' });
    if (!r) { ensureDirs(); (await import('./ai.ts')).setAiOffline(true); (await import('./store.ts')).loadAll(); const U = await import('./understand.ts'); const it = U.capture(text, '命令行'); r = it ? { ok: true, id: it.id, guessLabel: U.KIND_LABEL[it.guess] } : { ok: false, msg: '什么都没写' }; }
    out(r, () => (r.ok ? `记下了，先当作${r.guessLabel}。` : r.msg));
    if (!r.ok) process.exitCode = 1;
    return setTimeout(() => process.exit(), 50) as any;
  }
  if (cmd === 'feishu-read-test') {
    const { feishuReadTest } = await import('./sources/inputs.ts');
    const r = await feishuReadTest(rest[1] || '');
    out(r, () => r.msg);
    if (!r.ok) process.exitCode = 1;
    return;
  }
  console.log(HELP); process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
