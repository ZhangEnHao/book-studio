/**
 * 系列 / 知乎专栏的通用识别与叙述排序（纯函数）。
 *
 * 不绑定任何具体作者或作品：标题序号支持阿拉伯数字与中文数字（含十/百/千/万），
 * 专栏按知乎自带的 column 元数据成组；只写「第 N 章」的缺号散篇只有在唯一可补时才归队。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyTaxonomy,
  buildTopics,
  cnToInt,
  detectSeries,
  loadClassifyRules,
  normalizeSeriesName,
  parseTaxonomy,
  planSeries,
  seriesMarker,
} from '../host/book/classify.js';
import { sortTopics } from '../host/book/order.js';
import type { ItemColumn, ItemRecord } from '../shared/contracts.js';

function item(patch: Partial<ItemRecord> & { id: string }): ItemRecord {
  return {
    kind: 'article',
    title: '',
    url: `https://zhuanlan.zhihu.com/p/${patch.id}`,
    author: '某作者',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd: '',
    images: [],
    fetchedAt: Date.now(),
    ...patch,
  };
}

function column(id: string, title: string): ItemColumn {
  return { id, title };
}

const HOT_SORT = [
  { field: 'commentCount' as const, direction: 'desc' as const },
  { field: 'voteup' as const, direction: 'desc' as const },
];

test('序号解析：阿拉伯数字与中文数字（含百/千/万），边界不放宽到普通词', () => {
  const cases: Array<[string, number | null]> = [
    ['1', 1],
    ['十', 10],
    ['十二', 12],
    ['二十三', 23],
    ['一百零一', 101],
    ['两百一十', 210],
    ['一千零九', 1009],
    ['一万二千三百四十五', 12345],
    ['甲', null],
    ['一百多', null],
  ];
  for (const [text, expected] of cases) assert.equal(cnToInt(text), expected, text);

  assert.deepEqual(seriesMarker('《星图》第一回：启程'), ['星图', 1]);
  assert.deepEqual(seriesMarker('《星图》第二十三回：归航'), ['星图', 23]);
  assert.deepEqual(seriesMarker('《星图》第 12 章：暗礁'), ['星图', 12]);
  assert.deepEqual(seriesMarker('《星图》引子：火种'), ['星图', 0]);
  assert.deepEqual(seriesMarker('序章：火种'), [null, 0]);
  assert.deepEqual(seriesMarker('第三章：风起'), [null, 3]);
  assert.deepEqual(seriesMarker('《星图》之一：试炼'), ['星图', 1]);
  assert.deepEqual(seriesMarker('《星图》第一部：试炼'), ['星图', 1]);
  assert.deepEqual(seriesMarker('无价之宝'), [null, null], '普通词语里的「之」不是序号');
  assert.deepEqual(seriesMarker('水之两重令相矛盾'), [null, null], '「之两」后接普通字词不算第二部');
  assert.equal(normalizeSeriesName('《 晨星 》'), '晨星');
});

test('叙述排序：标题序号决定，点赞/评论/发表时间都不拆散连载', () => {
  const rules = loadClassifyRules();
  const items = [
    item({ id: 'p0', title: '《长夜》引子：灯', createdAt: 500 }),
    item({ id: 'c3', title: '《长夜》第三章：渡河', createdAt: 100, voteup: 500 }),
    item({ id: 'c1', title: '《长夜》第一章：出发', createdAt: 400, commentCount: 300 }),
    item({ id: 'c10', title: '《长夜》第十回：归途', createdAt: 200, voteup: 200 }),
    item({ id: 'c2', title: '《长夜》第二章：风起', createdAt: 300, voteup: 1 }),
    item({ id: 'loose', title: '随手一篇散文', createdAt: 50, voteup: 999 }),
  ];
  const result = buildTopics(items, undefined, rules);
  const byId = new Map(items.map((entry) => [String(entry.id), entry]));
  const sorted = sortTopics(result.topics, byId, HOT_SORT);
  const series = sorted.find((topic) => topic.kind === 'series');
  assert.ok(series, '应识别为一个系列');
  assert.equal(series.name, '长夜');
  assert.deepEqual(series.items, ['p0', 'c1', 'c2', 'c3', 'c10'], '引子 → 第一 → 第二 → 第三 → 第十');
  assert.equal(byId.get('p0')?.seriesNo, 0);
  assert.equal(byId.get('c10')?.seriesNo, 10);
  const other = sorted.find((topic) => topic.kind === 'topic');
  assert.ok(other?.items.includes('loose'), '非系列内容仍按热度规则分类与排序');
});

test('缺号篇章：只有书名号起始篇章能唯一补成组，补全后口径与显式系列一致', () => {
  const rules = loadClassifyRules();
  const items = [
    item({ id: 'p0', title: '《长夜》引子：灯', createdAt: 100 }),
    item({ id: 'c1', title: '《长夜》第一章：出发', createdAt: 200 }),
    item({ id: 'c2', title: '第二章：风起', createdAt: 300 }),
    item({ id: 'c3', title: '第三章：夜雨', createdAt: 80 }),
    item({ id: 'c4', title: '第四章：天明', createdAt: 60 }),
  ];
  const plan = planSeries(items);
  assert.deepEqual([...plan.names], ['长夜']);
  assert.equal(plan.byId.get('c1')?.source, 'title');
  assert.equal(plan.byId.get('c3')?.source, 'inferred');
  assert.equal(plan.byId.get('c3')?.number, 3);
  const result = buildTopics(items, undefined, rules);
  const series = result.topics.find((topic) => topic.kind === 'series');
  assert.deepEqual(series?.items, ['p0', 'c1', 'c2', 'c3', 'c4']);
  assert.equal(detectSeries(items).has('长夜'), true);
});

test('补号歧义：两组候选都能认领同一批散篇时不乱归队', () => {
  const items = [
    item({ id: 'a0', title: '《甲书》引子：晨' }),
    item({ id: 'a1', title: '《甲书》第一章：启程' }),
    item({ id: 'b0', title: '《乙书》引子：夜' }),
    item({ id: 'b1', title: '《乙书》第一章：启程' }),
    item({ id: 'x2', title: '第二章：未署名' }),
    item({ id: 'x3', title: '第三章：未署名' }),
  ];
  const plan = planSeries(items);
  assert.equal(plan.names.size, 0, '无法唯一归属就不成组，保持原始内容不被硬凑');
  assert.equal(plan.byId.has('x2'), false);
  assert.equal(plan.byId.has('x3'), false);
});

test('已成组的系列只补内部缺号，不把组外后续散篇并进来', () => {
  const complete = [
    item({ id: '1', title: '《短篇》第一回：甲' }),
    item({ id: '2', title: '《短篇》第二回：乙' }),
    item({ id: '4', title: '《短篇》第四回：丁' }),
    item({ id: 'orphan', title: '第三章：丙' }),
    item({ id: 'trailing', title: '第五回：戊' }),
  ];
  const plan = planSeries(complete);
  assert.equal(plan.byId.get('orphan')?.name, '短篇', '组内缺的第三章可补');
  assert.equal(plan.byId.get('orphan')?.source, 'inferred');
  assert.equal(plan.byId.has('trailing'), false, '已完整成组后，组外第五回不能猜成同一系列');
});

test('知乎专栏：篇数够即成组，名字去书名号；内部按叙述顺序，不按热度重排', () => {
  const rules = loadClassifyRules();
  const col = column('c_cloud', '《云上》');
  const items = [
    item({ id: 'after', title: '后日谈：灯火', column: col, createdAt: 50 }),
    item({ id: 'h3', title: '第三章：山门', column: col, createdAt: 300, voteup: 0, commentCount: 0 }),
    item({ id: 'h1', title: '第一章：启程', column: col, createdAt: 400, voteup: 0, commentCount: 1 }),
    item({ id: 'h2', title: '第二章：云海', column: col, createdAt: 200, voteup: 99, commentCount: 99 }),
  ];
  const plan = planSeries(items);
  assert.deepEqual([...plan.names], ['云上']);
  assert.equal(plan.byId.get('h2')?.source, 'column');
  const result = buildTopics(items, undefined, rules);
  const byId = new Map(items.map((entry) => [String(entry.id), entry]));
  const sorted = sortTopics(result.topics, byId, HOT_SORT);
  const series = sorted.find((topic) => topic.kind === 'series');
  assert.equal(series?.name, '云上');
  assert.deepEqual(series?.items, ['h1', 'h2', 'h3', 'after'], '有序号按序号；无序号篇目用发表时间升序兜底');
  for (const id of ['h1', 'h2', 'h3', 'after']) assert.equal(byId.get(id)?.series, '云上');
});

test('专栏归属 + 标题序号：专栏里偶有一篇没挂上专栏，也能唯一补齐同一组', () => {
  const col = column('c_tide', '《潮汐》');
  const items = [
    item({ id: 'p0', title: '《潮汐》引子：海岸', column: col }),
    item({ id: 'h1', title: '《潮汐》第一章：涨潮', column: col }),
    item({ id: 'h2', title: '第二章：暗流', column: col }),
    item({ id: 'h3', title: '第三章：礁石' }), // 元数据缺失、标题也没写专栏名
    item({ id: 'h4', title: '第四章：退潮', column: col }),
  ];
  const plan = planSeries(items);
  assert.deepEqual([...plan.names], ['潮汐']);
  assert.equal(plan.byId.get('h3')?.source, 'inferred');
  const series = buildTopics(items).topics.find((topic) => topic.kind === 'series');
  assert.deepEqual(series?.items, ['p0', 'h1', 'h2', 'h3', 'h4']);
});

test('专栏非叙述内容：按发表时间升序作为稳定阅读顺序', () => {
  const col = column('c_notes', '随笔选集');
  const items = [
    item({ id: 'late', title: '谈读书', column: col, createdAt: 300, voteup: 0 }),
    item({ id: 'early', title: '谈旅行', column: col, createdAt: 100, voteup: 99 }),
    item({ id: 'mid', title: '谈饮食', column: col, createdAt: 200, voteup: 10 }),
  ];
  const plan = planSeries(items);
  assert.deepEqual([...plan.names], ['随笔选集']);
  const series = buildTopics(items).topics.find((topic) => topic.kind === 'series');
  assert.deepEqual(series?.items, ['early', 'mid', 'late']);
});

test('知乎专栏归属：无论同一专栏有几篇，都按专栏名单独成类，不被关键词分类拆散', () => {
  const colA = column('c_a', '萌新AI');
  const colB = column('c_b', '服装穿搭');
  const items = [
    item({ id: 'a1', title: '记录样本-南院大王', column: colA, createdAt: 100 }),
    item({ id: 'b1', title: '01-买衣服有哪些技巧', column: colB, createdAt: 200 }),
    item({ id: 'b2', title: '02-服装配色', column: colB, createdAt: 300 }),
    item({ id: 'loose', title: '人工智能与穿搭', bodyMd: '随便写写' }),
  ];
  const result = buildTopics(items, undefined, loadClassifyRules());
  const byName = new Map(result.topics.map((topic) => [topic.name, topic]));
  assert.equal(byName.get('萌新AI')?.kind, 'series', '单篇专栏也以专栏名为类');
  assert.deepEqual(byName.get('萌新AI')?.items, ['a1']);
  assert.equal(byName.get('服装穿搭')?.kind, 'series', '两篇专栏也以专栏名为类');
  assert.deepEqual(byName.get('服装穿搭')?.items, ['b1', 'b2']);
  assert.equal(result.assignments.get('a1')?.topic, '萌新AI');
  assert.equal(result.assignments.get('b1')?.topic, '服装穿搭');
  assert.equal(result.assignments.get('b2')?.topic, '服装穿搭');
  assert.ok(!byName.get('萌新AI')?.items.includes('loose'), '非专栏内容不被专栏吸收');
});

test('专栏准入：单篇/两篇也按专栏名成类；标题已属另一个系列优先；回答不继承文章专栏', () => {
  assert.deepEqual([...planSeries([item({ id: '1', title: '选题说明', column: column('c1', '选题集') })]).names], ['选题集']);
  const pair = [
    item({ id: '1', title: '第一篇随想', column: column('c2', '两篇集') }),
    item({ id: '2', title: '第二篇随想', column: column('c2', '两篇集') }),
  ];
  assert.deepEqual([...planSeries(pair).names], ['两篇集']);
  assert.equal(planSeries(pair).byId.size, 2);

  const umbrella = column('c_big', '总专栏');
  const explicit = [
    item({ id: '1', title: '《子系列》第一回：甲', column: umbrella }),
    item({ id: '2', title: '《子系列》第二回：乙', column: umbrella }),
    item({ id: '3', title: '《子系列》第三回：丙', column: umbrella }),
  ];
  const plan = planSeries(explicit);
  assert.deepEqual([...plan.names], ['子系列']);
  assert.ok([...plan.byId.values()].every((seat) => seat.name === '子系列'));

  const answers = Array.from({ length: 3 }, (_, index) =>
    item({ id: `a${index}`, kind: 'answer', title: `回答 ${index}`, column: column('c_a', '某专栏') }),
  );
  assert.equal(planSeries(answers).byId.size, 0, '专栏元数据只对文章（专栏文章）生效');
});

test('分类表不能拆散知乎专栏：专栏文章仍进专栏，分类表只管其余内容', () => {
  const col = column('c_priority', '专栏优先');
  const items = [
    item({ id: 'c1', title: '专栏文章一', column: col, createdAt: 100 }),
    item({ id: 'c2', title: '专栏文章二', column: col, createdAt: 200 }),
    item({ id: 'c3', title: '专栏文章三', column: col, createdAt: 300 }),
    item({ id: 'loose', title: '自定义主题文章', bodyMd: '随便写写' }),
  ];
  // 用户分类表试图把全部文章塞进自定义主题；专栏归属必须优先。
  const taxonomy = parseTaxonomy({ 自定义主题: items.map((entry) => entry.id) });
  const applied = applyTaxonomy(items, taxonomy, true);

  const series = applied.topics.find((topic) => topic.kind === 'series');
  assert.equal(series?.name, '专栏优先', '已成组的专栏应保留为独立分组');
  assert.deepEqual(series?.items, ['c1', 'c2', 'c3'], '专栏文章按发表时间进入专栏');
  for (const id of ['c1', 'c2', 'c3']) {
    assert.equal(applied.assignments.get(id)?.series, '专栏优先', `${id} 的归属应是专栏`);
    assert.equal(items.find((entry) => entry.id === id)?.series, '专栏优先', `${id} 应带上系列标记`);
  }
  const custom = applied.topics.find((topic) => topic.name === '自定义主题');
  assert.deepEqual(custom?.items, ['loose'], '分类表只接管线外的文章');
});
