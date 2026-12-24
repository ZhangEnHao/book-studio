/**
 * 包级分类规则是否真的在完整流水线里生效（公开接口 TaskManager）。
 *
 * 回归缺陷：组合根把 PackInfo 压成 PackManifest 交给分类阶段，丢掉了 `dir`，
 * 于是 pack.json 声明的 classifyRules 被静默忽略，用户仍看到全局规则的结果。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEMO_DIR = path.join(PROJECT_ROOT, 'packs', 'demo-offline');

function makePack(dataDir: string): { dir: string; rulesPath: string } {
  const dir = path.join(dataDir, 'packs', 'pack-rules-probe');
  fs.mkdirSync(dir, { recursive: true });
  const rules = {
    version: 7,
    description: '包级测试规则',
    minScore: 4,
    titleWeight: 6,
    bodyLimit: 3000,
    strongKeywords: ['创业'],
    titlePatterns: [{ topic: '测试专属角度', match: '创业', priority: 20 }],
    topics: [{ name: '测试专属角度', keywords: ['创业'] }],
  };
  const rulesPath = path.join(dir, 'classify-rules.json');
  fs.writeFileSync(rulesPath, JSON.stringify(rules, null, 2), 'utf8');
  fs.copyFileSync(path.join(DEMO_DIR, 'engine.mjs'), path.join(dir, 'engine.mjs'));
  fs.writeFileSync(
    path.join(dir, 'pack.json'),
    JSON.stringify({
      id: 'pack-rules-probe',
      name: '包级规则探针',
      version: '1.0.0',
      protocol: 1,
      classifyRules: 'classify-rules.json',
      runtime: {
        command: ['{node}', 'engine.mjs'],
        cwd: '.',
        handshake: 'portfile',
        startupTimeoutMs: 12000,
      },
      capabilities: {
        sources: ['author_answers', 'author_articles', 'author_liked'],
        features: ['auth_status', 'profile', 'comments', 'images', 'incremental', 'selftest'],
        imageModes: ['hd', 'original', 'none'],
      },
    }),
    'utf8',
  );
  return { dir, rulesPath };
}

test('完整流水线：引擎包声明的 classifyRules 生效并记录在分类明细里', { timeout: 120000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-rules-'));
  makePack(dataDir);
  const config = new ConfigStore(dataDir);
  config.update({ activePackId: 'pack-rules-probe', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author',
      name: '包级规则验证',
      kinds: ['answer', 'article'],
      sort: [{ field: 'voteup', direction: 'desc' }],
      withComments: false,
      imageMode: 'none',
    });
    await tasks.start(task.id);
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      const status = tasks.runtimeOf(task.id).status;
      if (['success', 'partial', 'failure', 'cancelled'].includes(status)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const runtime = tasks.runtimeOf(task.id);
    assert.equal(runtime.status, 'success', logs.query({ minLevel: 'warn' }).map((e) => e.msg).join('\n'));

    const outputDir = config.paths.outputDir;
    const bookDir = fs.readdirSync(outputDir, { withFileTypes: true })
      .find((entry) => entry.isDirectory() && fs.existsSync(path.join(outputDir, entry.name, '_topics_detail.json')));
    assert.ok(bookDir, '应产出一本书');
    const detail = JSON.parse(
      fs.readFileSync(path.join(outputDir, bookDir.name, '_topics_detail.json'), 'utf8'),
    );
    assert.equal(detail.rules.version, 7, '分类明细应记录包级规则版本，而不是全局 version 6');
    assert.match(detail.rules.source, /classify-rules\.json$/, '分类明细应记录生效的规则路径');
    assert.ok(!detail.rules.source.startsWith('rules/'), `应指向包级规则，实际 ${detail.rules.source}`);
    const hit = detail.assignments.find((entry: { title: string }) => entry.title.includes('创业'));
    assert.equal(hit?.topic, '测试专属角度', '包级规则里的主题应实际生效');
  } finally {
    await tasks.shutdown();
  }
});

test('规则内容变化使旧分类缓存失效：离线重排版按新规则重算', { timeout: 120000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-rules-invalidate-'));
  const { rulesPath } = makePack(dataDir);
  const config = new ConfigStore(dataDir);
  config.update({ activePackId: 'pack-rules-probe', detailConcurrency: 1, requestDelay: 0.2 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  const waitDone = async (taskId: string): Promise<void> => {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (['success', 'partial', 'failure', 'cancelled'].includes(tasks.runtimeOf(taskId).status)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('等待任务结束超时');
  };
  const readDetail = (): { rules: { version: number }; assignments: Array<{ title: string; topic: string }> } => {
    const outputDir = config.paths.outputDir;
    const bookDir = fs.readdirSync(outputDir, { withFileTypes: true })
      .find((entry) => entry.isDirectory() && fs.existsSync(path.join(outputDir, entry.name, '_topics_detail.json')));
    assert.ok(bookDir, '应产出一本书');
    return JSON.parse(fs.readFileSync(path.join(outputDir, bookDir.name, '_topics_detail.json'), 'utf8'));
  };
  try {
    const task = await tasks.save({
      target: 'https://www.zhihu.com/people/demo-author',
      name: '规则缓存失效验证',
      kinds: ['answer', 'article'],
      sort: [{ field: 'voteup', direction: 'desc' }],
      withComments: false,
      imageMode: 'none',
    });
    await tasks.start(task.id);
    await waitDone(task.id);
    assert.equal(tasks.runtimeOf(task.id).status, 'success');
    const first = readDetail();
    assert.equal(first.rules.version, 7);
    assert.equal(first.assignments.find((entry) => entry.title.includes('创业'))?.topic, '测试专属角度');

    // 仅修改规则内容（不改算法版本），离线重排版必须重新分类而不是复用旧 _topics.json。
    const updated = {
      version: 8,
      description: '包级测试规则 v8',
      minScore: 4,
      titleWeight: 6,
      bodyLimit: 3000,
      strongKeywords: ['创业'],
      titlePatterns: [{ topic: '测试新版角度', match: '创业', priority: 20 }],
      topics: [{ name: '测试新版角度', keywords: ['创业'] }],
    };
    fs.writeFileSync(rulesPath, JSON.stringify(updated, null, 2), 'utf8');

    await tasks.start(task.id, { offline: true });
    await waitDone(task.id);
    assert.equal(tasks.runtimeOf(task.id).status, 'success');
    const second = readDetail();
    assert.equal(second.rules.version, 8, '规则变化后应重算分类明细');
    assert.equal(second.assignments.find((entry) => entry.title.includes('创业'))?.topic, '测试新版角度');
  } finally {
    await tasks.shutdown();
  }
});
