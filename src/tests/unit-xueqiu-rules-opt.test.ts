/**
 * 雪球通用投资领域规则的词义消歧与覆盖率（作者无关）。
 *
 * 分层目标：
 * - 精确率：多义词（架构、定位、机制）必须按上下文判定，裸词不抢主题；
 * - 覆盖率：通用投资话题不该因为词表缺口掉进「其他」；
 * - 拒识：与投资无关的内容仍应留在「其他」，不硬归类。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { classifyText, loadClassifyRules } from '../host/book/classify.js';

const RULES_FILE = path.resolve('packs', 'xueqiu-spyder', 'classify-rules.json');
const rules = loadClassifyRules(RULES_FILE);

test('词义消歧：上下文短语定主题，裸词与多义词不误归编程/科技', () => {
  const cases: Array<[string, string]> = [
    ['资本运营的架构', '投资理念'],
    ['$贵州茅台(600519)$ 的估值与分红', '财务与会计'],
    ['光伏行业的供需格局与产能周期', '行业观察'],
    ['美联储降息对汇率与通胀的影响', '宏观市场'],
  ];
  for (const [title, expected] of cases) {
    const [got] = classifyText(title, '', undefined, rules);
    assert.equal(got, expected, `「${title}」期望 ${expected}，实际 ${got}`);
  }
  // 单独出现「架构」「海洋」「森林」这类跨领域词时，雪球投资规则应 abstain，不硬塞主题。
  for (const title of ['架构', '海洋与森林', '今天天气不错，出门散步']) {
    const [got] = classifyText(title, '', undefined, rules);
    assert.equal(got, '其他', `「${title}」没有投资语境，应留在「其他」，实际 ${got}`);
  }
});

test('词表覆盖：常见通用投资角度有对应主题，不因词表缺口落入「其他」', () => {
  const cases: Array<[string, string]> = [
    ['中小微企业举债经营的资本定位', '投资理念'],
    ['家族财富传承机制的缺失', '投资理念'],
    ['公司治理结构与管理层激励机制', '投资理念'],
    ['指数基金定投与长期收益率', '投资理念'],
    ['如何从零开始学习财务分析？', '财务与会计'],
    ['聊聊我这些年读过的商业经典', '读书随笔'],
  ];
  for (const [title, expected] of cases) {
    const [got, score] = classifyText(title, '', undefined, rules);
    assert.equal(got, expected, `「${title}」期望 ${expected}，实际 ${got}（分数 ${score.toFixed(1)}）`);
  }
});
