/**
 * 按天/周/期计数的连载：「主干（第N天）」。
 *
 * 知乎上常见的「用 100 天做一次真实实验（第 29 天）」这类标题没有专栏元数据，
 * 也套不进「第 N 章」「主干（N）」的旧写法；它们仍是同一系列，必须归到一组并按天数排序。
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

test('「主干（第N<量词>）」抽出系列名与序号；量词不限，只要收在标题尾部', () => {
  assert.deepEqual(
    seriesMarker('如果自媒体还能赚钱，那我就用100天做一次真实实验（第29天）'),
    ['如果自媒体还能赚钱，那我就用100天做一次真实实验', 29],
  );
  assert.deepEqual(
    seriesMarker('如果自媒体还能赚钱，那我就用100天做一次真实实验（第30天·月度复盘版）'),
    ['如果自媒体还能赚钱，那我就用100天做一次真实实验', 30],
  );
  assert.deepEqual(seriesMarker('减肥日记（第100天·收官）'), ['减肥日记', 100]);
  assert.deepEqual(seriesMarker('减肥日记（第十天）'), ['减肥日记', 10], '中文数字也认');
  assert.deepEqual(seriesMarker('跑步记录 第 7 天'), ['跑步记录', 7], '裸写「第 N 天」也认');
  assert.deepEqual(seriesMarker('音乐手记（第3更）'), ['音乐手记', 3], '量词不限，周更连载也认');
  assert.deepEqual(seriesMarker('播客笔记（第2季）'), ['播客笔记', 2], '不靠量词白名单');
  assert.deepEqual(seriesMarker('如何评价《某某综艺》第二季'), [null, null], '问句里的「第 N 季」不是连载');
});

test('叙述里的序数不是连载：第一次、第二天、第一周都不成系列', () => {
  for (const title of [
    '第一次参加外贸展会的小白需要做什么准备？',
    '上班第一天就发现同事不好相处，要不要离职？',
    '新人入职第一周，怎样提问才不会显得什么都不会？',
    '为什么A股刚看到点希望第二天就下跌呢？',
    '第一天',
  ]) {
    assert.deepEqual(seriesMarker(title), [null, null], title);
  }
});

test('按天连载归成一个系列并按天数排序，最高赞的那篇也不提前', () => {
  const rules = loadClassifyRules();
  const stem = '如果自媒体还能赚钱，那我就用100天做一次真实实验';
  const items = [
    article('d30', `${stem}（第30天）`, 500),
    article('d4', `${stem}（第4天）`, 100),
    article('d100', `${stem}（第100天·收官）`, 900),
    article('d5', `${stem}（第5天）`, 200),
    article('intro', stem, 50),
    article('other', '为什么现在做自媒体越来越难？', 300),
  ];
  const result = buildTopics(items, undefined, rules);
  const series = result.topics.find((topic) => topic.name === stem);
  assert.ok(series, `应识别为系列，实际主题：${result.topics.map((t) => t.name).join('、')}`);
  assert.equal(series?.kind, 'series');
  assert.deepEqual(series?.items, ['intro', 'd4', 'd5', 'd30', 'd100'], '同名开篇在前，然后按天数升序');
  for (const id of ['intro', 'd4', 'd5', 'd30', 'd100']) {
    assert.equal(result.assignments.get(id)?.series, stem, `${id} 应归入系列而不是规则主题`);
  }
  assert.notEqual(result.assignments.get('other')?.series, stem, '别的文章不被吸进这个系列');
});
