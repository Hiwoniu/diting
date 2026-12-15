// 借 Chromium 调试端口让 Electron 程序的页面切到某条对话。
// Antigravity 每次启动都带 --remote-debugging-port=0（随机端口），端口号写在它数据目录的 DevToolsActivePort 里。
// 它的主界面就是 https://127.0.0.1:<端口>/ 上的一个单页应用，对话地址是 /c/<对话编号>：
// 在页面里 pushState 到那个地址、再发一个 popstate，前端路由就切过去了，不重载页面，一百毫秒上下。
// 比借辅助功能按左侧栏快、也不用打开 Electron 的辅助功能开关（开着会拖慢整个程序）。
import fs from 'node:fs';

export type CdpResult = 'jumped' | 'noport' | 'nopage' | 'fail';

export interface CdpDetail {
  result: CdpResult;
  reason: string;
  portFile: string;
  port?: string;
  route: string;
  pages?: string[];
  error?: string;
  ms: number;
}

// portFile：DevToolsActivePort 的路径；route：要切到的页面路径（以 / 开头）；pageUrl：认哪个页面
export async function cdpJumpDetail(portFile: string, route: string, pageUrl: RegExp, timeoutMs = 3000): Promise<CdpDetail> {
  const t0 = Date.now();
  const base = { portFile, route };
  let port = '';
  try {
    port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
  } catch (e: any) {
    return { ...base, result: 'noport', reason: e?.code === 'ENOENT' ? 'portfile_missing' : 'portfile_read_err', error: String(e?.message || e), ms: Date.now() - t0 };
  }
  if (!/^\d{2,5}$/.test(port)) return { ...base, port, result: 'noport', reason: 'bad_port', ms: Date.now() - t0 };
  if (!/^\/[\w\-/]{1,200}$/.test(route)) return { ...base, port, result: 'noport', reason: 'bad_route', ms: Date.now() - t0 };
  const ctl = AbortSignal.timeout(timeoutMs);
  let list: any[];
  try {
    list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: ctl })).json() as any[];
  } catch (e: any) {
    return { ...base, port, result: 'noport', reason: 'fetch_err', error: String(e?.message || e), ms: Date.now() - t0 }; // 文件是上次留下的、程序没开着
  }
  const pages = Array.isArray(list) ? list.filter((t) => t?.type === 'page').map((t) => String(t.url || '')).slice(0, 8) : [];
  const page = Array.isArray(list) ? list.find((t) => t?.type === 'page' && pageUrl.test(String(t.url || ''))) : null;
  const wsUrl = String(page?.webSocketDebuggerUrl || '');
  if (!wsUrl.startsWith(`ws://127.0.0.1:${port}/`)) {
    return { ...base, port, pages, result: 'nopage', reason: page ? 'bad_ws_url' : 'nopage', ms: Date.now() - t0 };
  }

  return await new Promise<CdpDetail>((resolve) => {
    let done = false;
    const ws = new WebSocket(wsUrl);
    const finish = (result: CdpResult, reason: string, error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve({ ...base, port, pages, result, reason, ...(error ? { error } : {}), ms: Date.now() - t0 });
    };
    const timer = setTimeout(() => finish('fail', 'ws_timeout'), timeoutMs);
    const r = JSON.stringify(route);
    const expression = `(() => { history.pushState(history.state, '', ${r}); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); return location.pathname === ${r}; })()`;
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data));
        if (m.id === 1) {
          if (m.result?.result?.value === true) finish('jumped', 'ok');
          else finish('fail', 'eval_false', JSON.stringify(m.result?.exceptionDetails || m.result?.result || m.error || '').slice(0, 300));
        }
      } catch (err: any) { finish('fail', 'ws_parse_err', String(err?.message || err)); }
    };
    ws.onerror = (e: any) => finish('fail', 'ws_err', String(e?.message || e?.error?.message || 'ws error'));
  });
}

export async function cdpJump(portFile: string, route: string, pageUrl: RegExp, timeoutMs = 3000): Promise<CdpResult> {
  return (await cdpJumpDetail(portFile, route, pageUrl, timeoutMs)).result;
}
