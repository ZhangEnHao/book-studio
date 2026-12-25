/**
 * 风控急停（seam：detail 阶段对引擎「抓不到正文」的连续反馈）。
 *
 * 真机教训（2026-12-22 观察者毛豆的赞同合集）：风控时每个内容页 200 但没有正文，
 * 宿主照着 22721 条清单一条条跑，连写 471 个空正文占位、耗掉一小时并加重账号限制。
 * 这里要求：连续抓不到正文立刻停本轮，给用户明确提示，已抓缓存保留、失败项下次补抓。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ItemRef, TaskConfig } from '../shared/contracts.js';
import { DEFAULT_SETTINGS } from '../host/config.js';
import { DEFAULT_STAGES } from '../host/pipeline/stages.js';
import { RISK_CONTROL_EMPTY_LIMIT } from '../host/workspace/item-health.js';
import type { BuildState, StageHooks } from '../host/pipeline/registry.js';
import { WorkspaceStore } from '../host/workspace/store.js';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeState(store: WorkspaceStore, pending: ItemRef[], engine: unknown, overrides: Partial<BuildState> = {}): BuildState {
  return {
    task: {
      id: 'task-risk',
      target: 'https://www.zhihu.com/people/fake',
      kinds: ['answer'],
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
    settings: { ...DEFAULT_SETTINGS, detailConcurrency: 1 },
    logger: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      write: () => undefined,
    } as unknown as BuildState['logger'],
    engine: engine as BuildState['engine'],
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

function detailStage(): (typeof DEFAULT_STAGES)[number] {
  const stage = DEFAULT_STAGES.find((candidate) => candidate.id === 'detail');
  assert.ok(stage);
  return stage;
}

function pendingRefs(count: number): ItemRef[] {
  return Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    kind: 'answer' as const,
    url: `https://www.zhihu.com/question/1/answer/${index + 1}`,
  }));
}

test('连续抓不到正文达到阈值时立即停本轮，并给出风控提示', async () => {
  const dir = tempDir('zhihu-risk-stop-');
  try {
    const store = new WorkspaceStore(dir);
    const requested: string[] = [];
    const engine = {
      call: async (_cmd: string, args: Record<string, unknown>) => {
        requested.push(String(args.id));
        return { item: { bodyMd: '', detailRoute: '' } };
      },
    };
    const state = makeState(store, pendingRefs(20), engine);
    await detailStage().run(state, makeHooks());

    assert.equal(requested.length, RISK_CONTROL_EMPTY_LIMIT, '达到连续失败阈值就该停止，不继续逐篇撞风控');
    assert.equal(state.stats.failed, RISK_CONTROL_EMPTY_LIMIT);
    assert.ok(state.warnings.some((warning) => warning.includes('风控') && warning.includes('已立即停止')));
    assert.equal(state.items.length, RISK_CONTROL_EMPTY_LIMIT);
    for (const item of state.items) assert.equal(item.status, 'failed');
    // 失败项留在本地缓存里，下次运行才会补抓
    assert.equal((await store.loadItem('answer', '1'))?.status, 'failed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('偶发单篇空正文不会误停，连续失败才停', async () => {
  const dir = tempDir('zhihu-risk-streak-');
  try {
    const store = new WorkspaceStore(dir);
    const requested: string[] = [];
    const engine = {
      call: async (_cmd: string, args: Record<string, unknown>) => {
        const id = String(args.id);
        requested.push(id);
        // 1 空、2/3 成功、4/5/6 连续空、7 之后不该再请求
        const body = ['1', '4', '5', '6'].includes(id)
          ? ''
          : '这是一段足够长的真实正文内容，超过八十个字符，用来区分正常抓取与风控空响应。'.repeat(3);
        return { item: { bodyMd: body } };
      },
    };
    const state = makeState(store, pendingRefs(10), engine);
    await detailStage().run(state, makeHooks());

    assert.equal(requested.length, 6, `应停在连续 3 篇失败之后，实际请求 ${requested.join(',')}`);
    assert.equal(state.stats.failed, 4);
    assert.equal(state.stats.cached, 0);
    assert.ok(state.warnings.some((warning) => warning.includes('风控')));
    const second = await store.loadItem('answer', '2');
    assert.equal(second?.status, undefined);
    assert.ok((second?.bodyMd ?? '').includes('真实正文'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
