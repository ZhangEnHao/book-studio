import assert from 'node:assert/strict';
import test from 'node:test';

import { KeywordMatcher, countKeywordReference } from '../host/book/matcher.js';

const TEXTS = [
  '',
  'AI 会取代翻译吗 said email me later HR three 5G GDP',
  'ai said email ai-AI 5g 5g5g',
  '如何评价新能源汽车行业的发展？如何看待这部电影？',
  '考研考研考研，考研党也要考研',
  'aaaaaa',
  '中国中国在在中国人',
  '《活着》里福贵最后活着的意义到底是什么？',
  '47B模型在24GB显卡上的部署指南',
  'aaa AAA aAa a-a aa',
];

const WORDS = [
  'ai', 'hr', '5g', 'gdp', 'aa', 'aaa', 'a', '中国', '考研', '考研党', '活着',
  '汽车', '新能源汽车', '模型', '显卡', '部署', '在', '如何评价', '如何看待',
  'said', 'email', 'three', '电影', '行业', '发展', '意义',
];

test('单遍匹配与逐词匹配结果完全一致（含 ASCII 词边界、重叠与非重叠）', () => {
  const matcher = new KeywordMatcher(WORDS);
  for (const text of TEXTS) {
    const actual = matcher.counts(text);
    for (const word of WORDS) {
      const expected = countKeywordReference(text, word);
      assert.equal(actual.get(word.toLowerCase()) ?? 0, expected, `文本「${text}」词「${word}」`);
    }
  }
});

test('重复词、空词与大小写输入不影响结果', () => {
  const matcher = new KeywordMatcher(['AI', 'ai', '', 'AI', '模型']);
  const counts = matcher.counts('AI 模型 ai said');
  assert.equal(counts.get('ai'), 2);
  assert.equal(counts.get('模型'), 1);
  assert.equal(counts.size, 2);
});
