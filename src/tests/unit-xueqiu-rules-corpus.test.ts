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
  ['从博时精选10亿元老鼠巨仓到广汇能源600256', '市场生态'],
  ['广汇能源：曲线买卖自家股票 涉嫌严重违规', '市场生态'],
  ['本人已实名向中国证监会递交材料举报广汇能源张建国个人账户问题', '市场生态'],
  ['今年澳洲ASX又有39家公司被摘牌（中国石化的澳洲悲歌）', '市场生态'],
  ['转发“广汇能源”关于市场质疑的公司回复', '市场生态'],
  // 财务与会计：财务报表、支出、回购与融资
  ['广汇能源财务报表再分析', '财务与会计'],
  ['广汇能源资本支出黑洞', '财务与会计'],
  ['2000年以来海螺水泥年度业绩统计表', '财务与会计'],
  ['但斌新疆首富调研秀遭质疑 广汇能源现金流被指濒临断裂', '财务与会计'],
  ['吃地沟油的健康元及其股票蹊跷回购事件', '财务与会计'],
  ['英伟达在股市里一共融资多少？', '财务与会计'],
  // 投资理念：方法、思维与公司治理
  ['价值投资如果太容易，世人皆成巴菲特', '投资理念'],
  ['投资之路——从业余走向专业', '投资理念'],
  ['穿越牛熊周期的法宝——企业低成本竞争', '投资理念'],
  ['股票投资，不是金融学，也不是会计学', '投资理念'],
  ['一个业余投资者的思考', '投资理念'],
  ['海螺水泥与海螺创投的股权结构', '投资理念'],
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
