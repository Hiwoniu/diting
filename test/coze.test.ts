// 扣子：本地读不到对话，只靠通知（C 档）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import coze, { scanCoze } from '../src/sources/coze.ts';

test('没装也没数据：没有发现', () => {
  const r = scanCoze(['/nope/a'], ['/nope/b.app']);
  assert.equal(r.ok, false); assert.match(r.tag, /没有发现/);
});

test('有数据目录：接上、不产出会话，没找到程序时说一声', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'diting-coze-'));
  const r = scanCoze([d], ['/nope/b.app']);
  assert.equal(r.ok, true); assert.deepEqual(r.sessions, []); assert.match(r.note || '', /没找到扣子/);
  const app = path.join(d, '扣子.app'); fs.mkdirSync(app);
  assert.equal(scanCoze([d], [app]).note, undefined);
});

test('声明为只靠通知', () => {
  assert.equal(coze.notice?.only, true);
  assert.ok(coze.notice?.bundles.includes('cn.coze.desktop'));
  assert.ok(coze.notice?.names.includes('扣子') && coze.notice?.names.includes('Coze'));
});
