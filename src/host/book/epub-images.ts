/**
 * EPUB 图片预处理：先按字节去重，再用包里的 Pillow 做高画质压缩。
 *
 * 这一步只在打书时跑，绝不改抓取缓存里的原图：Markdown / HTML / 单文件版继续用原图，
 * 只有 EPUB 换成更小、但屏幕上看着一样的图片。Python 不可用或单图失败时逐个回退原图，
 * 书照常出，不会把「优化」变成出书前置条件。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { PROJECT_ROOT } from '../config.js';
import type { ScopedLogger } from '../logbus.js';
import type { WorkspaceStore } from '../workspace/store.js';
import type { EpubImage } from './epub.js';

export interface EpubImagePlan {
  /** 真正进 EPUB 的图片（已去重、已换名、已压缩）。 */
  images: EpubImage[];
  /** 旧文件名 → 新文件名；正文 XHTML 与封面页都按它改引用。 */
  fileMap: Map<string, string>;
  stats: {
    inputBytes: number;
    uniqueBytes: number;
    outputBytes: number;
    dedupedBytes: number;
    optimized: number;
    kept: number;
    failed: number;
    elapsedMs: number;
    usedOptimizer: boolean;
  };
}

interface OptimizerResult {
  file: string;
  output: string;
  mediaType: string;
  bytes: number;
  originalBytes: number;
  kind: string;
}

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * 相同字节只保留一份：知乎常把同一张图挂多个 URL（_b / _hd / 原图），
 * 文件名按 URL 哈希生成，旧打包会把它们整份重复塞进书里。
 */
export function dedupeEpubImages(images: EpubImage[]): { images: EpubImage[]; fileMap: Map<string, string>; dedupedBytes: number } {
  const byHash = new Map<string, EpubImage>();
  const fileMap = new Map<string, string>();
  let dedupedBytes = 0;
  for (const image of images) {
    const hash = sha256(image.bytes);
    const first = byHash.get(hash);
    if (first) {
      fileMap.set(image.file, first.file);
      dedupedBytes += image.bytes.byteLength;
      continue;
    }
    byHash.set(hash, image);
    fileMap.set(image.file, image.file);
  }
  return { images: [...byHash.values()], fileMap, dedupedBytes };
}

export interface ImageOptRunResult {
  status: number | null;
  error?: Error;
}

/** 外部图片压缩进程的启动边界（默认用异步 spawn；测试可注入真实慢子进程）。 */
export type ImageOptRunner = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; stdio: ['ignore', number, number] },
) => Promise<ImageOptRunResult>;

const defaultRunner: ImageOptRunner = (command, args, options) =>
  new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      timeout: options.timeout,
      stdio: options.stdio,
    });
    child.on('close', (status) => resolve({ status }));
    child.on('error', (error) => resolve({ status: null, error }));
  });

export interface PrepareImagesOptions {
  images: EpubImage[];
  store: WorkspaceStore;
  pythonPath: string;
  logger: ScopedLogger;
  /** 只在测试里替换外部进程边界；生产用异步 spawn。 */
  runner?: ImageOptRunner;
}

/**
 * 去重 + 有 Pillow 时压缩；任何异常都退化成「只去重」或「原样进包」。
 *
 * 进程必须异步等待：同步等待（spawnSync）会把宿主 HTTP 服务堵死最长 10 分钟，
 * 期间用户刷新或重开页面一直转（2026-12-23 实测）。
 */
