/** 雪球引擎包：清单发现、NDJSON 协议握手与技能归一化自检。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';
import { loadPacks, probePack } from '../host/engine/packs.js';

test('雪球引擎包：清单能力、图标与协议自检全部可用', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-studio-xueqiu-'));
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'xueqiu-spyder' });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);

  try {
    const packs = loadPacks([config.paths.packsDir]);
    const found = packs.find((entry) => entry.manifest.id === 'xueqiu-spyder');
    assert.ok(found, 'packs/ 里应发现雪球引擎包');
    const info = await probePack(found!, config.get());
    assert.equal(info.available, true, `缺少组件：${info.probe.missing.join('、')}`);
    assert.ok(info.iconUrl?.startsWith('data:image/png;base64,'), '应设置雪球图标');
    assert.ok(info.capabilities.sources.includes('author_activity'));
    assert.ok(info.capabilities.features.includes('browser_login'));

    const result = await tasks.selftest('xueqiu-spyder') as {
      ok: boolean;
      checks: Array<{ name: string; ok: boolean; detail: string }>;
    };
    const byName = new Map(result.checks.map((check) => [check.name, check]));
    for (const name of ['技能目录', 'playwright', 'HTML→Markdown', '目标解析', '列表归一化', '动态归一化']) {
      assert.equal(byName.get(name)?.ok, true, `自检项「${name}」应通过：${byName.get(name)?.detail ?? '缺失'}`);
    }
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
  }
});
