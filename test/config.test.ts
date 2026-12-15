// 设置、状态和"只写自己目录"这条底线
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHome, dropHome, ROOT } from './_home.ts';

const home = makeHome('config', null); // 先不放设置文件
const outside = path.join(ROOT, '.tmp', `test-outside-${process.pid}`);
fs.mkdirSync(outside, { recursive: true });
const C = await import('../src/config.ts');
after(() => { dropHome(home); dropHome(outside); });

test('merge：类型对不上的保留原值，不认 __proto__', () => {
  const base = { n: 3, s: 'a', b: true, list: ['x'], o: { k: 1 } };
  assert.deepEqual(C.merge(base, { n: 'abc', s: 5, b: 'yes', list: 'x', o: 'str' }), base);
  assert.deepEqual(C.merge(base, { n: '7', s: 'z', b: false, list: ['y'], o: { k: 2, extra: 1 } }), { n: 7, s: 'z', b: false, list: ['y'], o: { k: 2, extra: 1 } });
  const out: any = C.merge(base, JSON.parse('{"__proto__":{"polluted":1}}'));
  assert.equal(out.polluted, undefined);
  assert.equal(({} as any).polluted, undefined);
  assert.equal(C.merge(base, null), base);
});

test('normTime：补零，写错的用原值', () => {
  assert.equal(C.normTime('8:30', '09:00'), '08:30');
  assert.equal(C.normTime('20：05', '09:00'), '20:05');
  assert.equal(C.normTime('25:00', '09:00'), '09:00');
  assert.equal(C.normTime('晚上', '09:00'), '09:00');
  assert.equal(C.normTime(null, '09:00'), '09:00');
});

test('没有设置文件：建一个，带口令；再读口令不变', () => {
  const s = C.loadSettings();
  assert.ok(s.token.length >= 8);
  const onDisk = JSON.parse(fs.readFileSync(C.SETTINGS_FILE, 'utf8'));
  assert.equal(onDisk.token, s.token);
  assert.equal(C.loadSettings().token, s.token);
});

test('patchSettings：数字夹到范围里，乱传的类型不生效', () => {
  const before = C.loadSettings();
  const s = C.patchSettings({ wipLimit: 99, staleDays: -5, scanDays: 'abc', dailyReview: '7:05', ignorePaths: 'oops', sources: 'no', lan: 'yes', push: { daily: 'x', enabled: 1 }, feishu: { chats: [1, 'oc_a', ''], readMarksRead: 'maybe' } });
  assert.equal(s.wipLimit, 9);
  assert.equal(s.staleDays, 1);
  assert.equal(s.scanDays, before.scanDays);
  assert.equal(s.dailyReview, '07:05');
  assert.deepEqual(s.ignorePaths, before.ignorePaths);
  assert.equal(typeof s.sources, 'object');
  assert.equal(s.lan, before.lan);
  assert.equal(s.push.daily, before.push.daily);
  assert.equal(s.push.enabled, false);
  assert.deepEqual(s.feishu.chats, ['oc_a']);
  assert.equal(s.feishu.readMarksRead, 'unknown');
});

