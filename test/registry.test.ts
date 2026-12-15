// 信源注册表：新 Agent 只在注册表里加一项；一个信源出错不能拖垮整轮扫描
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { makeHome, dropHome } from './_home.ts';

// 只开 cursor，别的（包括后接的信源）makeHome 都关掉
const home = makeHome('registry', { sources: { cursor: true } });
after(() => dropHome(home));

const { SOURCES, sourceOf } = await import('../src/sources/registry.ts');
const { defaults, loadSettings, normalize, merge } = await import('../src/config.ts');
const { scan } = await import('../src/sense.ts');

test('注册表：编号不重复，每个都有设置开关', () => {
  const ids = SOURCES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  const keys = Object.keys(defaults().sources);
  for (const id of ids) assert.ok(keys.includes(id), `设置里缺 ${id} 的开关`);
  assert.equal(sourceOf('doubao')?.bodyless, true);
  assert.equal(sourceOf('不存在'), undefined);
});

test('注册表：原有六个在前、顺序不变；后接的信源都登记了，默认开', () => {
  const ids = SOURCES.map((s) => s.id);
  assert.deepEqual(ids.slice(0, 6), ['claude', 'codex', 'opencode', 'cursor', 'antigravity', 'doubao']);
  const later = ['workbuddy', 'codebuddy', 'qoder', 'qwenwork', 'kiro', 'trae', 'doubaowork', 'coze', 'stepcode', 'zcode', 't3code', 'pi', 'openclaw', 'namiwork', 'grokbot', 'orca', 'gemini', 'deepseek', 'gugu'];
  for (const id of later) assert.ok(ids.includes(id), `注册表里缺 ${id}`);
  const d = defaults().sources;
  for (const id of ids) assert.equal(d[id], true, `${id} 默认应该开`);
  // 每个信源都有名字、读法说明，scan 是函数
  for (const s of SOURCES) { assert.ok(s.name && typeof s.reads(defaults()) === 'string' && typeof s.scan === 'function', s.id); }
});

test('设置：文件里没写的新信源补成默认开，乱写的值不留；测试目录里所有信源都关着', () => {
  const s = normalize(merge(defaults(), { sources: { gugu: false, claude: 'yes', 随便: 1, 自定义: true } }));
  assert.equal(s.sources.gugu, false); assert.equal(s.sources.claude, true); assert.equal(s.sources.workbuddy, true);
  assert.equal(s.sources['随便'], undefined); assert.equal(s.sources['自定义'], true);
  const t = normalize({ ...defaults(), sources: {} as any });
  for (const src of SOURCES) assert.equal(t.sources[src.id], true, src.id);
  const cur = loadSettings();
  for (const src of SOURCES) assert.equal(cur.sources[src.id], src.id === 'cursor', `测试里 ${src.id} 应该${src.id === 'cursor' ? '开' : '关'}着`);
});

test('扫描：关掉的信源标"已关闭"，抛错的信源只影响自己', async () => {
  const cursor = SOURCES.find((s) => s.id === 'cursor')!;
  const orig = cursor.scan;
  cursor.scan = () => { throw new Error('格式变了'); };
  try {
    const w = await scan();
    assert.deepEqual(w.sources.map((s) => s.id), SOURCES.map((s) => s.id), '信源页按注册表的顺序列出');
    const c = w.sources.find((s) => s.id === 'cursor')!;
    assert.equal(c.ok, false); assert.equal(c.tag, '读取出错'); assert.match(c.note || '', /格式变了/);
    for (const s of w.sources) if (s.id !== 'cursor') assert.equal(s.tag, '已关闭');
    assert.equal(w.ready, true);
  } finally { cursor.scan = orig; }
});
