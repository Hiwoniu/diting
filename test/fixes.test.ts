// 评审时修掉的两处：自己数据目录的判断要按路径边界；CLI 的飞书测试失败要返回非零
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('fixes');
const { isIgnored } = await import('../src/sense.ts');
const { DATA } = await import('../src/config.ts');
after(() => dropHome(home));

test('谛听自己的数据目录按路径边界忽略，同前缀的别的目录不误伤', () => {
  assert.equal(isIgnored(DATA, []), true);
  assert.equal(isIgnored(path.join(DATA, '子目录'), []), true);
  assert.equal(isIgnored(DATA + 'xxx', []), false);
  assert.equal(isIgnored(DATA + '-备份/项目', []), false);
  assert.equal(isIgnored('/Users/x/proj', ['/Users/x/proj']), true);
  assert.equal(isIgnored('/Users/x/project2', ['/Users/x/proj']), false);
  assert.equal(isIgnored('', []), true);
});

test('命令行 feishu-read-test 没同意时：输出 ok:false，退出码非零', () => {
  let code = 0; let stdout = '';
  try { stdout = execFileSync(process.execPath, [path.join(ROOT, 'src', 'cli.ts'), 'feishu-read-test', 'oc_x', '--json'], { env: { ...process.env, DITING_HOME: home }, encoding: 'utf8', timeout: 20000 }); }
  catch (e: any) { code = e.status; stdout = String(e.stdout || ''); }
  assert.equal(JSON.parse(stdout).ok, false);
  assert.equal(code, 1);
});
