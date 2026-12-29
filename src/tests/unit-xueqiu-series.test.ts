/**
 * 雪球连载标题的系列识别与叙述顺序（通用规则，不绑定具体作者或作品）。
 *
 * 雪球专栏常见的写法是「主干+序号」直接贴在标题前部，再接冒号 subtitle：
 *   投资交易之道1：投资本质四句话
 *   我与考拉有个约会 澳洲：第三次的遇见5：阅尽千帆，归来仍是少年
 *   中远海控22 基本面利好要点归纳三：…
 *   资本运营恪守的原则1：… / 资本运营恪守原则3：…（「的」有无视为同一系列）
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTopics, loadClassifyRules, seriesMarker } from '../host/book/classify.js';
import { sortTopics } from '../host/book/order.js';
import type { ItemRecord } from '../shared/contracts.js';

function article(id: string, title: string, createdAt = 0): ItemRecord {
  return {
    id,
    kind: 'article',
    title,
    url: `https://xueqiu.com/1720252828/${id}`,
    author: '自在谷',
    createdAt,
    voteup: 0,
    commentCount: 0,
    bodyMd: '',
    images: [],
    fetchedAt: Date.now(),
  };
}

test('编号前缀连载：序号贴在主干后、冒号前也能识别系列名与叙述序号', () => {
  assert.deepEqual(seriesMarker('投资交易之道1：投资本质四句话'), ['投资交易之道', 1]);
  assert.deepEqual(seriesMarker('投资交易之道5：耐心的故事'), ['投资交易之道', 5]);
  assert.deepEqual(seriesMarker('中远海控22 基本面利好要点归纳三：运力更新'), ['中远海控', 22]);
  assert.deepEqual(
    seriesMarker('我与考拉有个约会 澳洲：第三次的遇见5：阅尽千帆，归来仍是少年'),
    ['我与考拉有个约会 澳洲：第三次的遇见', 5],
  );
  assert.deepEqual(seriesMarker('资本运营恪守的原则1：能力圈原则（1）'), ['资本运营恪守的原则', 1]);
});

test('编号前缀连载：不把年份、普通问句或零散数字误当系列', () => {
  assert.deepEqual(seriesMarker('巴菲特1979：在股市中，你要为一片欢腾的共识付出很高的代价'), [null, null]);
  assert.deepEqual(seriesMarker('巴菲特1999：当股神失去魔力'), [null, null]);
  assert.deepEqual(seriesMarker('2026年投资展望'), [null, null]);
  assert.deepEqual(seriesMarker('如何评价 iPhone 16？'), [null, null]);
  assert.deepEqual(seriesMarker('投资交易之道'), [null, null]);
});

test('同一系列的文章归到同一主题，按序号读而非按热度拆散', () => {
  const items = [
    article('1', '投资交易之道1：投资本质四句话', 100),
    article('2', '投资交易之道2：股票即生意', 200),
    article('3', '投资交易之道3：如何规避炒“小烂差新”？', 300),
    article('4', '资本运营恪守的原则', 400),
    article('5', '资本运营恪守的原则1：能力圈原则（1）', 500),
    article('6', '资本运营恪守原则3：成长性原则（2）', 600),
    article('7', '我与考拉有个约会 澳洲：第三次的遇见5：阅尽千帆，归来仍是少年', 700),
    article('8', '我与考拉有个约会 澳洲：第三次的遇见7：墨尔本的唐人街', 800),
    article('9', '我与考拉有个约会 澳洲：第三次的遇见13：海洋-森林-草原贯通线组合的大洋路（2）', 900),
    article('10', '中远海控22 基本面利好要点归纳三：运力更新', 1000),
    article('11', '中远海控23 善用集运业基本面利空与不确定性', 1100),
    article('12', '资本运营的架构', 1200),
  ];
  const result = buildTopics(items, undefined, loadClassifyRules());
  const byId = new Map(items.map((item) => [String(item.id), item]));
  const sorted = sortTopics(result.topics, byId, [
    { field: 'commentCount', direction: 'desc' },
    { field: 'voteup', direction: 'desc' },
  ]);
  const series = sorted.filter((topic) => topic.kind === 'series');
  const names = series.map((topic) => topic.name);

  assert.ok(names.includes('投资交易之道'), `应识别「投资交易之道」，实际系列：${names.join('、')}`);
  assert.deepEqual(series.find((topic) => topic.name === '投资交易之道')?.items, ['1', '2', '3']);
  assert.ok(
    names.some((name) => name.includes('资本运营恪守')),
    `「资本运营恪守的原则」与「资本运营恪守原则」应归一为同一系列，实际：${names.join('、')}`,
  );
  assert.ok(names.includes('我与考拉有个约会 澳洲：第三次的遇见'), `应识别游记系列，实际：${names.join('、')}`);
  assert.deepEqual(
    series.find((topic) => topic.name === '我与考拉有个约会 澳洲：第三次的遇见')?.items,
    ['7', '8', '9'],
    '系列内部应按 5 → 7 → 13 的叙述顺序排列',
  );
  assert.ok(names.includes('中远海控'), `应识别「中远海控」编号连载，实际：${names.join('、')}`);
  assert.deepEqual(series.find((topic) => topic.name === '中远海控')?.items, ['10', '11']);
  for (const item of items.filter((entry) => entry.id !== '12')) {
    assert.ok(result.assignments.get(item.id)?.series, `${item.title} 应标记 series`);
  }
});

test('单篇带序号的标题不凭空成系列', () => {
  const items = [article('1', '投资交易之道1：投资本质四句话')];
  const result = buildTopics(items, undefined, loadClassifyRules());
  assert.equal(result.topics.filter((topic) => topic.kind === 'series').length, 0);
});
