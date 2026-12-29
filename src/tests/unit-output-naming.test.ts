/**
 * 产物命名与落盘位置回归：
 * 1. output 用户目录用「昵称-id」，不再带（雪球）这样的平台后缀；
 * 2. 老目录（昵称 / 昵称（雪球））仍能被离线重排与数据浏览找到；
 * 3. 默认书名带平台名，EPUB 与全量 HTML 同名且放在同一级（不再有 单文件版/）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { defaultBookTitle } from '../shared/naming.js';
import type { BookMeta, ItemRecord, TaskConfig } from '../shared/contracts.js';
import { emitEpub, emitText } from '../host/pipeline/emit.js';
import { WorkspaceStore, bookRootFor, findWorkspaceByTarget } from '../host/workspace/store.js';
import type { TopicDraft } from '../host/book/classify.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'book-studio-naming-'));
}

function fakeLogger(): any {
  return {
    info() {},
    warn() {},
    debug() {},
    error() {},
  };
}

function task(): TaskConfig {
  return {
    id: 't1',
    target: 'https://www.xueqiu.com/u/1720252828',
    kinds: ['article'],
    source: 'authored',
    sort: [],
    flat: false,
    withComments: false,
    commentScan: 100,
    commentTop: 50,
    commentReplies: 10,
    imageMode: 'none',
    useTaxonomy: false,
    incremental: true,
    full: false,
    force: false,
    offline: false,
    volumeLimit: 0,
  };
}

function meta(bookTitle: string): BookMeta {
  return {
    bookTitle,
    subtitle: '共 1 篇',
    author: '自在谷',
    screenName: '自在谷',
    headline: '',
    profileUrl: 'https://xueqiu.com/u/1720252828',
    archivedAt: '2026-12-24',
    latestAt: 1728803550000,
    earliestAt: 1728803550000,
    latestLabel: '2024-10-13',
    sortLabel: '',
    articleCount: 1,
    answerCount: 0,
    postCount: 1,
    topicCount: 1,
    years: '2024',
    totalVoteup: 0,
    totalComments: 0,
    keptComments: 0,
    volume: 1,
    volumeCount: 1,
    topics: [{ name: '投资理念', count: 1 }],
    ranking: [],
  };
}

function sampleItem(): ItemRecord {
  return {
    id: '307837152',
    kind: 'article',
    source: 'authored',
    title: '我与考拉有个约会',
    url: 'https://xueqiu.com/1720252828/307837152',
    author: '自在谷',
    createdAt: 1728803550000,
    voteup: 0,
    commentCount: 0,
    bodyMd: '这是一篇完整的正文内容。',
    images: [],
    comments: [],
    fetchedAt: 1798080000000,
  };
}

test('用户目录用「昵称-id」，不再带平台后缀；赞同合集保留「的赞同」', () => {
  const out = tempDir();
  assert.equal(bookRootFor(out, '自在谷', 'authored', '1720252828'), path.join(out, '自在谷-1720252828'));
  assert.equal(bookRootFor(out, '自在谷', 'liked', '1720252828'), path.join(out, '自在谷-1720252828的赞同'));
});

test('离线重排仍能找到老目录（昵称 / 昵称（雪球））与新目录（昵称-id）', async () => {
  const out = tempDir();
  const target = 'https://www.xueqiu.com/u/1720252828';
  for (const [dirName, screenName, packId] of [
    ['自在谷（雪球）', '自在谷', 'xueqiu-spyder'],
    ['自在谷-1720252828', '自在谷', 'xueqiu-spyder'],
    ['自在谷', '自在谷', undefined],
  ] as const) {
    const store = new WorkspaceStore(path.join(out, dirName));
    await store.writeSource({
      taskId: 't1', target, token: '1720252828',
      profile: {
        token: '1720252828', screenName, source: 'xueqiu',
        headline: '', description: '', avatarUrl: '', profileUrl: '',
        answersCount: 0, articlesCount: 0, pinsCount: 0, followersCount: 0,
      },
      packId, createdAt: 1, updatedAt: 1,
    });
  }
  const found = await findWorkspaceByTarget(out, target, { source: 'authored' });
  assert.ok(found, '应能找到对应工作区');
  assert.ok(['自在谷（雪球）', '自在谷-1720252828', '自在谷'].includes(path.basename(found!.root)));
});

test('多本雪球文集按作者 UID 区分，离线重排不会串到别的作者', async () => {
  const out = tempDir();
  for (const [dirName, screenName, uid] of [
    ['C4Cire-4373567778', 'C4Cire', '4373567778'],
    ['天地侠影-8601813520', '天地侠影', '8601813520'],
  ] as const) {
    const store = new WorkspaceStore(path.join(out, dirName));
    await store.writeSource({
      taskId: dirName, target: `https://www.xueqiu.com/u/${uid}`, token: uid,
      profile: {
        token: uid, screenName, source: 'xueqiu',
        headline: '', description: '', avatarUrl: '', profileUrl: '',
        answersCount: 0, articlesCount: 0, pinsCount: 0, followersCount: 0,
      },
      packId: 'xueqiu-spyder', createdAt: 1, updatedAt: 1,
    });
  }
  const found = await findWorkspaceByTarget(out, 'https://www.xueqiu.com/u/8601813520', { source: 'authored' });
  assert.equal(path.basename(found!.root), '天地侠影-8601813520');
});

test('默认书名带平台名，EPUB 与全量 HTML 同级且同名', async () => {
  assert.equal(defaultBookTitle('自在谷', ['article'], 'authored', '雪球'), '自在谷的雪球文章合集');
  assert.equal(defaultBookTitle('Solana', ['answer'], 'authored', '知乎'), 'Solana的知乎回答合集');
  assert.equal(defaultBookTitle('自在谷', ['article'], 'authored'), '自在谷的文章合集');

  const out = tempDir();
  const store = new WorkspaceStore(path.join(out, '自在谷-1720252828'));
  const bookTitle = defaultBookTitle('自在谷', ['article'], 'authored', '雪球');
  const topics: TopicDraft[] = [{ name: '投资理念', dir: '01_投资理念', items: ['307837152'], kind: 'topic' }];
  const items = new Map([['307837152', sampleItem()]]);
  const options = { store, task: task(), meta: meta(bookTitle), topics, itemsById: items, keepImages: false, pythonPath: 'python', logger: fakeLogger() };
  const text = await emitText(options);
  const epub = await emitEpub(text.ctx);

  assert.equal(text.html.length, 1);
  assert.equal(epub.epub.length, 1);
  assert.equal(path.dirname(text.html[0]!), store.root, '全量 HTML 应直接在书根目录，不放单文件版/');
  assert.equal(path.dirname(epub.epub[0]!), store.root, 'EPUB 应直接在书根目录');
  assert.equal(path.basename(text.html[0]!), `${bookTitle}.html`, 'HTML 文件名应带平台名');
  assert.equal(path.basename(epub.epub[0]!), `${bookTitle}.epub`, 'EPUB 文件名应带平台名');
  assert.equal(fs.existsSync(path.join(store.root, '单文件版')), false, '不应再生成 单文件版/ 目录');
});
