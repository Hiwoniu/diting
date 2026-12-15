// Cursor 命令行：解析在 agents.ts 的 scanCursor，这里只是注册表里的那一项。
import type { AgentSource } from './types.ts';
import { scanCursor } from './agents.ts';

const source: AgentSource = {
  id: 'cursor', name: 'Cursor 命令行',
  reads: () => '读会话记录文件',
  scan: (ctx) => {
    const c = scanCursor(ctx.settings, ctx.procs);
    return { sessions: c.sessions, ok: c.sessions.length > 0, tag: c.note };
  },
  // Cursor 桌面版本机没装，包标识查不实，只按显示名认
  notice: { bundles: [], names: ['Cursor'] },
};
export default source;
