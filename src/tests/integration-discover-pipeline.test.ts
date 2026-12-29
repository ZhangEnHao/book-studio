/**
 * 新词发现层的落盘与缓存签名集成测试（不联网）。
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

test('新词发现：生成表只读输出，签名含发现层版本', { timeout: 120000 }, async () => {
  const dir = tempDir('zhihu-studio-discover-it-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author-discover',
      name: '新词发现集成测试',
      kinds: ['answer', 'article'],
      imageMode: 'none',
    });
    await tasks.start(task.id);
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const store = (await tasks.workspaceFor(task.id)) as WorkspaceStore;

    const discoveredPath = path.join(store.root, '_discovered_topics.json');
    assert.ok(fs.existsSync(discoveredPath), '分类阶段应写 _discovered_topics.json');
    const discoveredRaw = await fsp.readFile(discoveredPath, 'utf8');
    const discovered = JSON.parse(discoveredRaw) as Record<string, string[]>;
    // 全书标题发现允许把「副业笔记」这类系列名列为候选，但不得出现虚词碎片。
    assert.equal(Object.prototype.hasOwnProperty.call(discovered, '了一'), false, '已知领域里不应发现虚词主题');

    const meta = await store.readTopicsMeta();
    assert.ok(String(meta?.signature ?? '').includes('"discovery":5'), '分类签名应含发现层版本');

    // 生成表是只读输出：真正分类时会重算覆盖，且不会被当回人工表
    await fsp.writeFile(discoveredPath, JSON.stringify({ 了一: ['manual-1'] }, null, 2), 'utf8');
    await tasks.start(task.id, { offline: true, force: true });
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const refreshed = JSON.parse(await fsp.readFile(discoveredPath, 'utf8')) as Record<string, string[]>;
    assert.equal(Object.prototype.hasOwnProperty.call(refreshed, '了一'), false, '生成表应在重新分类时被覆盖');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('新词发现：手改发现表后重跑会应用新主题', { timeout: 120000 }, async () => {
  const dir = tempDir('zhihu-studio-discover-apply-it-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author-discover-apply',
      name: '新词发现手改测试',
      kinds: ['answer', 'article'],
      imageMode: 'none',
    });
    await tasks.start(task.id);
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const store = (await tasks.workspaceFor(task.id)) as WorkspaceStore;
    const id = (await store.loadIndex())[0]?.id;
    assert.ok(id, '集成测试至少要有一篇内容');

    await fsp.writeFile(
      path.join(store.root, '_discovered_topics_manual.json'),
      JSON.stringify({ 手动主题: [String(id)] }, null, 2),
      'utf8',
    );
    await tasks.start(task.id, { offline: true });
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const topics = await store.readTopics();
    assert.ok(topics['手动主题']?.includes(String(id)), '手改发现表应在下次重排版时生效');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('新词发现：旧生成表里的虚词主题不会覆盖规则主题', { timeout: 120000 }, async () => {
  const dir = tempDir('zhihu-studio-discover-stale-it-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author-discover-stale',
      name: '旧发现表清理测试',
      kinds: ['answer', 'article'],
      imageMode: 'none',
    });
    await tasks.start(task.id);
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const store = (await tasks.workspaceFor(task.id)) as WorkspaceStore;
    const index = await store.loadIndex();
    const id = index[0]?.id;
    assert.ok(id, '集成测试至少要有一篇内容');

    await fsp.writeFile(
      path.join(store.root, '_discovered_topics.json'),
      JSON.stringify({ 了一: [String(id)] }, null, 2),
      'utf8',
    );
    await tasks.start(task.id, { offline: true });
    assert.equal(await waitForTerminal(tasks, task.id), 'success');
    const topics = await store.readTopics();
    assert.equal(topics['了一'], undefined, '旧生成表不应产生「了一」主题');
    assert.ok(
      Object.values(topics).some((ids) => ids.includes(String(id))),
      '文章仍应正常归类',
    );
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
