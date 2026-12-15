// Codex（命令行和 ChatGPT 桌面版内嵌的 Codex）：解析在 agents.ts 的 scanCodex，这里只是注册表里的那一项。
import { SRC } from '../config.ts';
import type { AgentSource } from './types.ts';
import { scanCodex } from './agents.ts';

const source: AgentSource = {
  id: 'codex', name: 'Codex',
  reads: () => '读会话记录文件和进程',
  scan: (ctx) => {
    const c = scanCodex(ctx.settings, ctx.procs);
    return {
      sessions: c.sessions, ok: c.filesSeen > 0,
      tag: c.filesSeen ? `已接上 · ${c.sessions.length} 个会话` : '没有发现会话',
      note: c.filesSeen > c.sessions.length ? `另有 ${c.filesSeen - c.sessions.length} 个由程序自动发起的会话已略过` : '',
    };
  },
  watch: () => [{ dir: SRC.codexSessions, recursive: true }],
  open: {
    resume: (sid) => `codex resume ${sid}`,
    // ChatGPT.app 内嵌的 Codex（originator 是 Codex Desktop）要调起的是 ChatGPT，本机没有单独的 Codex.app
    app: (se) => (se.agentLabel === 'ChatGPT' ? 'ChatGPT' : /desktop|app/i.test(se.origin || '') ? 'Codex' : ''),
    link: (se) => (se.agentLabel === 'ChatGPT' && /^[\w-]+$/.test(se.id) ? `codex://threads/${se.id}` : ''),
  },
  // 本机的 ChatGPT.app 包标识就是 com.openai.codex（显示名 ChatGPT，中文本地化没改名）；单独的 Codex.app 本机没装，只按名字认
  notice: { bundles: ['com.openai.codex'], names: ['ChatGPT', 'Codex'] },
};
export default source;
