/**
 * 专栏归属 + 标题主干认亲：没挂 column 元数据、但标题主干与某专栏已有文章一致时，
 * 并入该专栏，而不是另起一个同名标题系列或散进规则主题。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTopics, loadClassifyRules, planSeries } from '../host/book/classify.js';
import type { ItemRecord } from '../shared/contracts.js';

function item(id: string, title: string, columnTitle?: string, createdAt = 0): ItemRecord {
  const record: ItemRecord = {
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
  if (columnTitle) record.column = { id: `c_${columnTitle}`, title: columnTitle };
  return record;
}

test('标题同主干的无专栏文章并入对应专栏，不另起同名系列', () => {
  const col = { id: 'c_travel', title: '菲律宾旅游攻略' };
  const items = [
    item('c1', '玩转菲律宾——薄荷岛篇！', col.title, 100),
    item('c2', '马尼拉湾的夕阳：“双标”是菲律宾人最后的自豪！', col.title, 200),
    item('c3', '马尼拉湾的夕阳：（3）马尼拉的“都市传说”，这里的人比鬼更凶恶', col.title, 300),
    item('a4', '马尼拉湾的夕阳：（4） “幸存者”不会一直幸运', undefined, 400),
    item('a14', '马尼拉湾的夕阳（14）：在海外，“朋友”少了并不是坏事！', undefined, 1400),
    item('a16', '马尼拉湾的夕阳（16）：绑匪掏空受害人的4个步骤', undefined, 1600),
    item('a17', '马尼拉湾的夕阳（17）：赌场的保安们荷枪实弹，但其实屁事不干', undefined, 1700),
    item('other', '绑匪太猖狂，靠法律也解决不了问题，只能靠自己！', undefined, 1800),
  ];
  const plan = planSeries(items);
  for (const id of ['c1', 'c2', 'c3', 'a4', 'a14', 'a16', 'a17']) {
    assert.equal(plan.byId.get(id)?.name, '菲律宾旅游攻略', `${id} 应归到专栏`);
  }
  assert.equal(plan.byId.get('other'), undefined, '与专栏无关的文章不被吸收');

  const result = buildTopics(items, undefined, loadClassifyRules());
  const topic = result.topics.find((t) => t.name === '菲律宾旅游攻略');
  assert.ok(topic, '应有「菲律宾旅游攻略」主题');
  assert.equal(topic?.kind, 'series');
  assert.deepEqual(
    [...(topic?.items ?? [])].sort(),
    ['a14', 'a16', 'a17', 'a4', 'c1', 'c2', 'c3'],
  );
  assert.ok(!result.topics.some((t) => t.name === '马尼拉湾的夕阳'), '不该再另起「马尼拉湾的夕阳」独立主题');
});

test('多个专栏同主干时不做模糊合并，避免张冠李戴', () => {
  const items = [
    item('1', '系列甲（1）：第一篇', '专栏A'),
    item('2', '系列甲（2）：第二篇', '专栏B'),
    item('3', '系列甲（3）：第三篇'),
  ];
  const plan = planSeries(items);
  assert.equal(plan.byId.get('3'), undefined, '主干同时属于两个专栏时不猜归属');
});
