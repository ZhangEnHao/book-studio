#!/usr/bin/env node
/**
 * 构建：tsc 编译 + 拷贝前端静态资源。
 *
 * 前端刻意不用打包器（没有 React/Vite）：浏览器原生就能加载 ESM，
 * 少一层工具链，构建快、产物小，也方便用户直接改 dist/web 里的文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 前端静态资源：index.html / 样式表 / 页签图标（图标由 scripts/make-favicon.py 生成）
const assets = ['index.html', 'styles.css', 'favicon.png'];

function main() {
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tsc)) {
    console.error('缺少 typescript：先跑 npm install');
    process.exit(1);
  }
  console.log('· 编译 TypeScript…');
  execFileSync(process.execPath, [tsc, '-p', path.join(root, 'tsconfig.json')], {
    cwd: root,
    stdio: 'inherit',
  });

  const webSource = path.join(root, 'src', 'web');
  const webDist = path.join(root, 'dist', 'web');
  fs.mkdirSync(webDist, { recursive: true });
  for (const asset of assets) {
    const from = path.join(webSource, asset);
    if (!fs.existsSync(from)) {
      console.warn(`· 跳过缺失的静态资源：${path.relative(root, from)}（favicon 先跑 python scripts/make-favicon.py）`);
      continue;
    }
    fs.copyFileSync(from, path.join(webDist, asset));
  }
  console.log(`· 前端资源已拷贝到 ${path.relative(root, webDist)}`);

  // 分类规则也搬过去：它是运行时要读的数据文件（宿主优先读 <root>/rules，
  // dist/rules 是打包后没有源码目录时的第二落点）
  const rulesSource = path.join(root, 'rules');
  const rulesDist = path.join(root, 'dist', 'rules');
  if (fs.existsSync(rulesSource)) {
    fs.mkdirSync(rulesDist, { recursive: true });
    for (const file of fs.readdirSync(rulesSource)) {
      if (!file.endsWith('.json')) continue;
      fs.copyFileSync(path.join(rulesSource, file), path.join(rulesDist, file));
    }
  console.log(`· 分类规则已拷贝到 ${path.relative(root, rulesDist)}`);
  }

  pruneStaleTests();

  // 测试用的引擎替身是 .mjs（临时包目录不在项目根下，必须保持 .mjs 才能按 ESM 加载）
  const helpersSource = path.join(root, 'src', 'tests', 'helpers');
  const helpersDist = path.join(root, 'dist', 'tests', 'helpers');
  if (fs.existsSync(helpersSource)) {
    for (const file of fs.readdirSync(helpersSource)) {
      if (!file.endsWith('.mjs')) continue;
      fs.mkdirSync(helpersDist, { recursive: true });
      fs.copyFileSync(path.join(helpersSource, file), path.join(helpersDist, file));
    }
  }

  console.log('构建完成。启动：node dist/host/main.js');
}

/**
 * 删掉 dist/tests 里没有对应源文件的编译产物。
 *
 * 为什么需要：`pnpm test` 跑的是 `dist/tests/*.test.js`。删掉或改名一个测试后，
 * 旧产物会留在 dist 里继续被加载，于是「源码里没有的测试」决定构建成败——
 * 真实发生过：删掉 unit-pacer.test.ts 后，dist 里残留的旧产物 import 了不存在的模块，
 * 整个测试套件报 ERR_MODULE_NOT_FOUND。
 */
function pruneStaleTests() {
  const srcTests = path.join(root, 'src', 'tests');
  const distTests = path.join(root, 'dist', 'tests');
  if (!fs.existsSync(distTests)) return;
  const expected = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        expected.add(path.relative(srcTests, full).replace(/\.ts$/, '.js'));
      }
    }
  };
  if (fs.existsSync(srcTests)) walk(srcTests);

  let removed = 0;
  const sweep = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        sweep(full);
        continue;
      }
      const rel = path.relative(distTests, full);
      const base = rel.replace(/\.js\.map$/, '.js').replace(/\.d\.ts$/, '.js');
      if (expected.has(base)) continue;
      fs.rmSync(full, { force: true });
      removed += 1;
    }
  };
  sweep(distTests);
  if (removed) console.log(`· 清理 ${removed} 个没有源文件的测试产物`);
}

main();