test('设置文件只写了端口：口令要存回文件', async () => {
  const dir = path.join(ROOT, '.tmp', `test-home-config2-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '设置.json'), '{"port": 4999, "lan": false}');
  const old = process.env.DITING_HOME; process.env.DITING_HOME = dir;
  try {
    const C2 = await import('../src/config.ts?token');
    const s = C2.loadSettings();
    assert.equal(s.port, 4999);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '设置.json'), 'utf8')).token, s.token);
  } finally { process.env.DITING_HOME = old; dropHome(dir); }
});

test('设置文件写坏了：不拿默认值盖掉它，留备份', async () => {
  const dir = path.join(ROOT, '.tmp', `test-home-config3-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const broken = '{"port": 4998, "token": "keep-me-please",';
  fs.writeFileSync(path.join(dir, '设置.json'), broken);
  fs.writeFileSync(path.join(dir, '状态.json'), '[1,2');
  const old = process.env.DITING_HOME; process.env.DITING_HOME = dir;
  const err = console.error; console.error = () => {};
  try {
    const C3 = await import('../src/config.ts?broken');
    const s = C3.loadSettings();
    assert.equal(s.port, 4517); // 这一轮按默认值跑
    assert.equal(fs.readFileSync(path.join(dir, '设置.json'), 'utf8'), broken);
    assert.equal(fs.readFileSync(path.join(dir, '设置.json.读不懂的备份'), 'utf8'), broken);
    const st = C3.loadState();
    assert.deepEqual(st.acks, {});
    assert.equal(fs.readFileSync(path.join(dir, '状态.json.读不懂的备份'), 'utf8'), '[1,2');
  } finally { console.error = err; process.env.DITING_HOME = old; dropHome(dir); }
});

test('状态文件里某一项类型不对：那一项重建，其他保留', async () => {
  const dir = path.join(ROOT, '.tmp', `test-home-config4-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '状态.json'), JSON.stringify({ acks: { a: 1 }, snooze: null, review: 'x', cursors: [1] }));
  const old = process.env.DITING_HOME; process.env.DITING_HOME = dir;
  try {
    const C4 = await import('../src/config.ts?state');
    const st = C4.loadState();
    assert.deepEqual(st.acks, { a: 1 });
    assert.deepEqual(st.snooze, {}); assert.deepEqual(st.review, {}); assert.deepEqual(st.cursors, {});
  } finally { process.env.DITING_HOME = old; dropHome(dir); }
});

test('assertWritable：.. 、相对路径、别的目录、同名前缀都不行', () => {
  assert.doesNotThrow(() => C.assertWritable(path.join(home, '项目', '中文 名字.md')));
  assert.doesNotThrow(() => C.assertWritable(home));
  assert.throws(() => C.assertWritable(path.join(home, '..', 'x.md')));
  assert.throws(() => C.assertWritable(home + '/项目/../../x.md'));
  assert.throws(() => C.assertWritable(home + '-别的/x.md'));
  assert.throws(() => C.assertWritable('相对/x.md'));
  assert.throws(() => C.assertWritable(''));
  assert.throws(() => C.assertWritable(home + '/a\0b'));
  assert.throws(() => C.assertWritable(path.join(process.env.HOME || '/Users/x', '.claude', 'settings.json')));
  assert.throws(() => C.assertWritable(path.join(process.env.HOME || '/Users/x', '.codex', 'hooks.json')));
  assert.throws(() => C.assertWritable(undefined as any));
});

test('assertWritable：目录是指向外面的符号链接也不行', () => {
  const link = path.join(home, '链接出去');
  fs.symlinkSync(outside, link);
  assert.equal(C.isInsideData(path.join(link, 'x.md')), false);
  assert.throws(() => C.writeAtomic(path.join(link, 'x.md'), 'no'));
  assert.throws(() => C.writeAtomic(path.join(link, '新目录', 'x.md'), 'no'));
  assert.deepEqual(fs.readdirSync(outside), []);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'k');
  assert.equal(C.removeOwned(path.join(link, 'keep.txt')), false);
  assert.ok(fs.existsSync(path.join(outside, 'keep.txt')));
  fs.rmSync(path.join(outside, 'keep.txt')); fs.unlinkSync(link);
});

test('writeAtomic：写进去，不留临时文件；removeOwned 不删目录本身和外面的', () => {
  const f = path.join(home, '计划', '一件事.md');
  C.writeAtomic(f, '内容');
  C.writeAtomic(f, '内容二');
  assert.equal(fs.readFileSync(f, 'utf8'), '内容二');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['一件事.md']);
  assert.equal(C.removeOwned(home), false);
  assert.equal(C.removeOwned(path.join(outside, 'x')), false);
  assert.equal(C.removeOwned(f), true);
  assert.equal(fs.existsSync(f), false);
});

test('expandHome 只展开 ~ 和 ~/ 开头的', () => {
  assert.equal(C.expandHome('~'), C.HOME);
  assert.equal(C.expandHome('~/a'), path.join(C.HOME, 'a'));
  assert.equal(C.expandHome('~user/a'), '~user/a');
  assert.equal(C.expandHome('/abs/~'), '/abs/~');
});
