// Orca：已有信源能读的 provider（claude、codex、pi…）只计数不重复列；别的 provider 从最后一轮造会话
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('orca');
const dir = path.join(ROOT, '.tmp', `test-orca-${process.pid}`);
fs.mkdirSync(dir, { recursive: true });
const O = await import('../src/sources/orca.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(dir); });

const MIN = 60000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const s = defaults();
const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
const rec = (id: string, provider: string, extra: any = {}) => ({ schemaVersion: 2, sessionId: id, provider, location: { workspaceId: 'w1::/Users/x/项目' }, createdAt: NOW - 60 * MIN, updatedAt: NOW - 30 * MIN, ...extra });

test('工作目录', () => {
  assert.equal(O.orcaCwd('abc::/Users/x/项目'), '/Users/x/项目');
  assert.equal(O.orcaCwd('folder:abc'), '');
});

test('扫描：覆盖的 provider 不重复列，别的照最后一轮出会话', async () => {
  const db = path.join(dir, 'agent-session-domain.db');
  const rows = [
    rec('c1', 'claude'),
    rec('p1', 'pi', { lastTurn: { state: 'settled', at: NOW - 30 * MIN, outcome: 'success', prompt: '你好', reply: '在呢' } }),
    rec('g1', 'goose', { conversationName: '整理笔记', lastTurn: { state: 'settled', at: NOW - 30 * MIN, outcome: 'success', prompt: '整理一下笔记', reply: '整理好了' } }),
    rec('g2', 'goose', { lastTurn: { state: 'running', at: NOW - 2 * MIN, prompt: '跑测试' }, updatedAt: NOW - 2 * MIN }),
    rec('g3', 'goose'),
  ];
  execFileSync('/usr/bin/sqlite3', [db], { input: 'CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL);\n'
    + rows.map((r) => `insert into agent_session_records values (${q(r.sessionId)}, ${q(JSON.stringify(r))});`).join('\n') });
  const r = await O.scanOrca(s, true, db, NOW);
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by).sort(), ['g1', 'g2']);
  assert.equal(by.g1.state, 'waiting'); assert.equal(by.g1.title, '整理笔记'); assert.equal(by.g1.cwd, '/Users/x/项目');
  assert.deepEqual(by.g1.agg.lastTexts, ['整理好了']); assert.equal(by.g1.agentLabel, 'Orca · goose');
  assert.equal(by.g2.state, 'running');
  assert.match(r.note || '', /Claude Code 1 个.*Pi 1 个/);
});

test('没有库：没有发现', async () => {
  assert.match((await O.scanOrca(s, false, path.join(dir, '不存在.db'), NOW)).tag, /没有发现/);
});
