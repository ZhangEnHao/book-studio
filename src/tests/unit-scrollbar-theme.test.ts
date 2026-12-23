/**
 * 深色模式滚动条不变量。
 *
 * 背景（用户反馈）：深色面板上的滚动条是刺眼的白色轨道 + 白色三角箭头
 * （Windows 上外层还会出现系统强调色），因为 CSS 从未声明 color-scheme，
 * Chromium/Edge 就按浅色原生滚动条绘制。
 *
 * 钉住三条底线：
 * 1. 浅/深主题都声明 color-scheme，让原生控件与滚动条跟着主题走；
 * 2. 深色滚动条轨道与滑块都是暗色，且滑块和面板有可见但不刺眼的区分；
 * 3. WebKit 伪元素覆盖所有滚动容器并隐藏传统箭头按钮，Firefox 走 scrollbar-color。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CSS = fs.readFileSync(path.resolve(here, '..', '..', 'src', 'web', 'styles.css'), 'utf8');

function block(selector: string): string {
  const index = CSS.indexOf(selector);
  assert.ok(index >= 0, `styles.css 里找不到 ${selector}`);
  return CSS.slice(index, CSS.indexOf('}', index) + 1);
}

function token(name: string, scope: string): string {
  const match = block(scope).match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(match, `${scope} 里找不到 ${name}`);
  return match![1];
}

function luminance(hex: string): number {
  const value = hex.replace('#', '');
  const channels = [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

const LIGHT = ':root {';
const DARK = ":root[data-theme='dark'] {";

test('样式不变量：浅/深主题都声明 color-scheme', () => {
  assert.match(block(LIGHT), /color-scheme:\s*light/);
  assert.match(block(DARK), /color-scheme:\s*dark/);
});

test('样式不变量：深色滚动条轨道/滑块为暗色，且与面板有可见区分', () => {
  const panel = luminance(token('--panel', DARK));
  const track = luminance(token('--scrollbar-track', DARK));
  const thumb = luminance(token('--scrollbar-thumb', DARK));
  const hover = luminance(token('--scrollbar-thumb-hover', DARK));

  assert.ok(track < 0.05, `深色滚动条轨道 ${track.toFixed(3)} 太亮，会像白色条带一样突出`);
  assert.ok(panel < thumb && thumb < 0.12, `深色滑块 ${thumb.toFixed(3)} 要么和面板融成一片，要么太亮`);
  assert.ok(thumb < hover && hover < 0.2, '悬停态应比默认滑块亮一档，但仍保持暗色');
});

test('样式不变量：滚动条覆盖所有容器并隐藏白色箭头按钮', () => {
  assert.match(block(LIGHT), /scrollbar-color:\s*var\(--scrollbar-thumb\)\s+var\(--scrollbar-track\)/);
  assert.match(block('*::-webkit-scrollbar {'), /width:\s*11px/);
  assert.match(block('*::-webkit-scrollbar-track {'), /background:\s*var\(--scrollbar-track\)/);
  assert.match(block('*::-webkit-scrollbar-thumb {'), /background:\s*var\(--scrollbar-thumb\)/);
  assert.match(block('*::-webkit-scrollbar-thumb:hover {'), /background:\s*var\(--scrollbar-thumb-hover\)/);
  assert.match(block('*::-webkit-scrollbar-button {'), /display:\s*none/);
});
