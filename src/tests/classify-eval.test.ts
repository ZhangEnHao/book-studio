import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTopics, loadClassifyRules } from '../host/book/classify.js';
import type { ItemRecord } from '../shared/contracts.js';

/**
 * 固定评测集：覆盖用户反馈过的错例和通用问法。
 * 这些样例只通过 buildTopics 这个公开 seam 观察结果，不绑定打分细节。
 */
const CASES: Array<{ title: string; expect: string; body?: string }> = [
  { title: '如何评价国漫《狐妖小红娘》？', expect: '影视' },
  { title: '如何评价电影《某某作品》？', expect: '影视', body: '爱情 情感 结婚 恋爱 生活 家庭' },
  { title: '如何评价这部电视剧？', expect: '影视', body: '爱情 情感 结婚 恋爱' },
  { title: '如何评价这个社会现象？', expect: '社会' },
  { title: '哪一个窍门永久地改变了你的写作能力?', expect: '写作' },
  { title: '你在知乎上认真写下的回答，却只有寥寥几个赞时，是什么让你还愿意继续写下去？', expect: '写作' },
  { title: '怎么丢掉学历崇拜?', expect: '教育' },
  { title: '如何理解「女性困境」？', expect: '社会' },
  { title: '如果你是女生，你会在意孩子的冠姓权吗？', expect: '社会' },
  { title: '感觉「过去的自己」很蠢，无法释怀怎么办?', expect: '心理' },
  { title: '如何避免自认为思想境界高于他人而产生的优越感？', expect: '心理' },
  { title: '现在这个社会，到底还有没有爱情？我说的是纯粹的爱情？', expect: '情感' },
  { title: '爱一个人，是因为「相似性」？ 还是「互补性」?', expect: '情感' },
  { title: '在中国搭讪有多难？？', expect: '情感' },
  { title: '小红书的价值观是什么？', expect: '平台' },
  { title: '知乎上发布的回答会遭到限流吗？', expect: '平台' },
  { title: '黑社会性质组织犯罪怎么认定', expect: '法律' },
  { title: '前端工程化解决了什么问题', expect: '编程' },
  {
    title: '交易到底需要不需要盘感？',
    expect: '投资',
    body: '交易系统不是几行代码。程序化交易只是把交易规则变成代码，盘感、止盈、止损和仓位管理才是关键。',
  },
  {
    title: '为什么所有人都在告诉我好好学习？',
    expect: '教育',
    body: '好好学习不是死记硬背，而是学以致用。编程、代码、程序员和人工智能都只是工具，学习动力来自现实需要。',
  },
];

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

test('分类评测集：固定样例全部命中预期主题', () => {
  const items = CASES.map((entry, index) => item(String(index + 1), entry.title, entry.body ?? ''));
  const result = buildTopics(items, undefined, loadClassifyRules());
  const actual = new Map([...result.assignments.entries()].map(([id, value]) => [id, value.topic]));
  const failures = CASES.flatMap((entry, index) => {
    const got = actual.get(String(index + 1));
    return got === entry.expect ? [] : [`「${entry.title}」期望 ${entry.expect}，实际 ${got}`];
  });
  assert.deepEqual(failures, [], failures.join('\n'));
});
