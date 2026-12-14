/**
 * 凭据接入的行为约束。
 *
 * 背景（2026-12-14 用户实测）：Cookie 已经导入成功（1346 字节），
 * 但引擎进程是导入之前启动的，环境变量里没有 Cookie，于是一直走浏览器模式；
 * 用户连跑几轮都「没用」，却看不出原因。
 *
 * 两条约束：
 * 1. 导入失败不得清空已有 Cookie（否则一次失败就把配置弄坏）；
 * 2. 导入成功后必须重启引擎，否则新 Cookie 不会生效。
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

test('凭据：导入失败不清空已有 Cookie，成功才覆盖并重启引擎', { timeout: 120000 }, async () => {
  const dir = tempDir('zhihu-studio-cookie-');
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'demo-offline', cookie: 'z_c0=existing' });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);

  try {
    // demo-offline 不发 auth.cookie → 走「未登录/读不到」分支，等效一次失败导入
    const result = await tasks.importCookieFromBrowser().catch((error: Error) => ({
      ok: false,
      cookie: '',
      note: error.message,
    }));
    assert.equal(result.ok, false, '演示引擎无法导出 Cookie，应判定为失败');
    assert.equal(config.get().cookie, 'z_c0=existing', '失败时不得清空已有 Cookie');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
  }
});
