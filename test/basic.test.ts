// 不碰真实数据的基础测试：node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { clip, dayKey, fmtDur, fmtMoney, hash, parseJsonLoose, DAY } from '../src/util.ts';
import { periodOf } from '../src/review.ts';
import { DATA, assertWritable } from '../src/config.ts';

test('clip 截断并保留短文本', () => {
  assert.equal(clip('abc', 10), 'abc');
  assert.ok(clip('一二三四五六七八九十', 5).length <= 6);
  assert.equal(clip(null, 5), '');
});

test('dayKey 用本地日期', () => {
  const d = new Date(2026, 10, 30, 23, 59);
  assert.equal(dayKey(d), '2026-11-30');
});

test('fmtDur 和 fmtMoney 给人读', () => {
  assert.match(fmtDur(90 * 1000), /分/);
  assert.match(fmtDur(3 * DAY), /天/);
  assert.match(fmtMoney(12.345), /^\$/);
});

test('hash 稳定', () => { assert.equal(hash('a'), hash('a')); assert.notEqual(hash('a'), hash('b')); });

test('parseJsonLoose 能从带围栏的回答里取出 JSON', () => {
  assert.deepEqual(parseJsonLoose('好的：\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('[1,2]'), [1, 2]);
});

test('回顾周期：每日看昨天，每周看上周', () => {
  const now = new Date(2026, 10, 30, 12).getTime(); // 周一
  const d = periodOf('daily', now);
  assert.equal(d.label, '2026-11-29');
  assert.equal(d.to - d.from, DAY);
  const w = periodOf('weekly', now);
  assert.equal(w.to - w.from, 7 * DAY);
  const m = periodOf('monthly', now);
  assert.equal(m.label, '2026-10');
});

test('只允许写数据目录和项目目录', () => {
  assert.doesNotThrow(() => assertWritable(DATA + '/项目/x.md'));
  assert.throws(() => assertWritable(process.env.HOME + '/.claude/settings.json'));
  assert.throws(() => assertWritable('/tmp/x'));
});
