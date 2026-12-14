/**
 * Phase 0 埋点：运行统计（抓取轴的 internal seam）。
 *
 * 这里只测「给定一串已发生的事实，统计口径算得对不对」。
 * 期望值全部是手算的已知好值，不复用实现里的公式。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createRunStats } from '../host/pipeline/stats.js';

test('run stats: 按命令计数，失败单独计', () => {
  const stats = createRunStats();
  stats.recordCall({ cmd: 'source.list', ms: 10, ok: true });
  stats.recordCall({ cmd: 'item.detail', ms: 20, ok: true });
  stats.recordCall({ cmd: 'item.detail', ms: 30, ok: false });

  const snapshot = stats.snapshot();
  assert.equal(snapshot.calls, 3);
  assert.equal(snapshot.failed, 1);
  assert.deepEqual(snapshot.byCmd, { 'source.list': 1, 'item.detail': 2 });
});

test('run stats: 总耗时与最大值', () => {
  const stats = createRunStats();
  for (const ms of [1, 2, 3, 4, 5]) stats.recordCall({ cmd: 'item.detail', ms, ok: true });

  const snapshot = stats.snapshot();
  assert.equal(snapshot.totalMs, 15);
  assert.equal(snapshot.maxMs, 5);
});

test('run stats: p95 用最近秩（ceil(0.95n)-1）', () => {
  // 20 次调用，耗时 1..20；ceil(0.95*20)-1 = 18 → 第 19 小的值 = 19
  const stats = createRunStats();
  for (let ms = 1; ms <= 20; ms += 1) stats.recordCall({ cmd: 'item.detail', ms, ok: true });

  assert.equal(stats.snapshot().p95Ms, 19);
});

test('run stats: 少于 20 次时 p95 退化为最大值', () => {
  // n=4；ceil(0.95*4)-1 = ceil(3.8)-1 = 4-1 = 3 → 排序后第 4 个 = 40
  const stats = createRunStats();
  for (const ms of [10, 40, 20, 30]) stats.recordCall({ cmd: 'item.detail', ms, ok: true });

  assert.equal(stats.snapshot().p95Ms, 40);
});

test('run stats: 没有调用时给出零值，不抛错', () => {
  const snapshot = createRunStats().snapshot();
  assert.equal(snapshot.calls, 0);
  assert.equal(snapshot.p95Ms, 0);
  assert.equal(snapshot.maxMs, 0);
  assert.deepEqual(snapshot.byCmd, {});
});
