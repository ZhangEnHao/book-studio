import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTopics, classifyText, classifySignature, loadClassifyRules, type ClassifyRules } from '../host/book/classify.js';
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
 * 跨领域通识题：不依赖某一位作者、某一次抓取或某个专有名词。
 * 期望的是标题的主要题意，而不是正文里偶然出现的一个热词。
 */
const GENERAL_CASES: Array<{ title: string; expect: string }> = [
  { title: '大专毕业能考研究生吗？', expect: '教育' },
  { title: '如何准备大学英语四级考试？', expect: '教育' },
  { title: '孩子不爱学习怎么办？', expect: '教育' },
  { title: '为什么说原生家庭会影响一个人？', expect: '心理' },
  { title: '自恋型人格障碍有哪些表现？', expect: '心理' },
  { title: '如何克服社交焦虑？', expect: '心理' },
  { title: '量子力学和相对论有什么区别？', expect: '科技' },
  { title: '为什么地震后还会有余震？', expect: '科技' },
  { title: '如何看待新能源汽车行业的发展？', expect: '汽车' },
  { title: 'DeepSeek 和 ChatGPT 有什么区别？', expect: '科技' },
  { title: '怎样用 Python 处理 Excel 表格？', expect: '编程' },
  { title: '为什么数据库索引能加快查询？', expect: '编程' },
  { title: '汉武帝为什么要派张骞出使西域？', expect: '历史' },
  { title: '宋朝的科举制度是怎样的？', expect: '历史' },
  { title: '汉代为什么要废除肉刑？', expect: '历史' },
  { title: '基金和股票有什么区别？', expect: '投资' },
  { title: '公司现金流紧张是什么原因？', expect: '投资' },
  { title: '股票分红是怎么算的？', expect: '投资' },
  { title: '心脏支架手术有哪些风险？', expect: '健康' },
  { title: '糖尿病患者日常饮食要注意什么？', expect: '健康' },
  { title: '高血压患者能运动吗？', expect: '健康' },
  { title: '法院判决后对方不履行怎么办？', expect: '法律' },
  { title: '被打伤后怎样申请工伤赔偿？', expect: '法律' },
  { title: '遗产继承需要办理哪些手续？', expect: '法律' },
  { title: '如何评价抖音的推荐算法？', expect: '平台' },
  { title: '为什么现在很多人做自媒体？', expect: '副业' },
  { title: '想开店需要准备什么？', expect: '创业' },
  { title: '如何管理一个十人团队？', expect: '职场' },
  { title: '新手怎样提高写作水平？', expect: '写作' },
  { title: '如何提高文案写作能力？', expect: '写作' },
  { title: '男朋友总是不回消息怎么办？', expect: '情感' },
  { title: '如何看待婚姻里的冷战？', expect: '情感' },
  { title: '电影和原著小说有哪些区别？', expect: '影视' },
  { title: '原神新版本强度怎么样？', expect: '游戏' },
  { title: '有哪些适合男生的短发发型？', expect: '时尚' },
  { title: '第一次坐飞机需要注意什么？', expect: '旅游' },
];

