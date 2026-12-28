/** 任务编辑器：可单独设置每卷 EPUB 体积上限（MB），默认不限（0）。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { asElement, installDomStub, StubElement } from './helpers/dom-stub.js';
import { blankTask, TaskDraft } from '../web/views/tasks/draft.js';
import { createTaskEditor } from '../web/views/tasks/task-editor.js';

function walk(node: StubElement, parent: StubElement | null = null): Array<{ node: StubElement; parent: StubElement | null }> {
  const out = [{ node, parent }];
  for (const child of node.children) {
    if (child instanceof StubElement) out.push(...walk(child, node));
  }
  return out;
}

test('任务编辑器里有「每卷最大 N MB」字段，默认 0（不限），填 50 落到 volumeBytes', () => {
  installDomStub();
  const draft = new TaskDraft(blankTask(), false);
  assert.equal(draft.config.volumeBytes, 0, '默认不限');
  const editor = createTaskEditor(draft, {
    onChange: () => undefined,
    onRecognize: () => undefined,
    onSave: () => undefined,
    onCancel: () => undefined,
  });
  const nodes = walk(asElement(editor.body));
  const label = nodes.find(({ node }) => node.tagName === 'LABEL' && node.textContent.includes('每卷最大'));
  assert.ok(label, '应显示体积上限输入项');
  const field = label.parent;
  assert.ok(field);
  const input = field.children.find((child): child is StubElement => child instanceof StubElement && child.tagName === 'INPUT');
  assert.ok(input, '体积上限应是数字输入框');
  assert.equal(input.getAttribute('value'), '');
  (input as unknown as { value: string }).value = '50';
  input.fire('change');
  assert.equal(draft.config.volumeBytes, 50, '填 50 应写入 volumeBytes');
});
