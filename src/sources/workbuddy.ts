// WorkBuddy（腾讯，com.tencent.workbuddy.mac）：只读 ~/.workbuddy/projects 下的会话记录和本地会话库 ~/.workbuddy/workbuddy.db。
// ~/.workbuddy-ai 是旧版（5.9）留下的家目录，结构一样，有 projects 就一起读。解析在 workbuddy-parse.ts，CodeBuddy 共用。
// 云端会话（会话库里 transport = cloud）本地没有记录，不列。
import os from 'node:os';
import path from 'node:path';
import type { AgentSource } from './types.ts';
import { buddyScanner, homesFrom } from './workbuddy-parse.ts';

// 环境变量 DITING_WORKBUDDY_HOME 可覆盖家目录（多个用 : 隔开），测试指到造的样例目录
export const workbuddyHomes = () => homesFrom(process.env.DITING_WORKBUDDY_HOME, [path.join(os.homedir(), '.workbuddy'), path.join(os.homedir(), '.workbuddy-ai')]);

export const workbuddyScanner = buddyScanner({
  agent: 'workbuddy', label: 'WorkBuddy', homes: workbuddyHomes, cacheName: 'scan-workbuddy.json',
  appPattern: /WorkBuddy\.app\/Contents\/MacOS\//, dbName: 'workbuddy.db',
});

const source: AgentSource = {
  id: 'workbuddy', name: 'WorkBuddy',
  reads: () => '读会话记录文件、本地会话库和进程',
  scan: (ctx) => workbuddyScanner.scan(ctx),
  watch: () => workbuddyScanner.watch(),
  afterScan: () => workbuddyScanner.afterScan(),
  open: {
    app: () => 'WorkBuddy',
    // 应用自己的直达链接（托盘和任务通知点开时用的就是它）
    link: (se) => (/^[\w-]+$/.test(se.id) ? `workbuddy://chat/${se.id}` : ''),
  },
  notice: { bundles: ['com.tencent.workbuddy.mac'], names: ['WorkBuddy'] },
};
export default source;
