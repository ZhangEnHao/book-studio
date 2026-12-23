/**
 * 重启后的任务状态：跑过的任务不能退回「未开始」。
 *
 * 覆盖：
 * 1. 正常跑完的任务重启后仍带结果/时长/阶段耗时；
 * 2. 重启时仍在 running 的快照转为 interrupted，并说明缓存保留可增量继续；
 * 3. 老数据没有快照时，从 builds.json / source.json / 缓存条目回填；
 * 4. 关闭工作台会等正在跑的任务把「已中断」落盘，而不是留下 running。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitTerminal(tasks: TaskManager, taskId: string, timeoutMs = 30000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = tasks.runtimeOf(taskId).status;
    if (['success', 'partial', 'failure', 'cancelled', 'interrupted'].includes(status)) return status;
    if (Date.now() > deadline) throw new Error(`等待任务结束超时（当前 ${status}）`);
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

/** 建一个最小工作区缓存（只用于让回填逻辑读到事实）。 */
function seedWorkspace(
  outputDir: string,
  dirName: string,
  taskId: string,
  items: number,
  builds?: unknown[],
): void {
  const storeDir = path.join(outputDir, dirName, '_store');
  writeJson(path.join(storeDir, 'source.json'), {
    taskId,
    target: `https://www.zhihu.com/people/${taskId}`,
    token: taskId,
    profile: { token: taskId, screenName: dirName, profileUrl: '', answersCount: items, articlesCount: 0 },
    createdAt: 1000,
    updatedAt: 5000,
  });
  const itemsDir = path.join(storeDir, 'items');
  fs.mkdirSync(itemsDir, { recursive: true });
  for (let index = 0; index < items; index += 1) {
    fs.writeFileSync(path.join(itemsDir, `answer-${index}.json`), '{}', 'utf8');
  }
  if (builds) writeJson(path.join(storeDir, 'builds.json'), builds);
}

