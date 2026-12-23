import assert from 'node:assert/strict';
import test from 'node:test';

import type { PackManifest, TaskConfig } from '../shared/contracts.js';
import {
  contentTypesForPack,
  defaultPackId,
  detectPackIdFromTarget,
  listKindsForTask,
  resolvePackId,
} from '../shared/packs.js';

const ZHIHU: PackManifest = {
  id: 'zhihu-spyder',
  name: '知乎文集抓取',
  version: '1.3.1',
  protocol: 1,
  runtime: { command: ['{python}', '-u', 'engine.py'] },
  urlPatterns: ['^https?://(?:www\\.)?zhihu\\.com/', '^https?://zhuanlan\\.zhihu\\.com/'],
  capabilities: {
    sources: ['author_answers', 'author_articles', 'author_liked'],
    features: ['browser_login', 'auth_status', 'profile', 'images', 'cover'],
  },
};

const XUEQIU: PackManifest = {
  id: 'xueqiu-spyder',
  name: '雪球文集抓取',
  version: '1.0.0',
  protocol: 1,
  runtime: { command: ['{python}', '-u', 'engine.py'] },
  urlPatterns: ['^https?://(?:www\\.)?xueqiu\\.com/'],
  capabilities: {
    sources: ['author_articles', 'author_answers', 'author_activity'],
    features: ['browser_login', 'auth_status', 'profile', 'images', 'cover'],
  },
};

function task(patch: Partial<TaskConfig> = {}): TaskConfig {
  return {
    id: 't1',
    target: '1720252828',
    kinds: ['answer', 'article'],
    source: 'authored',
    sort: [],
    flat: false,
    withComments: false,
    commentScan: 100,
    commentTop: 50,
    commentReplies: 10,
    imageMode: 'original',
    useTaxonomy: false,
    incremental: true,
    full: false,
    force: false,
    offline: false,
    volumeLimit: 0,
    ...patch,
  };
}

test('默认引擎选支持赞同的旧引擎，不让按字母排前面的新引擎接管老任务', () => {
  assert.equal(defaultPackId([XUEQIU, ZHIHU]), 'zhihu-spyder');
  assert.equal(resolvePackId([XUEQIU, ZHIHU], ''), 'zhihu-spyder');
  assert.equal(resolvePackId([XUEQIU, ZHIHU], 'xueqiu-spyder'), 'xueqiu-spyder');
});

test('每个引擎只展示自己支持的内容类型', () => {
  assert.deepEqual(
    contentTypesForPack(ZHIHU).map((option) => option.id),
    ['answer', 'article', 'mix', 'liked'],
  );
  assert.deepEqual(
    contentTypesForPack(XUEQIU).map((option) => option.id),
    ['column', 'posts', 'status'],
  );
});

test('内容类型决定传给引擎的清单类型：雪球活动流一次翻完，知乎按类型分别翻', () => {
  assert.deepEqual(listKindsForTask(task({ contentType: 'column', kinds: ['article'] }), XUEQIU), ['article']);
  assert.deepEqual(listKindsForTask(task({ contentType: 'posts', kinds: ['answer', 'article'] }), XUEQIU), ['activity']);
  assert.deepEqual(listKindsForTask(task({ contentType: 'status', kinds: ['answer'] }), XUEQIU), ['answer']);
  assert.deepEqual(listKindsForTask(task({ kinds: ['answer', 'article'] }), ZHIHU), ['answer', 'article']);
  assert.deepEqual(listKindsForTask(task({ source: 'liked', kinds: ['answer', 'article'] }), ZHIHU), ['liked']);
});

test('根据链接自动识别引擎：雪球链接选雪球，知乎链接选知乎，非链接不猜', () => {
  const packs = [ZHIHU, XUEQIU];
  assert.equal(detectPackIdFromTarget('https://xueqiu.com/u/1720252828', packs), 'xueqiu-spyder');
  assert.equal(detectPackIdFromTarget('https://www.zhihu.com/people/solana', packs), 'zhihu-spyder');
  assert.equal(detectPackIdFromTarget('https://zhuanlan.zhihu.com/p/123', packs), 'zhihu-spyder');
  assert.equal(detectPackIdFromTarget('1720252828', packs), '');
  assert.equal(detectPackIdFromTarget('治雨', packs), '');
});