export async function prepareEpubImages(options: PrepareImagesOptions): Promise<EpubImagePlan> {
  const started = Date.now();
  const inputBytes = options.images.reduce((sum, image) => sum + image.bytes.byteLength, 0);
  const { images: unique, fileMap: dedupeMap, dedupedBytes } = dedupeEpubImages(options.images);
  const uniqueBytes = unique.reduce((sum, image) => sum + image.bytes.byteLength, 0);
  const baseStats = {
    inputBytes,
    uniqueBytes,
    outputBytes: uniqueBytes,
    dedupedBytes,
    optimized: 0,
    kept: unique.length,
    failed: 0,
    elapsedMs: 0,
    usedOptimizer: false,
  };

  const script = path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder', 'imageopt.py');
  const disabled = process.env.ZHIHU_EPUB_IMAGE_OPT === '0';
  if (disabled || !unique.length || !options.pythonPath?.trim() || !fs.existsSync(script)) {
    return { images: unique, fileMap: dedupeMap, stats: { ...baseStats, elapsedMs: Date.now() - started } };
  }

  const workDir = fs.mkdtempSync(path.join(options.store.storeDir, 'epub-images-'));
  const inputFile = path.join(workDir, 'input.json');
  const outputFile = path.join(workDir, 'output.json');
  const logFile = path.join(workDir, 'imageopt.log');
  const results = new Map<string, OptimizerResult>();
  let failed = 0;

  try {
    const payload = {
      outputDir: workDir,
      maxEdge: 1800,
      jpegQuality: 90,
      webpQuality: 88,
      animQuality: 84,
      items: unique.map((image) => ({ file: image.file, path: options.store.assetPath(image.file) })),
    };
    fs.writeFileSync(inputFile, JSON.stringify(payload), 'utf8');
    const fd = fs.openSync(logFile, 'w');
    let run: ImageOptRunResult;
    try {
      run = await (options.runner ?? defaultRunner)(options.pythonPath, [script, inputFile, outputFile], {
        cwd: path.dirname(script),
        timeout: 600000,
        stdio: ['ignore', fd, fd],
      });
    } finally {
      fs.closeSync(fd);
    }
    if (run.status !== 0 || !fs.existsSync(outputFile)) {
      let detail = fs.existsSync(logFile)
        ? fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-2).join(' ')
        : '';
      if (!detail) detail = run.error?.message ?? `退出码 ${run.status}`;
      options.logger.warn(`EPUB 图片压缩不可用，按原图打包：${detail}`);
      failed = unique.length;
      return { images: unique, fileMap: dedupeMap, stats: { ...baseStats, failed, elapsedMs: Date.now() - started } };
    }

    const parsed = JSON.parse(fs.readFileSync(outputFile, 'utf8')) as {
      results?: OptimizerResult[];
      errors?: Array<{ file: string; error: string }>;
    };
    failed = parsed.errors?.length ?? 0;
    for (const result of parsed.results ?? []) results.set(result.file, result);

    const finalNames = new Map<string, string>();
    const finalImages: EpubImage[] = [];
    let optimized = 0;
    for (const image of unique) {
      const result = results.get(image.file);
      const target = result?.output ? path.join(workDir, result.output) : '';
      if (target && fs.existsSync(target)) {
        const bytes = fs.readFileSync(target);
        finalNames.set(image.file, result!.output);
        finalImages.push({
          file: result!.output,
          bytes,
          mediaType: result!.mediaType || image.mediaType,
        });
        if (result!.kind !== 'kept') optimized += 1;
      } else {
        finalImages.push(image);
      }
    }

    const fileMap = new Map<string, string>();
    for (const [original, canonical] of dedupeMap) fileMap.set(original, finalNames.get(canonical) ?? canonical);
    const outputBytes = finalImages.reduce((sum, image) => sum + image.bytes.byteLength, 0);
    return {
      images: finalImages,
      fileMap,
      stats: {
        inputBytes,
        uniqueBytes,
        outputBytes,
        dedupedBytes,
        optimized,
        kept: finalImages.length - optimized,
        failed,
        elapsedMs: Date.now() - started,
        usedOptimizer: true,
      },
    };
  } catch (error) {
    options.logger.warn(`EPUB 图片压缩失败，按原图打包：${(error as Error).message}`);
    return {
      images: unique,
      fileMap: dedupeMap,
      stats: { ...baseStats, failed: unique.length, elapsedMs: Date.now() - started },
    };
  } finally {
    // 异步清理：同步递归删目录在 Windows 上可能阻塞事件循环甚至栈溢出
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
