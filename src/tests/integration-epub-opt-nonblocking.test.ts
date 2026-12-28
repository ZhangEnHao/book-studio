/**
 * 出书期间网页服务不能被图片压缩卡住（用户实测：刷新与重开页面一直转）。
 *
 * 根因：`epub-images.ts` 用同步 spawnSync 等 Python 压缩（最长 10 分钟），
 * 期间宿主 HTTP 服务无法回应任何请求。这里用一个真实慢子进程作为系统边界替身，
 * 在压缩进行中请求 /api/info，断言秒回。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';
import { startServer } from '../host/server/server.js';
import { prepareEpubImages, type ImageOptRunner } from '../host/book/epub-images.js';
import type { EpubImage } from '../host/book/epub.js';
import type { ScopedLogger } from '../host/logbus.js';
import type { WorkspaceStore } from '../host/workspace/store.js';

test('图片压缩还在跑时，HTTP 服务仍能立即响应页面请求', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-epub-nonblock-'));
  const assetsDir = path.join(dir, 'assets');
  const storeDir = path.join(dir, 'store');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'a.jpg'), Buffer.from([1, 2, 3, 4, 5]));

  // 真实慢子进程：模拟 imageopt.py 处理大量图片（睡 1.2 秒再写结果）
  const slowScript = path.join(dir, 'slow-opt.mjs');
  fs.writeFileSync(
    slowScript,
    [
      'import fs from "node:fs";',
      'const input = process.argv[2];',
      'const output = process.argv[3];',
      'const payload = JSON.parse(fs.readFileSync(input, "utf8"));',
      'await new Promise((r) => setTimeout(r, 1200));',
      'fs.writeFileSync(output, JSON.stringify({ results: [], errors: [] }));',
    ].join('\n'),
    'utf8',
  );
  const runner: ImageOptRunner = (_command, args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [slowScript, ...args.slice(1)], { windowsHide: true, stdio: 'ignore' });
      child.on('close', (status) => resolve({ status }));
      child.on('error', (error) => resolve({ status: null, error }));
    });

  const config = new ConfigStore(dir);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  const server = await startServer({ config, logs, events, tasks, webDir: config.paths.webDir, port: 0 });
  const logger = { info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined } as unknown as ScopedLogger;
  const store = { storeDir, assetPath: (file: string) => path.join(assetsDir, file) } as unknown as WorkspaceStore;
  const images: EpubImage[] = [{ file: 'a.jpg', bytes: fs.readFileSync(path.join(assetsDir, 'a.jpg')), mediaType: 'image/jpeg' }];

  try {
    const pending = prepareEpubImages({ images, store, pythonPath: 'python', logger, runner });
    assert.ok(pending && typeof (pending as Promise<unknown>).then === 'function', '图片压缩应异步执行');

    const started = Date.now();
    const response = await fetch(`${server.url}/api/info`);
    const elapsed = Date.now() - started;
    assert.equal(response.status, 200);
    assert.ok(elapsed < 800, `压缩期间 /api/info 应秒回，实际 ${elapsed}ms（同步等待会堵死服务）`);

    const plan = await (pending as Promise<Awaited<ReturnType<typeof prepareEpubImages>>>);
    assert.equal(plan.images.length, 1, '压缩失败/无结果时按原图打包');
    assert.equal(plan.stats.usedOptimizer, true);
    await plan.cleanup();
  } finally {
    await server.close();
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
