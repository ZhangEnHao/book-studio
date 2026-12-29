/**
 * 分类基线与回归评测（读真实书目，不改任何产物）。
 *
 * 用法：
 *   node scripts/eval-classify.mjs [--data-dir <dir>] [--rules <path>] [--json <out.json>] [--limit N]
 *
 * 只计时 buildTopics 本身；产出逐书「其他」占比、单篇章节数、耗时，
 * 以及全部条目的分类指纹（用于验证性能优化前后结果逐字节不变）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

import { buildTopics, loadClassifyRules, classifySignature } from '../dist/host/book/classify.js';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const dataDir = arg('--data-dir', path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'book-studio', 'output'));
const rulesPath = arg('--rules', '');
const jsonOut = arg('--json', '');
const limit = Number(arg('--limit', '0')) || 0;
const rules = loadClassifyRules(rulesPath || undefined);

function loadItems(bookDir) {
  const itemsDir = path.join(bookDir, '_store', 'items');
  if (!fs.existsSync(itemsDir)) return [];
  const out = [];
  for (const file of fs.readdirSync(itemsDir)) {
    if (!file.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(itemsDir, file), 'utf8')));
    } catch {
      // 坏缓存跳过，不计入基线
    }
  }
  return out;
}

const books = fs.readdirSync(dataDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const selected = limit ? books.slice(0, limit) : books;

const hash = crypto.createHash('sha256');
const rows = [];
let totalItems = 0;
let totalOther = 0;
let totalMs = 0;
let totalSingletons = 0;

for (const name of selected) {
  const items = loadItems(path.join(dataDir, name));
  if (!items.length) continue;
  const t0 = performance.now();
  const result = buildTopics(items, undefined, rules);
  const ms = performance.now() - t0;
  const other = [...result.assignments.values()].filter((a) => a.topic === '其他').length;
  const singletons = result.topics.filter((t) => t.items.length === 1).length;
  totalItems += items.length;
  totalOther += other;
  totalMs += ms;
  totalSingletons += singletons;
  rows.push({
    book: name,
    items: items.length,
    topics: result.topics.length,
    other,
    otherPct: Number((100 * other / items.length).toFixed(1)),
    singletons,
    ms: Number(ms.toFixed(1)),
    msPerItem: Number((ms / items.length).toFixed(2)),
  });
  const lines = [...result.assignments.entries()]
    .map(([id, a]) => `${id}\t${a.topic}\t${Number(a.score.toFixed(6))}`)
    .sort();
  hash.update(`${name}\n${lines.join('\n')}\n`);
}

const summary = {
  rulesPath: rulesPath || 'project default',
  signature: classifySignature(rules),
  books: rows.length,
  items: totalItems,
  other: totalOther,
  otherPct: Number((100 * totalOther / Math.max(1, totalItems)).toFixed(1)),
  singletons: totalSingletons,
  totalMs: Number(totalMs.toFixed(1)),
  msPerItem: Number((totalMs / Math.max(1, totalItems)).toFixed(2)),
  assignmentSha256: hash.digest('hex'),
  rows,
};

console.log(JSON.stringify({ ...summary, rows: undefined }, null, 2));
console.log('\n按「其他」占比降序：');
for (const row of [...rows].sort((a, b) => b.otherPct - a.otherPct)) {
  console.log(`  ${row.book.padEnd(52)} ${String(row.items).padStart(5)} 篇 · ${String(row.otherPct).padStart(5)}% 其他 · ${String(row.topics).padStart(2)} 主题 · ${String(row.singletons).padStart(2)} 单篇章 · ${String(row.ms).padStart(8)} ms (${row.msPerItem} ms/篇)`);
}
if (jsonOut) {
  fs.writeFileSync(jsonOut, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\n详细结果已写入 ${jsonOut}`);
}
