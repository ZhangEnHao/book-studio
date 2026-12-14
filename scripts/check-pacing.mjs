#!/usr/bin/env node
/**
 * 检查：请求节流类的等待必须走节奏器，不能各写各的固定 sleep。
 *
 * 为什么需要（真实教训 2026-12-14）：
 * 抓取有两条路径——HTTP 驱动与浏览器驱动。改节奏时只改了 HTTP 那条，
 * 用户实际用的是浏览器那条，于是「优化」完全没生效，连跑几轮都「没用」。
 * 这种错误不会让编译失败、不会让测试失败，只会让用户白等。
 *
 * 规则：pack 里的 time.sleep 必须在同一行带豁免理由，形如
 *     time.sleep(0.05)  # pacing-ok: 轮询端口文件，不是请求节流
 * 没有豁免理由的，一律视为「绕过节奏器」。
 *
 * 豁免不是免罪符：理由必须说明「为什么这不是请求节流」。
 * 请求之间的等待一律不得豁免——那正是本检查要拦的东西。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKS_DIR = path.join(root, 'packs');
const EXEMPT = /#\s*pacing-ok\s*:\s*\S+/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.py')) out.push(full);
  }
  return out;
}

if (!fs.existsSync(PACKS_DIR)) {
  console.log('· 没有 packs 目录，跳过节奏检查');
  process.exit(0);
}

const violations = [];
for (const file of walk(PACKS_DIR)) {
  const rel = path.relative(PACKS_DIR, file);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (!/\btime\.sleep\s*\(/.test(line)) return;
    if (EXEMPT.test(line)) return;
    violations.push({ rel, line: index + 1, text: line.trim() });
  });
}

if (violations.length) {
  console.error('✖ 有等待绕过了节奏器（快慢会脱离服务器反馈）：');
  for (const item of violations) {
    console.error(`  packs/${item.rel}:${item.line}  ${item.text}`);
  }
  console.error('');
  console.error('改法二选一：');
  console.error('  1) 请求之间的等待：取节奏器（HTTP 用 self.pacer.current_seconds()，浏览器用 session._sleep()）；');
  console.error('  2) 确实不是请求节流（轮询/启动等待）：行末加 `# pacing-ok: <理由>`。');
  process.exit(1);
}

console.log('· 节奏检查通过：所有等待都经过节奏器或有明确豁免理由');
