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
  ];
  const found = discoverWords(items, { knownWords: ['社会', '犯罪', '电影'] });
  assert.ok(found.some((topic) => topic.name === '黑社会'), `应发现「黑社会」，实际 ${found.map((t) => t.name).join(',')}`);
  const topic = found.find((entry) => entry.name === '黑社会');
  assert.deepEqual(topic?.items, ['1', '2', '3']);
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
  ];
  const found = discoverWords(items, { knownWords: ['备考'] });
  const names = found.map((topic) => topic.name);
  assert.ok(names.includes('考研'), `应保留「考研」，实际 ${names.join(',')}`);
  assert.equal(names.includes('考研党'), false, '不应同时生成「考研党」');
});
