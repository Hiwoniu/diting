// "去处理"要直接跳到那条对话，而不只是把程序调到前面
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { axJump, claudeDesktopId, sessionLink } from '../src/projects.ts';

function fakeDesktop() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diting-ccd-'));
  const sub = path.join(dir, 'acct', 'org');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'local_aaa-111.json'), JSON.stringify({ sessionId: 'local_aaa-111', cliSessionId: 'cli-1', isArchived: false }));
  fs.writeFileSync(path.join(sub, 'local_bbb-222.json'), JSON.stringify({ sessionId: 'local_bbb-222', cliSessionId: 'cli-2', isArchived: true }));
  fs.writeFileSync(path.join(sub, 'local_bad.json'), '不是 JSON');
  fs.writeFileSync(path.join(sub, 'scheduled-tasks.json'), JSON.stringify({ sessionId: 'local_x', cliSessionId: 'cli-3' }));
  return dir;
}

test('Claude 桌面版：命令行编号换成桌面版编号', () => {
  const dir = fakeDesktop();
  assert.equal(claudeDesktopId('cli-1', dir), 'local_aaa-111');
  assert.equal(claudeDesktopId('cli-2', dir), '', '归档了的不跳');
  assert.equal(claudeDesktopId('cli-3', dir), '', '只认 local_*.json');
  assert.equal(claudeDesktopId('nope', dir), '');
});

test('各家的跳转链接', () => {
  const ids: Record<string, string> = { 'cli-1': 'local_aaa-111' };
  const look = (id: string) => ids[id] || '';
  assert.equal(sessionLink({ agent: 'claude', agentLabel: 'Claude Code', id: 'cli-1' }, look), 'claude://code/continue?session=local_aaa-111');
  assert.equal(sessionLink({ agent: 'claude', agentLabel: 'Claude Code', id: 'cli-9' }, look), '', '找不到桌面版编号就不给链接，退回调起程序或命令');
  assert.equal(sessionLink({ agent: 'codex', agentLabel: 'ChatGPT', id: '01a22813-b267-7d12' }, look), 'codex://threads/01a22813-b267-7d12');
  assert.equal(sessionLink({ agent: 'codex', agentLabel: 'Codex', id: 'abc' }, look), '', '命令行 Codex 用续接命令');
  assert.equal(sessionLink({ agent: 'codex', agentLabel: 'ChatGPT', id: 'a b;rm' }, look), '', '编号带怪字符不拼进链接');
  assert.equal(sessionLink({ agent: 'antigravity', agentLabel: 'Antigravity', id: 'x' }, look), '', 'Antigravity 没有打开某条对话的链接');
});

// Antigravity 没有链接，靠谛听.app 里的 diting-ax 按左侧栏那条对话；这里用假的小工具代替，只看参数和退出码
test('Antigravity 借辅助功能小工具跳到那条对话', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diting-ax-'));
  const log = path.join(dir, 'args');
  const fake = (code: number) => {
    const f = path.join(dir, `ax${code}`);
    fs.writeFileSync(f, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nexit ${code}\n`, { mode: 0o755 });
    return f;
  };
  assert.equal(await axJump('com.google.antigravity', '4f90334c-a110', 'Using Cua-Driver', fake(0)), 'jumped');
  const args = fs.readFileSync(log, 'utf8').split('\n');
  assert.ok(args.includes('/c/4f90334c-a110'), '按编号找');
  assert.ok(args.includes('Using Cua-Driver'), '编号对不上时按标题找');
  assert.equal(await axJump('com.google.antigravity', 'x', 't', fake(2)), 'noperm');
  assert.equal(await axJump('com.google.antigravity', 'x', 't', fake(4)), 'missing');
  await axJump('com.google.antigravity', 'a b;rm', 't', fake(4));
  assert.ok(!fs.readFileSync(log, 'utf8').includes('--url-suffix'), '编号带怪字符不拼进地址');
  assert.equal(await axJump('com.google.antigravity', 'x', 't', path.join(dir, 'none')), 'nohelper');
});
