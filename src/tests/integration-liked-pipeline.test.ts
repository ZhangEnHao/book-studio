/**
 * 赞同合集的端到端验收（演示引擎，不联网）。
 *
 * 锁住用户可观察的行为：
 * - 「赞同」是独立来源，输出到 <昵称>的赞同/，不覆盖同一作者的原创文集；
 * - 列表是回答 + 文章混合，单篇保留原作者；
 * - 书名默认是「<昵称>的赞同合集」，成书后能离线重排版。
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
import { checkEpubBuffer } from '../host/book/epub.js';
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

test('赞同合集：混合回答文章、原作者署名、独立目录、不覆盖原创并能离线重排', { timeout: 120000 }, async () => {
  const dir = tempDir('zhihu-studio-liked-it-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', detailConcurrency: 1, requestDelay: 0.1 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const target = 'https://www.zhihu.com/people/demo-author';
    const authored = await tasks.save({
      target,
      kinds: ['answer', 'article'],
      sort: [{ field: 'voteup', direction: 'desc' }],
      withComments: false,
      imageMode: 'none',
    });
    await tasks.start(authored.id);
    assert.equal(await waitForTerminal(tasks, authored.id), 'success', logs.query({ minLevel: 'warn' }).map((e) => e.msg).join('\n'));
    const authoredStore = (await tasks.workspaceFor(authored.id)) as WorkspaceStore;
    const authoredRoot = authoredStore.root;
    const authoredAnswers = await authoredStore.loadList('answer');
    assert.ok(authoredAnswers.length > 0);
    assert.equal(path.basename(authoredRoot), '示例作者-demo-author');

    const liked = await tasks.save({
      target,
      source: 'liked',
      kinds: ['answer', 'article'],
      sort: [{ field: 'voteup', direction: 'desc' }],
      withComments: false,
      imageMode: 'none',
    });
    assert.equal(liked.source, 'liked');
    await tasks.start(liked.id);
    const status = await waitForTerminal(tasks, liked.id);
    assert.equal(status, 'success', logs.query({ minLevel: 'warn' }).map((e) => e.msg).join('\n'));

    const store = await tasks.workspaceFor(liked.id);
    assert.ok(store, '赞同任务应能找到自己的工作区');
    assert.equal(path.basename(store!.root), '示例作者-demo-author的赞同');
    assert.notEqual(store!.root, authoredRoot, '赞同合集不能写进原创文集目录');
    assert.equal((await store!.readSource())?.source, 'liked');
    assert.equal((await tasks.outputDirFor(liked.id)), store!.root);

    const items = await store!.loadAllItems();
    assert.deepEqual(
      [...new Set(items.map((item) => item.kind))].sort(),
      ['answer', 'article'],
      '赞同列表应同时包含回答与文章',
    );
    assert.equal(items.length, 4);
    const byId = new Map(items.map((item) => [item.id, item]));
    assert.equal(byId.get('9501')?.author, '陈工');
    assert.equal(byId.get('9501')?.authorToken, 'chen-gong');
    assert.equal(byId.get('9502')?.author, '林溪');
    assert.ok(items.every((item) => item.author !== '示例作者'), '赞同合集里的单篇不应把整理者当作者');

    const likedList = await store!.loadList('liked');
    assert.equal(likedList.length, 4, '赞同清单单独保存在 liked.json');
    assert.ok(likedList.every((ref) => ref.kind === 'answer' || ref.kind === 'article'));
    assert.equal((await store!.loadList('answer')).length, 0, '赞同工作区不写原创 answer 缓存');

    const meta = await store!.readMeta<{ bookTitle: string }>({ bookTitle: '' });
    assert.equal(meta.bookTitle, '示例作者的赞同合集');
    const epubPath = path.join(store!.root, '示例作者的赞同合集.epub');
    assert.ok(fs.existsSync(epubPath), `应生成赞同一书：${epubPath}`);
    assert.deepEqual(checkEpubBuffer(fs.readFileSync(epubPath)).problems, []);

    const mdFiles = fs
      .readdirSync(store!.root, { recursive: true })
      .map((name) => path.join(store!.root, String(name)))
      .filter((file) => file.endsWith('.md'));
    const articleMd = mdFiles
      .map((file) => fs.readFileSync(file, 'utf8'))
      .find((text) => text.includes('zhihu_id: "9501"'));
    assert.ok(articleMd, '应写出赞同回答的 Markdown');
    assert.match(articleMd!, /^author: "陈工"$/m, 'frontmatter 保留原作者');
    assert.match(articleMd!, /原作者 陈工/, '正文元信息可见地标出原作者');
    assert.ok(
      mdFiles.filter((file) => path.basename(file) !== '00_目录.md').every((file) => !fs.readFileSync(file, 'utf8').includes('author: "示例作者"')),
      '任何一篇都不应署名整理者',
    );

    assert.deepEqual(await authoredStore.loadList('answer'), authoredAnswers, '原创文集清单保持原样');
    const authoredMeta = await authoredStore.readMeta<{ bookTitle: string }>({ bookTitle: '' });
    assert.equal(authoredMeta.bookTitle, '示例作者的文集');
    assert.equal((await authoredStore.loadAllItems()).some((item) => item.id === '9501'), false);

    logs.clear();
    await tasks.start(liked.id, { offline: true });
    assert.equal(await waitForTerminal(tasks, liked.id), 'success', logs.query({ minLevel: 'warn' }).map((e) => e.msg).join('\n'));
    assert.ok(logs.query().some((entry) => entry.msg.includes('离线重排版')));
    assert.equal((await store!.loadAllItems()).length, 4);
    assert.equal((await store!.loadList('liked')).length, 4);
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
