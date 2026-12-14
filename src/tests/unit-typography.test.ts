/**
 * 样式不变量：辅助文字必须看得清。
 *
 * 背景（2026-12-14 用户反馈）：「有些字是不是太小颜色太淡」。
 * 实测：浅色主题 --text-dim #6b7280 配 --bg #f5f6f8，对比度约 4.3:1，
 * 而辅助文字只有 11.5px —— 小字 + 低对比度，对非技术用户就是「看不清」。
 *
 * 这里把两条底线钉住，防止以后又调回去：
 * 1. 辅助文字（.hint / .small）字号 >= 12.5px；
 * 2. --text-dim 与 --bg 的对比度 >= 4.5:1（WCAG AA 正文标准）。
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
  const end = CSS.indexOf('}', index);
  return CSS.slice(index, end + 1);
}

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16)) as [number, number, number];
}

function luminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const la = luminance(hexToRgb(a));
  const lb = luminance(hexToRgb(b));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function token(name: string, scope = ':root {'): string {
  const match = block(scope).match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(match, `${scope} 里找不到 ${name}`);
  return match![1];
}

test('样式不变量：浅色主题的辅助文字对比度 >= 4.5:1', () => {
  const dim = token('--text-dim');
  const bg = token('--bg');
  const ratio = contrast(dim, bg);
  assert.ok(ratio >= 4.5, `--text-dim ${dim} 配 --bg ${bg} 只有 ${ratio.toFixed(2)}:1，辅助文字会看不清`);
});

test('样式不变量：深色主题的辅助文字对比度 >= 4.5:1', () => {
  const dim = token('--text-dim', ":root[data-theme='dark'] {");
  const bg = token('--bg', ":root[data-theme='dark'] {");
  const ratio = contrast(dim, bg);
  assert.ok(ratio >= 4.5, `深色 --text-dim ${dim} 配 --bg ${bg} 只有 ${ratio.toFixed(2)}:1`);
});

test('样式不变量：辅助文字不小于 12.5px', () => {
  for (const selector of ['.small {', '.field .hint {']) {
    const match = block(selector).match(/font-size:\s*([\d.]+)px/);
    assert.ok(match, `${selector} 应显式声明 font-size`);
    const size = Number(match![1]);
    assert.ok(size >= 12.5, `${selector} 字号 ${size}px 太小，非技术用户读不清`);
  }
});
