/**
 * EPUB 图片预处理：先按字节去重，再用包里的 Pillow 做高画质压缩。
 *
 * 这一步只在打书时跑，绝不改抓取缓存里的原图：Markdown / HTML / 单文件版继续用原图，
 * 只有 EPUB 换成更小、但屏幕上看着一样的图片。Python 不可用或单图失败时逐个回退原图，
 * 书照常出，不会把「优化」变成出书前置条件。
 *
 * 万级图片（例如两万篇赞同合集）不能把字节全读进 Node，也不能把所有图片交给
 * 单个 Python 进程（会撞超时退回原图）：因此按批调用 imageopt.py，结果落到临时目录，
 * 通过磁盘路径交给打包器按需读取，最后由调用方 cleanup。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { PROJECT_ROOT } from '../config.js';
import { formatBytes } from '../util/text.js';
import type { ScopedLogger } from '../logbus.js';
import type { WorkspaceStore } from '../workspace/store.js';
import { imageByteLength, type EpubImage } from './epub.js';

export interface EpubImagePlan {
  /** 真正进 EPUB 的图片（已去重、已换名、已压缩，以磁盘文件引用为主）。 */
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
  /** 释放优化后的临时图片文件；打完所有 EPUB 后必须调用。 */
  cleanup: () => Promise<void>;
}

interface OptimizerResult {
  file: string;
  output: string;
  mediaType: string;
  bytes: number;
  originalBytes: number;
  kind: string;
}

/** 单批交给 Python 的图片数：约 1500 张耗时几十秒，远低于 10 分钟超时。 */
export const DEFAULT_IMAGE_BATCH_SIZE = 1500;
const BATCH_TIMEOUT_MS = 600000;

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function imageBytes(image: EpubImage): Uint8Array {
  return image.bytes ?? fs.readFileSync(image.path ?? '');
}

/**
 * 相同字节只保留一份：知乎常把同一张图挂多个 URL（_b / _hd / 原图），
 * 文件名按 URL 哈希生成，旧打包会把它们整份重复塞进书里。
 * 逐张读取字节做哈希，不要求调用方先把整本书的图片装进内存。
 */
