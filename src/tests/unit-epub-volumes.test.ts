/**
 * EPUB 按体积自动分卷的规划边界：
 * 1. 不设上限时保持单卷（与旧行为一致，产物仍在书根目录）；
 * 2. 按每篇估算字节切卷：不超上限、不漏篇、不重复、主题顺序不变；
 * 3. 单篇就超上限时单独成卷并标出，不把整本书卡死；
 * 4. 同时受篇数上限与体积上限约束；跨卷主题带「（续N）」且各卷目录重新编号。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { ItemRecord } from '../shared/contracts.js';
import type { TopicDraft } from '../host/book/classify.js';
import { planEpubVolumes } from '../host/pipeline/volumes.js';

function item(id: string): ItemRecord {
  return { id, kind: 'answer', title: `篇 ${id}`, bodyMd: '', url: '', createdAt: 0, voteup: 0 } as ItemRecord;
}

function topics(groups: Record<string, string[]>): TopicDraft[] {
  return Object.entries(groups).map(([name, items], index) => ({
    name,
    dir: `${String(index + 1).padStart(2, '0')}_${name}`,
    items,
    kind: 'topic',
  }));
}

function idsOf(volume: { topics: TopicDraft[] }): string[] {
  return volume.topics.flatMap((topic) => topic.items);
}

test('不设体积与篇数上限时保持单卷，产物落在书根目录', () => {
  const top = topics({ 甲: ['1', '2'], 乙: ['3'] });
  const items = new Map(['1', '2', '3'].map((id) => [id, item(id)]));
  const plans = planEpubVolumes({
    topics: top,
    itemsById: items,
    itemBytes: new Map([['1', 100], ['2', 100], ['3', 100]]),
  });
  assert.equal(plans.length, 1);
  assert.equal(plans[0]!.dirName, '');
  assert.deepEqual(idsOf(plans[0]!), ['1', '2', '3']);
  assert.deepEqual(plans[0]!.oversized, []);
});

test('按体积切卷：每卷不超上限、不漏篇、保序', () => {
  const top = topics({ 甲: ['1', '2', '3'], 乙: ['4', '5'] });
  const items = new Map(['1', '2', '3', '4', '5'].map((id) => [id, item(id)]));
  const bytes = new Map([['1', 30], ['2', 30], ['3', 30], ['4', 30], ['5', 30]]);
  const plans = planEpubVolumes({ topics: top, itemsById: items, itemBytes: bytes, maxBytes: 80, overheadBytes: 0 });
  assert.deepEqual(plans.map(idsOf), [['1', '2'], ['3', '4'], ['5']]);
  assert.deepEqual(plans.map((p) => p.dirName), ['第1卷', '第2卷', '第3卷']);
  for (const plan of plans) {
    assert.ok(plan.items.reduce((sum, it) => sum + (bytes.get(it.id) ?? 0), 0) <= 80, '每卷不超过体积预算');
  }
  assert.equal(plans[0]!.topics[0]!.name, '甲');
  assert.equal(plans[1]!.topics[0]!.name, '甲（续1）');
  assert.equal(plans[1]!.topics[1]!.name, '乙');
  assert.equal(plans[2]!.topics[0]!.name, '乙（续1）');
  assert.deepEqual(plans[1]!.topics.map((t) => t.dir), ['01_甲', '02_乙']);
});

test('单篇就超过上限时单独成卷并标为 oversized，不漏也不卡死', () => {
  const top = topics({ 甲: ['1', '2', '3'] });
  const items = new Map(['1', '2', '3'].map((id) => [id, item(id)]));
  const bytes = new Map([['1', 10], ['2', 5000], ['3', 10]]);
  const plans = planEpubVolumes({ topics: top, itemsById: items, itemBytes: bytes, maxBytes: 100, overheadBytes: 0 });
  assert.deepEqual(plans.map(idsOf), [['1'], ['2'], ['3']]);
  assert.deepEqual(plans[1]!.oversized, ['2']);
  assert.deepEqual(plans[0]!.oversized, []);
});

test('体积上限与篇数上限同时生效', () => {
  const top = topics({ 甲: ['1', '2', '3', '4'] });
  const items = new Map(['1', '2', '3', '4'].map((id) => [id, item(id)]));
  const bytes = new Map([['1', 10], ['2', 10], ['3', 10], ['4', 10]]);
  const plans = planEpubVolumes({ topics: top, itemsById: items, itemBytes: bytes, maxBytes: 1000000, maxItems: 2 });
  assert.deepEqual(plans.map(idsOf), [['1', '2'], ['3', '4']]);
});
