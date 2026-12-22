/**
 * 封面副标题的唯一文案来源。
 *
 * 图片封面（联网引擎 / 离线本机合成）与 EPUB 文字兜底页都从这里取字，
 * 免得三条路径各写一套、改了一处漏了另一处。
 *
 * 「最后更新」取已收录内容的最新发表时间（BookMeta.latestLabel），
 * 不是本次重排版的时间；「归档时间」是本次成书的归档时间（BookMeta.archivedAt）。
 */
import type { BookMeta } from '../../shared/contracts.js';

type CoverTimeMeta = Pick<BookMeta, 'latestLabel' | 'archivedAt'>;

function timeOrDash(value: string | null | undefined): string {
  return (value ?? '').trim() || '—';
}

/** 例：最后更新：2026-10-15 09:00 */
export function coverUpdatedLine(meta: Pick<BookMeta, 'latestLabel'>): string {
  return `最后更新：${timeOrDash(meta.latestLabel)}`;
}

/** 例：归档时间：2026-12-22 10:56 */
export function coverArchivedLine(meta: Pick<BookMeta, 'archivedAt'>): string {
  return `归档时间：${timeOrDash(meta.archivedAt)}`;
}

/** 图片封面的单行副标题：最后更新：… · 归档时间：… */
export function coverSubtitle(meta: CoverTimeMeta): string {
  return `${coverUpdatedLine(meta)} · ${coverArchivedLine(meta)}`;
}
