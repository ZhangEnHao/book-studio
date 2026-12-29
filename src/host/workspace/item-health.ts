/**
 * 正文可用性与「抓取失败」的单一判据。
 *
 * 历史教训（2026-12-22 观察者毛豆赞同合集）：知乎风控时页面返回 200 但没有正文，
 * 宿主把占位文字 `（正文未能抓取，请打开原文链接查看）` 当成正文写进缓存。
 * 之后增量运行只检查 `bodyMd.trim().length > 0`，于是 471 篇失败正文被当成「已归档」，
 * 既不会补抓，也会在成书时被除重逻辑悄悄丢掉——用户看到的是一本莫名少了几百篇的书。
 *
 * 这里的判据供缓存、流水线、数据页共用；任何一处改了判定，其余各处同步生效。
 */
import fs from 'node:fs';
import path from 'node:path';

import type { ItemRecord } from '../../shared/contracts.js';

/** 旧版本写进 bodyMd 的占位文字，已废弃；只用于识别历史失败记录。 */
export const BODY_PLACEHOLDER = '（正文未能抓取，请打开原文链接查看）';
/** 正文为空时的统一警告文案（与引擎包 adapter.py 对齐）。 */
export const EMPTY_BODY_WARNING = '正文为空';
/** 连续多少篇抓不到正文就判定为账号风控并立刻停止本轮。 */
export const RISK_CONTROL_EMPTY_LIMIT = 3;
/** 风控急停时给用户看的明确提示。 */
export const RISK_CONTROL_MESSAGE =
  '连续 %d 篇正文抓不到，疑似知乎账号被风控，已立即停止本轮（避免继续请求加重限制）；已抓到的内容保留，稍后重跑会自动补抓失败项';
/** 图片文件至少要有这么多字节才算真实下载成功（与 adapter.py 的 >512 对齐）。 */
export const MIN_ASSET_BYTES = 512;

export type BodyHealth = Pick<ItemRecord, 'bodyMd' | 'warnings' | 'status' | 'detailRoute' | 'url'>;

/** 雪球专栏长文列表只给摘要，detailRoute=list 的历史缓存必然不完整，需要补抓。 */
export function isTruncatedColumnListCache(record: BodyHealth): boolean {
  return record.detailRoute === 'list' && /\/(\d+)\/(\d+)(?:\?.*)?$/.test(record.url ?? '');
}

/**
 * 正文末尾的截断信号：ASCII 省略号（列表摘要常用）或「展开全文」类提示。
 * 中文省略号「…/……」可能是作者有意为之的收尾，不据此误判。
 */
const TRUNCATED_TAIL_RE = /(?:\.\.\.|展开全文|阅读全文|查看全文|点击查看全文|继续阅读)\s*$/;

export function hasTruncatedBodyTail(bodyMd: string | null | undefined): boolean {
  const body = (bodyMd ?? '').trim();
  return Boolean(body) && TRUNCATED_TAIL_RE.test(body);
}

/** 可用的正文 Markdown；占位文字与空白都视为「没有正文」。 */
export function usableBody(bodyMd: string | null | undefined): string {
  const text = (bodyMd ?? '').trim();
  return text && !text.includes(BODY_PLACEHOLDER) ? text : '';
}

/** 这条记录是否属于「正文抓取失败 / 只爬了半截，需要补抓」。 */
export function isFailedItem(record: BodyHealth | null | undefined): boolean {
  if (!record) return false;
  if (record.status === 'failed') return true;
  if (record.warnings?.some((warning) => warning === EMPTY_BODY_WARNING || warning === '正文抓取失败')) return true;
  if (isTruncatedColumnListCache(record)) return true;
  if (hasTruncatedBodyTail(record.bodyMd)) return true;
  return !usableBody(record.bodyMd);
}

export interface AssetRefLike {
  file?: string | null;
  url?: string | null;
  bytes?: number | null;
}

/** 条目声明了图片、但磁盘上缺失或过小的文件名（只按文件名匹配，防路径穿越）。 */
export function missingAssetFiles(
  images: AssetRefLike[] | null | undefined,
  assetsDir: string,
  sizeOf: (filePath: string) => number = (filePath) => {
    try {
      return fs.statSync(filePath).size;
    } catch {
      return 0;
    }
  },
): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const image of images ?? []) {
    const raw = String(image?.file ?? '').trim();
    const file = path.basename(raw);
    if (!file || file !== raw || seen.has(file)) continue;
    seen.add(file);
    if (sizeOf(path.join(assetsDir, file)) <= MIN_ASSET_BYTES) missing.push(file);
  }
  return missing;
}

/** 把一条空正文/旧占位记录归一成明确的失败标记（幂等）。 */
export function markItemFailed<T extends ItemRecord>(record: T): T {
  const warnings = [...(record.warnings ?? []).filter((warning) => warning !== EMPTY_BODY_WARNING && warning !== '正文抓取失败')];
  return {
    ...record,
    bodyMd: '',
    status: 'failed',
    detailRoute: '',
    warnings: [...warnings, EMPTY_BODY_WARNING],
  };
}

/**
 * 把历史缓存里的占位正文升级成明确的失败标记。
 * 有变化才返回新对象，否则原样返回——方便逐条扫描时避免无谓写盘。
 */
export function normalizeItemHealth<T extends ItemRecord>(record: T): T {
  if (!isFailedItem(record)) return record;
  const normalized = markItemFailed(record);
  const unchanged =
    normalized.bodyMd === record.bodyMd &&
    normalized.status === record.status &&
    normalized.detailRoute === record.detailRoute &&
    JSON.stringify(normalized.warnings) === JSON.stringify(record.warnings);
  return unchanged ? record : normalized;
}
