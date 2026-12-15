import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Always-on docs are read before work; a size budget keeps them that way. */
const budgets: Array<[string, number]> = [
  ['AGENTS.md', 1300],
  ['docs/agents/handoff.md', 900],
  ['docs/agents/issue-tracker.md', 900],
  ['docs/agents/domain.md', 700],
  ['docs/product/ui-principles.md', 1000],
  ['docs/architecture.md', 1000],
];

test('agent docs stay small enough to read before work', () => {
  for (const [rel, limit] of budgets) {
    const bytes = fs.readFileSync(path.join(root, rel)).length;
    assert.ok(bytes <= limit, `${rel}: ${bytes} bytes, budget ${limit}`);
  }
});

test('agent docs do not restate checks or copy CLI help', () => {
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.ok(!/\|.*Enforced by/.test(agents), 'AGENTS.md must not restate checks that already run');

  const tracker = fs.readFileSync(path.join(root, 'docs/agents/issue-tracker.md'), 'utf8');
  assert.ok(!/gh issue create --title/.test(tracker), 'issue-tracker.md must not copy gh help recipes');
});
