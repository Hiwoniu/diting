// Kiro：读 sessions/<哈希>/sess_*/session.json + messages.jsonl；增量读、状态判断、空会话略过
import { makeHome, dropHome } from './_home.ts';
const HOME = makeHome('kiro');
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaults } from '../src/config.ts';
import { scanKiro, refreshKiro, kiroSession } from '../src/sources/kiro.ts';

after(() => dropHome(HOME));
const NOW = Date.parse('2026-12-05T10:00:00Z');
const iso = (minAgo: number) => new Date(NOW - minAgo * 60000).toISOString();
const row = (minAgo: number, payload: any, i = Math.random()) => JSON.stringify({ id: 'm' + i, timestamp: iso(minAgo), payload }) + '\n';

function mkSession(home: string, id: string, meta: any, lines: string[]) {
  const dir = path.join(home, 'sessions', 'abcd1234', 'sess_' + id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ id: 'sess_' + id, title: 'New Session', agentMode: 'vibe', workspacePaths: ['/tmp/proj-' + id], createdAt: iso(60), lastModifiedAt: iso(1), ...meta }));
  if (lines.length) fs.writeFileSync(path.join(dir, 'messages.jsonl'), lines.join(''));
  return dir;
}

test('Kiro：轮次结束算等你，没结束且 Kiro 在跑算在跑，空会话和子会话略过', async () => {
  const home = path.join(HOME, 'k1');
  const s = defaults();
  mkSession(home, 'done', { title: '修登录页' }, [
    row(30, { type: 'turn_start' }), row(30, { type: 'user', content: '把登录页的按钮改圆一点', source: 'chat' }),
    row(29, { type: 'assistant', content: '想一想', operationType: 'Reasoning' }),
    row(28, { type: 'tool_call', toolCallId: 't1', toolName: 'fsWrite', title: '改 login.css', status: 'executing', kind: 'edit', filePath: '/tmp/proj-done/login.css', args: {} }),
    row(28, { type: 'tool_call', toolCallId: 't1', toolName: 'fsWrite', status: 'completed', args: {} }),
    row(27, { type: 'tool_result', toolCallId: 't1', content: 'ok', success: true }),
    row(26, { type: 'assistant', content: '改好了，圆角 8px', operationType: 'Say' }),
    row(26, { type: 'turn_end', stopReason: 'end_turn' }),
  ]);
  mkSession(home, 'busy', {}, [
    row(3, { type: 'turn_start' }), row(3, { type: 'user', content: '跑一下测试', source: 'chat' }),
    row(1, { type: 'tool_call', toolCallId: 't2', toolName: 'executeBash', status: 'executing', args: {} }),
  ]);
  mkSession(home, 'ask', {}, [
    row(10, { type: 'turn_start' }), row(10, { type: 'user', content: '删掉旧目录', source: 'chat' }),
    row(9, { type: 'tool_call', toolCallId: 't3', toolName: 'executeBash', title: 'rm -r old', status: 'awaiting_approval', args: {} }),
  ]);
  mkSession(home, 'empty', {}, []);
  mkSession(home, 'child', { parentSessionId: 'sess_done' }, [row(5, { type: 'user', content: '子任务' })]);
  const r = await scanKiro(s, { home, running: true, now: NOW, cache: false });
  assert.equal(r.found, true);
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by).sort(), ['sess_ask', 'sess_busy', 'sess_done']);
  const d = by.sess_done;
  assert.equal(d.state, 'waiting');
  assert.equal(d.title, '修登录页');
  assert.equal(d.cwd, '/tmp/proj-done');
  assert.equal(d.agg.lastStop, 'end_turn');
  assert.deepEqual(d.agg.lastTexts, ['改好了，圆角 8px']);
  assert.deepEqual(d.agg.files, ['/tmp/proj-done/login.css']);
  assert.equal(d.agg.tools, 1);
  assert.equal(by.sess_busy.state, 'running');
  assert.equal(by.sess_busy.title, '跑一下测试'); // 标题是 New Session 时用第一句话
  assert.equal(by.sess_ask.state, 'waiting');
  assert.match(by.sess_ask.hint, /等你批准/);
  // Kiro 没在跑：没结束的那一轮不算在跑
  const r2 = await scanKiro(s, { home, running: false, now: NOW, cache: false });
  assert.equal(r2.sessions.find((x) => x.id === 'sess_busy')!.state, 'closed');
});

test('Kiro：增量读只并新增的行；超过 staleDays 算关了；没有目录返回 found=false', async () => {
  const home = path.join(HOME, 'k2');
  const s = defaults();
  const dir = mkSession(home, 'inc', { title: '增量' }, [row(20, { type: 'turn_start' }), row(20, { type: 'user', content: '第一句', source: 'chat' })]);
  let kf = refreshKiro(dir, undefined)!;
  assert.equal(kf.agg.prompts, 1);
  assert.equal(kf.openTurn, true);
  const off = kf.offset;
  fs.appendFileSync(path.join(dir, 'messages.jsonl'), row(19, { type: 'assistant', content: '回答', operationType: 'Say' }) + row(19, { type: 'turn_end', stopReason: 'cancelled' }) + '{"id":"half');
  kf = refreshKiro(dir, kf)!;
  assert.ok(kf.offset > off);
  assert.equal(kf.agg.prompts, 1);
  assert.equal(kf.openTurn, false);
  const se = kiroSession(dir, kf, s, false, NOW)!;
  assert.equal(se.state, 'waiting');
  assert.match(se.hint, /中断/);
  assert.equal(kiroSession(dir, kf, s, false, NOW + (s.staleDays + 1) * 86400000)?.state ?? 'closed', 'closed');
  const none = await scanKiro(s, { home: path.join(HOME, 'nope'), running: false, now: NOW, cache: false });
  assert.equal(none.found, false);
});
