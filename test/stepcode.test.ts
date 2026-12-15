// StepCode：会话格式同 Pi，桌面应用说完了就算等你，不看进程
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('stepcode');
after(() => dropHome(home));
const dir = path.join(home, 'sessions');
process.env.DITING_STEPCODE_SESSIONS = dir;
const S = (await import('../src/sources/stepcode.ts')).default;
const { defaults } = await import('../src/config.ts');
const ctx = () => ({ settings: defaults(), procs: { codex: false, opencode: false, cursor: false, list: [] }, budgetBytes: 1e8 });

test('没有会话目录：没有发现', async () => {
  const r = await S.scan(ctx());
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
});

test('读出会话：程序没开也算等你；notice 和 open 填了', async () => {
  const sub = path.join(dir, '--Users-me-proj--');
  fs.mkdirSync(sub, { recursive: true });
  const t = Date.now() - 30 * 60000;
  const iso = (x: number) => new Date(x).toISOString();
  fs.writeFileSync(path.join(sub, 'x_s1.jsonl'), [
    { type: 'session', version: 3, id: 's1', timestamp: iso(t), cwd: '/Users/me/proj' },
    { type: 'message', id: 'u', parentId: null, timestamp: iso(t + 1000), message: { role: 'user', content: [{ type: 'text', text: '写个脚本' }] } },
    { type: 'message', id: 'b', parentId: 'u', timestamp: iso(t + 2000), message: { role: 'assistant', content: [{ type: 'text', text: '写好了' }], stopReason: 'stop' } },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');
  const r = await S.scan(ctx());
  assert.equal(r.ok, true); assert.equal(r.sessions.length, 1);
  const se = r.sessions[0];
  assert.equal(se.key, 'stepcode:s1'); assert.equal(se.agentLabel, 'StepCode'); assert.equal(se.state, 'waiting'); assert.equal(se.cwd, '/Users/me/proj');
  assert.deepEqual(S.notice?.bundles, ['com.stepfun.stepcode']);
  assert.equal(S.open!.app!(se), 'StepCode');
  assert.equal(S.watch!()[0].dir, dir);
});
