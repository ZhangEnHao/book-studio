import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTopics, classifyText, loadClassifyRules, type ClassifyRules } from '../host/book/classify.js';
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

/**
 * 通识领域的主题覆盖：外贸/体育/摄影/时尚/军事/美食/旅游/汽车/房产。
 *
 * 这些题原先要么掉进「其他」，要么被邻近主题抢走（足球归影视、原神归影视、
 * 新能源汽车归科技、机票归生活）。每条都取通用问法，不含只有某位作者才会用的说法。
 */
const DOMAIN_CASES: Array<[string, string]> = [
  ['外贸开发信怎么提高回复率？', '外贸'],
  ['阿里巴巴国际站运营怎么做？', '外贸'],
  ['西甲联赛冠军是谁？', '体育'],
  ['国家队足球比赛怎么看？', '体育'],
  ['如何拍出虚化的人像？', '摄影'],
  ['为什么女生的短发显得脸小？', '时尚'],
  ['导弹和航母哪个更厉害？', '军事'],
  ['红烧肉怎么做才好吃？', '美食'],
  ['去日本旅游需要办签证吗？', '旅游'],
  ['新能源汽车和燃油车怎么选？', '汽车'],
  ['买房还是租房更划算？', '房产'],
  ['原神新版本强度怎么样？', '游戏'],
];

test('通识领域：外贸/体育/摄影/时尚/军事/美食/旅游/汽车/房产各自有归属', () => {
  const rules = loadClassifyRules();
  const failures: string[] = [];
  for (const [title, expect] of DOMAIN_CASES) {
    const [got] = classifyText(title, '', undefined, rules);
    if (got !== expect) failures.push(`「${title}」期望 ${expect}，实际 ${got}`);
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('词表覆盖：生活领域主题一个都不能少（防止改词表时悄悄删掉整类）', () => {
  const names = new Set(loadClassifyRules().topics.map((topic) => topic.name));
  for (const name of ['外贸', '体育', '摄影', '时尚', '军事', '美食', '旅游', '汽车', '房产', '游戏']) {
    assert.ok(names.has(name), `词表里应有主题「${name}」`);
  }
});

test('ASCII 关键词按词边界匹配：ai 命中「AI」，不命中 said / email', () => {
  const rules: ClassifyRules = {
    version: 1,
    minScore: 4,
    titleWeight: 6,
    bodyLimit: 3000,
    bodyWeight: 1,
    strongKeywords: [],
    topics: [{ name: '科技', keywords: ['ai'] }],
  };
  const [hit] = classifyText('AI 会取代翻译吗', '', undefined, rules);
  assert.equal(hit, '科技');
  const [saidMiss] = classifyText('He said email me later', '', undefined, rules);
  assert.equal(saidMiss, '其他');
});

test('体育与游戏不再借道影视：这两个主题各自成章', () => {
  const rules = loadClassifyRules();
  const items = [
    item('1', '总决赛谁能赢？'),
    item('2', '英雄联盟世界赛怎么打？'),
    item('3', '如何评价这部电影？'),
  ];
  const result = buildTopics(items, undefined, rules);
  assert.equal(result.assignments.get('2')?.topic, '游戏');
  assert.equal(result.assignments.get('3')?.topic, '影视');
});

test('兜底主题「评价」：没有领域词的看法题归评价，领域明确的仍归领域', () => {
  const rules = loadClassifyRules();
  assert.ok(rules.topics.some((topic) => topic.name === '评价'), '词表里应有兜底主题「评价」');
  assert.equal(rules.fallback?.topic, '评价');
  const cases: Array<[string, string]> = [
    ['如何看待杨振宁这个人？', '评价'],
    ['如何评价王耀武？', '评价'],
    ['如何看待全世界的右转风潮?', '评价'],
    ['如何评价这部电影？', '影视'],
    ['如何评价这个社会现象？', '社会'],
    ['如何看待新能源汽车行业的发展？', '汽车'],
  ];
  for (const [title, expected] of cases) {
    const [got] = classifyText(title, '', undefined, rules);
    assert.equal(got, expected, `「${title}」期望 ${expected}，实际 ${got}`);
  }
});

test('兜底只在规则判不出来时生效：有主题词就不改判', () => {
  const rules: ClassifyRules = {
    version: 1,
    minScore: 4,
    titleWeight: 6,
    bodyLimit: 3000,
    bodyWeight: 1,
    strongKeywords: [],
    topics: [
      { name: '评价', keywords: [] },
      { name: '汽车', keywords: ['汽车'] },
    ],
    fallback: { topic: '评价', match: '^如何评价' },
  };
  const [fallbackHit] = classifyText('如何评价某位名人', '', undefined, rules);
  assert.equal(fallbackHit, '评价');
  const [domainWins] = classifyText('如何评价这款汽车', '', undefined, rules);
  assert.equal(domainWins, '汽车');
});
