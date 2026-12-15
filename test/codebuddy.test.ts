// CodeBuddy 命令行：和 WorkBuddy 同一套记录格式；没有 ~/.codebuddy/projects 时是"没有发现"；续接命令
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('codebuddy');
const fake = path.join(ROOT, '.tmp', `test-cb-${process.pid}`);
fs.mkdirSync(fake, { recursive: true });
const C = await import('../src/sources/codebuddy.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(fake); delete process.env.DITING_CODEBUDDY_HOME; });

const MIN = 60000;
const ctx = () => { const s = defaults(); s.scanDays = 30; s.staleDays = 5; return { settings: s, procs: { codex: false, opencode: false, cursor: false, list: [] }, budgetBytes: 1e9 } as any; };

test('没有会话目录：没有发现，不抛错，不盯目录', async () => {
  process.env.DITING_CODEBUDDY_HOME = path.join(fake, '没有');
  const r = await C.default.scan(ctx());
  assert.equal(r.ok, false);
  assert.match(r.tag, /没有发现/);
  assert.deepEqual(C.default.watch?.(), []);
});

test('读到会话：同一套格式，key 用 codebuddy，续接命令是 codebuddy --resume', async () => {
  const cbHome = path.join(fake, 'cb');
  const proj = path.join(cbHome, 'projects', 'Users-x-cli');
  fs.mkdirSync(proj, { recursive: true });
  const now = Date.now();
  const sid = 'bbbbbbbb-1111-2222-3333-444444444444';
  const rec = (ts: number, o: any) => JSON.stringify({ timestamp: String(ts), sessionId: sid, cwd: '/Users/x/cli', ...o });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    rec(now - 10 * MIN, { type: 'message', role: 'user', __codebuddyLocal: {}, content: [{ type: 'input_text', text: '<user_query>跑测试</user_query>' }] }),
    rec(now - 9 * MIN, { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '测试都过了' }] }),
    rec(now - 9 * MIN, { type: 'acp-terminal-state', stopReason: 'end_turn' }),
  ].join('\n') + '\n');
  process.env.DITING_CODEBUDDY_HOME = cbHome;
  const r = await C.default.scan(ctx());
  assert.equal(r.ok, true);
  assert.equal(r.sessions.length, 1);
  const s = r.sessions[0];
  assert.equal(s.key, 'codebuddy:' + sid);
  assert.equal(s.agentLabel, 'CodeBuddy');
  assert.equal(s.title, '跑测试');
  assert.equal(s.state, 'waiting');
  assert.equal(s.cwd, '/Users/x/cli');
  assert.equal(C.default.open?.resume?.(sid), `codebuddy --resume ${sid}`);
  assert.deepEqual(C.default.watch?.().map((w) => w.dir), [path.join(cbHome, 'projects')]);
});

test('认进程：命令行和桌面版算，WorkBuddy 里内嵌的那份不算', () => {
  const re = C.CODEBUDDY_PROC;
  assert.ok(re.test('123 node /usr/local/bin/codebuddy --resume x'));
  assert.ok(re.test('9 /Applications/CodeBuddy CN.app/Contents/MacOS/CodeBuddy'));
  assert.ok(!re.test('5 node /Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy --acp'));
});
