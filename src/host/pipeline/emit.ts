/**
 * 成书落盘，拆成两个可独立替换的阶段：
 * - `emitText`：Markdown 目录树 + **一整本**单文件 HTML（不拆）
 * - `emitEpub`：EPUB3 图片压缩、按实际体积自动分卷、打包与结构自检
 *
 * 之所以在 `emitEpub` 里才算分卷：决定微信读书能否导入的是每本 EPUB 的字节数，
 * 而字节数要等图片去重/压缩完才知道。图片按磁盘路径分批预处理，不把整本书
 * 几 GB 的图片驻留到 Node 内存里。
 */
import path from 'node:path';
import fsp from 'node:fs/promises';

import type { BookMeta, ItemRecord, RankRow, TaskConfig } from '../../shared/contracts.js';
import type { TopicDraft } from '../book/classify.js';
import { buildRanking } from '../book/order.js';
import { articleMarkdown, articleXhtml, buildSingleFileHtml, indexMarkdown, type RenderContext } from '../book/render.js';
import { buildEpubBuffer, checkEpubBuffer, imageByteLength, type EpubImage } from '../book/epub.js';
import { planVisualImageDedupe, prepareEpubImages, type EpubImagePlan } from '../book/epub-images.js';
import { ensureDir, writeBufferAtomic, writeTextAtomic } from '../util/fsx.js';
import { buildFilename, formatBytes, numberSuffix, sanitizeComponent } from '../util/text.js';
import type { WorkspaceStore } from '../workspace/store.js';
import { AVATAR_FILE, COVER_FILE } from '../workspace/store.js';
import type { ScopedLogger } from '../logbus.js';
import { planEpubVolumes, type EpubVolumePlan } from './volumes.js';

export interface EmitRun {
  store: WorkspaceStore;
  task: TaskConfig;
  meta: BookMeta;
  topics: TopicDraft[];
  itemsById: Map<string, ItemRecord>;
  keepImages: boolean;
  /** 调用包里的 Pillow 压图；留空则只按字节去重。 */
  pythonPath: string;
  logger: ScopedLogger;
  onProgress?: (done: number, total: number, message: string) => void;
}

export interface EmitContext {
  run: EmitRun;
  renderCtx: RenderContext;
  topics: TopicDraft[];
  itemsById: Map<string, ItemRecord>;
  images: EpubImage[];
  writtenMd: Set<string>;
  textBytes: number;
  html: string[];
}

export interface EmitTextResult {
  ctx: EmitContext;
  markdownIndex: string;
  html: string[];
  bytes: number;
  volumes: number;
  itemCount: number;
}

export interface EmitEpubResult {
  epub: string[];
  bytes: number;
  warnings: string[];
  volumes: number;
}

