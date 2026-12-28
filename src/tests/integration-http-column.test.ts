/**
 * 专栏与已注销账号的宿主级回归（HTTP 模式，免 Chrome）。
 *
 * 1. 专栏：粘贴专栏链接 → 识别成合成资料（token=专栏 id）→ 翻专栏文章清单 →
 *    取正文 → 出书，书名带「专栏文集」；工作区不与作者文集混。
 * 2. 已注销账号：知乎接口 410 + 310000，必须快速失败并给出「已注销」人话提示，
 *    不能重试 3 次，也不能说成「需要签名或登录」。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startFakeZhihu, type FakeZhihuServer } from './helpers/fake-zhihu.js';
import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';
import { WorkspaceStore } from '../host/workspace/store.js';
import { readZip } from '../host/book/zip.js';
import { checkEpubBuffer } from '../host/book/epub.js';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitTerminal(tasks: TaskManager, taskId: string, timeoutMs = 300000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const runtime = tasks.runtimeOf(taskId);
    if (['success', 'partial', 'failure', 'cancelled'].includes(runtime.status)) return runtime.status;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return 'timeout';
}

function managerFor(server: FakeZhihuServer, prefix: string): { tasks: TaskManager; dir: string; logs: LogBus; events: EventBus; close: () => Promise<void> } {
  const dir = tempDir(prefix);
  const config = new ConfigStore(dir);
  config.update({
    activePackId: 'zhihu-spyder',
    cookie: 'z_c0=fake; d_c0=fake-dc0',
    fetchDriver: 'http',
    requestDelay: 0,
    detailConcurrency: 1,
    packEnv: {
      ZHIHU_STUDIO_BASE_URL: server.baseUrl,
      ZHIHU_STUDIO_COOKIE: 'z_c0=fake; d_c0=fake-dc0',
      ZHIHU_STUDIO_DRIVER: 'http',
      ZHIHU_REQUEST_DELAY: '0',
    },
  });
  const logs = new LogBus(config.paths.logsDir, 8000);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  return {
    tasks,
    dir,
    logs,
    events,
    close: async () => {
      await tasks.shutdown();
      logs.close();
      events.close();
      await server.close();
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

test('专栏全链路：识别专栏 → 列文章 → 取正文 → EPUB，书名与工作区带专栏标记', { timeout: 420000 }, async () => {
  const server = await startFakeZhihu({ total: 12, column: { id: 'my-column', title: '我的专栏' } });
  const ctx = managerFor(server, 'zhihu-studio-e2e-column-');
  try {
    const recognized = await ctx.tasks.recognize('https://www.zhihu.com/column/my-column');
    assert.equal(recognized.token, 'my-column', '专栏目标的 token 应是专栏 id');
    assert.equal(recognized.screenName, '我的专栏');
    assert.equal(recognized.articlesCount, 12);

    const task = await ctx.tasks.save({
      target: 'https://www.zhihu.com/column/my-column',
      contentType: 'zhihu_column',
      source: 'column',
      kinds: ['article'],
      imageMode: 'none',
      withComments: false,
    });
    await ctx.tasks.start(task.id);
    const status = await waitTerminal(ctx.tasks, task.id);
    const warnLogs = ctx.logs.query({ minLevel: 'warn' }).map((entry) => entry.msg).join('\n');
    assert.equal(status, 'success', `任务应成功，实际 ${status}\n${warnLogs}`);

    const store = (await ctx.tasks.workspaceFor(task.id)) as WorkspaceStore;
    assert.ok(store, '应该能找到工作区');
    assert.ok(store.root.endsWith('的专栏'), `专栏工作区应带「的专栏」后缀：${store.root}`);
    const items = await store.loadAllItems();
    assert.equal(items.length, 12);
    assert.ok(items.some((item) => item.kind === 'answer'), '专栏里的回答应被收进来');
    assert.ok(items.some((item) => item.kind === 'article'), '专栏里的文章也应被收进来');
    assert.ok(items.every((item) => item.bodyMd.trim().length > 0));

    const epubPath = path.join(store.root, '我的专栏的知乎专栏文集.epub');
    assert.ok(fs.existsSync(epubPath), `EPUB 应按专栏书名生成：${epubPath}`);
    const check = checkEpubBuffer(fs.readFileSync(epubPath));
    assert.deepEqual(check.problems, []);
    const pages = readZip(fs.readFileSync(epubPath)).filter((entry) => entry.name.startsWith('OEBPS/text/'));
    assert.ok(pages.length >= 12, `EPUB 应有 12+ 篇正文页，实际 ${pages.length}`);
  } finally {
    await ctx.close();
  }
});

test('已注销账号：快速失败并给出已注销提示，不重试也不说需要登录', { timeout: 120000 }, async () => {
  const server = await startFakeZhihu({ total: 12, destroyedAuthor: true });
  const ctx = managerFor(server, 'zhihu-studio-e2e-destroyed-');
  try {
    const task = await ctx.tasks.save({
      target: 'https://www.zhihu.com/people/975e91d7c7a5cdccba09d4176fa71ff7',
      kinds: ['answer'],
      imageMode: 'none',
      withComments: false,
    });
    await ctx.tasks.start(task.id);
    const status = await waitTerminal(ctx.tasks, task.id);
    assert.equal(status, 'failure');
    const runtime = ctx.tasks.runtimeOf(task.id);
    const message = `${runtime.message ?? ''}\n${runtime.result?.warnings?.join('\n') ?? ''}`;
    assert.match(message, /已注销/, `提示里应明确「已注销」：${message}`);
    assert.ok(!/需要签名或登录/.test(message), `不应把已注销误报为登录问题：${message}`);
    const profileCalls = server.requests.filter((entry) => entry.startsWith('/api/v4/members/') && !entry.includes('/answers'));
    assert.equal(profileCalls.length, 1, `资料接口不应重试：${profileCalls.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});
