/**
 * 提示条（toast）位置的自检。
 *
 * 为什么值得钉住：识别成功后弹出的提示原先在右下角，正好压住右侧抽屉底部的
 * 「识别链接 / 保存 / 取消」，用户想点按钮得先等提示消失。
 * 这是纯视觉问题，没有逻辑测试能发现——但把它挪回右下角会立刻让下面的断言失败。
 *
 * 边界：这里只锁「不挡操作」的三个必要条件（顶部、不吃点击、盖在抽屉之上），
 * 具体好不好看仍需人眼验收。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CSS = fs.readFileSync(path.join(ROOT, 'src', 'web', 'styles.css'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'src', 'web', 'index.html'), 'utf8');

/** 取出第一条选择器精确匹配的规则块（只取花括号里的声明）。 */
function ruleBody(css: string, selector: string): string {
  const pattern = new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm');
  const match = pattern.exec(css);
  assert.ok(match, `styles.css 里找不到规则 ${selector}`);
  return (match as RegExpExecArray)[1] as string;
}

function declarations(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const chunk of body.split(';')) {
    const index = chunk.indexOf(':');
    if (index === -1) continue;
    map.set(chunk.slice(0, index).trim(), chunk.slice(index + 1).trim());
  }
  return map;
}

test('提示条：在页面顶部、不吃鼠标事件，且盖在抽屉之上', () => {
  const wrap = declarations(ruleBody(CSS, '.toast-wrap'));

  assert.equal(wrap.get('position'), 'fixed', '提示条应相对视口固定');
  assert.ok(wrap.has('top'), '提示条应贴在顶部（右下角会压住抽屉的按钮）');
  assert.ok(!wrap.has('bottom'), '提示条不应再用 bottom 定位（回到右下角就会挡住抽屉底栏）');
  assert.equal(wrap.get('pointer-events'), 'none', '提示条不能吃点击：即使与抽屉重叠也不该挡住操作');

  const zIndex = Number(wrap.get('z-index'));
  // 抽屉遮罩是 60；低于它提示会被盖住看不见，这正是上一轮踩过的坑
  assert.ok(Number.isFinite(zIndex) && zIndex > 60, `提示条 z-index 应高于抽屉遮罩 60，实际 ${wrap.get('z-index')}`);
});

test('提示条：挂点仍在 index.html，消息不会被挤到别处', () => {
  assert.match(HTML, /id="toast-root"[^>]*class="toast-wrap"|class="toast-wrap"[^>]*id="toast-root"/, 'index.html 应保留 #toast-root.toast-wrap 挂点');
});
