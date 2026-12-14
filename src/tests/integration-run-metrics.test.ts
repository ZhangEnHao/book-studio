/**
 * S2：一轮真实运行结束后，统计要出现在结果里。
 *
 * 只断言可解释的事实，不断言「大于 0 就算过」：
 * - 演示引擎会为每条待取正文的条目发一次 item.detail，所以该命令计数 == 取正文条数；
 * - 演示引擎不上报 S3 stats（它是旧式包），所以 requests 必须是 0 —— 这条同时证明
 *   「旧包不发 stats 时不会凭空造数」。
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

test('S2：运行结果带统计，且旧包（不上报 stats）时请求数为 0', { timeout: 120000 }, async () => {
  const dir = tempDir('zhihu-studio-s2-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);

  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author',
      name: '统计集成测试',
      kinds: ['answer'],
      sort: [{ field: 'voteup', direction: 'desc' }],
      withComments: false,
      imageMode: 'hd',
    });
    await tasks.start(task.id);
    const status = await waitForTerminal(tasks, task.id);
    assert.equal(status, 'success', logs.query({ minLevel: 'warn' }).map((e) => e.msg).join('\n'));

    const result = tasks.runtimeOf(task.id).result as
      | (Record<string, unknown> & { metrics?: Record<string, unknown> })
      | undefined;
    assert.ok(result, '结果里应该有 summary');
    const metrics = result.metrics as Record<string, unknown> | undefined;
    assert.ok(metrics, '结果里应该有 metrics');
    assert.equal(typeof metrics.calls, 'number');
    assert.ok((metrics.calls as number) > 0, '至少调用过引擎命令');

    const byCmd = metrics.byCmd as Record<string, number>;
    assert.ok(byCmd['item.detail'] > 0, '演示引擎会逐条取正文');

    // 关键兼容断言：演示包是旧式包，不发 S3 stats
    assert.equal(metrics.requests, 0, '旧包不上报时请求数必须为 0，不能凭空造数');
    assert.equal(metrics.sleepMs, 0);
  } finally {
    // 不关引擎，node --test 会被子进程拖住（现有集成测试同样这么收尾）
    await tasks.shutdown();
    logs.close();
    events.close();
  }
});
