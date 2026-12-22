import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTopics, loadClassifyRules } from '../host/book/classify.js';
import type { ItemRecord } from '../shared/contracts.js';

function item(id: string, title: string, bodyMd = ''): ItemRecord {
  return {
    id,
    kind: 'answer',
    title,
    url: `https://www.zhihu.com/question/1/answer/${id}`,
    author: '作者',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd,
    images: [],
    fetchedAt: Date.now(),
  } as ItemRecord;
}

test('主题构建：规则未覆盖的重复词会自动生成主题，不再堆在「其他」', () => {
  const items = [
    item('1', '外星文明是否存在', '外星文明 遗迹 信号'),
    item('2', '聊聊外星文明', '外星文明 宇宙 信号'),
    item('3', '外星文明题材研究', '外星文明 星图 信号'),
    item('4', '外星文明题材的另一面', '外星文明 星图 信号'),
  ];
  const result = buildTopics(items, undefined, loadClassifyRules(), { autoDiscover: true });
  const topic = result.topics.find((entry) => entry.name === '外星文明');
  assert.ok(topic, `应生成「外星文明」主题，实际 ${result.topics.map((t) => t.name).join(',')}`);
  assert.deepEqual(topic?.items, ['1', '2', '3', '4']);
  assert.equal(result.topics.some((entry) => entry.name === '其他'), false);
  assert.deepEqual(result.discovered?.['外星文明'], ['1', '2', '3', '4']);
});

test('主题构建：用户手改的发现表优先，不受最少三篇限制', () => {
  const items = [item('1', '某篇冷门文章', '黑社会')];
  const result = buildTopics(items, undefined, loadClassifyRules(), {
    discoveredTopics: { 黑社会: ['1'] },
  });
  assert.deepEqual(result.topics.map((topic) => topic.name), ['黑社会']);
  assert.equal(items[0]?.topic, '黑社会');
});

test('主题构建：发现层不会拆散系列', () => {
  const items = [
    item('1', '副业笔记之一', '黑社会 黑社会'),
    item('2', '副业笔记之二', '黑社会 黑社会'),
    item('3', '副业笔记之三', '黑社会 黑社会'),
  ];
  const result = buildTopics(items, undefined, loadClassifyRules(), { autoDiscover: true });
  assert.equal(result.topics.length, 1);
  assert.equal(result.topics[0]?.kind, 'series');
  assert.equal(result.topics[0]?.name, '副业笔记');
});
