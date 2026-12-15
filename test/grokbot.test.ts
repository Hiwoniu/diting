// Grok Bot：base32 文件名解码；侧栏列表 + 对话副本 → 会话；等你选择 / 未读 / 在跑 / 过期；移除的 bot 不列
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('grokbot');
const dir = path.join(ROOT, '.tmp', `test-grok-${process.pid}`);
fs.mkdirSync(dir, { recursive: true });
const G = await import('../src/sources/grokbot.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(dir); });

const MIN = 60000, DAY = 86400000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const s = defaults();
const ACC = 'google-oauth2%7Cuser_TEST';
const blob = (key: string, value: any) => fs.writeFileSync(path.join(dir, G.b32encode(key) + '.blob'), JSON.stringify({ schemaVersion: 1, value }));
const user = (seq: number, ts: number, text: string) => ({ kind: 'message', id: 'u' + seq, role: 'user', content: text, timestampMs: ts, seq });
const say = (seq: number, ts: number, message: any, extra: any = {}) => ({ kind: 'send-message', id: 's' + seq, message, timestampMs: ts, seq, ...extra });

test('base32 编解码来回一致', () => {
  const k = `sand.client.slice.account.${ACC}.roster.last-roster`;
  assert.equal(G.b32decode(G.b32encode(k)), k);
});

test('扫描：列表和副本合成会话，状态和提示', () => {
  blob(`sand.client.slice.account.${ACC}.roster.last-roster`, { rows: [
    { id: 'bot-a', name: '天气助手', createdAt: NOW - 3 * DAY, lastActivityAt: NOW - 20 * MIN, unreadCount: 2, hasUnread: true },
    { id: 'bot-b', name: '选项助手', createdAt: NOW - 3 * DAY, lastActivityAt: NOW - 40 * MIN },
    { id: 'bot-c', name: '在忙的', createdAt: NOW - 3 * DAY, lastActivityAt: NOW - 2 * MIN },
    { id: 'bot-d', name: '老的', createdAt: NOW - 20 * DAY, lastActivityAt: NOW - 9 * DAY },
    { id: 'bot-e', name: '删掉的', lastActivityAt: NOW - MIN, isRemovedFromSidebar: true },
  ] });
  blob(`sand.client.slice.account.${ACC}.transcript.replicas.bot-a`, { entries: [
    user(1, NOW - 30 * MIN, '明天会下雨吗'), say(2, NOW - 29 * MIN, { type: 'text', content: '明天多云，不下雨。' }),
  ] });
  blob(`sand.client.slice.account.${ACC}.transcript.replicas.bot-b`, { entries: [
    user(1, NOW - 50 * MIN, '帮我挑一个方案'), say(2, NOW - 40 * MIN, { type: 'widget', widget: { prompt: '选哪个方案', options: [] } }),
  ] });
  blob(`sand.client.slice.account.${ACC}.transcript.replicas.bot-c`, { entries: [user(1, NOW - 2 * MIN, '查一下快递')] });
  const r = G.scanGrok(s, true, dir, NOW);
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.equal(by['bot-a'].state, 'waiting'); assert.equal(by['bot-a'].title, '天气助手');
  assert.equal(by['bot-a'].agg.lastPrompt, '明天会下雨吗'); assert.deepEqual(by['bot-a'].agg.lastTexts, ['明天多云，不下雨。']);
  assert.match(by['bot-a'].hint, /2 条新消息/);
  assert.equal(by['bot-b'].state, 'waiting'); assert.match(by['bot-b'].hint, /等你选择：选哪个方案/);
  assert.equal(by['bot-c'].state, 'running');
  assert.equal(by['bot-d'].state, 'closed');
  assert.equal(by['bot-e'], undefined);
  // 程序没开：最后一句是人说的也不算在跑
  const c = G.scanGrok(s, false, dir, NOW).sessions.find((x) => x.id === 'bot-c')!;
  assert.equal(c.state, 'waiting'); assert.match(c.hint, /还没看到回复/);
});

test('副本比列表旧：用列表里的最后一句补上', () => {
  const se = G.grokSession({ id: 'x', name: '旧副本', lastActivityAt: NOW - 5 * MIN, lastEntry: { kind: 'text', text: '新的一句' } },
    [user(1, NOW - 60 * MIN, '你好'), say(2, NOW - 59 * MIN, { type: 'text', content: '你好呀' })], s, false, '', NOW)!;
  assert.equal(se.lastTs, NOW - 5 * MIN); assert.deepEqual(se.agg.lastTexts.at(-1), '新的一句');
});

test('没有目录：没有发现', () => {
  assert.match(G.scanGrok(s, false, path.join(dir, '不存在'), NOW).tag, /没有发现/);
});
