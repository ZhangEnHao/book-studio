/**
 * 赞同数/评论数为 0 的回归（HTTP-SSR 路径与旧缓存修复）。
 *
 * 真机教训：HTTP 模式走 js-initialData 取正文时，SSR 实体没有赞数/评论数，
 * 详情结果写着 0，宿主的 `payload.voteup ?? ref.voteup` 又把 0 当作真实值，
 * 于是整本书的「赞同 0 · 评论 0」全错。修复后：
 * - 详情 0 值应回退到清单里的真实计数；
 * - 旧 http-ssr 缓存联网运行时补抓一次统计，不重抓正文/图片，且只补一次；
 * - 离线重排绝不联网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ItemRecord, ItemRef } from '../shared/contracts.js';
import { DEFAULT_SETTINGS } from '../host/config.js';
import { DEFAULT_STAGES } from '../host/pipeline/stages.js';
import type { BuildState, StageHooks } from '../host/pipeline/registry.js';
import { WorkspaceStore } from '../host/workspace/store.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-stats-refresh-'));
}

function makeRecord(overrides: Partial<ItemRecord> = {}): ItemRecord {
  return {
    id: '1001',
    kind: 'answer',
    title: '测试问题',
    url: 'https://www.zhihu.com/question/1/answer/1001',
    author: '测试作者',
    createdAt: 1700000000000,
    voteup: 0,
    commentCount: 0,
    bodyMd: '这是一段足够长的真实正文内容，超过八十个字符，用来测试除重与成书阶段的行为是否稳定可靠。'.repeat(3),
    images: [],
    detailRoute: 'http-ssr',
    fetchedAt: 1700000000000,
    ...overrides,
  };
}

function makeState(store: WorkspaceStore, pending: ItemRef[], overrides: Partial<BuildState> = {}): BuildState {
  const logs: string[] = [];
  return {
    task: {
      id: 'task-test',
      target: 'https://www.zhihu.com/people/fake',
      kinds: ['answer', 'article'],
      source: 'authored',
      sort: [],
      flat: false,
      useTaxonomy: false,
      withComments: false,
      commentScan: 100,
      commentTop: 50,
      commentReplies: 10,
      imageMode: 'original',
      incremental: true,
      full: false,
      force: false,
      offline: false,
      volumeLimit: 0,
    } as BuildState['task'],
    settings: { ...DEFAULT_SETTINGS },
    logger: {
      debug: (msg: string) => logs.push(msg),
      info: (msg: string) => logs.push(msg),
      warn: (msg: string) => logs.push(msg),
      error: (msg: string) => logs.push(msg),
    } as unknown as BuildState['logger'],
    engine: null,
    store,
    outputDir: store.root,
    items: [],
    pending,
    topics: [],
    warnings: [],
    offline: false,
    stats: { fetched: 0, cached: 0, skipped: 0, failed: 0, commentFetched: 0, commentCached: 0 },
    cancelled: false,
    ...overrides,
  };
}

function makeHooks(): StageHooks {
  return {
    report: () => undefined,
    signal: new AbortController().signal,
    isCancelled: () => false,
    throwIfCancelled: () => undefined,
  };
}

function detailStage() {
  const stage = DEFAULT_STAGES.find((candidate) => candidate.id === 'detail');
  assert.ok(stage);
  return stage;
}

test('旧 http-ssr 缓存联网补抓一次赞同/评论统计，不重抓正文和图片', async () => {
  const dir = tempDir();
  try {
    const store = new WorkspaceStore(dir);
    const stale = makeRecord({ id: 'stale-1' });
    await store.saveItem(stale);

    const calls: Array<Record<string, unknown>> = [];
    const fakeEngine = {
      call: async (_cmd: string, args: Record<string, unknown>) => {
        calls.push(args);
        return { item: { voteup: 321, commentCount: 45, bodyMd: '正文不应覆盖缓存' } };
      },
    };
    const ref: ItemRef = { id: 'stale-1', kind: 'answer', url: stale.url, voteup: 0, commentCount: 0 };
    const state = makeState(store, [ref], { engine: fakeEngine as unknown as BuildState['engine'] });
    await detailStage().run(state, makeHooks());

    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.imageMode, 'none', '补统计不应下载图片');
    assert.equal(calls[0]?.assetsDir, '', '补统计不应触碰图片目录');
    const updated = await store.loadItem('answer', 'stale-1');
    assert.equal(updated?.voteup, 321);
    assert.equal(updated?.commentCount, 45);
    assert.equal(updated?.bodyMd, stale.bodyMd, '正文保持缓存不变');
    assert.equal(updated?.statsVerified, true);

    // 第二次联网运行不再请求
    await detailStage().run(makeState(store, [ref], { engine: fakeEngine as unknown as BuildState['engine'] }), makeHooks());
    assert.equal(calls.length, 1, '已核实的统计不应反复补抓');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('详情统计为 0 时回退到清单里的真实计数', async () => {
  const dir = tempDir();
  try {
    const store = new WorkspaceStore(dir);
    const calls: Array<Record<string, unknown>> = [];
    const fakeEngine = {
      call: async (_cmd: string, args: Record<string, unknown>) => {
        calls.push(args);
        return { item: { voteup: 0, commentCount: 0, bodyMd: '新抓到的真实正文内容，足够长以通过可用性检查。'.repeat(3) } };
      },
    };
    const ref: ItemRef = { id: 'new-1', kind: 'article', url: 'https://zhuanlan.zhihu.com/p/700056180', voteup: 88, commentCount: 12 };
    const state = makeState(store, [ref], { engine: fakeEngine as unknown as BuildState['engine'] });
    await detailStage().run(state, makeHooks());

    const saved = await store.loadItem('article', 'new-1');
    assert.equal(saved?.voteup, 88);
    assert.equal(saved?.commentCount, 12);
    assert.equal(saved?.statsVerified, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('离线重排不补抓统计；补抓失败也不中断成书', async () => {
  const dir = tempDir();
  try {
    const store = new WorkspaceStore(dir);
    const stale = makeRecord({ id: 'stale-2' });
    await store.saveItem(stale);
    const ref: ItemRef = { id: 'stale-2', kind: 'answer', url: stale.url };

    let called = 0;
    const fakeEngine = {
      call: async () => {
        called += 1;
        throw new Error('HTTP 403');
      },
    };
    await detailStage().run(makeState(store, [ref], { offline: true, engine: fakeEngine as unknown as BuildState['engine'] }), makeHooks());
    assert.equal(called, 0, '离线重排绝不联网');

    const online = makeState(store, [ref], { engine: fakeEngine as unknown as BuildState['engine'] });
    await detailStage().run(online, makeHooks());
    assert.equal(called, 1);
    assert.equal(online.items.length, 1, '补统计失败仍应保留可用缓存');
    assert.equal(online.items[0]?.voteup, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
