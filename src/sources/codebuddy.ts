// CodeBuddy（腾讯）命令行：会话记录在 ~/.codebuddy/projects（可被 CODEBUDDY_CONFIG_DIR 改掉），和 WorkBuddy 同一套格式，
// 解析共用 workbuddy-parse.ts。命令行没有本地会话库。本机目前没有会话。
import os from 'node:os';
import path from 'node:path';
import type { AgentSource } from './types.ts';
import { buddyScanner, homesFrom } from './workbuddy-parse.ts';

// DITING_CODEBUDDY_HOME 优先（测试用），其次是 CodeBuddy 自己认的 CODEBUDDY_CONFIG_DIR
export const codebuddyHomes = () => homesFrom(process.env.DITING_CODEBUDDY_HOME || process.env.CODEBUDDY_CONFIG_DIR, [path.join(os.homedir(), '.codebuddy')]);

// 命令行 codebuddy / cbc，或 CodeBuddy 桌面版；WorkBuddy 里内嵌的那份不算
export const CODEBUDDY_PROC = /^(?!.*WorkBuddy\.app).*(\/(codebuddy|cbc)(\s|$)|CodeBuddy[^/]*\.app\/Contents\/MacOS\/)/;

export const codebuddyScanner = buddyScanner({
  agent: 'codebuddy', label: 'CodeBuddy', homes: codebuddyHomes, cacheName: 'scan-codebuddy.json', appPattern: CODEBUDDY_PROC,
});

const source: AgentSource = {
  id: 'codebuddy', name: 'CodeBuddy',
  reads: () => '读会话记录文件和进程',
  scan: (ctx) => codebuddyScanner.scan(ctx),
  watch: () => codebuddyScanner.watch(),
  afterScan: () => codebuddyScanner.afterScan(),
  open: {
    // 命令行自带 -r, --resume [sessionId]
    resume: (sid) => `codebuddy --resume ${sid}`,
    app: () => '',
    appName: 'CodeBuddy',
  },
  notice: { bundles: [], names: ['CodeBuddy', 'CodeBuddy CN'] },
};
export default source;
