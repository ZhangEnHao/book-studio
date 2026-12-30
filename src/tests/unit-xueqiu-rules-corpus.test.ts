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

test('完整正文下的通用规则：叙事标题按正文归类，个股标题不再被「美元/泡沫」带成宏观', () => {
  const rules = loadClassifyRules(RULES_FILE);
  const cases: Array<[string, string, string]> = [
    // 标题无领域词，但正文是清晰的财报/持仓/投资理念分析
    ['资本巨像必将坍塌', '财务与会计', '中报显示在建工程110亿元迟迟未转固，固定资产折旧与财务报表利润存在巨大差异，计提减值后净利润下滑。'],
    ['少赚一个20倍！', '交易复盘', '回看自己曾经持仓20多万股，持有两年后清仓卖出，换仓建仓另一只股票，仓位操作记录与交易计划复盘：当初卖出后股价飙涨，后来买进的矿业股却连连下跌，这次操作失误值得复盘。'],
    ['一哥的真功夫！', '市场生态', '作为公募基金经理重仓的个股跌幅惨重，基金净值到底该如何定义？市场质疑不断，私募大佬的高调调研秀背后是利益输送的猜疑。基金业与证券监管该管一管这些分析师与基金经理，重组概念炒作与违规操作伤害的是普通投资者。'],
    ['知非即舍！', '投资理念', '价值投资之道贵在知非即舍：发现手头企业出现问题就应及时卖出，别抱幻想，别做梦企业解决这些问题后股票会价值几何。价值投资必须遵守投资纪律与交易原则，逆向投资也只能投没有问题的企业，这才是安全边际与长期主义的保障。'],
    // 「29亿美元」「名酒泡沫」不该把个股/行业文章误判成宏观市场
    ['巴菲特1990年买进的银行，当时市值仅为29亿美元！', '行业观察', '1990年买入银行股，市净率与估值极低，银行行业的资产质量与基本面被市场低估，是一次逆向投资。'],
    ['上市白酒企业的“名酒”泡沫', '行业观察', '白酒行业产能、产量与毛利率数据，行业收入与利润总额增速，整体市值与供需格局的变化。'],
    // 公司治理黑箱与媒体揭假归市场生态
    ['某公司间接大股东调查', '市场生态', '媒体调查披露实际控制人通过代持与傀儡股东隐藏持股，涉嫌虚假披露与利益输送，受到市场质疑。'],
    ['到底谁在公开作假？', '市场生态', '公司公布的数据经过挑选，涉嫌虚增利润与作假，检测报告被质疑不公正、不客观。'],
  ];
  const items = cases.map(([title, , bodyMd], index) => ({
    ...item(String(index + 1), title),
    bodyMd,
    url: `https://xueqiu.com/author/${index + 1}`,
  }));
  const result = buildTopics(items, undefined, rules);
  const byId = new Map(result.assignments);
  for (let i = 0; i < cases.length; i++) {
    const [title, expected] = cases[i];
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

test('公司短别名作比喻或枚举时不建公司章', () => {
  const rules = loadClassifyRules(RULES_FILE);
  const titles = [
    'X中茅台可以休矣',
    '日常吐槽：市场涌现几十只茅台与腾讯',
    '《扁鹊见蔡桓公》在讲什么？',
    '假如站在1884年，你该如何创造可口可乐——芒格演讲摘录',
  ];
  const result = buildTopics(titles.map((title, index) => item(String(index + 1), title)), undefined, rules);
  const byId = new Map(result.assignments);
  for (let i = 0; i < titles.length; i += 1) {
    assert.notEqual(byId.get(String(i + 1))?.topic, '贵州茅台', `「${titles[i]}」不应归到贵州茅台`);
  }
  assert.equal(byId.get('3')?.topic, '读书随笔');
  assert.equal(byId.get('4')?.topic, '读书随笔');
});

test('投资人物、人物访谈、高尔夫与公司归属：通用题材按标题句式成类，泛词不误判', () => {
  const rules = loadClassifyRules(RULES_FILE);
  const cases: Array<[string, string]> = [
    // 投资大师的原文、信件、股东会与身边人物
    ['巴菲特公开发表的第一篇文章：《The Security I like best》', '投资人物'],
    ['巴菲特2025年感恩节信（中文译文）', '投资人物'],
    ['“99%和1%”——巴菲特1972年给喜诗糖果总裁的一封信', '投资人物'],
    ['巴菲特身边的隐藏巨富们之 Bill Scott', '投资人物'],
    // 演讲/访谈/录像：读书随笔的「演讲摘录」优先级更高，不被抢走
    ['丁磊2005年在浙大的演讲', '人物访谈'],
    ['乔布斯1992年在麻省理工的讲座 1/3', '人物访谈'],
    ['黄仁勋接受央视《面对面》栏目采访的视频', '人物访谈'],
    ['芒格演讲摘录', '读书随笔'],
    // 高尔夫爱好与赛事
    ['第38场球“破百”了', '高尔夫'],
    ['几乎破九暨人生第一个Eagle', '高尔夫'],
    ['高尔夫记杆小程序的说明书', '高尔夫'],
    // 「量化工具」里的「化工」不是化工行业
    ['借助量化工具进步', '其他'],
  ];
  const items = cases.map(([title], index) => item(String(index + 1), title));
  const result = buildTopics(items, undefined, rules);
  const byId = new Map(result.assignments);
  for (let i = 0; i < cases.length; i += 1) {
    const [title, expected] = cases[i];
    const got = byId.get(String(i + 1))?.topic ?? '其他';
    assert.equal(got, expected, `「${title}」期望 ${expected}，实际 ${got}`);
  }
});

test('公司归属：潮玩上市公司及旗下 IP 达到篇数门槛后单独成章', () => {
  const rules = loadClassifyRules(RULES_FILE);
  const titles = [
    '『泡泡玛特城市乐园』半日游',
    '泡泡玛特打开了我的送礼新思路',
    '北京王府中环“星星人”特展',
  ];
  const result = buildTopics(titles.map((title, index) => item(String(index + 1), title)), undefined, rules);
  const byId = new Map(result.assignments);
  for (let i = 0; i < titles.length; i += 1) {
    assert.equal(byId.get(String(i + 1))?.topic, '泡泡玛特', `「${titles[i]}」应归入泡泡玛特`);
  }
});
