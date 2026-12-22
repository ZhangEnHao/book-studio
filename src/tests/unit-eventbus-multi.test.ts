/**
 * 多任务时的事件分发（档 2 纵向切片 3）。
 *
 * EventBus 是宿主到界面的唯一推送通道：
 * 同一个 120ms 合并窗口里，两个任务各自上报一次进度，界面必须都收到，
 * 否则「同时跑」时先上报的那个进度会一直停在旧值。
 */
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { EventBus } from '../host/events.js';
import { ConfigStore } from '../host/config.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';

interface ProgressPayload {
  taskId: string;
  progress: { done: number; message: string };
}

test('同一合并窗口内两个任务的进度都要送达', async () => {
  const events = new EventBus();
  const received: ProgressPayload[] = [];
  events.subscribe((kind, payload) => {
    if (kind === 'progress') received.push(payload as ProgressPayload);
  });
  try {
    events.progress({ taskId: 'task-a', progress: { done: 1, message: 'A' } });
    events.progress({ taskId: 'task-b', progress: { done: 2, message: 'B' } });
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.deepEqual(received, [
      { taskId: 'task-a', progress: { done: 1, message: 'A' } },
      { taskId: 'task-b', progress: { done: 2, message: 'B' } },
    ]);
  } finally {
    events.close();
  }
});

test('同一任务同一窗口只保留最后一条进度', async () => {
  const events = new EventBus();
  const received: ProgressPayload[] = [];
  events.subscribe((kind, payload) => {
    if (kind === 'progress') received.push(payload as ProgressPayload);
  });
  try {
    events.progress({ taskId: 'task-a', progress: { done: 1, message: '旧' } });
    events.progress({ taskId: 'task-a', progress: { done: 2, message: '新' } });
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.deepEqual(received, [{ taskId: 'task-a', progress: { done: 2, message: '新' } }]);
  } finally {
    events.close();
  }
});

test('SSE 首包快照包含所有运行中任务', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'zhihu-studio-sse-multi-'));
  const config = new ConfigStore(dir);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const a = await tasks.save({ target: 'https://www.zhihu.com/people/a', name: 'A' });
    const b = await tasks.save({ target: 'https://www.zhihu.com/people/b', name: 'B' });
    // 只验证快照形状，不启动真实引擎：直接写入运行态
    (tasks as unknown as { activeRuns: Map<string, unknown> }).activeRuns.set(a.id, {
      taskId: a.id, runId: 'run-a', controller: new AbortController(), offline: true, browser: false,
    });
    (tasks as unknown as { activeRuns: Map<string, unknown> }).activeRuns.set(b.id, {
      taskId: b.id, runId: 'run-b', controller: new AbortController(), offline: true, browser: false,
    });
    const snapshots: Array<{ activeRuns: Array<{ taskId: string; runId: string }> }> = [];
    events.subscribe((kind, payload) => {
      if (kind === 'state') snapshots.push(payload as { activeRuns: Array<{ taskId: string; runId: string }> });
    });
    tasks.emitState();
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.deepEqual(
      (snapshots.at(-1)?.activeRuns ?? []).map((run) => run.taskId).sort(),
      [a.id, b.id].sort(),
    );
  } finally {
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
