// 会话搜索：搜全部时间、多词全中、最匹配置顶 + 按时间分组、谁说的、拼音、近似词、预览、显示标题
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyAgg, noteHumanPrompt, noteAgentActivity } from '../src/types.ts';
import { searchSessions, snippetOf, previewSession, near1, spotlightList } from '../src/search.ts';
import { toPinyin, pyMatch, iniMatch } from '../src/pinyin.ts';
import { ruleTitle, derivedTitle } from '../src/titles.ts';

const NOW = Date.UTC(2026, 11, 11, 12);
const D = 86400000;
function se(key: string, title: string, ageDays: number, o: any = {}) {
  const agg = { ...emptyAgg(), title, firstPrompt: o.first || '', lastPrompt: o.last || '', lastTexts: o.texts || [], prompts: 1, branch: o.branch || '' };
  return { key, id: key, agent: 'claude', agentLabel: 'Claude Code', file: '', cwd: o.cwd || '/x', title, state: 'closed', hint: '', since: 0, lastTs: NOW - ageDays * D, agg, projectId: o.pid } as any;
}
const L = [
  se('a', '修登录 bug', 0.05, { last: '登录页报 500' }),
  se('b', '写周报', 2, { last: '把登录的改动也写进去' }),
  se('c', '登录重构', 10),
  se('d', '旧事', 40, { first: '登录老代码' }),
  se('e', 'ＡＰＩ 设计', 1, { pid: 'p1' }),
  se('f', '换封面', 3, { texts: ['Spotlight 已经接好了'] }),
];
const name = (id: string) => (id === 'p1' ? '谛听' : '');
const keys = (q: string) => searchSessions(L, name, q, NOW).hits.map((h) => h.key);

test('不分时间，全部都搜；标题中的置顶，其余按时间分组', () => {
  const r = searchSessions(L, name, '登录', NOW);
  assert.equal(r.total, 4);
  assert.deepEqual(r.hits.map((h) => h.key), ['a', 'c', 'b', 'd']);
  assert.deepEqual(r.hits.map((h) => h.group), ['最匹配', '最匹配', '近 7 天', '更早']);
  assert.equal(r.groups['最匹配'], 2);
});
test('多个词必须全中', () => assert.deepEqual(keys('登录 500'), ['a']));
test('全角半角、大小写不分，能搜项目名', () => {
  assert.deepEqual(keys('api'), ['e']);
  assert.deepEqual(keys('谛听'), ['e']);
});
test('空关键词按时间列出全部，分组', () => {
  const r = searchSessions(L, name, '', NOW);
  assert.deepEqual(r.hits.map((h) => h.key), ['a', 'e', 'b', 'f', 'c', 'd']);
  assert.equal(r.hits[0].group, '今天');
  assert.equal(r.hits.at(-1)!.group, '更早');
});
test('片段围着关键词，并标出是谁说的', () => {
  assert.match(snippetOf('x'.repeat(100) + '关键词' + 'y'.repeat(100), '关键词'), /^….*关键词.*…$/);
  const h = searchSessions(L, name, '改动', NOW).hits[0];
  assert.equal(h.snippet, '把登录的改动也写进去');
  assert.equal(h.who, '你');
  assert.equal(searchSessions(L, name, 'spotlight', NOW).hits[0].who, 'Agent');
});
test('拼音：全拼对齐音节，首字母只比标题', () => {
  assert.deepEqual(keys('fengmian'), ['f']);
  assert.deepEqual(keys('fm'), ['f']);
  assert.ok(searchSessions(L, name, 'fengmian', NOW).hits[0].fuzzy);
  const p = toPinyin('那批货');
  assert.equal(pyMatch(p, 'napi'), true);
  assert.equal(pyMatch(p, 'api'), false); // 不从音节开头的不算
  assert.equal(iniMatch(toPinyin('悬浮窗'), 'xfc'), true);
});
test('近似词：英文差一个字母也能找到', () => {
  assert.equal(near1('spotligth', 'spotlight'), true);
  assert.equal(near1('spotlght', 'spotlight'), true);
  assert.equal(near1('spot', 'spotlight'), false);
  assert.deepEqual(keys('spotligth'), ['f']);
});
test('对话记录：每句你说的都进记录，Agent 一轮只留最后一段；预览围着命中那句', () => {
  const agg = emptyAgg();
  noteHumanPrompt(agg, 1, '先看看悬浮窗');
  noteAgentActivity(agg, 2, ['我在读代码'], '', '');
  noteAgentActivity(agg, 3, ['悬浮窗改好了'], '', 'end_turn');
  noteHumanPrompt(agg, 4, '再换个封面');
  noteAgentActivity(agg, 5, ['封面换成剪纸风了'], '', 'end_turn');
  noteHumanPrompt(agg, 6, '好');
  assert.deepEqual(agg.log.map((l) => l.r + ':' + l.t), ['u:先看看悬浮窗', 'a:悬浮窗改好了', 'u:再换个封面', 'a:封面换成剪纸风了', 'u:好']);
  const s = { ...se('g', '杂事', 0.1), agg: { ...agg, title: '杂事' } };
  const h = searchSessions([s], name, '剪纸', NOW).hits[0];
  assert.equal(h.who, 'Agent'); assert.equal(h.at, 3);
  const p = previewSession(s, '', '剪纸', h.at, 1, 1);
  assert.deepEqual(p.lines.map((l) => l.hit), [false, true, false]);
  assert.equal(p.before, 2); assert.equal(p.after, 0);
});
test('显示标题：规则版去客套、去路径、取第一句；有应用标题的不改', () => {
  assert.equal(ruleTitle('你好，帮我看一下 /Users/x/code/app/main.swift 这个报错。顺便看看测试'), '看一下 main.swift 这个报错');
  assert.equal(ruleTitle('继续。把搜索的时间档位去掉'), '继续。把搜索的时间档位去掉');
  const s = se('h', '你好，帮我看一下这个报错', 1, { first: '你好，帮我看一下这个报错，很急' });
  s.agg.title = '';
  assert.equal(derivedTitle(s), true);
  assert.equal(derivedTitle(se('i', '自定义的名字', 1, { first: '别的话' })), false);
  // 显示标题参与搜索和展示，原标题也还能搜到
  const t = { ...s, nice: '看报错' };
  const r = searchSessions([t], name, '很急', NOW).hits[0];
  assert.equal(r.title, '看报错'); assert.equal(r.orig, '你好，帮我看一下这个报错');
  assert.equal(searchSessions([t], name, '你好', NOW).total, 1);
});
test('聚焦搜索清单：标题、来源·项目、片段，按时间倒序，正文含全部对话', () => {
  const r = spotlightList(L, name);
  assert.equal(r[0].key, 'a');
  assert.equal(r[0].desc, 'Claude Code — 登录页报 500');
  assert.equal(r.find((x) => x.key === 'e')!.desc, 'Claude Code · 谛听');
  assert.ok(r.find((x) => x.key === 'e')!.keywords.includes('谛听'));
  assert.match(r.find((x) => x.key === 'b')!.text, /改动/);
  assert.match(r.find((x) => x.key === 'e')!.text, /谛听/);
});
