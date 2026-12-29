/**
 * 正文抓取失败（风控 / 200 空 body）的数据契约与恢复行为。
 *
 * 锁住用户可观察的行为：
 * - 历史占位正文能被识别并标注为「失败」，下次增量运行自动补抓；
 * - 数据页能看到失败数并筛出失败项；
 * - 失败项不会以占位文字混进书稿；
 * - 离线重排不会把占位正文当可用正文。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ItemRecord, ItemRef, TaskConfig } from '../shared/contracts.js';
import { DEFAULT_SETTINGS } from '../host/config.js';
import { DEFAULT_STAGES } from '../host/pipeline/stages.js';
import type { BuildState, StageHooks } from '../host/pipeline/registry.js';
import { WorkspaceStore } from '../host/workspace/store.js';
import {
  BODY_PLACEHOLDER,
  EMPTY_BODY_WARNING,
  hasTruncatedBodyTail,
  isFailedItem,
  isTruncatedColumnListCache,
  missingAssetFiles,
  normalizeItemHealth,
  usableBody,
} from '../host/workspace/item-health.js';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRecord(overrides: Partial<ItemRecord> = {}): ItemRecord {
  return {
    id: '1001',
    kind: 'answer',
    title: '测试问题',
    url: 'https://www.zhihu.com/question/1/answer/1001',
    author: '测试作者',
    createdAt: 1700000000000,
    voteup: 10,
    commentCount: 0,
    bodyMd: '这是一段足够长的真实正文内容，超过八十个字符，用来测试除重与成书阶段的行为是否稳定可靠。'.repeat(3),
    images: [],
    fetchedAt: 1700000000000,
    ...overrides,
  };
}

function makeState(store: WorkspaceStore, pending: ItemRef[], overrides: Partial<BuildState> = {}): BuildState {
  const warnings: string[] = [];
  const logs: string[] = [];
  const state: BuildState = {
    task: {
      id: 'task-test',
      target: 'https://www.zhihu.com/people/fake',
      kinds: ['answer', 'article'],
      source: 'liked',
      sort: [{ field: 'voteup', direction: 'desc' }],
      flat: false,
      withComments: false,
      commentScan: 100,
      commentTop: 50,
      commentReplies: 10,
      imageMode: 'none',
      incremental: true,
      full: false,
      force: false,
      offline: false,
      volumeLimit: 0,
    } as TaskConfig,
    settings: { ...DEFAULT_SETTINGS },
    logger: {
      debug: (msg: string) => logs.push(msg),
      info: (msg: string) => logs.push(msg),
      warn: (msg: string) => logs.push(msg),
      error: (msg: string) => logs.push(msg),
      write: (level: string, msg: string) => logs.push(`${level}:${msg}`),
    } as unknown as BuildState['logger'],
    engine: null,
    store,
    outputDir: store.root,
    items: [],
    pending,
    topics: [],
    warnings,
    offline: false,
    stats: { fetched: 0, cached: 0, skipped: 0, failed: 0, commentFetched: 0, commentCached: 0 },
    cancelled: false,
    ...overrides,
  };
  return state;
}

function makeHooks(): StageHooks & { reports: Array<{ status: string; message?: string }> } {
  const reports: Array<{ status: string; message?: string }> = [];
  return {
    reports,
    report: (status, options) => reports.push({ status, message: options?.message }),
    signal: new AbortController().signal,
    isCancelled: () => false,
    throwIfCancelled: () => undefined,
  };
}

function detailStage(): (typeof DEFAULT_STAGES)[number] {
  const stage = DEFAULT_STAGES.find((candidate) => candidate.id === 'detail');
  assert.ok(stage);
  return stage;
}

function dedupeStage(): (typeof DEFAULT_STAGES)[number] {
  const stage = DEFAULT_STAGES.find((candidate) => candidate.id === 'dedupe');
  assert.ok(stage);
  return stage;
}

test('占位正文不算可用正文，归一化后标注为失败并清掉占位文字', () => {
  assert.equal(usableBody(BODY_PLACEHOLDER), '');
  assert.equal(usableBody('  '), '');
  assert.equal(usableBody('正常正文'), '正常正文');

  const legacy = makeRecord({
    bodyMd: BODY_PLACEHOLDER,
    warnings: [EMPTY_BODY_WARNING, EMPTY_BODY_WARNING],
    detailRoute: '',
  });
  assert.equal(isFailedItem(legacy), true, '旧占位正文应被识别为失败');
  const fixed = normalizeItemHealth(legacy);
  assert.equal(fixed.bodyMd, '', '失败项不应继续保存占位文字');
  assert.equal(fixed.status, 'failed');
  assert.deepEqual(fixed.warnings, [EMPTY_BODY_WARNING], '重复警告应归一');
  assert.equal(isFailedItem(fixed), true);
  assert.equal(isFailedItem(makeRecord()), false);
});

test('雪球专栏列表摘要缓存不算可用正文，增量运行会补抓', () => {
  const summary = makeRecord({
    kind: 'article',
    url: 'https://xueqiu.com/8601813520/21960693',
    detailRoute: 'list',
    bodyMd: '2011年，阳光私募基金“紫石一期”以全年35.98%的高收益率一度惊艳整个基金业，作为该私募管理人的董事长…',
  });
  assert.equal(isTruncatedColumnListCache(summary), true);
  assert.equal(isFailedItem(summary), true, '专栏长文的 list 路由缓存只是列表摘要');
  const fixed = normalizeItemHealth(summary);
  assert.equal(fixed.bodyMd, '');
  assert.equal(fixed.status, 'failed');
  assert.equal(fixed.detailRoute, '');
  assert.equal(isFailedItem(fixed), true);

  // 短动态与知乎等其他路由不受影响
  assert.equal(isFailedItem(makeRecord({ url: 'https://xueqiu.com/statuses/1001', detailRoute: 'list' })), false);
  assert.equal(isFailedItem(makeRecord({ url: 'https://xueqiu.com/8601813520/21960693', detailRoute: 'api' })), false);
});

test('工作区修复失败项：概览与索引给出失败数，可筛出失败行', async () => {
  const dir = tempDir('zhihu-body-failure-store-');
  try {
    const store = new WorkspaceStore(dir);
    const good = makeRecord({ id: 'good' });
    const bad = makeRecord({ id: 'bad', bodyMd: BODY_PLACEHOLDER, warnings: [EMPTY_BODY_WARNING, EMPTY_BODY_WARNING] });
    await store.saveItem(good);
    await store.saveItem(bad);

    const fixed = await store.repairFailedItems();
    assert.equal(fixed, 1);
    const reloaded = await store.loadItem('answer', 'bad');
    assert.equal(reloaded?.status, 'failed');
    assert.equal(reloaded?.bodyMd, '');
    assert.equal((await store.overview()).failedCount, 1);
    const rows = await store.loadIndex();
    assert.equal(rows.find((row) => row.id === 'bad')?.failed, true);
    assert.equal(rows.find((row) => row.id === 'good')?.failed, false);
    assert.equal(await store.repairFailedItems(), 0, '重复修复应幂等');

    // 新进程直接调用修复（没有先 overview）：索引仍必须包含全部条目，不能只剩被改的那几条
    const freshDir = tempDir('zhihu-body-failure-fresh-');
    try {
      const fresh = new WorkspaceStore(freshDir);
      await fresh.saveItem(makeRecord({ id: 'good' }));
      await fresh.saveItem(makeRecord({ id: 'bad', bodyMd: BODY_PLACEHOLDER, warnings: [EMPTY_BODY_WARNING] }));
      fs.rmSync(path.join(fresh.storeDir, 'index.json'), { force: true });
      const repairer = new WorkspaceStore(freshDir);
      assert.equal(await repairer.repairFailedItems(), 1);
      const reopened = new WorkspaceStore(freshDir);
      assert.equal((await reopened.loadIndex()).length, 2, '修复不能把未改动的条目从索引里抹掉');
    } finally {
      fs.rmSync(freshDir, { recursive: true, force: true });
    }

    // 老工作区没有 index.json：概览也应从条目文件重建索引，不能显示「没有本地数据」
    const legacyDir = tempDir('zhihu-body-failure-legacy-');
    try {
      const legacy = new WorkspaceStore(legacyDir);
      await legacy.saveItem(makeRecord({ id: 'legacy-1', bodyMd: BODY_PLACEHOLDER, warnings: [EMPTY_BODY_WARNING] }));
      fs.rmSync(path.join(legacy.storeDir, 'index.json'), { force: true });
      const view = await legacy.overview();
      assert.equal(view.itemCount, 1);
      assert.equal(view.failedCount, 1);
      assert.equal(view.hasStore, true);
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('增量运行会重新抓取标注为失败的正文，正常缓存不动', async () => {
  const dir = tempDir('zhihu-body-failure-retry-');
  try {
    const store = new WorkspaceStore(dir);
    const failed = normalizeItemHealth(makeRecord({ id: 'fail-1', bodyMd: BODY_PLACEHOLDER, warnings: [EMPTY_BODY_WARNING] }));
    const cached = makeRecord({ id: 'ok-1' });
    await store.saveItem(failed);
    await store.saveItem(cached);

    const requested: string[] = [];
    const fakeEngine = {
      call: async (_cmd: string, args: Record<string, unknown>) => {
        requested.push(String(args.id));
        return {
          item: {
            bodyMd: '重新抓到的完整正文，内容充实而且有意义，足够超过八十个字符以参与正常的除重与成书流程。'.repeat(3),
            detailRoute: 'http-ssr',
          },
        };
      },
    };

    const refs: ItemRef[] = [
      { id: 'fail-1', kind: 'answer', url: failed.url },
      { id: 'ok-1', kind: 'answer', url: cached.url },
    ];
    const state = makeState(store, refs, { engine: fakeEngine as unknown as BuildState['engine'] });
    await detailStage().run(state, makeHooks());

    assert.deepEqual(requested, ['fail-1'], '只重抓失败项，不重抓已归档正文');
    const recovered = await store.loadItem('answer', 'fail-1');
    assert.equal(recovered?.status, undefined);
    assert.equal(isFailedItem(recovered), false);
    assert.ok((recovered?.bodyMd ?? '').includes('重新抓到的完整正文'));
    assert.equal(state.stats.fetched, 1);
    assert.equal(state.stats.cached, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('离线重排与成书都跳过失败正文，并明确告知用户', async () => {
  const dir = tempDir('zhihu-body-failure-book-');
  try {
    const store = new WorkspaceStore(dir);
    const failed = normalizeItemHealth(makeRecord({ id: 'fail-1', bodyMd: BODY_PLACEHOLDER, warnings: [EMPTY_BODY_WARNING] }));
    const good = makeRecord({ id: 'ok-1' });
    await store.saveItem(failed);
    await store.saveItem(good);

    const refs: ItemRef[] = [
      { id: 'fail-1', kind: 'answer', url: failed.url },
      { id: 'ok-1', kind: 'answer', url: good.url },
    ];
    const offlineState = makeState(store, refs, { offline: true });
    await detailStage().run(offlineState, makeHooks());
    assert.equal(offlineState.items.length, 1, '离线重排应跳过失败项，不把占位正文当正文');
    assert.equal(offlineState.items[0]?.id, 'ok-1');
    assert.equal(offlineState.stats.skipped, 1);

    const bookState = makeState(store, refs, { items: [failed, good] });
    await dedupeStage().run(bookState, makeHooks());
    assert.deepEqual(bookState.items.map((item) => item.id), ['ok-1'], '失败项不应写进书稿');
    assert.ok(bookState.warnings.some((warning) => warning.includes('1 篇正文抓取失败')), '应给用户可见的失败提示');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('半截正文的尾部信号可识别，正常中文省略号不误判', () => {
  assert.equal(hasTruncatedBodyTail('这篇文章只抓到了开头...'), true);
  assert.equal(hasTruncatedBodyTail('后面还有内容 展开全文'), true);
  assert.equal(hasTruncatedBodyTail('正文到此为止……'), false, '中文省略号可能是作者有意的收尾');
  assert.equal(hasTruncatedBodyTail('— END —'), false);
  assert.equal(isFailedItem(makeRecord({ bodyMd: '只爬了半截...' })), true);
  assert.equal(isFailedItem(makeRecord({ bodyMd: '— END —' })), false);
});

test('缺失或过小的图片文件可识别，防止路径穿越', () => {
  const dir = tempDir('zhihu-asset-health-');
  try {
    const good = path.join(dir, 'img-1.jpg');
    const tiny = path.join(dir, 'img-2.jpg');
    fs.writeFileSync(good, 'x'.repeat(1024));
    fs.writeFileSync(tiny, 'x'.repeat(10));
    const missing = missingAssetFiles(
      [
        { file: 'img-1.jpg', url: 'https://example.com/1.jpg' },
        { file: 'img-2.jpg', url: 'https://example.com/2.jpg' },
        { file: 'img-3.jpg', url: 'https://example.com/3.jpg' },
        { file: '../outside.jpg', url: 'https://example.com/x.jpg' },
      ],
      dir,
    );
    assert.deepEqual(missing, ['img-2.jpg', 'img-3.jpg']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('正文健康但图片丢失时只补图，不重抓正文', async () => {
  const dir = tempDir('zhihu-asset-repair-');
  try {
    const store = new WorkspaceStore(dir);
    const cached = makeRecord({
      id: 'asset-1',
      images: [{ file: 'img-asset-1-1.jpg', url: 'https://xqimg.imedao.com/a.jpg', bytes: 2048, route: 'download' }],
    });
    await store.saveItem(cached);

    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    const fakeEngine = {
      call: async (cmd: string, args: Record<string, unknown>) => {
        calls.push({ cmd, args });
        if (cmd === 'asset.fetch') fs.writeFileSync(path.join(store.assetsDir, String(args.name)), 'x'.repeat(2048));
        return {};
      },
    };
    const refs: ItemRef[] = [{ id: 'asset-1', kind: 'answer', url: cached.url }];
    const state = makeState(store, refs, { engine: fakeEngine as unknown as BuildState['engine'] });
    await detailStage().run(state, makeHooks());

    assert.deepEqual(calls.map((c) => c.cmd), ['asset.fetch'], '只补缺失图片，不请求 item.detail');
    assert.equal(calls[0]?.args.url, 'https://xqimg.imedao.com/a.jpg');
    assert.equal(state.stats.fetched, 0);
    assert.equal(state.stats.cached, 1);
    assert.equal((await store.overview()).missingImageCount, 0);
    assert.equal(missingAssetFiles((await store.loadItem('answer', 'asset-1'))?.images, store.assetsDir).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('概览统计图片缺失篇数；补不回的图片给出明确提示', async () => {
  const dir = tempDir('zhihu-asset-missing-');
  try {
    const store = new WorkspaceStore(dir);
    await store.saveItem(makeRecord({
      id: 'asset-miss',
      images: [{ file: 'gone.jpg', url: 'https://xqimg.imedao.com/gone.jpg', bytes: 1024, route: 'download' }],
    }));
    assert.equal((await store.overview()).missingImageCount, 1);

    const fakeEngine = {
      call: async () => { throw new Error('HTTP 404'); },
    };
    const refs: ItemRef[] = [{ id: 'asset-miss', kind: 'answer', url: 'https://example.com' }];
    const state = makeState(store, refs, { engine: fakeEngine as unknown as BuildState['engine'] });
    await detailStage().run(state, makeHooks());
    assert.ok(state.warnings.some((w) => w.includes('图片补抓失败') && w.includes('缺 1 张')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('收尾清理图片前核对工作区归属，不删别的任务的图', async () => {
  const dir = tempDir('zhihu-asset-owner-');
  try {
    const store = new WorkspaceStore(dir);
    await store.writeSource({
      taskId: 'task-owner',
      target: 'https://www.xueqiu.com/u/111',
      token: '111',
      profile: {
        token: '111', screenName: '甲', source: 'xueqiu',
        headline: '', description: '', avatarUrl: '', profileUrl: '',
        answersCount: 0, articlesCount: 0, pinsCount: 0, followersCount: 0,
      },
      packId: 'xueqiu-spyder', createdAt: 1, updatedAt: 1,
    });
    const asset = path.join(store.assetsDir, 'owner-only.jpg');
    fs.writeFileSync(asset, 'x'.repeat(1024));

    const stage = DEFAULT_STAGES.find((candidate) => candidate.id === 'report');
    assert.ok(stage);
    const foreign = makeState(store, [], {
      meta: { bookTitle: '串书测试' } as BuildState['meta'],
      result: { bookTitle: '串书测试', outputDir: store.root, itemCount: 0, topicCount: 0, volumes: 0, epub: [], html: [], markdownIndex: '', bytes: 0, warnings: [], finishedAt: 0, durationMs: 0 },
    });
    await stage.run(foreign, makeHooks());
    assert.equal(fs.existsSync(asset), true, '归属不匹配时不能清理图片');

    const owner = makeState(store, [], {
      meta: { bookTitle: '串书测试' } as BuildState['meta'],
      result: foreign.result,
    });
    assert.equal(owner.task.id, 'task-test');
    owner.task.id = 'task-owner';
    await stage.run(owner, makeHooks());
    assert.equal(fs.existsSync(asset), false, '归属一致时仍正常清理未引用图片');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
