// Gemini：桌面版是 C 档（notice.only）；Gemini CLI 的会话记录 → 会话，斜杠命令不算人话，等你批准、在跑、收尾
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('gemini');
const gh = path.join(ROOT, '.tmp', `test-gemini-${process.pid}`);
const Gm = await import('../src/sources/gemini.ts');
const { defaults } = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(gh); });

const MIN = 60000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const s = defaults();
const iso = (ms: number) => new Date(NOW - ms).toISOString();
function chat(proj: string, id: string, messages: any[], mtimeAgo: number, root?: string) {
  const d = path.join(gh, 'tmp', proj, 'chats');
  fs.mkdirSync(d, { recursive: true });
  if (root) fs.writeFileSync(path.join(gh, 'tmp', proj, '.project_root'), root);
  const f = path.join(d, `session-2026-12-04-${id}.json`);
  fs.writeFileSync(f, JSON.stringify({ sessionId: id, projectHash: proj, startTime: iso(60 * MIN), lastUpdated: messages.at(-1)?.timestamp, messages }));
  fs.utimesSync(f, (NOW - mtimeAgo) / 1000, (NOW - mtimeAgo) / 1000);
}

test('桌面版声明为只靠通知', () => {
  assert.equal(Gm.default.notice?.only, true);
  assert.ok(Gm.default.notice?.bundles.includes('com.google.GeminiMacOS'));
});

test('解析：斜杠命令不算、工具改过的文件、收尾', () => {
  const gc = Gm.parseGeminiChat({ sessionId: 'x', messages: [
    { type: 'user', content: '/stats', timestamp: iso(50 * MIN) },
    { type: 'user', content: [{ text: '把 README 翻成中文' }], timestamp: iso(40 * MIN) },
    { type: 'gemini', content: '', timestamp: iso(39 * MIN), toolCalls: [{ name: 'write_file', args: { file_path: '/p/README.md' }, status: 'success' }] },
    { type: 'gemini', content: '翻好了。', timestamp: iso(38 * MIN) },
  ] });
  assert.equal(gc.agg.prompts, 1); assert.equal(gc.agg.firstPrompt, '把 README 翻成中文');
  assert.deepEqual(gc.agg.files, ['/p/README.md']); assert.deepEqual(gc.agg.lastTexts, ['翻好了。']);
  assert.equal(gc.openTurn, false); assert.equal(gc.agg.lastStop, 'end_turn');
});

test('扫描：等你、等你批准、在跑', () => {
  chat('h1', 'aaa', [{ type: 'user', content: '解释这段代码', timestamp: iso(30 * MIN) }, { type: 'gemini', content: '这段代码做了三件事。', timestamp: iso(29 * MIN) }], 29 * MIN, '/Users/x/项目');
  chat('h2', 'bbb', [{ type: 'user', content: '删掉临时文件', timestamp: iso(5 * MIN) }, { type: 'gemini', content: '', timestamp: iso(4 * MIN), toolCalls: [{ name: 'run_shell_command', status: 'awaiting_approval' }] }], 4 * MIN);
  chat('h3', 'ccc', [{ type: 'user', content: '跑一下测试', timestamp: iso(MIN) }], MIN);
  const r = Gm.scanGeminiCli(s, true, gh, NOW);
  assert.equal(r.found, true);
  const by = Object.fromEntries(r.sessions.map((x) => [x.id, x]));
  assert.equal(by.aaa.state, 'waiting'); assert.equal(by.aaa.cwd, '/Users/x/项目'); assert.equal(by.aaa.agentLabel, 'Gemini CLI');
  assert.equal(by.bbb.state, 'waiting'); assert.match(by.bbb.hint, /等你批准/);
  assert.equal(by.ccc.state, 'running'); assert.equal(by.ccc.cwd, Gm.GEMINI_CLI_ROOT);
});

test('没有 tmp 目录：found 为 false，不抛错', () => {
  assert.equal(Gm.scanGeminiCli(s, false, path.join(gh, '不存在'), NOW).found, false);
});
