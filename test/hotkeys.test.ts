// 全局快捷键：写法整理、不能用的组合、重复检查、老设置迁移
import test from 'node:test';
import assert from 'node:assert/strict';
import { normHotkey, mergeHotkeys, normHotkeys, HOTKEY_DEFAULTS } from '../src/hotkeys.ts';

test('写法整理成标准顺序和小写', () => {
  assert.equal(normHotkey('Shift+Cmd+K'), 'shift+cmd+k');
  assert.equal(normHotkey('option+control+Space'), 'ctrl+alt+space');
  assert.equal(normHotkey('cmd+enter'), 'cmd+return');
  assert.equal(normHotkey('F5'), 'f5');
  assert.equal(normHotkey(''), '');
});

test('不能用的：只有 Shift、没修饰键、两个键、不认识的键', () => {
  assert.equal(normHotkey('shift+a'), null);
  assert.equal(normHotkey('a'), null);
  assert.equal(normHotkey('cmd+a+b'), null);
  assert.equal(normHotkey('cmd+esc'), null);
  assert.equal(normHotkey('cmd+'), null);
  assert.equal(normHotkey(42), null);
});

test('合并：只改其中一个，别的不动；重复的拒收', () => {
  const r = mergeHotkeys(HOTKEY_DEFAULTS, { search: 'shift+cmd+f' });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.hotkeys, { ...HOTKEY_DEFAULTS, search: 'shift+cmd+f' });
  const dup = mergeHotkeys(HOTKEY_DEFAULTS, { float: 'alt+ctrl+space' });
  assert.equal(dup.ok, false);
  const bad = mergeHotkeys(HOTKEY_DEFAULTS, { main: 'shift+m' });
  assert.equal(bad.ok, false);
  const off = mergeHotkeys(HOTKEY_DEFAULTS, { capture: '' });
  assert.ok(off.ok && off.hotkeys.capture === '');
});

test('老设置只有 hotkey：挪进 capture；文件里的乱值退回默认、重复的后者让掉', () => {
  assert.equal(normHotkeys(undefined, 'cmd+shift+j').capture, 'shift+cmd+j');
  assert.equal(normHotkeys({ float: 'shift+x' }, '').float, '');
  const n = normHotkeys({ capture: 'cmd+k', main: 'cmd+k' }, '');
  assert.equal(n.capture, 'cmd+k');
  assert.equal(n.main, '');
});
