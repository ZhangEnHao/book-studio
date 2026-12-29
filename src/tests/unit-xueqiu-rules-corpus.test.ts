/**
 * 雪球真实抓取语料回归：通过 buildTopics 这个公开 seam 检验标题句式与词表。
 *
 * 用例来自实际抓取的雪球文章标题，但期望主题只依赖通用词与标题句式，
 * 不依赖具体作者、股票名或系列名；拿不准的仍应留在「其他」。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { buildTopics, loadClassifyRules } from '../host/book/classify.js';
import type { ItemRecord } from '../shared/contracts.js';

const RULES_FILE = path.resolve('packs', 'xueqiu-spyder', 'classify-rules.json');

function item(id: string, title: string): ItemRecord {
  return {
    id,
    kind: 'article',
    title,
    url: `https://xueqiu.com/8601813520/${id}`,
    author: '作者',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd: '',
    images: [],
    fetchedAt: Date.now(),
  };
}

const CASES: Array<[string, string]> = [
  // 市场生态：制度、违规、媒体质疑与基金业乱象
  ['私募冠军疑全靠内幕交易 掌门潜逃客户大呼受伤', '市场生态'],
  ['中材节能IPO上市，到底说明了什么？', '市场生态'],
  ['退市的大门终于敞开！', '市场生态'],
  ['A股10年，分红不敌交易成本！', '市场生态'],
  ['股市扩容，垃圾遍地！', '市场生态'],
  ['中国上市公司品行调查', '市场生态'],
  ['中国分析师都干啥？', '市场生态'],
  ['2012最差分析师', '市场生态'],
  ['姚刚：将严厉打击虚假披露欺诈上市等行为', '市场生态'],
  ['今年澳洲ASX又有39家公司被摘牌（中国石化的澳洲悲歌）', '市场生态'],
  // 财务与会计：支出、回购与融资
  ['吃地沟油的健康元及其股票蹊跷回购事件', '财务与会计'],
  ['英伟达在股市里一共融资多少？', '财务与会计'],
  // 投资理念：方法、思维与公司治理
  ['价值投资如果太容易，世人皆成巴菲特', '投资理念'],
  ['投资之路——从业余走向专业', '投资理念'],
  ['穿越牛熊周期的法宝——企业低成本竞争', '投资理念'],
  ['股票投资，不是金融学，也不是会计学', '投资理念'],
  ['一个业余投资者的思考', '投资理念'],
  // 单篇提及公司不单开章，标题中「水泥」与「股权结构」分数接近时按准确优先留「其他」
  ['海螺水泥与海螺创投的股权结构', '其他'],
  ['投资入“窄门”——永新股份', '投资理念'],
  // 行业观察 / 宏观市场 / 交易复盘 / 读书随笔
  ['一篇无耻的券商研报《祁连山：产能向南北延伸，分享局部景气》', '行业观察'],
  ['澳资源部长：天然气将成澳能源出口新宠', '行业观察'],
  ['IMF警示中国影子银行风险', '宏观市场'],
  ['蓝筹股的春天来了！', '宏观市场'],
  ['2012年A股年终小结', '交易复盘'],
  ['2021投资总结：平平淡淡才是真', '交易复盘'],
  ['现阶段持仓报告', '交易复盘'],
  ['读Morph有感', '读书随笔'],
  // 准确优先：泛词不再误抓，专名与口语短语仍留「其他」
  ['懂得热爱生活，才能战胜股市', '其他'],
  ['少赚一个20倍！', '其他'],
  ['知非即舍！', '其他'],
  ['发小', '其他'],
  ['故乡', '其他'],
  ['外公见过的鲁迅先生', '其他'],
];

test('雪球真实语料：标题信号准确归类，泛词不误抓', () => {
  const items = CASES.map(([title], index) => item(String(index + 1), title));
  const result = buildTopics(items, undefined, loadClassifyRules(RULES_FILE));
  const byId = new Map(result.assignments);
  for (let i = 0; i < CASES.length; i++) {
    const [title, expected] = CASES[i];
    const got = byId.get(String(i + 1))?.topic ?? '其他';
    assert.equal(got, expected, `「${title}」期望 ${expected}，实际 ${got}`);
  }
});

test('上市公司归属：同公司多篇按公司名单独成章，单篇与正文提及不拆碎章', () => {
  const rules = loadClassifyRules(RULES_FILE);
  const titles: Array<[string, string]> = [
    // 广汇能源（含简称「广汇」）满 2 篇，单独成章
    ['广汇能源财务报表再分析', '广汇能源'],
    ['广汇能源资本支出黑洞', '广汇能源'],
    ['但斌高调拜访遭质疑 广汇值不值得广“信”', '广汇能源'],
    // 海螺水泥（含简称「海螺」）满 2 篇，单独成章
    ['海螺水泥三季报', '海螺水泥'],
    ['今晚海螺披露三季报，有事做了。', '海螺水泥'],
    // 贵州茅台（含简称「茅台」）满 2 篇，单独成章
    ['贵州茅台，到底谁在公开作假？', '贵州茅台'],
    ['茅台质疑者“水晶皇”提供的送检报告，本身非常不靠谱！', '贵州茅台'],
    // 仅 1 篇的公司不单独开章，仍按主题归类
    ['中材节能IPO上市，到底说明了什么？', '市场生态'],
    ['数字水泥：1-5月全国水泥利润较去年同期减少168亿', '行业观察'],
    // 正文顺带提到公司，标题无公司归属，不抢走年度复盘
    ['2012年A股年终小结', '交易复盘'],
  ];
  const items = titles.map(([title], index) => {
    const rec = item(String(index + 1), title);
    if (title === '2012年A股年终小结') rec.bodyMd = '今年年初全仓海螺水泥，中途还拿过永新股份。';
    return rec;
  });
  const result = buildTopics(items, undefined, rules);
  const byId = new Map(result.assignments);
  for (let i = 0; i < titles.length; i++) {
    const [title, expected] = titles[i];
    const got = byId.get(String(i + 1))?.topic ?? '其他';
    assert.equal(got, expected, `「${title}」期望 ${expected}，实际 ${got}`);
  }
});
