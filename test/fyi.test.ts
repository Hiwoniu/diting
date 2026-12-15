import test from 'node:test';
import assert from 'node:assert/strict';
import { isFyi, FYI } from '../src/cards.ts';

test('只是告诉你一声的卡片才算"看一眼就行"', () => {
  const base = { asked: '', did: '', need: '', by: 'ai' as const, at: 0 };
  assert.equal(isFyi({ ...base, why: FYI }), true);
  assert.equal(isFyi({ ...base, why: '要你回话' }), false);
  assert.equal(isFyi({ ...base, why: '在问你问题' }), false);
  assert.equal(isFyi({ ...base, why: '只是知会' }), false); // 旧说法要先经 getCard 换成新说法
});
