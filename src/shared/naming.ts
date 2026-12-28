/**
 * 内容类型与书名命名规则（宿主与界面共用，单一事实来源）。
 *
 * 「内容类型」按用户能看懂的说法命名：回答 / 文章 / 混合文集 / 赞同合集。
 * 文案刻意不带平台名，方便以后切换或新增抓取引擎（如雪球）时沿用同一套界面。
 *
 * 书名默认值 = 「（昵称）的（平台）（回答合集 / 文章合集 / 文集 / 赞同合集）」，
 * 例如 `Solana的知乎回答合集`、`自在谷的雪球文章合集`；没有平台信息时沿用旧格式 `Solana的回答合集`。
 */
import type { ContentSource, TaskConfig } from './contracts.js';

/** 引擎当前支持的单篇内容类型。 */
export type ContentKind = 'answer' | 'article';

export type TaskKinds = TaskConfig['kinds'];

export type ContentTypeId = 'answer' | 'article' | 'mix' | 'liked' | 'column' | 'posts' | 'status' | 'zhihu_column';

export interface ContentTypeOption {
  id: ContentTypeId;
  /** 界面简名。 */
  label: string;
  /** 下拉框里的说明。 */
  taskType: string;
  kinds: readonly ContentKind[];
  /** 该内容类型对应的抓取来源。 */
  source: ContentSource;
  /** 书名后缀。 */
  suffix: string;
  /** 传给引擎 `source.list` 的清单类型；留空表示按 kinds 分别翻。 */
  listKind?: string;
}

export const CONTENT_TYPES: readonly ContentTypeOption[] = [
  { id: 'answer', label: '回答', taskType: '作者的全部回答', kinds: ['answer'], source: 'authored', suffix: '回答合集', listKind: 'answer' },
  { id: 'article', label: '文章', taskType: '作者的全部文章', kinds: ['article'], source: 'authored', suffix: '文章合集', listKind: 'article' },
  { id: 'mix', label: '文集', taskType: '回答 + 文章', kinds: ['answer', 'article'], source: 'authored', suffix: '文集' },
  {
    id: 'liked',
    label: '赞同',
    taskType: '作者赞过的回答 / 文章',
    kinds: ['answer', 'article'],
    source: 'liked',
    suffix: '赞同合集',
    listKind: 'liked',
  },
  {
    id: 'column',
    label: '专栏长文',
    taskType: '仅原发长文',
    kinds: ['article'],
    source: 'authored',
    suffix: '专栏文集',
    listKind: 'article',
  },
  {
    id: 'posts',
    label: '全部发帖',
    taskType: '专栏长文 + 动态',
    kinds: ['answer', 'article'],
    source: 'authored',
    suffix: '文集',
    listKind: 'activity',
  },
  {
    id: 'status',
    label: '仅动态',
    taskType: '仅短动态',
    kinds: ['answer'],
    source: 'authored',
    suffix: '动态合集',
    listKind: 'answer',
  },
  {
    id: 'zhihu_column',
    label: '知乎专栏',
    taskType: '专栏下的全部内容（回答 + 文章）',
    kinds: ['answer', 'article'],
    source: 'column',
    suffix: '专栏文集',
    listKind: 'column',
  },
];

const KIND_LABEL: Record<string, string> = {
  answer: '回答',
  article: '文章',
  pin: '想法',
  question: '问题',
  column: '专栏',
  collection: '收藏夹',
  topic: '话题',
};

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}

/** 把任意来源的 kinds 归一化成受支持的集合；空/非法值回落成「回答 + 文章」。 */
export function normalizeKinds(kinds: readonly string[] | undefined | null): ContentKind[] {
  const out: ContentKind[] = [];
  for (const raw of kinds ?? []) {
    const value = String(raw ?? '').trim();
    if (value !== 'answer' && value !== 'article') continue;
    if (!out.includes(value)) out.push(value);
  }
  return out.length ? out : ['answer', 'article'];
}

/** kinds + 来源 → 内容类型选项（赞同来源独立于普通文集）。 */
export function contentTypeOf(
  kinds: readonly string[] | undefined | null,
  source: ContentSource = 'authored',
): ContentTypeOption {
  if (source === 'liked') return CONTENT_TYPES.find((option) => option.id === 'liked') as ContentTypeOption;
  if (source === 'column') return CONTENT_TYPES.find((option) => option.id === 'zhihu_column') as ContentTypeOption;
  const set = new Set<string>(normalizeKinds(kinds));
  const hit = CONTENT_TYPES.find(
    (option) =>
      option.source === 'authored'
      && option.kinds.length === set.size
      && option.kinds.every((kind) => set.has(kind)),
  );
  return hit ?? (CONTENT_TYPES.find((option) => option.id === 'mix') as ContentTypeOption);
}

export function contentTypeId(
  kinds: readonly string[] | undefined | null,
  source: ContentSource = 'authored',
): ContentTypeId {
  return contentTypeOf(kinds, source).id;
}

export function contentTypeKinds(id: string): ContentKind[] {
  const hit = CONTENT_TYPES.find((option) => option.id === id);
  return [...(hit ?? CONTENT_TYPES.find((option) => option.id === 'mix')!).kinds];
}

/** 内容类型 id → 来源；未知 id 回落 authored。 */
export function contentTypeSource(id: string): ContentSource {
  const hit = CONTENT_TYPES.find((option) => option.id === id);
  return (hit ?? CONTENT_TYPES.find((option) => option.id === 'mix')!).source;
}

/** 界面徽标用：回答 / 文章 / 文集 / 赞同。 */
export function contentTypeLabel(
  kinds: readonly string[] | undefined | null,
  source: ContentSource = 'authored',
): string {
  return contentTypeOf(kinds, source).label;
}

/** 书名后缀：回答合集 / 文章合集 / 文集 / 赞同合集。 */
export function contentTypeSuffix(
  kinds: readonly string[] | undefined | null,
  source: ContentSource = 'authored',
): string {
  return contentTypeOf(kinds, source).suffix;
}

/** 书名（去掉用户手打的《》与首尾空白，空值返回 ''）。 */
export function normalizeBookName(name: string | null | undefined): string {
  return (name ?? '').replace(/^[《》\s]+|[《》\s]+$/g, '').trim();
}

/**
 * 书名默认值：`（昵称）的（平台）（回答合集 / 文章合集 / 文集 / 赞同合集）`。
 * 平台名来自引擎包的 shortName（知乎 / 雪球），让 EPUB 与全量 HTML 文件名天然带平台名；
 * 没有平台信息时保留旧格式，兼容老任务。
 */
export function defaultBookTitle(
  screenName: string | null | undefined,
  kinds: readonly string[] | undefined | null,
  source: ContentSource = 'authored',
  platform?: string | null,
): string {
  const nickname = (screenName ?? '').trim() || '用户';
  const prefix = (platform ?? '').trim();
  return `${nickname}的${prefix}${contentTypeSuffix(kinds, source)}`;
}
