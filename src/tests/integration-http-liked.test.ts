/**
 * 真实 zhihu-spyder 引擎包（HTTP + Cookie）的赞同合集端到端验收。
 *
 * 假知乎按 2026-12-22 实测的活动流形状返回：混有其他动态、分多页、回答/文章混合，
 * 且双方作者都不是整理者。验证引擎能力声明、适配器、分页、详情、宿主成书全链路。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startFakeZhihu, type FakeLikedItem } from './helpers/fake-zhihu.js';
import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';
import { WorkspaceStore } from '../host/workspace/store.js';
import { checkEpubBuffer } from '../host/book/epub.js';

const LIKED: FakeLikedItem[] = [
  {
    id: '700001',
    kind: 'answer',
    title: '怎样写好周报',
    question: '怎样写好周报？',
    author: '陈工',
    authorToken: 'chen-gong',
    created: 1700000000,
    voteup: 321,
    comments: 12,
    body: '周报不是流水账，而是让协作方快速知道进展、风险和下一步。先写结论，再列事实。',
  },
  {
    id: '700002',
    kind: 'article',
    title: '写给未来自己的信',
    author: '林溪',
    authorToken: 'lin-xi',
    created: 1700000100,
    voteup: 98,
    comments: 4,
    body: '亲爱的未来的我：愿你仍然保有好奇心，也仍然愿意为一个想法多走两步，并把它写下来。',
  },
  {
    id: '700003',
    kind: 'answer',
    title: '怎样判断一份工作值不值得留下',
    question: '怎样判断一份工作值不值得留下？',
    author: '周教授',
    authorToken: 'zhou-prof',
    created: 1700000200,
    voteup: 876,
    comments: 36,
    body: '看三件事：成长速度、可迁移能力、合作的人。薪水重要，但它只是其中一项，不是全部。',
  },
];

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitTerminal(tasks: TaskManager, taskId: string, timeoutMs = 180000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const runtime = tasks.runtimeOf(taskId);
    if (['success', 'partial', 'failure', 'cancelled'].includes(runtime.status)) return runtime.status;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return 'timeout';
}

test('HTTP 模式抓赞同：活动流分页 → 混合回答文章 → 原作者 → 生成 EPUB', { timeout: 240000 }, async () => {
  const server = await startFakeZhihu({ total: 1, liked: LIKED });
  const dir = tempDir('zhihu-studio-liked-http-');
  const config = new ConfigStore(dir);
  config.update({
    activePackId: 'zhihu-spyder',
    cookie: 'z_c0=fake; d_c0=fake-dc0',
    fetchDriver: 'http',
    requestDelay: 0.1,
    detailConcurrency: 1,
    packEnv: {
      ZHIHU_STUDIO_BASE_URL: server.baseUrl,
      ZHIHU_STUDIO_COOKIE: 'z_c0=fake; d_c0=fake-dc0',
      ZHIHU_STUDIO_DRIVER: 'http',
    },
  });
  const logs = new LogBus(config.paths.logsDir, 8000);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/fake-author',
      source: 'liked',
      kinds: ['answer', 'article'],
      imageMode: 'none',
      withComments: false,
    });

    // 只翻清单的预览：确认适配器按赞同来源列出混合条目，而不是走原创回答/文章接口
    const preview = await tasks.preview(task.id);
    assert.equal(preview.items.length, 3);
    assert.deepEqual(preview.kinds, { answer: 2, article: 1 });
    assert.ok(server.requests.some((url) => url.startsWith('/api/v3/moments/fake-author/activities')), '应请求活动流入口');
    assert.ok(!server.requests.some((url) => /\/api\/v4\/members\/[^/]+\/answers/.test(url)), '赞同任务不应混入原创回答列表');

    await tasks.start(task.id);
    const status = await waitTerminal(tasks, task.id);
    const warnLogs = logs.query({ minLevel: 'warn' }).map((entry) => entry.msg).join('\n');
    assert.equal(status, 'success', `任务应成功，实际 ${status}\n${warnLogs}`);

    const store = await tasks.workspaceFor(task.id);
    assert.ok(store, '应能找到赞同工作区');
    const workspace = store as WorkspaceStore;
    assert.equal(path.basename(workspace.root), '压力测试作者-fake-author的赞同');
    assert.equal((await workspace.readSource())?.source, 'liked');
    assert.equal((await workspace.loadList('liked')).length, 3, '赞同清单按内容 id 去重后 3 条');
    assert.equal((await workspace.loadList('answer')).length, 0, '不写入原创回答缓存');

    const items = await workspace.loadAllItems();
    assert.equal(items.length, 3);
    const byId = new Map(items.map((item) => [item.id, item]));
    assert.equal(byId.get('700001')?.kind, 'answer');
    assert.equal(byId.get('700002')?.kind, 'article');
    assert.equal(byId.get('700003')?.kind, 'answer');
    assert.equal(byId.get('700001')?.author, '陈工');
    assert.equal(byId.get('700001')?.authorToken, 'chen-gong');
    assert.equal(byId.get('700002')?.author, '林溪');
    assert.equal(byId.get('700002')?.authorToken, 'lin-xi');
    assert.equal(byId.get('700003')?.author, '周教授');
    assert.ok(items.every((item) => item.author !== '压力测试作者'), '不能把整理者署名成原作者');
    assert.ok(items.every((item) => item.source === 'liked'));
    assert.ok(items.every((item) => item.bodyMd.trim() && !item.bodyMd.includes('正文未能抓取')), '三条正文都应抓到');
    assert.match(byId.get('700002')?.bodyMd ?? '', /亲爱的未来的我/, '文章正文来自详情接口');
    assert.equal(byId.get('700001')?.voteup, 321);
    assert.equal(byId.get('700001')?.createdAt, 1700000000000);
    assert.ok(server.requests.some((url) => url.includes('/api/v3/moments/fake-author/activities?offset=2')), '应跟随下一页分页');

    const meta = await workspace.readMeta<{ bookTitle: string }>({ bookTitle: '' });
    assert.equal(meta.bookTitle, '压力测试作者的知乎赞同合集');
    const epubPath = path.join(workspace.root, '压力测试作者的知乎赞同合集.epub');
    assert.ok(fs.existsSync(epubPath));
    assert.deepEqual(checkEpubBuffer(fs.readFileSync(epubPath)).problems, []);
    const markdown = fs
      .readdirSync(workspace.root, { recursive: true })
      .map((name) => path.join(workspace.root, String(name)))
      .filter((file) => file.endsWith('.md'))
      .map((file) => fs.readFileSync(file, 'utf8'));
    const answerMd = markdown.find((text) => text.includes('zhihu_id: "700001"'));
    const articleMd = markdown.find((text) => text.includes('zhihu_id: "700002"'));
    assert.match(answerMd ?? '', /^author: "陈工"$/m);
    assert.match(answerMd ?? '', /原作者 陈工/);
    assert.match(articleMd ?? '', /^author: "林溪"$/m);
    assert.match(articleMd ?? '', /原作者 林溪/);
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await server.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