test('运行快照跨重启保留：终态、结果、总时长与各阶段耗时都还在', { timeout: 60000 }, async () => {
  const dir = tempDir('zhihu-studio-runs-restore-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', requestDelay: 0, detailConcurrency: 1 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const manager = new TaskManager(config, logs, events);
  let reopened: TaskManager | null = null;
  let logs2: LogBus | null = null;
  let events2: EventBus | null = null;
  try {
    const task = await manager.save({
      target: 'https://www.zhihu.com/people/demo-author',
      name: '演示作者的知乎文集',
      kinds: ['answer', 'article'],
      imageMode: 'none',
      withComments: false,
    });
    await manager.start(task.id);
    assert.equal(await waitTerminal(manager, task.id), 'success');
    const before = manager.runtimeOf(task.id);
    assert.equal(before.mode, 'initial', '首次运行应标为首次');
    assert.ok((before.stages?.length ?? 0) > 0, '运行结束应带全阶段耗时');
    assert.ok((before.result?.itemCount ?? 0) > 0, '运行结束应带结果');
    assert.ok(fs.existsSync(config.paths.runsFile), '运行快照应落盘到 task-runs.json');

    // 模拟重启：关闭旧实例，用同一数据目录新建管理器（新日志/事件实例）
    await manager.shutdown();
    logs.close();
    events.close();
    logs2 = new LogBus(config.paths.logsDir);
    events2 = new EventBus();
    reopened = new TaskManager(config, logs2, events2);

    const after = reopened.runtimeOf(task.id);
    assert.equal(after.status, 'success', '重启后不能退回 idle/未开始');
    assert.equal(after.message, before.message);
    assert.equal(after.finishedAt, before.finishedAt);
    assert.equal(after.startedAt, before.startedAt);
    assert.equal(after.mode, before.mode);
    assert.equal(after.result?.itemCount, before.result?.itemCount);
    assert.equal(after.result?.durationMs, before.result?.durationMs);
    assert.deepEqual(after.stages, before.stages, '阶段耗时也该跨重启保留');
    assert.equal(reopened.list()[0]?.runtime.status, 'success', '任务列表拿到的就是恢复后的运行态');
  } finally {
    await reopened?.shutdown();
    if (!reopened) await manager.shutdown().catch(() => undefined);
    logs2?.close();
    events2?.close();
    if (reopened) {
      logs.close();
      events.close();
    }
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('上次运行中被打断：重启显示已中断且缓存保留可增量继续', async () => {
  const dir = tempDir('zhihu-studio-runs-interrupted-');
  const config = new ConfigStore(dir);
  writeJson(config.paths.tasksFile, [
    { id: 'task-running', target: 'https://www.zhihu.com/people/halfway', name: '跑一半的书', kinds: ['answer'], lastRunAt: 1000 },
  ]);
  writeJson(config.paths.runsFile, {
    'task-running': {
      taskId: 'task-running',
      status: 'running',
      runId: 'run-1',
      mode: 'incremental',
      startedAt: 1000,
      message: '开始运行',
      progress: {
        runId: 'run-1', taskId: 'task-running', stage: 'detail', stageTitle: '取正文',
        status: 'progress', done: 2, total: 10, message: '正在抓取第 2 篇', updatedAt: 1500, startedAt: 1200,
      },
      stages: [
        { runId: 'run-1', taskId: 'task-running', stage: 'config', stageTitle: '配置', status: 'success', done: 0, total: 0, message: '', updatedAt: 1100, elapsedMs: 80 },
        { runId: 'run-1', taskId: 'task-running', stage: 'detail', stageTitle: '取正文', status: 'progress', done: 2, total: 10, message: '正在抓取第 2 篇', updatedAt: 1500, startedAt: 1200 },
      ],
    },
  });
  seedWorkspace(config.paths.outputDir, '跑一半的作者', 'task-running', 3);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const manager = new TaskManager(config, logs, events);
  try {
    const runtime = manager.runtimeOf('task-running');
    assert.equal(runtime.status, 'interrupted', 'running 快照重启后必须变成 interrupted，不能永远转圈');
    assert.match(runtime.message ?? '', /已缓存 3 篇/);
    assert.match(runtime.message ?? '', /缓存保留/);
    assert.equal(runtime.mode, 'incremental');
    assert.equal(runtime.startedAt, 1000);
    assert.equal(runtime.finishedAt, undefined, '没有真实结束时间就不要编造总用时');
    assert.equal(runtime.progress?.status, 'partial', '中断阶段的进度不应继续显示为运行中');
    assert.equal(runtime.stages?.[0]?.status, 'success');
    assert.equal(runtime.stages?.[1]?.status, 'partial');

    const persisted = JSON.parse(fs.readFileSync(config.paths.runsFile, 'utf8')) as Record<string, { status: string }>;
    assert.equal(persisted['task-running']?.status, 'interrupted', '归一化后的终态应立即落盘');
  } finally {
    await manager.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('老版本没有运行快照：从成书历史和工作区缓存回填已完成/未完成/未开始', async () => {
  const dir = tempDir('zhihu-studio-runs-legacy-');
  const config = new ConfigStore(dir);
  writeJson(config.paths.tasksFile, [
    { id: 'task-built', target: 'https://www.zhihu.com/people/built', name: '有成书记录', kinds: ['answer'], lastRunAt: 5000 },
    { id: 'task-cached', target: 'https://www.zhihu.com/people/cached', name: '只缓存未成书', kinds: ['answer'], lastRunAt: 2000 },
    { id: 'task-attempt', target: 'https://www.zhihu.com/people/attempt', name: '启动过但没留下目录', kinds: ['answer'], lastRunAt: 3000 },
    { id: 'task-never', target: 'https://www.zhihu.com/people/never', name: '新建未跑过', kinds: ['answer'] },
  ]);
  seedWorkspace(config.paths.outputDir, 'BuiltAuthor', 'task-built', 2, [
    {
      id: 'build-old', taskId: 'task-built', bookTitle: '有成书记录', outputDir: config.paths.outputDir,
      createdAt: 6000, status: 'success', message: '1 篇 · 1 卷 · 0 条提示', itemCount: 1, volumes: 1, epub: [], markdownIndex: '', bytes: 0,
    },
    {
      id: 'build-new', taskId: 'task-built', bookTitle: '有成书记录', outputDir: config.paths.outputDir,
      createdAt: 10000, status: 'success', message: '2 篇 · 1 卷 · 0 条提示', itemCount: 2, volumes: 1, epub: [], markdownIndex: '', bytes: 0,
    },
  ]);
  seedWorkspace(config.paths.outputDir, 'CachedAuthor', 'task-cached', 4);

  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const manager = new TaskManager(config, logs, events);
  try {
    const built = manager.runtimeOf('task-built');
    assert.equal(built.status, 'success');
    assert.equal(built.message, '完成：2 篇 / 1 卷');
    assert.equal(built.startedAt, 5000);
    assert.equal(built.finishedAt, 10000);

    const cached = manager.runtimeOf('task-cached');
    assert.equal(cached.status, 'interrupted');
    assert.match(cached.message ?? '', /已缓存 4 篇/);
    assert.match(cached.message ?? '', /缓存保留/);

    const attempt = manager.runtimeOf('task-attempt');
    assert.equal(attempt.status, 'interrupted');
    assert.match(attempt.message ?? '', /未留下本地缓存|未完成/);

    assert.equal(manager.runtimeOf('task-never').status, 'idle', '真正没跑过的任务仍应是未开始');
  } finally {
    await manager.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function installGatedPack(dir: string): void {
  const packDir = path.join(dir, 'packs', 'gated-engine');
  fs.mkdirSync(packDir, { recursive: true });
  writeJson(path.join(packDir, 'pack.json'), {
    id: 'gated-engine',
    name: '可控测试引擎',
    version: '1.0.0',
    protocol: 1,
    runtime: { command: ['{node}', 'engine.mjs'], startupTimeoutMs: 15000 },
    capabilities: { sources: ['author_answers'], features: ['profile'] },
  });
  fs.copyFileSync(path.join(here, 'helpers', 'gated-engine.mjs'), path.join(packDir, 'engine.mjs'));
}

test('关闭工作台：正在跑的任务等收尾落盘为已中断，下次启动不残留运行中', { timeout: 30000 }, async () => {
  const dir = tempDir('zhihu-studio-runs-shutdown-');
  const config = new ConfigStore(dir);
  config.update({
    activePackId: 'gated-engine',
    fetchDriver: 'http',
    requestDelay: 0,
    packEnv: { ZHIHU_STUDIO_SILENT_CMD: 'item.detail' },
  });
  installGatedPack(dir);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const manager = new TaskManager(config, logs, events);
  try {
    const task = await manager.save({
      target: 'https://www.zhihu.com/people/author-shutdown',
      name: '关掉工作台时正在跑的书',
      kinds: ['answer'],
      imageMode: 'none',
      withComments: false,
    });
    await manager.start(task.id);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && manager.runtimeOf(task.id).progress?.stage !== 'detail') {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(manager.runtimeOf(task.id).progress?.stage, 'detail', '应已进入取正文并卡在静默引擎上');
    assert.equal(manager.runtimeOf(task.id).status, 'running');

    await manager.shutdown();
    assert.equal(manager.runtimeOf(task.id).status, 'interrupted', '关闭时应把运行中改写为已中断');
    assert.match(manager.runtimeOf(task.id).message ?? '', /工作台已关闭|中断/);

    const persisted = JSON.parse(fs.readFileSync(config.paths.runsFile, 'utf8')) as Record<string, { status: string }>;
    assert.equal(persisted[task.id]?.status, 'interrupted', '落盘不能停留在 running');

    const reopenedLogs = new LogBus(config.paths.logsDir);
    const reopenedEvents = new EventBus();
    const reopened = new TaskManager(config, reopenedLogs, reopenedEvents);
    try {
      assert.equal(reopened.runtimeOf(task.id).status, 'interrupted');
      assert.ok(
        !(reopened.runtimeOf(task.id).stages ?? []).some((stage) => stage.status === 'failure' || stage.status === 'progress' || stage.status === 'start'),
        '中断后的阶段快照不能再显示成失败红标或运行中转圈',
      );
      assert.equal(reopened.snapshot().activeRuns.length, 0, '重启后不应假装还有任务在运行');
    } finally {
      await reopened.shutdown();
      reopenedLogs.close();
      reopenedEvents.close();
    }
  } finally {
    await manager.shutdown().catch(() => undefined);
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
