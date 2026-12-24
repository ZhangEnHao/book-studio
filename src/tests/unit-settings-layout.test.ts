/**
 * 设置页宽度不变量：
 * 滚动区本身（.view-scroll + .view-settings）必须保持整宽，滚动条才留在页面最右侧；
 * 收窄的只是里面直接挂着的三张卡片（抓取引擎 / 常用设置 / 关于与诊断），窄屏仍铺满可用宽度。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const CSS = fs.readFileSync(path.join(process.cwd(), 'src', 'web', 'styles.css'), 'utf8');

function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^${escaped}\\s*\\{`, 'm').exec(CSS);
  assert.ok(match, `styles.css 里找不到独立规则 ${selector}`);
  const start = match.index;
  const end = CSS.indexOf('}', start);
  assert.notEqual(end, -1, `${selector} 规则没有闭合`);
  return CSS.slice(start, end + 1);
}

test('样式不变量：设置页滚动容器保持整宽，滚动条不被带到卡片边上', () => {
  const scroll = block('.view-scroll');
  assert.match(scroll, /overflow:\s*auto/, '设置页仍由整页容器滚动');
  assert.doesNotMatch(
    scroll,
    /max-width|margin-inline|\bwidth\s*:/,
    '滚动容器不能收窄或居中，否则滚动条会跟着离开页面右侧',
  );
  assert.doesNotMatch(
    CSS,
    /^\.view-settings\s*\{/m,
    '不得给设置页滚动容器本身单独设置宽度或居中',
  );
});

test('样式不变量：只收窄设置页的三张卡片并居中，窄屏仍占满可用宽度', () => {
  assert.equal(CSS.match(/\.view-settings\b/g)?.length, 1, '宽度约束只能出现在设置页卡片这一条作用域规则里');
  const cards = block('.view-settings > .card');
  assert.match(cards, /width:\s*100%/, '窄于上限时应随主区铺满');
  const maxWidth = cards.match(/max-width:\s*(\d+)px/);
  assert.ok(maxWidth, '应显式限制设置卡片的宽度');
  const width = Number(maxWidth![1]);
  assert.ok(width >= 880 && width <= 1000, `卡片最大宽度应在 880–1000px 内（略窄于宽屏主区且够两列设置舒展），实际 ${width}px`);
  assert.match(cards, /margin-inline:\s*auto/, '收窄后的卡片应在滚动容器内水平居中');
  assert.doesNotMatch(
    cards,
    /(?:grid-template|flex-direction|display|overflow|position):/,
    '只收卡片宽度，不改滚动方式与内部布局',
  );
});

test('样式不变量：通用卡片规则不变，其它页面不跟着变窄', () => {
  const card = block('.card');
  assert.doesNotMatch(
    card,
    /max-width|margin-inline|(?:^|[;\s])width\s*:/,
    '通用 .card 保持原样，收窄只发生在设置页作用域内',
  );
});
