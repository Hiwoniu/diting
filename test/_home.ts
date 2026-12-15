// 测试用的隔离数据目录：建在项目的 .tmp/ 里，不碰 ~/谛听。必须在 import src/ 之前调用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OFF0 = { claude: false, codex: false, opencode: false, cursor: false, antigravity: false, doubao: false, wechat: false, flash: false, baize: false, feishuMessages: false, feishuCalendar: false };

// 注册表里所有 Agent 信源的编号。新信源默认开，不在这里列全就会去读本机的真实数据。
// 这个文件要在 import src/ 之前用（数据目录在 config.ts 加载时就定了），所以另起一个进程去读注册表，数据目录指向测试目录
function agentIds(dir: string): string[] {
  try {
    const url = pathToFileURL(path.join(ROOT, 'src', 'sources', 'registry.ts')).href;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); process.stdout.write(JSON.stringify(m.SOURCES.map((s) => s.id)));`], { env: { ...process.env, DITING_HOME: dir }, encoding: 'utf8', timeout: 20000 });
    return JSON.parse(out);
  } catch { return []; }
}

export function makeHome(name: string, settings: Record<string, any> | null = {}) {
  const dir = path.join(ROOT, '.tmp', `test-home-${name}-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // 默认：所有信源关掉、内置 AI 关掉、不读用户的 ~/.claude/settings.json
  if (settings) {
    const OFF: Record<string, boolean> = { ...Object.fromEntries(agentIds(dir).map((id) => [id, false])), ...OFF0 };
    // 测试自己给的 sources 只覆盖它写到的键，其余照样关着
    const sources = settings.sources && typeof settings.sources === 'object' ? { ...OFF, ...settings.sources } : OFF;
    fs.writeFileSync(path.join(dir, '设置.json'), JSON.stringify({ port: 4700 + (process.pid % 200), lan: false, token: 'test-token-123456', ai: { enabled: false, envFrom: '' }, ...settings, sources }));
  }
  process.env.DITING_HOME = dir;
  return dir;
}
export function dropHome(dir: string) {
  if (dir.startsWith(path.join(ROOT, '.tmp') + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
}
// 一个可执行的假命令，放进 dir/bin，返回 bin 目录
export function stubBin(dir: string, name: string, script: string) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });
  return bin;
}
