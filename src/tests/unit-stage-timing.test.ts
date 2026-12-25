/**
 * 阶段注册表的耗时上报（seam：`StageRegistry.run` 调 `hooks.report`）。
 *
 * 为什么单独锁这一条：界面上每个节点的耗时都来自 `report(..., { elapsedMs })`。
 * 只把耗时写进 message 时，下一个阶段一开始就把它覆盖掉——跑完只剩「收尾 0s」，
 * 正是用户反馈里最刺眼的那条。
 *
 * 断言取的是**独立事实**：真实睡眠 30ms 的阶段，耗时不该小于 25ms；
 * 状态与 message 按规格写死，而不是照抄实现。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { CancelledError, StageRegistry, type BuildState, type StageDef, type StageHooks } from '../host/pipeline/registry.js';
import type { StageStatus } from '../shared/contracts.js';

interface Report {
  status: StageStatus;
  elapsedMs?: number;
  message?: string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function makeState(): BuildState {
  return {
    task: { id: 'task-1' } as never,
    settings: {} as never,
    logger: { info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined } as never,
    engine: null,
    outputDir: 'C:/tmp/output',
    items: [],
    pending: [],
    topics: [],
    warnings: [],
    offline: false,
    stats: { fetched: 0, cached: 0, skipped: 0, failed: 0, commentFetched: 0, commentCached: 0 },
    cancelled: false,
  };
}

function makeHooks(reports: Report[]): StageHooks {
  return {
    report: (status, options = {}) => {
      reports.push({ status, elapsedMs: options.elapsedMs, message: options.message });
    },
    signal: new AbortController().signal,
    isCancelled: () => false,
    throwIfCancelled: () => undefined,
  };
}

function stageOf(id: string, run: StageDef['run'], optional = false): StageDef {
  return { id: id as never, optional, run };
}

test('阶段结束：成功时上报真实耗时（毫秒），不是只写进 message', async () => {
  const reports: Report[] = [];
  const registry = new StageRegistry([
    stageOf('list', async () => {
      await sleep(30);
    }),
  ]);

  await registry.run(makeState(), makeHooks(reports));

  const done = reports.find((report) => report.status === 'success');
  assert.ok(done, '阶段跑完应上报 success');
  assert.equal(typeof done?.elapsedMs, 'number', '成功上报必须带 elapsedMs（界面靠它显示节点耗时）');
  assert.ok((done?.elapsedMs ?? 0) >= 25, `睡眠 30ms 的阶段耗时不该小于 25ms，实际 ${done?.elapsedMs}`);
  assert.match(done?.message ?? '', /耗时/, '日志里仍要有人类可读的耗时文字');
});

test('阶段结束：可选阶段失败记 partial 并继续，非可选失败记 failure，取消记已取消', async () => {
  const reports: Report[] = [];
  const registry = new StageRegistry([
    stageOf('cover', async () => {
      await sleep(10);
      throw new Error('封面没了');
    }, true),
    stageOf('render', async () => {
      await sleep(10);
    }),
  ]);

  await registry.run(makeState(), makeHooks(reports));

  const partial = reports.find((report) => report.status === 'partial');
  assert.ok(partial, '可选阶段失败应上报 partial');
  assert.equal(typeof partial?.elapsedMs, 'number', 'partial 也要带耗时');
  assert.match(partial?.message ?? '', /封面没了/, '失败原因应保留在 message 里');
  assert.ok(
    reports.some((report) => report.status === 'success'),
    '可选阶段失败后，后续阶段应继续执行',
  );

  const failing = new StageRegistry([
    stageOf('epub', async () => {
      await sleep(10);
      throw new Error('打包炸了');
    }),
  ]);
  const failureReports: Report[] = [];
  await assert.rejects(() => failing.run(makeState(), makeHooks(failureReports)), /打包炸了/);
  const failure = failureReports.find((report) => report.status === 'failure');
  assert.equal(typeof failure?.elapsedMs, 'number', 'failure 也要带耗时');

  // 取消：registry 里的取消信号来自 hooks.throwIfCancelled
  const cancelled: Report[] = [];
  const cancelHooks: StageHooks = {
    ...makeHooks(cancelled),
    isCancelled: () => true,
    throwIfCancelled: () => {
      throw new CancelledError();
    },
  };
  await assert.rejects(() => new StageRegistry([stageOf('list', async () => undefined)]).run(makeState(), cancelHooks), CancelledError);
});
