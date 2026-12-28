/**
 * 内容类型与书名默认规则的单测。
 *
 * 锁住两件事：
 * 1. 内容类型用平台无关的叫法（回答 / 文章 / 混合 / 赞同）；
 * 2. 书名默认值是「（昵称）的（平台）（回答合集 / 文章合集 / 文集 / 赞同合集）」，
 *    带平台名是为了让 EPUB 与全量 HTML 文件名能区分知乎/雪球；不传平台时沿用旧格式。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CONTENT_TYPES,
  contentTypeId,
  contentTypeKinds,
  contentTypeLabel,
  contentTypeOf,
  contentTypeSuffix,
  defaultBookTitle,
  kindLabel,
  normalizeBookName,
  normalizeKinds,
} from '../shared/naming.js';

test('书名默认值：单一类型用合集，多种类型用文集', () => {
  assert.equal(defaultBookTitle('Solana', ['answer']), 'Solana的回答合集');
  assert.equal(defaultBookTitle('Solana', ['article']), 'Solana的文章合集');
  assert.equal(defaultBookTitle('Solana', ['answer', 'article']), 'Solana的文集');
  // 顺序不影响（集合语义）
  assert.equal(defaultBookTitle('Solana', ['article', 'answer']), 'Solana的文集');
});

test('书名默认值：带平台名时平台插在昵称与合集之间', () => {
  assert.equal(defaultBookTitle('自在谷', ['article'], 'authored', '雪球'), '自在谷的雪球文章合集');
  assert.equal(defaultBookTitle('Solana', ['answer'], 'authored', '知乎'), 'Solana的知乎回答合集');
  assert.equal(defaultBookTitle('Solana', ['answer', 'article'], 'liked', '知乎'), 'Solana的知乎赞同合集');
});

test('书名默认值：昵称为空时用「用户」兜底', () => {
  assert.equal(defaultBookTitle('', ['answer']), '用户的回答合集');
  assert.equal(defaultBookTitle(undefined, ['answer', 'article']), '用户的文集');
  assert.equal(defaultBookTitle('   ', ['article']), '用户的文章合集');
});

test('书名归一化：去掉《》与首尾空白，空值返回空串', () => {
  assert.equal(normalizeBookName('《我的文集》'), '我的文集');
  assert.equal(normalizeBookName('  我的文集  '), '我的文集');
  assert.equal(normalizeBookName(''), '');
  assert.equal(normalizeBookName(null), '');
  assert.equal(normalizeBookName(undefined), '');
});

test('内容类型：名称不带平台色彩，按作者维度描述', () => {
  const labels = CONTENT_TYPES.map((option) => `${option.label}/${option.taskType}`);
  assert.deepEqual(labels, [
    '回答/作者的全部回答',
    '文章/作者的全部文章',
    '文集/回答 + 文章',
    '赞同/作者赞过的回答 / 文章',
    '专栏长文/仅原发长文',
    '全部发帖/专栏长文 + 动态',
    '仅动态/仅短动态',
    '知乎专栏/专栏下的全部内容（回答 + 文章）',
  ]);
});

test('赞同：独立内容类型，实际条目仍是回答与文章，默认书名为赞同合集', () => {
  const liked = CONTENT_TYPES.find((option) => option.id === 'liked');
  assert.ok(liked, '赞同应当成为可选内容类型');
  assert.equal(liked?.label, '赞同');
  assert.equal(liked?.taskType, '作者赞过的回答 / 文章');
  assert.equal(liked?.source, 'liked');
  assert.deepEqual(liked?.kinds, ['answer', 'article']);
  // 同样是 answer+article，来源不同内容类型就不同
  assert.equal(contentTypeId(['answer', 'article'], 'liked'), 'liked');
  assert.equal(contentTypeId(['answer', 'article'], 'authored'), 'mix');
  assert.equal(contentTypeId(['answer', 'article']), 'mix');
  assert.deepEqual(contentTypeKinds('liked'), ['answer', 'article']);
  assert.equal(contentTypeLabel(['answer', 'article'], 'liked'), '赞同');
  assert.equal(contentTypeSuffix(['answer', 'article'], 'liked'), '赞同合集');
  assert.equal(defaultBookTitle('Solana', ['answer', 'article'], 'liked'), 'Solana的赞同合集');
  // 没有来源参数时沿用旧口径，不影响老任务
  assert.equal(defaultBookTitle('Solana', ['answer', 'article']), 'Solana的文集');
});

test('内容类型：kinds 与选项互转（含未知值归一化）', () => {
  assert.equal(contentTypeId(['answer']), 'answer');
  assert.equal(contentTypeId(['article']), 'article');
  assert.equal(contentTypeId(['answer', 'article']), 'mix');
  // 空 / 非法值回落成「回答 + 文章」= 文集
  assert.equal(contentTypeId([]), 'mix');
  assert.equal(contentTypeId(['pin']), 'mix');

  assert.deepEqual(contentTypeKinds('answer'), ['answer']);
  assert.deepEqual(contentTypeKinds('article'), ['article']);
  assert.deepEqual(contentTypeKinds('mix'), ['answer', 'article']);
  // 未知 id 回落默认
  assert.deepEqual(contentTypeKinds('nope'), ['answer', 'article']);
});

test('内容类型：徽标与书名后缀', () => {
  assert.equal(contentTypeLabel(['answer']), '回答');
  assert.equal(contentTypeLabel(['article']), '文章');
  assert.equal(contentTypeLabel(['answer', 'article']), '文集');
  assert.equal(contentTypeSuffix(['answer']), '回答合集');
  assert.equal(contentTypeSuffix(['article']), '文章合集');
  assert.equal(contentTypeSuffix(['answer', 'article']), '文集');
  assert.equal(contentTypeOf(['article']).id, 'article');
});

test('归一化 kinds：只留引擎支持的类型、去重、空则回落两类', () => {
  assert.deepEqual(normalizeKinds(['answer', 'answer']), ['answer']);
  assert.deepEqual(normalizeKinds(['answer', 'pin']), ['answer']);
  assert.deepEqual(normalizeKinds(['pin']), ['answer', 'article']);
  assert.deepEqual(normalizeKinds(undefined), ['answer', 'article']);
  assert.deepEqual(normalizeKinds([' article ', 'answer']), ['article', 'answer']);
});

test('kindLabel：常见内容类型的中文名', () => {
  assert.equal(kindLabel('answer'), '回答');
  assert.equal(kindLabel('article'), '文章');
  assert.equal(kindLabel('pin'), '想法');
  assert.equal(kindLabel('whatever'), 'whatever');
});
