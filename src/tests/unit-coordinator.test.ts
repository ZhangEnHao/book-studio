/**
 * 全局节奏协调器（档 3 纵向切片 1）。
 *
 * 多个引擎进程不能各自按本地节奏睡：那样同时任务数 N 就把请求率放大 N 倍，
 * 且会「一起醒来」形成突发。协调器统一发令牌，并集中处理 403/429/5xx 反馈。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import { RequestCoordinator, type CoordinatorReply } from '../host/engine/coordinator.js';

function send(coordinator: RequestCoordinator, request: Record<string, unknown>): Promise<CoordinatorReply> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port: coordinator.boundPort, host: '127.0.0.1' });
    let buffer = '';
    socket.setTimeout(5000, () => {
      socket.destroy();
      reject(new Error('协调器超时'));
    });
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ token: coordinator.authToken, ...request })}\n`);
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const index = buffer.indexOf('\n');
      if (index === -1) return;
      socket.destroy();
      resolve(JSON.parse(buffer.slice(0, index)) as CoordinatorReply);
    });
    socket.on('error', reject);
  });
}

test('两个进程同时申请令牌时被错开，不会同时放行', async () => {
  const coordinator = new RequestCoordinator({ initialMs: 300, minMs: 300, maxMs: 12000 });
  await coordinator.start();
  try {
    const results = await Promise.all([
      send(coordinator, { cmd: 'acquire', runId: 'run-a' }),
      send(coordinator, { cmd: 'acquire', runId: 'run-b' }),
    ]);
    assert.equal(results[0].ok, true);
    assert.equal(results[1].ok, true);
    const waits = [results[0].waitMs ?? 0, results[1].waitMs ?? 0].sort((a, b) => a - b);
    assert.ok(waits[0] < 50, `第一个应可立即发，实际 ${waits[0]}ms`);
    assert.ok(waits[1] >= 250, `第二个至少要等一个间隔，实际 ${waits[1]}ms`);
  } finally {
    await coordinator.close();
  }
});

test('一个进程报 403，所有进程的间隔一起变长', async () => {
  const coordinator = new RequestCoordinator({ initialMs: 1000, minMs: 400, maxMs: 12000 });
  await coordinator.start();
  try {
    const before = await send(coordinator, { cmd: 'acquire', runId: 'run-a' });
    assert.equal(before.intervalMs, 1000);
    const reported = await send(coordinator, { cmd: 'report', runId: 'run-a', status: 403, elapsedMs: 50 });
    assert.equal(reported.ok, true);
    const after = await send(coordinator, { cmd: 'acquire', runId: 'run-b' });
    assert.ok((after.intervalMs ?? 0) > 1000, `全员间隔应被拉长，实际 ${after.intervalMs}ms`);
  } finally {
    await coordinator.close();
  }
});

test('取消释放最后一个预约，下一个进程不必空等', async () => {
  const coordinator = new RequestCoordinator({ initialMs: 2000, minMs: 400, maxMs: 12000 });
  await coordinator.start();
  try {
    const first = await send(coordinator, { cmd: 'acquire', runId: 'run-a' });
    assert.equal(first.waitMs, 0);
    await send(coordinator, { cmd: 'release', runId: 'run-a' });
    const next = await send(coordinator, { cmd: 'acquire', runId: 'run-b' });
    assert.ok((next.waitMs ?? 0) < 500, `释放预约后下一个应可立即发，实际 ${next.waitMs}ms`);
  } finally {
    await coordinator.close();
  }
});

test('令牌不匹配直接拒绝，不影响协调器状态', async () => {
  const coordinator = new RequestCoordinator({ initialMs: 500 });
  await coordinator.start();
  try {
    const reply = await new Promise<CoordinatorReply>((resolve, reject) => {
      const socket = net.connect({ port: coordinator.boundPort, host: '127.0.0.1' });
      let buffer = '';
      socket.on('connect', () => socket.write(`${JSON.stringify({ token: 'wrong', cmd: 'acquire', runId: 'run-x' })}\n`));
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const index = buffer.indexOf('\n');
        if (index === -1) return;
        socket.destroy();
        resolve(JSON.parse(buffer.slice(0, index)) as CoordinatorReply);
      });
      socket.on('error', reject);
    });
    assert.equal(reply.ok, false);
    const good = await send(coordinator, { cmd: 'acquire', runId: 'run-a' });
    assert.equal(good.ok, true);
    assert.equal(good.waitMs, 0, '被拒绝的请求不该占用令牌');
  } finally {
    await coordinator.close();
  }
});
