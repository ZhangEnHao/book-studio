/**
 * 括号编号连载：「主干（N）：副标题」/「主干：（N）副标题」的通用识别。
 * 知乎专栏里这类标题很常见（如「马尼拉湾的夕阳（16）：…」），
 * 没有专栏元数据时也应归到同一系列并按序号排，而不是散进关键词主题。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTopics, loadClassifyRules, seriesMarker } from '../host/book/classify.js';
import type { ItemRecord } from '../shared/contracts.js';

function article(id: string, title: string, createdAt = 0): ItemRecord {
  return {
    id,
    kind: 'article',
    title,
    url: `https://zhuanlan.zhihu.com/p/${id}`,
    author: '示例作者',
    createdAt,
    voteup: 0,
    commentCount: 0,
    bodyMd: '',
    images: [],
    fetchedAt: Date.now(),
  };
}

test('括号编号出现在主干后或冒号后时，都能抽出系列名与叙述序号', () => {
  assert.deepEqual(seriesMarker('马尼拉湾的夕阳（14）：在海外，“朋友”少了并不是坏事！'), ['马尼拉湾的夕阳', 14]);
  assert.deepEqual(seriesMarker('马尼拉湾的夕阳（16）：绑匪掏空受害人的4个步骤'), ['马尼拉湾的夕阳', 16]);
  assert.deepEqual(seriesMarker('马尼拉湾的夕阳（17）：赌场的保安们荷枪实弹，但其实屁事不干'), ['马尼拉湾的夕阳', 17]);
  assert.deepEqual(seriesMarker('马尼拉湾的夕阳：（4） “幸存者”不会一直幸运'), ['马尼拉湾的夕阳', 4]);
});

test('同系列的括号编号文章归一类并按序号排，不散进规则主题', () => {
  const items = [
    article('17', '马尼拉湾的夕阳（17）：赌场的保安们荷枪实弹，但其实屁事不干', 400),
    article('14', '马尼拉湾的夕阳（14）：在海外，“朋友”少了并不是坏事！', 100),
    article('16', '马尼拉湾的夕阳（16）：绑匪掏空受害人的4个步骤', 300),
    article('4', '马尼拉湾的夕阳：（4） “幸存者”不会一直幸运', 200),
    article('other', '绑匪太猖狂，靠法律也解决不了问题，只能靠自己！', 500),
  ];
  const result = buildTopics(items, undefined, loadClassifyRules());
  const series = result.topics.find((topic) => topic.name === '马尼拉湾的夕阳');
  assert.ok(series, `应识别「马尼拉湾的夕阳」系列，实际主题：${result.topics.map((t) => t.name).join('、')}`);
  assert.deepEqual(series?.items, ['4', '14', '16', '17'], '系列内部按括号里的序号升序排列');
  for (const id of ['4', '14', '16', '17']) {
    assert.equal(result.assignments.get(id)?.series, '马尼拉湾的夕阳', `${id} 应标记为系列而非规则主题`);
  }
});

test('单篇括号编号标题不凭空成系列；普通问句里的括号数字不误认', () => {
  const single = buildTopics([article('1', '马尼拉湾的夕阳（16）：绑匪掏空受害人的4个步骤')], undefined, loadClassifyRules());
  assert.equal(single.topics.filter((topic) => topic.kind === 'series').length, 0);
  assert.deepEqual(seriesMarker('如何评价 iPhone 16（2）？'), [null, null]);
});
