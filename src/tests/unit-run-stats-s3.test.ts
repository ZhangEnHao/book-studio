/**
 * Phase 0 / S3：引擎包上报的请求统计，在宿主侧并入 RunStats。
 *
 * 两侧兼容是这条通道的全部要求，所以这里只测三条外部行为：
 * 1) 旧包不上报 stats → 聚合器不报错、不凭空造数；
 * 2) 新包上报 → 请求耗时、睡眠、状态码、字节被正确累加；
 * 3) 脏数据（缺字段/负数/NaN）→ 跳过而不是把整轮任务搞崩。
 *
 * 期望值都是手算的已知好值。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createRunStats } from '../host/pipeline/stats.js';

test('S3: 旧包从不发 stats，聚合结果为零而不是报错', () => {
  const stats = createRunStats();
  stats.recordRequestStats(undefined);
  stats.recordRequestStats(null);

  const snapshot = stats.snapshot();
  assert.equal(snapshot.requests, 0);
  assert.equal(snapshot.requestMs, 0);
  assert.equal(snapshot.sleepMs, 0);
  assert.deepEqual(snapshot.byStatus, {});
});

test('S3: 上报一条请求 → 耗时/睡眠/状态码/字节都进账', () => {
  const stats = createRunStats();
  stats.recordRequestStats({ ms: 320, sleepMs: 2000, status: 200, bytes: 1536 });

  const snapshot = stats.snapshot();
  assert.equal(snapshot.requests, 1);
  assert.equal(snapshot.requestMs, 320);
  assert.equal(snapshot.sleepMs, 2000);
  assert.equal(snapshot.bytes, 1536);
  assert.deepEqual(snapshot.byStatus, { '200': 1 });
});

test('S3: 多条请求按状态码分组累加', () => {
  const stats = createRunStats();
  stats.recordRequestStats({ ms: 100, sleepMs: 500, status: 200, bytes: 10 });
  stats.recordRequestStats({ ms: 150, sleepMs: 500, status: 200, bytes: 20 });
  stats.recordRequestStats({ ms: 900, sleepMs: 4000, status: 403, bytes: 0 });

  const snapshot = stats.snapshot();
  assert.equal(snapshot.requests, 3);
  assert.equal(snapshot.requestMs, 1150);
  assert.equal(snapshot.sleepMs, 5000);
  assert.equal(snapshot.bytes, 30);
  assert.deepEqual(snapshot.byStatus, { '200': 2, '403': 1 });
});

test('S3: 脏数据被跳过，不污染已有统计也不抛错', () => {
  const stats = createRunStats();
  stats.recordRequestStats({ ms: 100, sleepMs: 0, status: 200, bytes: 5 });
  stats.recordRequestStats({ ms: Number.NaN, sleepMs: -1, status: 'x' as never, bytes: -2 });
  stats.recordRequestStats({});

  const snapshot = stats.snapshot();
  assert.equal(snapshot.requests, 1);
  assert.equal(snapshot.requestMs, 100);
  assert.equal(snapshot.bytes, 5);
  assert.deepEqual(snapshot.byStatus, { '200': 1 });
});

test('S3: 按 kind 归因；gap 只记等待，不算请求', () => {
  const stats = createRunStats();
  stats.recordRequestStats({ ms: 120, sleepMs: 0, status: 200, bytes: 10, kind: 'list' });
  stats.recordRequestStats({ ms: 300, sleepMs: 0, status: 200, bytes: 500, kind: 'image' });
  stats.recordRequestStats({ ms: 0, sleepMs: 4000, status: 0, bytes: 0, kind: 'gap' });
  stats.recordRequestStats({ ms: 40, sleepMs: 0, status: 403, bytes: 0 });

  const snapshot = stats.snapshot();
  assert.equal(snapshot.requests, 3, 'gap 不应被算成一次 HTTP 请求');
  assert.equal(snapshot.requestMs, 460);
  assert.equal(snapshot.sleepMs, 4000);
  assert.equal(snapshot.bytes, 510);
  assert.deepEqual(snapshot.byStatus, { '200': 2, '403': 1 });
  assert.deepEqual(snapshot.byKind.list, { requests: 1, requestMs: 120, sleepMs: 0, bytes: 10 });
  assert.deepEqual(snapshot.byKind.image, { requests: 1, requestMs: 300, sleepMs: 0, bytes: 500 });
  assert.deepEqual(snapshot.byKind.gap, { requests: 0, requestMs: 0, sleepMs: 4000, bytes: 0 });
  assert.deepEqual(snapshot.byKind.other, { requests: 1, requestMs: 40, sleepMs: 0, bytes: 0 });
});
