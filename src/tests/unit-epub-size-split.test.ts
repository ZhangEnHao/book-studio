/**
 * 成书落盘边界：HTML 始终是一整本不拆；EPUB 按任务设定的体积上限自动分卷，
 * 单卷时仍与 HTML 同级同名（产物命名回归不破），多卷时每卷放在 第N卷/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { BookMeta, ItemRecord, TaskConfig } from '../shared/contracts.js';
import type { TopicDraft } from '../host/book/classify.js';
import { emitEpub, emitText } from '../host/pipeline/emit.js';
import { readZip } from '../host/book/zip.js';
import { WorkspaceStore } from '../host/workspace/store.js';

function fakeLogger(): any {
  return { info() {}, warn() {}, debug() {}, error() {} };
}

function task(volumeBytes: number): TaskConfig {
  return {
    id: 't1',
    target: 'https://www.zhihu.com/people/demo',
    kinds: ['answer'],
    source: 'authored',
    sort: [],
    flat: false,
    withComments: false,
    commentScan: 100,
    commentTop: 50,
    commentReplies: 10,
    imageMode: 'original',
    useTaxonomy: false,
    incremental: true,
    full: false,
    force: false,
    offline: false,
    volumeLimit: 0,
    volumeBytes,
  };
}

function meta(): BookMeta {
  return {
    bookTitle: '示例文集',
    subtitle: '共 8 篇',
    author: '示例',
    screenName: '示例',
    headline: '',
    profileUrl: 'https://www.zhihu.com/people/demo',
    archivedAt: '2026-12-25',
    latestAt: 1700000000000,
    earliestAt: 1700000000000,
    latestLabel: '2023-11-15',
    sortLabel: '',
    articleCount: 8,
    answerCount: 8,
    postCount: 0,
    topicCount: 1,
    years: '2023',
    totalVoteup: 0,
    totalComments: 0,
    keptComments: 0,
    volume: 1,
    volumeCount: 1,
    topics: [{ name: '主题', count: 8 }],
    ranking: [],
  };
}

function setup(): { store: WorkspaceStore; topics: TopicDraft[]; itemsById: Map<string, ItemRecord>; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-size-split-'));
  const store = new WorkspaceStore(path.join(root, '示例'));
  const ids = Array.from({ length: 8 }, (_, i) => String(i + 1));
  for (const id of ids) {
    const file = `img-${id}.jpg`;
    fs.writeFileSync(store.assetPath(file), Buffer.from(`${id}:`.repeat(150 * 1024), 'utf8'));
  }
  const items = new Map<string, ItemRecord>();
  for (const id of ids) {
    const image = { url: `https://pic.zhimg.com/${id}.jpg`, file: `img-${id}.jpg`, mediaType: 'image/jpeg' };
    items.set(id, {
      id,
      kind: 'answer',
      title: `篇 ${id}`,
      url: `https://www.zhihu.com/question/1/answer/${id}`,
      author: '示例',
      createdAt: 1700000000000 + Number(id),
      voteup: 0,
      commentCount: 0,
      bodyMd: `正文 ${id} ![图](${image.url})`,
      images: [image],
      comments: [],
      fetchedAt: 1700000000000,
    } as ItemRecord);
  }
  const topics: TopicDraft[] = [{ name: '主题', dir: '01_主题', items: ids, kind: 'topic' }];
  return { store, topics, itemsById: items, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('按体积自动分卷：HTML 一整本不拆，每卷 EPUB 不超上限且全部篇目不漏不重', async () => {
  const fixture = setup();
  try {
    const text = await emitText({
      store: fixture.store,
      task: task(1),
      meta: meta(),
      topics: fixture.topics,
      itemsById: fixture.itemsById,
      keepImages: true,
      pythonPath: '',
      logger: fakeLogger(),
    });
    assert.equal(text.html.length, 1, 'HTML 不拆，始终只有一整本');
    const html = fs.readFileSync(text.html[0]!, 'utf8');
    for (let i = 1; i <= 8; i += 1) assert.ok(html.includes(`篇 ${i}`), `HTML 应包含第 ${i} 篇`);

    const epub = await emitEpub(text.ctx);
    assert.equal(epub.volumes, 4, `应拆成 4 卷，实际 ${epub.volumes}`);
    assert.equal(epub.epub.length, 4);
    assert.deepEqual(epub.warnings, []);
    const seen: string[] = [];
    for (const file of epub.epub) {
      assert.ok(fs.statSync(file).size <= 1024 * 1024, `${path.basename(file)} 超体积上限`);
      assert.equal(path.basename(path.dirname(file)).startsWith('第'), true, '多卷 EPUB 应在 第N卷/ 下');
      const entries = readZip(fs.readFileSync(file));
      const docs = entries.filter((entry) => entry.name.startsWith('OEBPS/text/a-'));
      assert.equal(docs.length, 2, `每卷 2 篇，实际 ${docs.length}`);
      for (const doc of docs) seen.push(doc.data.toString('utf8'));
    }
    for (let i = 1; i <= 8; i += 1) {
      assert.equal(seen.filter((body) => body.includes(`正文 ${i}`)).length, 1, `第 ${i} 篇应恰好出现一次`);
    }
  } finally {
    fixture.cleanup();
  }
});

test('未设上限时单本 EPUB 仍在书根目录，与 HTML 同级同名', async () => {
  const fixture = setup();
  try {
    const text = await emitText({
      store: fixture.store,
      task: task(0),
      meta: meta(),
      topics: fixture.topics,
      itemsById: fixture.itemsById,
      keepImages: true,
      pythonPath: '',
      logger: fakeLogger(),
    });
    const epub = await emitEpub(text.ctx);
    assert.equal(epub.volumes, 1);
    assert.equal(path.dirname(epub.epub[0]!), fixture.store.root);
    assert.equal(path.basename(epub.epub[0]!), '示例文集.epub');
    assert.equal(path.basename(text.html[0]!), '示例文集.html');
  } finally {
    fixture.cleanup();
  }
});
