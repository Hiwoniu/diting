// Claude Code 扫描测试：重点验证进程登记不会因分支/侧边会话共享历史 sessionId 而被重复认领。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome } from './_home.ts';

const home = makeHome('claude');
const { SRC } = await import('../src/config.ts');
const { scanClaude } = await import('../src/sources/claude.ts');

const origProjects = SRC.claudeProjects;
const origSessions = SRC.claudeSessions;

function setupFixture(name: string) {
  const root = path.join(home, 'fixture-' + name);
  const projects = path.join(root, 'projects', '-Users-test-proj');
  const sessions = path.join(root, 'sessions');
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(sessions, { recursive: true });
  SRC.claudeProjects = path.join(root, 'projects');
  SRC.claudeSessions = sessions;
  return { projects, sessions };
}

function writeJsonl(file: string, lines: any[], mtimeMs: number) {
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const t = new Date(mtimeMs);
  fs.utimesSync(file, t, t);
}

test.after(() => {
  SRC.claudeProjects = origProjects;
  SRC.claudeSessions = origSessions;
  dropHome(home);
});

test('分支/侧边会话包含父 sessionId 时，不重复认领同一个运行中进程', () => {
  const { projects, sessions } = setupFixture('fork-no-dup');
  const now = Date.now();
  const oldTs = now - 15 * 3600 * 1000;
  const mainSid = 'c086ffcb-29ed-46ac-ac7c-2b2073f74675';
  const sideSid = '204cd6af-f2a1-488d-a96e-1105da72e499';

  writeJsonl(path.join(projects, `${mainSid}.jsonl`), [
    { type: 'custom-title', customTitle: 'GPT-6 Astra解压捏捏网页', sessionId: mainSid },
    { type: 'user', sessionId: mainSid, cwd: '/Users/test/soft-fruit', timestamp: new Date(now - 60_000).toISOString(), message: { content: '帮我改一下页面' } },
  ], now - 5_000);

  writeJsonl(path.join(projects, `${sideSid}.jsonl`), [
    { type: 'custom-title', customTitle: '侧边对话', sessionId: sideSid },
    { type: 'user', sessionId: mainSid, cwd: '/Users/test/soft-fruit', timestamp: new Date(oldTs).toISOString(), message: { content: '主会话历史消息' } },
    { type: 'user', sessionId: sideSid, cwd: '/Users/test/soft-fruit', timestamp: new Date(oldTs + 1000).toISOString(), message: { content: '侧边问一句' } },
    { type: 'assistant', sessionId: sideSid, timestamp: new Date(oldTs + 2000).toISOString(), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '好了' }] } },
  ], oldTs + 2000);

  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({
    pid: process.pid,
    sessionId: mainSid,
    cwd: '/Users/test/soft-fruit',
    status: 'busy',
    name: 'GPT-6 Astra解压捏捏网页',
    statusUpdatedAt: now - 30_000,
  }));

  const res = scanClaude(30);
  const running = res.sessions.filter((s) => s.state === 'running');
  assert.equal(running.length, 1);
  assert.equal(running[0].id, mainSid);
  assert.equal(running[0].title, 'GPT-6 Astra解压捏捏网页');

  const side = res.sessions.find((s) => s.id === sideSid);
  assert.ok(side);
  assert.equal(side.state, 'closed');
  assert.equal(side.title, '侧边对话');
  assert.equal(side.pid, undefined);
});

test('即使分支文件 mtime 更新，也优先由文件名精确匹配的主会话认领进程', () => {
  const { projects, sessions } = setupFixture('exact-first');
  const now = Date.now();
  const mainSid = '11111111-1111-4111-8111-111111111111';
  const sideSid = '22222222-2222-4222-8222-222222222222';

  writeJsonl(path.join(projects, `${mainSid}.jsonl`), [
    { type: 'user', sessionId: mainSid, cwd: '/Users/test/proj', timestamp: new Date(now - 300_000).toISOString(), message: { content: '主任务' } },
  ], now - 300_000);

  writeJsonl(path.join(projects, `${sideSid}.jsonl`), [
    { type: 'custom-title', customTitle: '侧边问询', sessionId: sideSid },
    { type: 'user', sessionId: mainSid, cwd: '/Users/test/proj', timestamp: new Date(now - 200_000).toISOString(), message: { content: '继承的历史' } },
    { type: 'assistant', sessionId: sideSid, timestamp: new Date(now - 180_000).toISOString(), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '答复' }] } },
  ], now - 180_000); // 比 mainSid 更新

  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({
    pid: process.pid,
    sessionId: mainSid,
    cwd: '/Users/test/proj',
    status: 'busy',
    name: '主任务',
    statusUpdatedAt: now - 300_000,
  }));

  const res = scanClaude(30);
  const main = res.sessions.find((s) => s.id === mainSid);
  const side = res.sessions.find((s) => s.id === sideSid);
  assert.equal(main?.state, 'running');
  assert.equal(main?.pid, process.pid);
  assert.equal(side?.state, 'closed');
  assert.equal(side?.pid, undefined);
});

test('没有精确文件名匹配时，仍可通过 agg.sessionIds 兜底认领未分配的进程', () => {
  const { projects, sessions } = setupFixture('fallback-ok');
  const now = Date.now();
  const activeSid = '33333333-3333-4333-8333-333333333333';
  const fileSid = '44444444-4444-4444-8444-444444444444';

  writeJsonl(path.join(projects, `${fileSid}.jsonl`), [
    { type: 'user', sessionId: activeSid, cwd: '/Users/test/proj', timestamp: new Date(now - 10_000).toISOString(), message: { content: '继续干活' } },
  ], now - 10_000);

  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({
    pid: process.pid,
    sessionId: activeSid,
    cwd: '/Users/test/proj',
    status: 'busy',
    name: '续跑任务',
    statusUpdatedAt: now - 10_000,
  }));

  const res = scanClaude(30);
  assert.equal(res.sessions.length, 1);
  assert.equal(res.sessions[0].id, fileSid);
  assert.equal(res.sessions[0].state, 'running');
  assert.equal(res.sessions[0].title, '续跑任务');
  assert.equal(res.sessions[0].pid, process.pid);
});
