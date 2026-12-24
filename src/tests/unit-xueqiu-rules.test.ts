/**
 * 雪球引擎包的通用投资领域分类规则（适用于任意雪球用户，不是某位作者的定制表）。
 *
 * 规则是引擎包自带的数据文件，通过 pack.json 的 classifyRules 声明；
 * 宿主不存在站点专属分支，某本书仍可用 _classify_rules.json 覆盖。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { buildTopics, classifyText, loadClassifyRules, resolveClassifyRulesPath } from '../host/book/classify.js';
import type { ItemRecord } from '../shared/contracts.js';

const PACK_DIR = path.resolve('packs', 'xueqiu-spyder');
const RULES_FILE = path.join(PACK_DIR, 'classify-rules.json');

function article(id: string, title: string, bodyMd = ''): ItemRecord {
  return {
    id,
    kind: 'article',
    title,
    url: `https://xueqiu.com/u/${id}`,
    author: '任意作者',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd,
    images: [],
    fetchedAt: Date.now(),
  };
}

test('规则路径选择：书级覆盖 > 包级规则 > 全局默认，且拒绝越界路径', () => {
  const bookOverride = path.join(PACK_DIR, '_classify_rules.json');
  assert.equal(
    resolveClassifyRulesPath({ dir: PACK_DIR, classifyRules: 'classify-rules.json' }, bookOverride),
    bookOverride,
    '书目录里的覆盖规则优先级最高',
  );
  assert.equal(
    resolveClassifyRulesPath({ dir: PACK_DIR, classifyRules: 'classify-rules.json' }, undefined),
    RULES_FILE,
    '引擎包声明的规则应被解析为包内路径',
  );
  assert.equal(resolveClassifyRulesPath({ dir: PACK_DIR }, undefined), undefined, '没有声明时用全局规则');
  assert.equal(
    resolveClassifyRulesPath({ dir: PACK_DIR, classifyRules: '../classify-rules.json' }, undefined),
    undefined,
    '包级规则不允许越出包目录',
  );
});

test('雪球通用投资领域规则：能加载，主题名与关键词不重复', () => {
  const rules = loadClassifyRules(RULES_FILE);
  assert.ok(rules.version >= 1);
  assert.ok(rules.topics.length >= 6, `投资领域主题应覆盖主要角度，实际 ${rules.topics.length} 个`);
  const seen = new Map<string, string>();
  for (const topic of rules.topics) {
    assert.match(topic.name, /^[\u4e00-\u9fa5]{2,6}$/, `主题名「${topic.name}」应是 2–6 个汉字`);
    for (const word of [...(topic.keywords ?? []), ...(topic.titleOnly ?? [])]) {
      const key = word.toLowerCase();
      assert.equal(seen.get(key), undefined, `「${word}」同时属于 ${seen.get(key)} 与 ${topic.name}`);
      seen.set(key, topic.name);
    }
  }
  for (const word of rules.strongKeywords ?? []) {
    assert.ok(seen.has(word.toLowerCase()), `强信号词「${word}」必须属于某个主题的标题词表`);
  }
});

test('雪球通用投资领域规则：公开投资文章按领域主题归类，不被知乎生活词带偏', () => {
  const rules = loadClassifyRules(RULES_FILE);
  const cases: Array<[string, string]> = [
    ['如何读懂一家公司的资产负债表？', '财务与会计'],
    ['净利润、毛利率与自由现金流怎么分析？', '财务与会计'],
    ['价值投资中的安全边际与能力圈', '投资理念'],
    ['长期主义、复利与耐心：投资体系漫谈', '投资理念'],
    ['光伏行业的供需格局与产能周期', '行业观察'],
    ['集运运价与航运竞争格局分析', '行业观察'],
    ['美联储降息对汇率与通胀的影响', '宏观市场'],
    ['牛市与熊市：大盘估值与流动性', '宏观市场'],
    ['本周调仓与持仓复盘', '交易复盘'],
    ['读书笔记与随笔：投资的常识', '读书随笔'],
    ['资本运营的架构', '投资理念'],
    ['$贵州茅台(600519)$ 的估值与分红', '财务与会计'],
  ];
  for (const [title, expected] of cases) {
    const [got, score] = classifyText(title, '', undefined, rules);
    assert.equal(got, expected, `「${title}」期望 ${expected}，实际 ${got}（分数 ${score.toFixed(1)}）`);
  }
  // 通用词表不应把游记/自然景物误判成科技，也不该把「架构」当编程。
  const [travel] = classifyText('海洋-森林-草原贯通线的大洋路', '', undefined, rules);
  assert.notEqual(travel, '科技');
  const [architecture] = classifyText('资本运营的架构', '', undefined, rules);
  assert.notEqual(architecture, '编程');
});

test('雪球规则是领域通用而非针对单一作者：不含特定作者系列名或地名', () => {
  const raw = fs.readFileSync(RULES_FILE, 'utf8');
  for (const overfit of ['我与考拉', '小兵张嘎', '投资交易之道', '资本运营恪守', '墨尔本', '大洋路', '自在谷']) {
    assert.equal(raw.includes(overfit), false, `通用规则不应写入特定作者的系列/地名「${overfit}」`);
  }
});