test('跨领域通识题：标题主题明确时归入正确主题', () => {
  const items = GENERAL_CASES.map((entry, index) => item(String(index + 1), entry.title));
  const result = buildTopics(items, undefined, loadClassifyRules());
  const actual = new Map([...result.assignments.entries()].map(([id, value]) => [id, value.topic]));
  const failures = GENERAL_CASES.flatMap((entry, index) => {
    const got = actual.get(String(index + 1));
    return got === entry.expect ? [] : [`「${entry.title}」期望 ${entry.expect}，实际 ${got}`];
  });
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('易混词：执行/继承的日常语义不抢法律主题，书名号不抢影视主题', () => {
  const cases: Array<[string, string]> = [
    ['怎样提升执行力？', '其他'],
    ['他继承了父亲的音乐天赋', '其他'],
    ['《金阁寺》的译者是谁？', '其他'],
    ['如何理解《都柏林人》？', '其他'],
  ];
  for (const [title, expected] of cases) {
    const [got] = classifyText(title, '');
    assert.equal(got, expected, title);
  }
});

test('标题专属词只给标题加分：正文反复出现不把文章带走', () => {
  const rules: ClassifyRules = {
    version: 1,
    minScore: 4,
    titleWeight: 6,
    bodyLimit: 3000,
    bodyWeight: 1,
    strongKeywords: [],
    topics: [
      { name: '甲', keywords: ['交易'], titleOnly: ['盘感'] },
      { name: '乙', keywords: ['其他词'] },
    ],
  };
  const [onlyBody] = classifyText('聊聊最近的想法', '盘感 盘感 盘感 盘感 盘感', undefined, rules);
  assert.equal(onlyBody, '其他');
  const [inTitle] = classifyText('交易到底需不需要盘感', '', undefined, rules);
  assert.equal(inTitle, '甲');
});

test('正文同一关键词饱和计数：重复一百次不等于一百份证据', () => {
  const rules: ClassifyRules = {
    version: 1,
    minScore: 4,
    titleWeight: 6,
    bodyLimit: 3000,
    bodyWeight: 1,
    bodyKeywordCap: 2,
    bodyOnlyMinScore: 0,
    strongKeywords: [],
    topics: [{ name: '投资', keywords: ['股票'] }],
  };
  const [topic, score] = classifyText('今天随便聊聊', '股票'.repeat(100), undefined, rules);
  assert.equal(topic, '其他');
  assert.ok(score < 4, `重复词最多计 2 次，实际得分 ${score}`);
});

test('只有正文命中时需达到更高门槛；标题有信号则不受该门槛限制', () => {
  const rules = { ...loadClassifyRules(), bodyOnlyMinScore: 14 };
  const fillers = Array.from({ length: 80 }, (_, index) => item(`f${index}`, `日常记录第${index}篇`, '普通的一天。'));
  const financeBody = '股票 基金 投资 理财 牛市 熊市 财报 估值 仓位 回撤 分红 复利 定投';
  const titleOnlyVague = [item('1', '今天的随想', financeBody), ...fillers];
  const blocked = buildTopics(titleOnlyVague, undefined, rules);
  assert.equal(blocked.assignments.get('1')?.topic, '其他', '没有标题信号时，零散正文证据不该硬归类');

  const noExtraGate = buildTopics(structuredClone(titleOnlyVague), undefined, { ...rules, bodyOnlyMinScore: 0 });
  assert.equal(noExtraGate.assignments.get('1')?.topic, '投资', '正文证据本身足以达到普通门槛');

  const [withTitle] = classifyText('基金和股票的区别', '日常记录', undefined, rules);
  assert.equal(withTitle, '投资', '标题命中时只按普通门槛判断');
});

test('分类签名覆盖新增的规则字段', () => {
  const rules = loadClassifyRules();
  const signature = classifySignature(rules);
  assert.match(signature, /"classifier":20/);
  assert.notEqual(classifySignature({ ...rules, bodyWeight: 1 }), signature);
  assert.notEqual(classifySignature({ ...rules, bodyOnlyMinScore: 99 }), signature);
  assert.notEqual(classifySignature({ ...rules, domains: [] }), signature);
  assert.notEqual(classifySignature({ ...rules, companyTopics: [{ name: '示例公司' }] }), signature);
  const changed = {
    ...rules,
    topics: rules.topics.map((topic, index) => (index === 0 ? { ...topic, titleOnly: ['测试专属词'] } : topic)),
  };
  assert.notEqual(classifySignature(changed), signature);
});

test('两段式领域闸口：领域命中时只在候选主题里打分，标题句式仍全局优先', () => {
  const rules = {
    ...loadClassifyRules(),
    domains: [
      { domain: '法律', match: '违法|法律制裁', topics: ['法律'] },
      { domain: '电商', match: '电商|网店', topics: ['电商', '副业'] },
    ],
    titlePatterns: [
      { topic: '社会', match: '冠姓权', priority: 20 },
      ...(loadClassifyRules().titlePatterns ?? []),
    ],
  };
  const items = [
    item('1', '员工加班没有加班费违法吗？', '公司 领导 同事 工作 薪资'),
    item('2', '电商客服转岗电商运营岗位机会大吗？', '创业 副业 赚钱'),
    item('3', '如果你是女生，你会在意孩子的冠姓权吗？', ''),
  ];
  const result = buildTopics(items, undefined, rules);
  assert.equal(result.assignments.get('1')?.topic, '法律');
  assert.equal(result.assignments.get('2')?.topic, '电商');
  assert.equal(result.assignments.get('3')?.topic, '社会');
});