export function dedupeEpubImages(images: EpubImage[]): { images: EpubImage[]; fileMap: Map<string, string>; dedupedBytes: number } {
  const byHash = new Map<string, EpubImage>();
  const fileMap = new Map<string, string>();
  let dedupedBytes = 0;
  for (const image of images) {
    const bytes = imageBytes(image);
    const hash = sha256(bytes);
    const first = byHash.get(hash);
    if (first) {
      fileMap.set(image.file, first.file);
      dedupedBytes += bytes.byteLength;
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

export interface VisualDedupeOptions {
  images: EpubImage[];
  store: WorkspaceStore;
  pythonPath: string;
  logger: ScopedLogger;
}

/**
 * 视觉近重复合并：找出知乎按用户加水印产生的同一张图的不同副本。
 *
 * 同一张图加水印后 URL 与字节都不同，按地址/字节去重漏掉，正文便在同一位置
 * 连插两张、EPUB 里还多塞一份体积。这里在成书前统一算一次视觉指纹，
 * 把副本映射到体积更小的正本；Markdown / 单文件 HTML / EPUB 共用这份映射。
 * Python/Pillow 不可用时返回空映射，按原有行为出书，不影响可用性。
 */
export async function planVisualImageDedupe(options: VisualDedupeOptions): Promise<Map<string, string>> {
  const empty = new Map<string, string>();
  if (!options.images.length || !options.pythonPath?.trim() || !fs.existsSync(path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder', 'image_dedupe.py'))) {
    return empty;
  }
  const script = path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder', 'image_dedupe.py');
  let workDir = '';
  try {
    workDir = fs.mkdtempSync(path.join(options.store.storeDir, 'visual-dedupe-'));
    const inputFile = path.join(workDir, 'input.json');
    const outputFile = path.join(workDir, 'output.json');
    const payload = {
      items: options.images.map((image) => ({
        file: image.file,
        path: image.path ?? options.store.assetPath(image.file),
      })),
    };
    fs.writeFileSync(inputFile, JSON.stringify(payload), 'utf8');
    const logFile = path.join(workDir, 'dedupe.log');
    const fd = fs.openSync(logFile, 'w');
    let run: ImageOptRunResult;
    try {
      run = await defaultRunner(options.pythonPath, [script, inputFile, outputFile], {
        cwd: path.dirname(script),
        timeout: BATCH_TIMEOUT_MS,
        stdio: ['ignore', fd, fd],
      });
    } finally {
      fs.closeSync(fd);
    }
    if (run.status !== 0 || !fs.existsSync(outputFile)) {
      const detail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-2).join(' ') : '';
      options.logger.warn(`视觉去重不可用，按原图打包：${detail || run.error?.message || `退出码 ${run.status}`}`);
      return empty;
    }
    const parsed = JSON.parse(fs.readFileSync(outputFile, 'utf8')) as {
      map?: Record<string, string>;
      stats?: { merged?: number };
    };
    const map = new Map<string, string>(Object.entries(parsed.map ?? {}));
    if (map.size) {
      options.logger.info(`视觉去重：合并 ${map.size} 张重复水印图（省下约 ${formatBytes(
        options.images.filter((image) => map.has(image.file)).reduce((sum, image) => sum + imageByteLength(image), 0),
      )}）`);
    }
    return map;
  } catch (error) {
    options.logger.warn(`视觉去重不可用，按原图打包：${(error as Error).message}`);
    return empty;
  } finally {
    if (workDir) await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export interface PrepareImagesOptions {
  images: EpubImage[];
  store: WorkspaceStore;
  pythonPath: string;
  logger: ScopedLogger;
  /** 单批图片数；默认 1500，测试可缩小以验证分批。 */
  batchSize?: number;
  /** 只在测试里替换外部进程边界；生产用异步 spawn。 */
  runner?: ImageOptRunner;
}

/**
 * 分批去重 + 有 Pillow 时压缩；任何异常都退化成「只去重」或「原样进包」。
 *
 * 进程必须异步等待：同步等待（spawnSync）会把宿主 HTTP 服务堵死最长 10 分钟，
 * 期间用户刷新或重开页面一直转（2026-12-23 实测）。
 */
export async function prepareEpubImages(options: PrepareImagesOptions): Promise<EpubImagePlan> {
  const started = Date.now();
  const noopCleanup = async (): Promise<void> => undefined;
  const inputBytes = options.images.reduce((sum, image) => sum + imageByteLength(image), 0);
  const baseStats = {
    inputBytes,
    uniqueBytes: inputBytes,
    outputBytes: inputBytes,
    dedupedBytes: 0,
    optimized: 0,
    kept: options.images.length,
    failed: 0,
    elapsedMs: 0,
    usedOptimizer: false,
  };

  const script = path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder', 'imageopt.py');
  const disabled = process.env.ZHIHU_EPUB_IMAGE_OPT === '0';
  if (disabled || !options.images.length || !options.pythonPath?.trim() || !fs.existsSync(script)) {
    const { images, fileMap, dedupedBytes } = dedupeEpubImages(options.images);
    const uniqueBytes = images.reduce((sum, image) => sum + imageByteLength(image), 0);
    return {
      images,
      fileMap,
      stats: {
        ...baseStats,
        uniqueBytes,
        outputBytes: uniqueBytes,
        dedupedBytes,
        kept: images.length,
        elapsedMs: Date.now() - started,
      },
      cleanup: noopCleanup,
    };
  }

  const workDir = fs.mkdtempSync(path.join(options.store.storeDir, 'epub-images-'));
  const cleanup = (): Promise<void> => fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  const batchSize = options.batchSize && options.batchSize > 0 ? options.batchSize : DEFAULT_IMAGE_BATCH_SIZE;
  const runner = options.runner ?? defaultRunner;
  const results = new Map<string, OptimizerResult>();
  let failed = 0;

  try {
    for (let offset = 0, batch = 0; offset < options.images.length; offset += batchSize, batch += 1) {
      const slice = options.images.slice(offset, offset + batchSize);
      const inputFile = path.join(workDir, `input-${batch}.json`);
      const outputFile = path.join(workDir, `output-${batch}.json`);
      const logFile = path.join(workDir, `imageopt-${batch}.log`);
      const payload = {
        outputDir: workDir,
        maxEdge: 1800,
        jpegQuality: 90,
        webpQuality: 88,
        animQuality: 84,
        items: slice.map((image) => ({ file: image.file, path: image.path ?? options.store.assetPath(image.file) })),
      };
      fs.writeFileSync(inputFile, JSON.stringify(payload), 'utf8');
      const fd = fs.openSync(logFile, 'w');
      let run: ImageOptRunResult;
      try {
        run = await runner(options.pythonPath, [script, inputFile, outputFile], {
          cwd: path.dirname(script),
          timeout: BATCH_TIMEOUT_MS,
          stdio: ['ignore', fd, fd],
        });
      } finally {
        fs.closeSync(fd);
      }
      if (run.status !== 0 || !fs.existsSync(outputFile)) {
        const detail = fs.existsSync(logFile)
          ? fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-2).join(' ')
          : '';
        options.logger.warn(`EPUB 图片压缩不可用，按原图打包（第 ${batch + 1} 批）：${detail || run.error?.message || `退出码 ${run.status}`}`);
        failed += slice.length;
        continue;
      }
      const parsed = JSON.parse(fs.readFileSync(outputFile, 'utf8')) as {
        results?: OptimizerResult[];
        errors?: Array<{ file: string; error: string }>;
      };
      failed += parsed.errors?.length ?? 0;
      for (const result of parsed.results ?? []) results.set(result.file, result);
    }

    const finalImages = new Map<string, EpubImage>();
    const fileMap = new Map<string, string>();
    let optimized = 0;
    let uniqueInputBytes = 0;
    const seenOriginal = new Set<string>();
    for (const image of options.images) {
      const result = results.get(image.file);
      const target = result?.output ? path.join(workDir, result.output) : '';
      if (target && fs.existsSync(target)) {
        const name = result!.output;
        if (!finalImages.has(name)) {
          finalImages.set(name, { file: name, mediaType: result!.mediaType || image.mediaType, path: target });
          if (result!.kind !== 'kept') optimized += 1;
        }
        fileMap.set(image.file, name);
      } else {
        const name = image.file;
        if (!finalImages.has(name)) {
          finalImages.set(name, { ...image, path: image.path });
        }
        fileMap.set(image.file, name);
      }
      // 相同字节的重复输入只算一次 dedupedBytes
      const bytes = imageBytes(image);
      const hash = sha256(bytes);
      if (!seenOriginal.has(hash)) {
        seenOriginal.add(hash);
        uniqueInputBytes += bytes.byteLength;
      }
    }

    const images = [...finalImages.values()];
    const outputBytes = images.reduce((sum, image) => sum + imageByteLength(image), 0);
    return {
      images,
      fileMap,
      stats: {
        inputBytes,
        uniqueBytes: uniqueInputBytes,
        outputBytes,
        dedupedBytes: Math.max(0, inputBytes - uniqueInputBytes),
        optimized,
        kept: images.length - optimized,
        failed,
        elapsedMs: Date.now() - started,
        usedOptimizer: true,
      },
      cleanup,
    };
  } catch (error) {
    options.logger.warn(`EPUB 图片压缩失败，按原图打包：${(error as Error).message}`);
    const { images, fileMap, dedupedBytes } = dedupeEpubImages(options.images);
    const uniqueBytes = images.reduce((sum, image) => sum + imageByteLength(image), 0);
    return {
      images,
      fileMap,
      stats: { ...baseStats, uniqueBytes, outputBytes: uniqueBytes, dedupedBytes, failed: options.images.length, elapsedMs: Date.now() - started },
      cleanup,
    };
  }
}
