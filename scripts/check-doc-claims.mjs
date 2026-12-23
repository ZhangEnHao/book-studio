#!/usr/bin/env node
/**
 * 文档事实检查：把「文档里写死、但代码/文件才是权威」的引用变成可执行文件。
 *
 * 检查项：
 * 1. 文档里的相对 Markdown 链接指向真实文件；
 * 2. 文档里提到的 `pnpm run <name>` / `pnpm <name>` 是 package.json 里真实存在的脚本；
 * 3. PACK.md 目录树里列出的文件在对应包目录里真实存在。
 *
 * 改路径或脚本时以实际文件与 package.json 为准，改完同步文档；本检查只报差异，不代替文档。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const scripts = new Set(Object.keys(pkg.scripts ?? {}));
const problems = [];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__pycache__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

const docs = [
  ...walk(path.join(root, 'docs')),
  ...walk(path.join(root, 'openspec')),
  ...walk(path.join(root, 'packs')),
  ...walk(path.join(root, 'rules')),
  path.join(root, 'AGENTS.md'),
  path.join(root, 'README.md'),
];

for (const file of docs) {
  if (!fs.existsSync(file)) continue;
  const rel = path.relative(root, file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');

  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const href = match[1].split('#')[0];
    if (!href || /^(?:https?:|mailto:|#)/.test(href)) continue;
    const target = path.resolve(path.dirname(file), href);
    if (!fs.existsSync(target)) {
      problems.push(`${rel}: 链接 [${match[1]}] 指向不存在的文件 ${href}；请以实际文件为准修改链接`);
    }
  }

  for (const match of text.matchAll(/\bpnpm[ \t]+(?:run[ \t]+|exec[ \t]+)?([a-z][a-z0-9:-]*)\b/g)) {
    const name = match[1];
    if (scripts.has(name) || ['install', 'start', 'add', 'dlx', 'test'].includes(name)) continue;
    problems.push(`${rel}: 命令「pnpm ${match[0].replace(/^pnpm\s+/, '')}」在 package.json 中不存在；请按 package.json 的 scripts 修改`);
  }
}

for (const packDir of fs.readdirSync(path.join(root, 'packs'), { withFileTypes: true })) {
  if (!packDir.isDirectory()) continue;
  const packMd = path.join(root, 'packs', packDir.name, 'PACK.md');
  if (!fs.existsSync(packMd)) continue;
  const rel = path.relative(root, packMd).replace(/\\/g, '/');
  const dir = path.join(root, 'packs', packDir.name);
  for (const line of fs.readFileSync(packMd, 'utf8').split('\n')) {
    const tree = line.match(/[│├└][─\s]+([A-Za-z0-9_.-]+\.[A-Za-z0-9]+)\s*(?:#.*)?$/);
    if (!tree) continue;
    const name = tree[1];
    if (!fs.existsSync(path.join(dir, name))) {
      problems.push(`${rel}: 目录树列出 ${name}，但 packs/${packDir.name}/${name} 不存在；请以实际文件为准修改目录树`);
    }
  }
}

if (problems.length) {
  console.error('✖ 文档里的事实引用与仓库不一致：');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log('· 文档事实检查通过：链接、pnpm 脚本与包目录树均与仓库一致');
