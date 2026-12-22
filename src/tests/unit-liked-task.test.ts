/**
 * 任务配置里的来源（作者原创 / 赞同）向后兼容。
 *
 * 老任务的 JSON 没有 source 字段，必须按「作者原创」处理；
 * 赞同任务的单篇类型始终是回答 + 文章。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createTask } from '../host/jobs/manager.js';

test('任务来源：旧任务缺省为作者原创，赞同任务固定抓回答与文章', () => {
  const legacy = createTask({ target: 'someone', kinds: ['answer'] });
  assert.equal(legacy.source, 'authored');
  assert.deepEqual(legacy.kinds, ['answer']);

  const authored = createTask({ target: 'someone', source: 'authored', kinds: ['article'] });
  assert.equal(authored.source, 'authored');
  assert.deepEqual(authored.kinds, ['article']);

  const liked = createTask({ target: 'someone', source: 'liked', kinds: ['answer'] });
  assert.equal(liked.source, 'liked');
  assert.deepEqual(liked.kinds, ['answer', 'article']);

  const unknown = createTask({ target: 'someone', source: 'bogus' as never });
  assert.equal(unknown.source, 'authored', '未知来源不能意外变成赞同');
});
