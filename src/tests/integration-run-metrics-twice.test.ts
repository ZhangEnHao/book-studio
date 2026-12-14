/**
 * 回归测试：同一进程内连续跑两轮，两轮都要有统计。
 *
 * 真实故障（2026-12-14 14:31 起三轮）：日志里永远是
 *   统计：命令 0 次 · 请求 0 条 · 包内睡眠 0.0s
 * 原因是统计被当作 EngineClient 的构造参数传入，而 client 只在引擎首次启动时创建；
 * 引擎进程复用后，后续每轮都拿到最初那个 undefined。
 *
 * 断言的是外部可观察行为：第二轮结果的 metrics 里，命令计数必须大于 0。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitForTerminal(tasks: TaskManager, taskId: string, timeoutMs = 90000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const runtime = tasks.runtimeOf(taskId);
    if (['success', 'partial', 'failure', 'cancelled'].includes(runtime.status)) return runtime.status;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('等待任务结束超时');
}

/**
 * 锁定「per-run 状态不能被长生命周期对象持有」。
 *
 * 三轮而不是两轮：引擎进程在**第二轮**才被复用，而统计收集器在第一轮创建 client 时定死。
 * 两轮已能暴露，三轮才能证明「复用后每轮都重新取」而不是碰巧对了一次。
 */
test('连续三轮运行，每轮 metrics 都有命令计数', { timeout: 240000 }, async () => {
  const dir = tempDir('zhihu-studio-twice-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);

  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author',
      name: '两轮统计测试',
      kinds: ['answer'],
      sort: [{ field: 'voteup', direction: 'desc' }],
      withComments: false,
      imageMode: 'hd',
    });

    await tasks.start(task.id);
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const first = tasks.runtimeOf(task.id).result as { metrics?: { calls: number } } | undefined;
    assert.ok((first?.metrics?.calls ?? 0) > 0, '第一轮应该有命令计数');

    // 第二、三轮：引擎进程复用，正是故障发生的位置（旧实现从第二轮起恒为 0）
    for (const round of [2, 3]) {
      await tasks.start(task.id);
      assert.equal(await waitForTerminal(tasks, task.id), 'success');
      const metrics = (tasks.runtimeOf(task.id).result as { metrics?: { calls: number } } | undefined)?.metrics;
      assert.ok(
        (metrics?.calls ?? 0) > 0,
        `第 ${round} 轮应该有命令计数，实际为 ${metrics?.calls}（per-run 状态被长生命周期对象持有会这样）`,
      );
    }
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
  }
});
