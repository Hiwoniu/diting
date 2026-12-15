// OpenCode：解析在 agents.ts 的 scanOpencode（要起一个 sqlite3 进程去读），这里只是注册表里的那一项。
import { SRC } from '../config.ts';
import type { AgentSource, ScanResult } from './types.ts';
import { scanOpencode } from './agents.ts';
import { memo, fileKey } from './common.ts';

// 库没变、进程开关没变，一分钟内不重读
const opencodeScan = memo(
  (ctx) => String(ctx.procs.opencode) + fileKey(SRC.opencodeDb),
  async (ctx): Promise<ScanResult> => {
    const c = await scanOpencode(ctx.settings, ctx.procs);
    return { sessions: c.sessions, ok: c.ok, tag: c.ok ? `已接上 · ${c.note}` : c.note };
  },
);

const source: AgentSource = {
  id: 'opencode', name: 'OpenCode',
  reads: () => '读本地数据库的只读副本',
  scan: opencodeScan,
  open: { resume: (sid) => `opencode --session ${sid}` },
  // OpenCode 桌面版（/Applications/OpenCode.app，本机查实）
  notice: { bundles: ['ai.opencode.desktop'], names: ['OpenCode'] },
};
export default source;
