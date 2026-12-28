/**
 * 万级图片分批预处理：不把整本书的图片字节一次性读进 Node 内存，
 * 也不把上万张图塞给单个 Python 进程（会撞 10 分钟超时退回原图）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

import { prepareEpubImages, dedupeEpubImages, type ImageOptRunner } from '../host/book/epub-images.js';
import type { EpubImage } from '../host/book/epub.js';
import type { ScopedLogger } from '../host/logbus.js';
import type { WorkspaceStore } from '../host/workspace/store.js';

const logger = {
  info: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
  error: () => undefined,
} as unknown as ScopedLogger;

/** 替身压缩器：按输入 JSON 把每张图复制到 outputDir，并记录每批调用。 */
function makeRunner(logFile: string): ImageOptRunner {
  const worker = path.join(path.dirname(logFile), 'opt-worker.mjs');
  fs.writeFileSync(
    worker,
    [
      'import fs from "node:fs";',
      'import path from "node:path";',
      'import crypto from "node:crypto";',
      'const [input, output, log] = process.argv.slice(2);',
      'const cfg = JSON.parse(fs.readFileSync(input, "utf8"));',
      'fs.appendFileSync(log, cfg.items.length + "\\n");',
      'const results = [];',
      'for (const item of cfg.items) {',
      '  const data = fs.readFileSync(item.path);',
      '  const name = "e-" + crypto.createHash("sha256").update(data).digest("hex").slice(0, 16) + ".jpg";',
      '  fs.writeFileSync(path.join(cfg.outputDir, name), data);',
      '  results.push({ file: item.file, output: name, mediaType: "image/jpeg", bytes: data.length, originalBytes: data.length, kind: "kept" });',
      '}',
      'fs.writeFileSync(output, JSON.stringify({ results, errors: [] }));',
    ].join('\n'),
    'utf8',
  );
  return (_cmd, args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [worker, ...args.slice(1), logFile], {
        windowsHide: true,
        stdio: 'ignore',
      });
      child.on('close', (status) => resolve({ status }));
      child.on('error', (error) => resolve({ status: null, error }));
    });
}

test('图片分批 + 磁盘文件引用：不驻留整本书字节，分批处理并保留最终文件名映射', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-opt-batch-'));
  const assets = path.join(root, 'assets');
  const storeDir = path.join(root, 'store');
  fs.mkdirSync(assets, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });
  const files = Array.from({ length: 7 }, (_, i) => `img-${i}.jpg`);
  for (let i = 0; i < files.length; i += 1) {
    fs.writeFileSync(path.join(assets, files[i]!), Buffer.from(`image-${i}`.repeat(10), 'utf8'));
  }
  const store = { storeDir, assetPath: (file: string) => path.join(assets, file) } as unknown as WorkspaceStore;
  const images: EpubImage[] = files.map((file) => ({ file, mediaType: 'image/jpeg', path: path.join(assets, file) }));
  const logFile = path.join(root, 'batches.log');
  fs.writeFileSync(logFile, '');
  let plan!: Awaited<ReturnType<typeof prepareEpubImages>>;
  try {
    plan = await prepareEpubImages({
      images,
      store,
      pythonPath: 'python',
      logger,
      runner: makeRunner(logFile),
      batchSize: 3,
    });
    const batches = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(Number);
    assert.deepEqual(batches, [3, 3, 1], '应按批次大小拆成多次调用');
    assert.equal(plan.images.length, 7);
    for (const image of plan.images) {
      assert.equal(image.bytes, undefined, '优化后图片应以磁盘路径返回，不驻留内存');
      assert.ok(image.path && fs.existsSync(image.path), '优化后图片文件应可读');
    }
    for (const file of files) {
      assert.ok(plan.fileMap.has(file), `应保留 ${file} 的重命名映射`);
    }
    assert.equal(plan.stats.outputBytes, plan.images.reduce((sum, image) => sum + fs.statSync(image.path!).size, 0));
  } finally {
    await plan?.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('按路径去重：相同字节的图片只保留一份，不读整本书进内存', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-opt-dedupe-'));
  try {
    const same = Buffer.from('same-bytes');
    fs.writeFileSync(path.join(root, 'a.jpg'), same);
    fs.writeFileSync(path.join(root, 'b.jpg'), Buffer.from(same));
    fs.writeFileSync(path.join(root, 'c.jpg'), Buffer.from('other'));
    const images: EpubImage[] = ['a.jpg', 'b.jpg', 'c.jpg'].map((file) => ({
      file,
      mediaType: 'image/jpeg',
      path: path.join(root, file),
    }));
    const result = dedupeEpubImages(images);
    assert.equal(result.images.length, 2);
    assert.equal(result.fileMap.get('b.jpg'), 'a.jpg');
    assert.equal(result.dedupedBytes, same.length);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
