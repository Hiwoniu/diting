// Trae / Trae CN（字节）：C 档，全靠通知旁听。
// 会话存在 ~/Library/Application Support/<Trae|Trae CN>/ModularData/ai-agent/database.db，整库加密（文件头不是 SQLite 明文头），
// 拿不到密钥就读不了；User/globalStorage/state.vscdb 里只记着"当前打开的是哪个会话"，不是会话列表。
// 这里只确认装没装、库是不是还加密着，会话由通知通道按"应用 + 通知标题"合成。国际版和 CN 版用 agentLabel 区分。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentSource } from './types.ts';
import { missing } from './common.ts';

export type TraeEdition = { label: 'Trae' | 'Trae CN'; app: string; support: string; dot: string };

// 环境变量 DITING_TRAE_HOME 可覆盖家目录（测试指到造的样例目录）
export function traeEditions(home = process.env.DITING_TRAE_HOME || os.homedir()): TraeEdition[] {
  const sup = path.join(home, 'Library', 'Application Support');
  return [
    { label: 'Trae', app: 'Trae', support: path.join(sup, 'Trae'), dot: path.join(home, '.trae') },
    { label: 'Trae CN', app: 'Trae CN', support: path.join(sup, 'Trae CN'), dot: path.join(home, '.trae-cn') },
  ];
}

// 库文件的样子：none 没有；plain 是明文 SQLite（将来要是不加密了，可以升成 A/B 档）；encrypted 认不出文件头
export function dbKind(file: string): 'none' | 'plain' | 'encrypted' {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(16);
    const n = fs.readSync(fd, b, 0, 16, 0);
    return n === 16 && b.toString('latin1') === 'SQLite format 3\0' ? 'plain' : 'encrypted';
  } catch { return 'none'; } finally { if (fd >= 0) try { fs.closeSync(fd); } catch {} }
}

export function probeTrae(home?: string) {
  const found: { label: string; db: ReturnType<typeof dbKind> }[] = [];
  for (const e of traeEditions(home)) {
    if (!fs.existsSync(e.support) && !fs.existsSync(e.dot)) continue;
    found.push({ label: e.label, db: dbKind(path.join(e.support, 'ModularData', 'ai-agent', 'database.db')) });
  }
  return found;
}

const source: AgentSource = {
  id: 'trae', name: 'Trae',
  reads: () => '会话库是加密的，读不到；靠旁听 Trae 的系统通知',
  scan: () => {
    const found = probeTrae();
    if (!found.length) return missing('（没装 Trae / Trae CN）');
    const plain = found.filter((f) => f.db === 'plain').map((f) => f.label);
    return {
      sessions: [], ok: true,
      tag: `已接上 · 靠通知旁听（${found.map((f) => f.label).join('、')}）`,
      note: plain.length ? `${plain.join('、')} 的会话库现在是明文的，可以考虑改成直接读` : '会话存在加密库里，本地读不到，只能等它弹"完成 / 需要确认"的通知',
    };
  },
  // Trae 的会话没有公开的直达链接，只把程序调到前面
  open: { app: (se) => (/CN/i.test(se.agentLabel) ? 'Trae CN' : 'Trae'), appName: 'Trae' },
  // 包标识：本机已卸载，无法用 PlistBuddy 核对，按 Trae 官方安装包的常见值填（见汇报）
  notice: { bundles: ['com.trae.app', 'cn.trae.app'], names: ['Trae', 'Trae CN', 'TRAE', 'TRAE CN', 'TRAE SOLO', 'TRAE SOLO CN'], only: true },
};
export default source;