function mediaTypeForFile(file: string): string {
  const lower = file.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

/** 列出本书用到的图片（只记路径，不把字节读进内存）；头像与封面图是常驻资源。 */
async function listImages(store: WorkspaceStore, items: ItemRecord[]): Promise<EpubImage[]> {
  const wanted = new Set<string>();
  for (const item of items) for (const image of item.images ?? []) if (image.file) wanted.add(image.file);
  for (const file of [AVATAR_FILE, COVER_FILE]) {
    if (await store.assetExists(file)) wanted.add(file);
  }
  const out: EpubImage[] = [];
  for (const file of wanted) {
    if (await store.assetExists(file)) out.push({ file, path: store.assetPath(file), mediaType: mediaTypeForFile(file) });
  }
  return out;
}

/** 只换 EPUB 里的图片引用；Markdown / HTML 仍指向缓存里的原图。 */
function remapRenderContextImages(ctx: RenderContext, fileMap: Map<string, string>): RenderContext {
  if (!fileMap.size) return ctx;
  const itemsById = new Map<string, ItemRecord>();
  for (const [id, item] of ctx.itemsById) {
    if (!item.images?.length) {
      itemsById.set(id, item);
      continue;
    }
    itemsById.set(id, {
      ...item,
      images: item.images.map((image) => ({
        ...image,
        file: fileMap.get(image.file) ?? image.file,
      })),
    });
  }
  return { ...ctx, itemsById };
}

export async function emitText(run: EmitRun): Promise<EmitTextResult> {
  const { store, task, topics, itemsById, logger } = run;
  const allItems = [...itemsById.values()];
  // 图片按路径列出，字节留给 emitEpub 分批按需读取
  let images = await listImages(store, run.keepImages ? allItems : []);
  // 知乎按用户加水印会把同一张图变成不同地址、不同字节的副本；
  // 视觉去重后三种产物共用一份正本，既不再重复插图，也省下重复图片的体积。
  const visualMap = run.keepImages
    ? await planVisualImageDedupe({ images, store, pythonPath: run.pythonPath, logger })
    : new Map<string, string>();
  if (visualMap.size) {
    images = images.filter((image) => !visualMap.has(image.file));
  }
  const visualItemsById = visualMap.size
    ? remapRenderContextImages({ itemsById } as RenderContext, visualMap).itemsById
    : itemsById;
  const writtenMd = new Set<string>();
  const relPaths = new Map<string, string>();
  const takenByTopic = new Map<string, Set<string>>();
  let bytes = 0;
  let done = 0;

  for (const topic of topics) {
    const topicDir = ensureDir(path.join(store.root, ...topic.dir.split('/')));
    const imagePrefix = `${path.relative(topicDir, store.assetsDir).split(path.sep).join('/')}/`;
    const taken = takenByTopic.get(topic.dir) ?? new Set<string>();
    takenByTopic.set(topic.dir, taken);
    for (const id of topic.items) {
      const item = visualItemsById.get(id);
      if (!item) continue;
      const filename = buildFilename(item.createdAt, item.title, taken);
      taken.add(filename);
      const absolute = path.join(topicDir, filename);
      const content = articleMarkdown(item, { keepImages: run.keepImages, imagePrefix });
      await writeTextAtomic(absolute, content);
      writtenMd.add(path.resolve(absolute));
      bytes += Buffer.byteLength(content, 'utf8');
      relPaths.set(id, path.relative(store.root, absolute).split(path.sep).join('/'));
      done += 1;
      run.onProgress?.(done, allItems.length + 2, `写 Markdown ${done} / ${allItems.length}`);
    }
  }

  const ranking: RankRow[] = buildRanking(allItems, task.sort, relPaths);
  const singlePlan: EpubVolumePlan = {
    index: 1,
    count: 1,
    topics,
    items: allItems,
    dirName: '',
    oversized: [],
  };
  const meta = makeVolumeMeta(run.meta, singlePlan, itemsById);
  const renderCtx: RenderContext = {
    meta: { ...meta, ranking },
    topics,
    itemsById: visualItemsById,
    keepImages: run.keepImages,
    volumeIndex: 1,
    volumeCount: 1,
  };

  const indexText = indexMarkdown(renderCtx);
  const markdownIndex = path.join(store.root, '00_目录.md');
  await writeTextAtomic(markdownIndex, indexText);
  bytes += Buffer.byteLength(indexText, 'utf8');
  done += 1;

  // 全量 HTML 与 EPUB 同级同名，整本一份，不随 EPUB 分卷拆开
  const single = buildSingleFileHtml(renderCtx, new Map());
  const singlePath = path.join(store.root, `${sanitizeComponent(meta.bookTitle, 60)}.html`);
  await writeTextAtomic(singlePath, single);
  bytes += Buffer.byteLength(single, 'utf8');
  done += 1;
  run.onProgress?.(done, allItems.length + 2, '全量 HTML 完成');
  logger.info(`Markdown + 单文件版 HTML 完成：${allItems.length} 篇 · ${topics.length} 个主题`);

  return {
    ctx: { run, renderCtx, topics, itemsById: visualItemsById, images, writtenMd, textBytes: bytes, html: [singlePath] },
    markdownIndex,
    html: [singlePath],
    bytes,
    volumes: 1,
    itemCount: allItems.length,
  };
}

/** 估算每篇进 EPUB 的字节：正文 XHTML + 首次引用的图片字节（跨篇重复图只算一次）。 */
function estimateItemBytes(
  ctx: RenderContext,
  imagePlan: EpubImagePlan,
  itemBytes: Map<string, number>,
): void {
  const sizeByName = new Map<string, number>();
  for (const image of imagePlan.images) sizeByName.set(image.file, imageByteLength(image));
  const countedImages = new Set<string>();
  for (const item of ctx.itemsById.values()) {
    const text = articleXhtml(item, { keepImages: ctx.keepImages, imagePrefix: '../images/' });
    let total = Buffer.byteLength(text, 'utf8');
    for (const image of item.images ?? []) {
      const name = imagePlan.fileMap.get(image.file) ?? image.file;
      if (countedImages.has(name)) continue;
      countedImages.add(name);
      total += sizeByName.get(name) ?? 0;
    }
    itemBytes.set(item.id, total);
  }
}

export async function emitEpub(ctx: EmitContext): Promise<EmitEpubResult> {
  const { run } = ctx;
  const warnings: string[] = [];
  const epubPaths: string[] = [];
  let bytes = 0;
  const imagePlan = await prepareEpubImages({
    images: ctx.images,
    store: run.store,
    pythonPath: run.pythonPath,
    logger: run.logger,
  });
  const hasAvatar = imagePlan.fileMap.has(AVATAR_FILE);
  const hasCover = imagePlan.fileMap.has(COVER_FILE);
  const avatarFile = imagePlan.fileMap.get(AVATAR_FILE) ?? AVATAR_FILE;
  const coverFile = imagePlan.fileMap.get(COVER_FILE) ?? COVER_FILE;
  run.logger.info(
    `EPUB 图片：去重 ${formatBytes(imagePlan.stats.dedupedBytes)} · 压缩 ${formatBytes(
      Math.max(0, imagePlan.stats.uniqueBytes - imagePlan.stats.outputBytes),
    )} · ${imagePlan.stats.optimized} 张变小 / ${imagePlan.stats.kept} 张保持 · ${(imagePlan.stats.elapsedMs / 1000).toFixed(1)}s`,
  );

  try {
    const remapped = remapRenderContextImages(ctx.renderCtx, imagePlan.fileMap);
    const itemBytes = new Map<string, number>();
    estimateItemBytes(remapped, imagePlan, itemBytes);
    const maxBytes = run.task.volumeBytes && run.task.volumeBytes > 0 ? run.task.volumeBytes * 1024 * 1024 : 0;
    const plans = planEpubVolumes({
      topics: ctx.topics,
      itemsById: ctx.itemsById,
      itemBytes,
      maxBytes,
      maxItems: run.task.volumeLimit,
    });
    if (plans.length > 1) {
      run.logger.info(
        `按体积自动分卷：${formatBytes(maxBytes)} / 卷 → 共 ${plans.length} 卷（篇数上限 ${run.task.volumeLimit || '不限'}）`,
      );
    }

    for (const plan of plans) {
      const meta = makeVolumeMeta(run.meta, plan, ctx.itemsById);
      const volumeItems = new Map<string, ItemRecord>();
      for (const item of plan.items) {
        const mapped = remapped.itemsById.get(item.id);
        if (mapped) volumeItems.set(item.id, mapped);
      }
      const volumeCtx: RenderContext = {
        ...remapped,
        meta: { ...meta, ranking: remapped.meta.ranking.filter((row) => volumeItems.has(row.id)) },
        topics: plan.topics,
        itemsById: volumeItems,
        volumeIndex: plan.index,
        volumeCount: plan.count,
      };
      const buffer = buildEpubBuffer({
        ctx: volumeCtx,
        images: imagePlan.images,
        hasAvatar,
        hasCover,
        avatarFile,
        coverFile,
      });
      const check = checkEpubBuffer(buffer);
      if (!check.ok) {
        for (const problem of check.problems) {
          warnings.push(`第 ${plan.index} 卷 EPUB 校验：${problem}`);
          run.logger.warn(`EPUB 校验：${problem}`, { volume: plan.index });
        }
      } else {
        run.logger.info(`EPUB 校验通过（第 ${plan.index} 卷）`, { volume: plan.index });
      }
      if (plan.oversized.length) {
        warnings.push(`第 ${plan.index} 卷含 ${plan.oversized.length} 篇单篇超过体积上限的内容，已独占一卷`);
      }
      const dir = plan.dirName ? ensureDir(path.join(run.store.root, plan.dirName)) : run.store.root;
      const suffix = plan.count > 1 ? numberSuffix(plan.index) : '';
      const epubPath = path.join(dir, `${sanitizeComponent(meta.bookTitle, 60)}${suffix}.epub`);
      await writeBufferAtomic(epubPath, buffer);
      epubPaths.push(epubPath);
      bytes += buffer.length;
      run.logger.info(
        `第 ${plan.index}/${plan.count} 卷 EPUB：${path.basename(epubPath)} · ${formatBytes(buffer.length)} · ${
          plan.items.length
        } 篇`,
        { volume: plan.index },
      );
    }
  } finally {
    await imagePlan.cleanup();
  }

  const staleRemoved = await pruneStaleMarkdown(run.store.root, ctx.writtenMd);
  const legacyHtmlRemoved = await pruneLegacySingleHtml(run.store.root);
  if (staleRemoved || legacyHtmlRemoved) run.logger.info(`清理旧产物 ${staleRemoved + legacyHtmlRemoved} 个`);

  return { epub: epubPaths, bytes, warnings, volumes: epubPaths.length };
}

export function makeVolumeMeta(meta: BookMeta, plan: EpubVolumePlan, itemsById: Map<string, ItemRecord>): BookMeta {
  const counts = { answer: 0, article: 0, other: 0 };
  const topicCounts: Array<{ name: string; count: number }> = [];
  let totalVoteup = 0;
  let totalComments = 0;
  let keptComments = 0;
  let latestAt = 0;
  let earliestAt = 0;
  const years = new Set<string>();

  for (const topic of plan.topics) {
    topicCounts.push({ name: topic.name, count: topic.items.length });
    for (const id of topic.items) {
      const item = itemsById.get(id);
      if (!item) continue;
      if (item.kind === 'answer') counts.answer += 1;
      else if (item.kind === 'article') counts.article += 1;
      else counts.other += 1;
      totalVoteup += Number(item.voteup ?? 0);
      totalComments += Number(item.commentCount ?? 0);
      keptComments += Number(item.commentsKept ?? item.comments?.length ?? 0);
      if (item.createdAt) {
        latestAt = Math.max(latestAt, item.createdAt);
        earliestAt = earliestAt && item.createdAt ? Math.min(earliestAt, item.createdAt) : item.createdAt;
        years.add(String(new Date(item.createdAt).getFullYear()));
      }
    }
  }

  const yearList = [...years].sort();
  const titleSuffix = plan.count > 1 ? `（第 ${plan.index} 卷）` : '';
  return {
    ...meta,
    bookTitle: `${meta.bookTitle}${titleSuffix}`,
    subtitle: `共 ${plan.items.length} 篇 · ${plan.topics.length} 个主题`,
    articleCount: plan.items.length,
    answerCount: counts.answer,
    postCount: counts.article,
    topicCount: plan.topics.length,
    years: yearList.length > 1 ? `${yearList[0]}–${yearList[yearList.length - 1]}` : (yearList[0] ?? ''),
    totalVoteup,
    totalComments,
    keptComments,
    latestAt,
    earliestAt,
    topics: topicCounts,
    volume: plan.index,
    volumeCount: plan.count,
  };
}

/**
 * 清理旧一轮留下的 Markdown（分类改名/改序后目录会变）。
 *
 * 只处理「主题目录」里带 `YYYY-MM-DD-` 前缀的 .md 产物，跳过 `_`/`.` 开头的目录，
 * 所以用户自己往里写的笔记不会被误删。
 */
async function pruneStaleMarkdown(root: string, written: Set<string>): Promise<number> {
  const pattern = /^\d{4}-\d{2}-\d{2}-.*\.md$/;
  let removed = 0;

  async function walk(dir: string): Promise<void> {
    let entries: Array<import('node:fs').Dirent>;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('_') || entry.name.startsWith('.') || entry.name === 'html') continue;
        await walk(full);
        try {
          const rows = await fsp.readdir(full);
          if (rows.length === 0 && full !== root) await fsp.rmdir(full);
        } catch {
          /* ignore */
        }
        continue;
      }
      if (!pattern.test(entry.name)) continue;
      if (written.has(path.resolve(full))) continue;
      try {
        await fsp.rm(full);
        removed += 1;
      } catch {
        /* ignore */
      }
    }
  }

  await walk(root);
  return removed;
}

/** 清理旧版「单文件版/」目录里的 HTML：现在全量 HTML 直接与 EPUB 同级。 */
async function pruneLegacySingleHtml(root: string): Promise<number> {
  const dir = path.join(root, '单文件版');
  let removed = 0;
  try {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.html')) {
        await fsp.rm(path.join(dir, entry.name), { force: true });
        removed += 1;
      }
    }
    const rest = await fsp.readdir(dir);
    if (rest.length === 0) await fsp.rmdir(dir);
  } catch {
    /* 目录不存在或清理失败都不影响本次产物 */
  }
  return removed;
}
