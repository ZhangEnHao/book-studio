/**
 * HTTP 路径的真机事实（2026-12-14，账号 9-31-77-69-50 实测）：
 *
 * 1. 只声明签名版本 x-zse-93、不带签名 x-zse-96 时，知乎对列表/正文/评论返回
 *    403 10003「请求参数异常」。驱动以前固定发 93 → 整轮被判「需要签名」
 *    → 降级 HTML → HTML 列表页里没有条目 → 「没有可归档的内容」。
 *    同一份 Cookie 去掉 93 后，列表 / 正文 / 评论全部 200。
 * 2. 资料接口里回答数的字段名是**单数** `answer_count`；
 *    `include=answers_count` 什么也不返回（旧代码据此取到 0）。
 *
 * 假服务器按上面两条真实行为实现，所以这两个用例在修复前必然失败。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startFakeZhihu, type FakeZhihuServer } from './helpers/fake-zhihu.js';
import { EngineSupervisor } from '../host/engine/supervisor.js';
import { probePack, loadPacks } from '../host/engine/packs.js';
import { ConfigStore, DEFAULT_SETTINGS } from '../host/config.js';
import { LogBus, ScopedLogger } from '../host/logbus.js';

interface ItemRow {
  id: string;
  voteup: number;
  title: string;
}

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withHttpPack(
  server: FakeZhihuServer,
  run: (supervisor: EngineSupervisor, dir: string) => Promise<void>,
): Promise<void> {
  const dir = tempDir('zhihu-studio-http-signature-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'zhihu-spyder', requestDelay: 0 });
  const logs = new LogBus(config.paths.logsDir, 4000);
  const packs = loadPacks([config.paths.packsDir]);
  const pack = packs.find((candidate) => candidate.manifest.id === 'zhihu-spyder');
  assert.ok(pack, '应该找得到 zhihu-spyder 引擎包');

  const probed = await probePack(pack, { ...DEFAULT_SETTINGS, dataDir: dir, pythonPath: 'python' });
  const patched = {
    ...probed,
    runtime: {
      ...probed.runtime,
      env: {
        ZHIHU_STUDIO_BASE_URL: server.baseUrl,
        ZHIHU_STUDIO_COOKIE: 'z_c0=fake; d_c0=fake-dc0',
        ZHIHU_STUDIO_DRIVER: 'http',
        // 不配签名器：这就是真机上 Cookie 模式的实际状态
        ZHIHU_REQUEST_DELAY: '0',
      },
    },
  };
  const supervisor = new EngineSupervisor({
    pack: patched,
    settings: {
      ...config.get(),
      requestDelay: 0,
      cookie: 'z_c0=fake; d_c0=fake-dc0',
      fetchDriver: 'http' as never,
    },
    dataDir: dir,
    runtimeDir: config.paths.runDir,
    logger: new ScopedLogger(logs, { source: 'engine:zhihu-spyder', scope: 'test' }, false),
  });
  try {
    await run(supervisor, dir);
  } finally {
    await supervisor.stop();
    logs.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

test('没有签名器时不要声明签名版本：列表/正文走 JSON，不降级 HTML', { timeout: 300000 }, async () => {
  const server = await startFakeZhihu({ total: 40, jsonCap: 1000, htmlPageSize: 20 });
  try {
    await withHttpPack(server, async (supervisor, dir) => {
      const client = await supervisor.ensureReady();
      const engineLogs: string[] = [];
      const items: ItemRow[] = [];
      for await (const event of client.stream('source.list', {
        target: 'fake-author',
        kind: 'answer',
        driver: 'http',
      })) {
        if (event.t === 'item') items.push(event.item as unknown as ItemRow);
        if (event.t === 'log') engineLogs.push(event.msg);
      }

      assert.equal(items.length, 40, `应取回 40 条，实际 ${items.length}（日志：${engineLogs.join(' | ')}）`);
      assert.equal(
        server.counts.html,
        0,
        '不应降级到 HTML 分页：那是「没有可归档内容」的来源（假服务器的 HTML 页即使有条目也不该被用到）',
      );
      assert.ok(
        !engineLogs.some((msg) => msg.includes('需要签名')),
        `没配签名器也不该被判需要签名，日志：${engineLogs.join(' | ')}`,
      );

      const first = items[0] as ItemRow;
      const detail = await client.call<{ item: { bodyMd: string } }>('item.detail', {
        kind: 'answer',
        id: first.id,
        url: `https://www.zhihu.com/question/10000/answer/${first.id}`,
        imageMode: 'none',
        assetsDir: path.join(dir, 'assets'),
        driver: 'http',
      });
      assert.ok(detail.item.bodyMd.length > 10, '正文应通过 JSON 接口取到');
    });
  } finally {
    await server.close();
  }
});

test('分页回吐（某页整页都是前面出现过的条目）不能当成「到底了」', { timeout: 300000 }, async () => {
  // 真实知乎的游标是近似的：一台 188 条回答的账号，第 5 页整页重复，后面还有 93 条。
  // 旧实现 repeat_limit=1，一页重复就停 → 只抓 95 条。
  const server = await startFakeZhihu({
    total: 120,
    jsonCap: 1000,
    htmlPageSize: 20,
    repeatedPages: [3, 5],
  });
  try {
    await withHttpPack(server, async (supervisor) => {
      const client = await supervisor.ensureReady();
      const items: ItemRow[] = [];
      const engineLogs: string[] = [];
      for await (const event of client.stream('source.list', {
        target: 'fake-author',
        kind: 'answer',
        driver: 'http',
      })) {
        if (event.t === 'item') items.push(event.item as unknown as ItemRow);
        if (event.t === 'log') engineLogs.push(event.msg);
      }

      assert.equal(
        items.length,
        120,
        `回吐页不该让翻页提前结束：应取回 120 条，实际 ${items.length}（日志：${engineLogs.join(' | ')}）`,
      );
      assert.equal(new Set(items.map((item) => item.id)).size, 120, '不应有重复条目');
      assert.equal(server.counts.html, 0, '接口自己给了 next，就不该降级 HTML');
    });
  } finally {
    await server.close();
  }
});

test('HTTP 清单一条都没抓到时要明确报错，不要静默返回空清单（2026-12-21，40-82-45-94）', { timeout: 120000 }, async () => {
  // 真机事实：主页显示 67 条回答，但 JSON 接口不回吐、HTML 列表页 SSR 也没有条目，
  // 于是 list_items 返回 0 条且不抛异常。旧代码把它当成正常结果，流水线再报
  // 「有内容但都被过滤掉了」——既没自动回落浏览器，还把原因说反了。
  const server = await startFakeZhihu({ total: 67, jsonCap: 0, htmlPageSize: 0 });
  try {
    await withHttpPack(server, async (supervisor) => {
      const client = await supervisor.ensureReady();
      const items: ItemRow[] = [];
      await assert.rejects(
        (async () => {
          for await (const event of client.stream('source.list', {
            target: 'fake-author',
            kind: 'answer',
            driver: 'http',
          })) {
            if (event.t === 'item') items.push(event.item as unknown as ItemRow);
          }
        })(),
        /HTTP 模式没抓到清单/,
      );
      assert.equal(items.length, 0, '失败前不该吐出任何条目');
    });
  } finally {
    await server.close();
  }
});

test('资料计数：接口返回的单数字段 answer_count 必须读出来（主页 187 ≠ 0）', { timeout: 120000 }, async () => {
  const server = await startFakeZhihu({ total: 187, jsonCap: 1000, htmlPageSize: 20 });
  try {
    await withHttpPack(server, async (supervisor) => {
      const client = await supervisor.ensureReady();
      const resolved = await client.call<{ profile: { answersCount: number; screenName: string } }>(
        'profile.resolve',
        { target: 'https://www.zhihu.com/people/fake-author', driver: 'http' },
      );
      assert.equal(
        resolved.profile.answersCount,
        187,
        '资料接口用 answer_count（单数）：主页显示 187 就必须解析成 187，不能是 0',
      );
      assert.equal(resolved.profile.screenName, '压力测试作者');
    });
  } finally {
    await server.close();
  }
});
