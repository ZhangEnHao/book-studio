/**
 * Web 页签图标资产的自检。
 *
 * 图标不参与任何逻辑，坏掉也不会让别的测试失败——直到用户打开页面发现页签是白纸。
 * 这里把尺寸与「构建产物里确实有它」钉住。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SOURCE = path.join(ROOT, 'src', 'web', 'favicon.png');

function readIfExists(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/** 读 PNG 的宽高（IHDR 紧跟在 8 字节签名后）。 */
function pngSize(buffer: Buffer): { width: number; height: number } {
  assert.equal(buffer.toString('ascii', 1, 4), 'PNG', '不是 PNG');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('图标：源图存在且是正方形 PNG', () => {
  const source = readIfExists(SOURCE);
  assert.ok(source, '缺少 src/web/favicon.png（跑 python scripts/make-favicon.py）');
  const size = pngSize(source as Buffer);
  assert.equal(size.width, size.height, '页签图标应为正方形');
  assert.ok(size.width >= 32, `页签图标太小（${size.width}px）`);
});

test('图标：页签图标随构建进 dist/web，并被 index.html 引用', () => {
  const distIcon = readIfExists(path.join(ROOT, 'dist', 'web', 'favicon.png'));
  assert.ok(distIcon, 'dist/web/favicon.png 缺失（先跑 pnpm run build）');
  const size = pngSize(distIcon as Buffer);
  assert.ok(size.width >= 32, '页签图标太小');

  const html = fs.readFileSync(path.join(ROOT, 'dist', 'web', 'index.html'), 'utf8');
  assert.match(html, /rel="icon"[^>]*favicon\.png/, 'index.html 应引用页签图标');
});
