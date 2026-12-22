import assert from 'node:assert/strict';
import test from 'node:test';

import { discoverWords } from '../host/book/discover.js';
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

test('新词发现：三篇反复出现的词会生成一个单词主题', () => {
  const items = [
    item('1', '黑社会是怎么运作的', '黑社会 组织 涉黑'),
    item('2', '聊聊黑社会', '黑社会 势力 犯罪'),
    item('3', '黑社会题材电影', '黑社会 人物 关系'),
    item('4', '黑社会题材的另一面', '黑社会 关系 利益'),
  ];
  const found = discoverWords(items, { knownWords: ['社会', '犯罪', '电影'] });
  assert.ok(found.some((topic) => topic.name === '黑社会'), `应发现「黑社会」，实际 ${found.map((t) => t.name).join(',')}`);
  const topic = found.find((entry) => entry.name === '黑社会');
  assert.deepEqual(topic?.items, ['1', '2', '3', '4']);
});

test('新词发现：只出现一两篇的词不会生成主题', () => {
  const items = [
    item('1', '黑社会是怎么运作的', '黑社会 涉黑'),
    item('2', '黑社会势力', '黑社会 犯罪'),
    item('3', '今天吃了火锅', '火锅 很好吃'),
  ];
  const found = discoverWords(items, { knownWords: ['社会', '犯罪', '火锅'] });
  assert.equal(found.some((topic) => topic.name === '黑社会'), false);
  assert.equal(found.length, 0);
});

test('新词发现：停用词不会成为主题', () => {
  const items = [
    item('1', '我们为什么总是这样', '这个 什么 因为 所以'),
    item('2', '你们怎么看待这个问题', '这个 什么 因为 所以'),
    item('3', '他们到底想说什么', '这个 什么 因为 所以'),
  ];
  assert.deepEqual(discoverWords(items), []);
});

test('新词发现：长短词重叠时只保留更通用的短词', () => {
  const items = [
    item('1', '考研党的一天', '考研 考研党 备考'),
    item('2', '考研党怎么复习', '考研 考研党 备考'),
    item('3', '考研党常见误区', '考研 考研党 备考'),
    item('4', '考研党要不要报班', '考研 考研党 备考'),
  ];
  const found = discoverWords(items, { knownWords: ['备考'] });
  const names = found.map((topic) => topic.name);
  assert.ok(names.includes('考研'), `应保留「考研」，实际 ${names.join(',')}`);
  assert.equal(names.includes('考研党'), false, '不应同时生成「考研党」');
});

test('新词发现：正文高频虚词不会成为主题', () => {
  const items = [
    item('1', '写作能力怎么练', '你的 的人 都是 那么 只是 了一 你的 的人 都是'),
    item('2', '写作能力怎么提高', '你的 的人 都是 那么 只是 了一 你的 的人 都是'),
    item('3', '写作能力靠什么', '你的 的人 都是 那么 只是 了一 你的 的人 都是'),
    item('4', '写作能力有什么用', '你的 的人 都是 那么 只是 了一 你的 的人 都是'),
  ];
  const found = discoverWords(items, { knownWords: ['写作能力'] });
  const names = found.map((topic) => topic.name);
  for (const bad of ['你的', '的人', '都是', '那么', '只是', '了一']) {
    assert.equal(names.includes(bad), false, `虚词「${bad}」不应成为主题，实际 ${names.join(',')}`);
  }
});

test('新词发现：正文反复出现但标题没出现的词不会成为主题', () => {
  const items = [
    item('1', '第一篇随笔', '外星文明 外星文明 外星文明'),
    item('2', '第二篇随笔', '外星文明 外星文明 外星文明'),
    item('3', '第三篇随笔', '外星文明 外星文明 外星文明'),
    item('4', '第四篇随笔', '外星文明 外星文明 外星文明'),
  ];
  const found = discoverWords(items);
  assert.equal(found.some((topic) => topic.name === '外星文明'), false, '标题没有出现时不应生成主题');
});

test('新词发现：纯数字和无意义虚词不会成为候选', () => {
  const items = [
    item('1', '2020 年的没有 一下', '20 没有 一下 20 没有 一下'),
    item('2', '2021 年的没有 一下', '20 没有 一下 20 没有 一下'),
    item('3', '2022 年的没有 一下', '20 没有 一下 20 没有 一下'),
    item('4', '2023 年的没有 一下', '20 没有 一下 20 没有 一下'),
  ];
  const found = discoverWords(items);
  const names = found.map((topic) => topic.name);
  for (const bad of ['20', '没有', '一下']) {
    assert.equal(names.includes(bad), false, `「${bad}」不应成为候选，实际 ${names.join(',')}`);
  }
});
