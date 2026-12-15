// 扣子 Coze 桌面版（字节，cn.coze.desktop，Electron）。C 档：本地读不到会话，全靠旁听系统通知。
// 查过的地方：~/Library/Application Support/Coze/IndexedDB 两个库里只有长连接的游标（cursor_name / service），
// Local Storage、Session Storage 只有界面状态；coze-drive/accounts/*/core.db 是云盘同步表；
// ~/.coze（desktop 的快捷键配置、bridge 的配对日志、本机 Agent 框架探测）里也没有对话内容。对话都在云端。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentSource, ScanResult } from './types.ts';
import { missing } from './common.ts';

const HOME = os.homedir();
// 数据目录：程序自己的、bridge 的。可用环境变量指到别处（测试用，逗号分隔）
export const COZE_DATA_DIRS = process.env.DITING_COZE_DIRS ? process.env.DITING_COZE_DIRS.split(',') : [path.join(HOME, 'Library', 'Application Support', 'Coze'), path.join(HOME, '.coze')];
export const COZE_APPS = process.env.DITING_COZE_APPS ? process.env.DITING_COZE_APPS.split(',') : ['/Applications/扣子.app', path.join(HOME, 'Applications', '扣子.app'), '/Applications/Coze.app'];

export function scanCoze(dirs = COZE_DATA_DIRS, apps = COZE_APPS): ScanResult {
  const app = apps.find((a) => fs.existsSync(a));
  const data = dirs.some((d) => fs.existsSync(d));
  if (!app && !data) return missing('扣子');
  return {
    sessions: [], ok: true, tag: '已接上 · 只靠通知（扣子不在本地存对话）',
    ...(app ? {} : { note: '没找到扣子.app（可能是从安装盘里直接运行的），通知照样能收' }),
  };
}

const source: AgentSource = {
  id: 'coze', name: '扣子',
  reads: () => '扣子的对话存在云端，本地读不到；旁听它的系统通知',
  scan: () => scanCoze(),
  // 自定义链接 coze-desktop: 只认得出启动，没查到能直达某条对话的路径，只把程序调到前面
  open: { app: () => '扣子', appName: '扣子' },
  notice: { bundles: ['cn.coze.desktop'], names: ['扣子', 'Coze'], only: true },
};
export default source;
