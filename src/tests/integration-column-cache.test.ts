/**
 * 专栏归属变化后，离线重排版必须重新分类，不能复用旧 _topics.json。
 *
 * 场景：老缓存里的文章没有 column 元数据；重新抓详情补上 column 后，
 * 即使分类规则与内容集合都没变，文章也要按专栏单独成类，而不是沿用规则主题。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';
import { WorkspaceStore } from '../host/workspace/store.js';

async function waitForTerminal(tasks: TaskManager, taskId: string, timeoutMs = 90000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const runtime = tasks.runtimeOf(taskId);
    if (['success', 'partial', 'failure', 'cancelled'].includes(runtime.status)) return runtime.status;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('等待任务结束超时');
}

test('专栏元数据补齐后离线重排版会重算分类', { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-column-cache-'));
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author-column-cache',
      name: '专栏补齐缓存测试',
      kinds: ['answer', 'article'],
      imageMode: 'none',
    });
    await tasks.start(task.id);
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const store = (await tasks.workspaceFor(task.id)) as WorkspaceStore;
    const before = await store.readTopics();
    assert.ok(!Object.keys(before).includes('测试专栏'), '初始缓存不该有测试专栏');

    // 模拟重新抓详情补上了知乎专栏归属，同时去掉标题里的系列标记，
    // 让 classification 只能靠 column 元数据把它们归到自己的专栏。
    const files = await fsp.readdir(path.join(store.root, '_store', 'items'));
    const articles = files.filter((name) => name.startsWith('article-') && name.endsWith('.json'));
    assert.ok(articles.length >= 2, '演示数据至少要有两篇文章');
    for (const [index, name] of articles.entries()) {
      const file = path.join(store.root, '_store', 'items', name);
      const item = JSON.parse(await fsp.readFile(file, 'utf8'));
      item.title = `普通文章${index + 1}`;
      item.column = { id: 'c_test', title: '测试专栏', url: 'https://zhuanlan.zhihu.com/c_test' };
      await fsp.writeFile(file, JSON.stringify(item), 'utf8');
    }

    await tasks.start(task.id, { offline: true });
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const after = await store.readTopics();
    assert.ok(after['测试专栏']?.length === articles.length, '补齐 column 后文章应归到自己的专栏');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
