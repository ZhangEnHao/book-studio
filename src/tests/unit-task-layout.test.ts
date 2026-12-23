/**
 * 任务管理面板的滚动布局不变量。
 *
 * 病灶：整张卡片跟着任务列表一起滚，任务一多「新建任务」就滚出视口；
 * 修法是卡片撑满剩余高度、只有列表内部纵向滚动。
 *
 * 另一个坑：运行中的任务会展开进度/阶段信息，列表随之出现滚动条；
 * 如果不预留滚动条槽位，出现的瞬间会把每一行挤窄约 15px，按钮换行、布局跳动。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const CSS = fs.readFileSync(path.join(process.cwd(), 'src', 'web', 'styles.css'), 'utf8');

function block(selector: string): string {
  const start = CSS.indexOf(selector);
  assert.notEqual(start, -1, `styles.css 里找不到 ${selector}`);
  return CSS.slice(start, CSS.indexOf('}', start) + 1);
}

test('样式不变量：任务页只有列表内部滚动，卡片和表头不随列表滚走', () => {
  assert.match(block('.view-tasks {'), /overflow:\s*hidden/);

  const card = block('.task-card {');
  assert.match(card, /flex:\s*1 1 auto/);
  assert.match(card, /min-height:\s*0/);
  assert.match(card, /display:\s*flex/);
  assert.match(card, /flex-direction:\s*column/);
  assert.match(card, /overflow:\s*hidden/);

  const head = block('.task-card .card-head {');
  assert.match(head, /flex:\s*0 0 auto/, '卡片头不能参与压缩，否则任务多时按钮会被挤走');
  assert.match(head, /flex-wrap:\s*wrap/, '窄窗口下卡片头可以换行，按钮仍留在可视区');

  const list = block('.task-card .task-list {');
  assert.match(list, /flex:\s*1 1 auto/);
  assert.match(list, /min-height:\s*0/, '缺少 min-height:0 时列表会被内容撑高，滚动又落回整页');
  assert.match(list, /overflow-x:\s*hidden/);
  assert.match(list, /overflow-y:\s*auto/);
});

test('样式不变量：任务列表预留滚动条槽位，出现滚动条时不挤压行宽', () => {
  const list = block('.task-card .task-list {');
  assert.match(list, /scrollbar-gutter:\s*stable/, '必须预留滚动条槽位，运行中列表出现滚动条不该导致重排');
  assert.match(block('.task-row {'), /flex:\s*0 0 auto/, '任务行应保持自然高度，由列表滚动而不是压缩行');
});

test('样式不变量：任务行运行信息不新增占位，运行与普通态高度来源相同', () => {
  const row = block('.task-row {');
  assert.match(row, /position:\s*relative/);

  const info = block('.task-row .task-info {');
  assert.match(info, /display:\s*flex/);
  assert.match(info, /min-height:\s*20px/, '信息行应与普通态固定高度一致');
  const infoText = block('.task-row .task-info-text {');
  assert.match(infoText, /white-space:\s*nowrap/, '运行提示再长也不能换行把卡片撑高');
  assert.match(infoText, /overflow:\s*hidden/);
  assert.match(infoText, /text-overflow:\s*ellipsis/);

  const progress = block('.task-row .progress {');
  assert.match(progress, /position:\s*absolute/, '进度条必须脱离文档流，不能把卡片撑高');
  assert.match(progress, /bottom:\s*4px/);
  assert.doesNotMatch(progress, /margin-top/);

  const stages = block('.task-row .stage-strip {');
  assert.match(stages, /min-height:\s*var\(--stage-min\)/, '阶段标签区要预留固定高度，追加耗时不增加行数高度');
  assert.match(stages, /grid-column:\s*1\s*\/\s*-1/, '阶段条要跨满整行，不能被右侧按钮列挤成两行');
});
