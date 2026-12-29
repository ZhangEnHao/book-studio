/**
 * 工作区存储（一本书一个目录，布局与 zhihu-spyder 的产物目录对齐）。
 *
 * ```
 * output/<昵称>/
 * ├── _store/items/<kind>-<id>.json     # 每篇一个文件（原子写，跑挂了也不坏）
 * ├── _store/lists/<kind>.json          # 列表缓存（增量续爬的基准）
 * ├── _store/index.json                 # 轻量索引（数据浏览不用读正文）
 * ├── _store/builds/<buildId>.json      # 输出历史
 * ├── _store/source.json                # 作者资料与更新时间
 * ├── _assets/                          # 头像 + 正文图片
 * ├── _topics.json / _taxonomy.json     # 分类结果 / 用户分类表（都可手改）
 * ├── _discovered_topics.json            # 新词发现的单词主题（只读输出）
 * ├── _discovered_topics_manual.json     # 用户手改的发现主题（优先于自动发现）
 * ├── _meta.json / _state.json
 * └── 00_目录.md + 主题目录/*.md + 单文件版/<书名>.html + <书名>.epub
 * ```
 */
import path from 'node:path';
import fsp from 'node:fs/promises';

import type {
  AuthorProfile,
  CommentNode,
  ContentSource,
  DataItemRow,
  DataOverview,
  ItemKind,
  ItemRecord,
  ItemRef,
  OutputRecord,
} from '../../shared/contracts.js';
import { ensureDir, exists, listDir, readJson, writeJsonAtomic, writeBufferAtomic, walkSizeSync } from '../util/fsx.js';
import { newId, plainText, sanitizeComponent } from '../util/text.js';
import { isFailedItem, missingAssetFiles, normalizeItemHealth } from './item-health.js';

export interface SourceState {
  taskId: string;
  target: string;
  token: string;
  profile: AuthorProfile;
  /** 文集来源；旧 source.json 没有该字段，按 authored 处理。 */
  source?: ContentSource;
  /** 产出这本书的引擎包 id；旧工作区没有该字段。 */
  packId?: string;
  createdAt: number;
  updatedAt: number;
  lastListAt?: number;
  lastDetailAt?: number;
  lastBuildAt?: number;
}

export interface TopicGroupRecord {
  name: string;
  dir: string;
  items: string[];
  kind: 'topic' | 'series';
}

/** 头像文件名（`_assets/avatar.jpg`）——也是封面合成的图片来源。 */
export const AVATAR_FILE = 'avatar.jpg';
/** 封面图文件名（`_assets/cover.jpg`）——48:69、1200×1725，EPUB 的封面就是它。 */
export const COVER_FILE = 'cover.jpg';

/**
 * 用户目录统一用「昵称-id」，不再加「（雪球）」这类平台后缀：
 * 不同平台的用户即使昵称相同，id 也不同；平台名放在默认书名与产物文件名里。
 */
export function bookRootFor(
  outputDir: string,
  screenName: string,
  source: ContentSource = 'authored',
  token?: string,
): string {
  const name = sanitizeComponent(screenName || '未命名', 50);
  const id = sanitizeComponent((token ?? '').trim(), 40);
  const base = id ? `${name}-${id}` : name;
  // 同一作者的原创文集与赞同合集是两本书，各有各的清单/正文缓存/元数据。
  // 专栏是另一个目标（栏目而非作者），单独加后缀，避免与作者文集互相覆盖。
  const suffix = source === 'liked' ? '的赞同' : source === 'column' ? '的专栏' : '';
  return path.join(outputDir, `${base}${suffix}`);
}

export class WorkspaceStore {
  readonly root: string;
  readonly storeDir: string;
  readonly itemsDir: string;
  readonly listsDir: string;
  readonly buildsDir: string;
  readonly assetsDir: string;

  private index = new Map<string, DataItemRow>();
  private indexDirty = false;
  private loadedItems = new Map<string, ItemRecord>();

  constructor(root: string) {
    this.root = path.resolve(root);
    this.storeDir = path.join(this.root, '_store');
    this.itemsDir = path.join(this.storeDir, 'items');
    this.listsDir = path.join(this.storeDir, 'lists');
    this.buildsDir = path.join(this.storeDir, 'builds');
    this.assetsDir = path.join(this.root, '_assets');
    for (const dir of [this.root, this.storeDir, this.itemsDir, this.listsDir, this.buildsDir, this.assetsDir]) {
      ensureDir(dir);
    }
  }

  // ---------------------------------------------------------------- 元数据
  async readSource(): Promise<SourceState | null> {
    return readJson<SourceState | null>(path.join(this.storeDir, 'source.json'), null);
  }

  async writeSource(state: SourceState): Promise<void> {
    await writeJsonAtomic(path.join(this.storeDir, 'source.json'), state, 2);
  }

  async readMeta<T>(fallback: T): Promise<T> {
    return readJson<T>(path.join(this.root, '_meta.json'), fallback);
  }

  async writeMeta(meta: unknown): Promise<void> {
    await writeJsonAtomic(path.join(this.root, '_meta.json'), meta, 2);
  }

  async readState<T>(fallback: T): Promise<T> {
    return readJson<T>(path.join(this.root, '_state.json'), fallback);
  }

  async writeState(state: unknown): Promise<void> {
    await writeJsonAtomic(path.join(this.root, '_state.json'), state, 2);
  }

  // ---------------------------------------------------------------- 分类
  async readTopics(): Promise<Record<string, string[]>> {
    return readJson<Record<string, string[]>>(path.join(this.root, '_topics.json'), {});
  }

  async writeTopics(topics: TopicGroupRecord[]): Promise<void> {
    const payload: Record<string, string[]> = {};
    for (const topic of topics) payload[topic.name] = topic.items;
    await writeJsonAtomic(path.join(this.root, '_topics.json'), payload, 2);
  }

  async readTopicsMeta(): Promise<Record<string, unknown> | null> {
    const raw = await readJson<Record<string, unknown>>(path.join(this.root, '_topics_meta.json'), {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  }

  async writeTopicsMeta(meta: unknown): Promise<void> {
    await writeJsonAtomic(path.join(this.root, '_topics_meta.json'), meta, 2);
  }

  async readTaxonomy(): Promise<Record<string, string[]> | null> {
    return readJson<Record<string, string[]> | null>(path.join(this.root, '_taxonomy.json'), null);
  }

  async writeTaxonomy(payload: Record<string, string[]>): Promise<void> {
    await writeJsonAtomic(path.join(this.root, '_taxonomy.json'), payload, 2);
  }

  // ---------------------------------------------------------------- 列表缓存
  async loadList(kind: string): Promise<ItemRef[]> {
    return readJson<ItemRef[]>(path.join(this.listsDir, `${kind}.json`), []);
  }

  async saveList(kind: string, refs: ItemRef[]): Promise<void> {
    await writeJsonAtomic(path.join(this.listsDir, `${kind}.json`), refs, 0);
  }

  // ---------------------------------------------------------------- 条目
  itemPath(kind: ItemKind, id: string): string {
    return path.join(this.itemsDir, `${kind}-${String(id).replace(/[^\w-]/g, '_')}.json`);
  }

  async hasItem(kind: ItemKind, id: string): Promise<boolean> {
    return exists(this.itemPath(kind, id));
  }

  async loadItem(kind: ItemKind, id: string): Promise<ItemRecord | null> {
    const key = `${kind}-${id}`;
    const cached = this.loadedItems.get(key);
    if (cached) return cached;
    const record = await readJson<ItemRecord | null>(this.itemPath(kind, id), null);
    if (record) {
      this.loadedItems.set(key, record);
      this.index.set(key, toRow(record));
    }
    return record;
  }

  async saveItem(record: ItemRecord): Promise<void> {
    const key = `${record.kind}-${record.id}`;
    await writeJsonAtomic(this.itemPath(record.kind, record.id), record, 0);
    this.loadedItems.set(key, record);
    this.index.set(key, toRow(record));
    this.indexDirty = true;
  }

  /** 一次性把所有条目读进内存（成书流水线用）。并发读，避免几千次串行 IO。 */
  async loadAllItems(concurrency = 32): Promise<ItemRecord[]> {
    const names = await listDir(this.itemsDir, '.json');
    const out: ItemRecord[] = [];
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= names.length) return;
        const name = names[index] as string;
        const record = await readJson<ItemRecord | null>(path.join(this.itemsDir, name), null);
        if (record) {
          this.loadedItems.set(`${record.kind}-${record.id}`, record);
          this.index.set(`${record.kind}-${record.id}`, toRow(record));
          out.push(record);
        }
      }
    };
    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, names.length)) }, worker);
    await Promise.all(workers);
    this.indexDirty = true;
    return out;
  }

  /**
   * 把历史「占位正文」记录升级成明确的失败标记（清掉占位文字、写 status=failed）。
   * 返回本次修复的条数；重复调用幂等。
   */
  async repairFailedItems(): Promise<number> {
    const names = await listDir(this.itemsDir, '.json');
    let fixed = 0;
    for (const name of names) {
      const file = path.join(this.itemsDir, name);
      const record = await readJson<ItemRecord | null>(file, null);
      if (!record) continue;
      const normalized = normalizeItemHealth(record);
      if (normalized === record) continue;
      await writeJsonAtomic(file, normalized, 0);
      this.loadedItems.set(`${record.kind}-${record.id}`, normalized);
      this.index.set(`${record.kind}-${record.id}`, toRow(normalized));
      this.indexDirty = true;
      fixed += 1;
    }
    // 修复可能发生在刚打开的进程里（此时内存索引是空的，或残留着半截旧索引）：
    // 全量重建索引再落盘，不能只把改过的那几条写进去，否则其余篇目会从数据页消失。
    await this.loadAllItems();
    await this.flushIndex();
    return fixed;
  }

  // ---------------------------------------------------------------- 索引
  async loadIndex(): Promise<DataItemRow[]> {
    const rows = await readJson<DataItemRow[]>(path.join(this.storeDir, 'index.json'), []);
    this.index.clear();
    for (const row of rows) this.index.set(`${row.kind}-${row.id}`, row);
    return rows;
  }

  async flushIndex(): Promise<void> {
    if (!this.indexDirty) return;
    await writeJsonAtomic(path.join(this.storeDir, 'index.json'), [...this.index.values()], 0);
    this.indexDirty = false;
  }

  currentIndex(): DataItemRow[] {
    return [...this.index.values()];
  }

  /**
   * 用最终条目集合重建索引（除重去掉的条目要跟着消失，分类结果也要落到索引里）。
   * 只改内存 + 标脏，落盘由 flushIndex 统一做。
   */
  reindex(items: ItemRecord[]): void {
    this.index.clear();
    for (const item of items) this.index.set(`${item.kind}-${item.id}`, toRow(item));
    this.indexDirty = true;
  }

  /** 单条更新索引（评论数变化等）。 */
  touchIndex(item: ItemRecord): void {
    this.index.set(`${item.kind}-${item.id}`, toRow(item));
    this.indexDirty = true;
  }

  // ---------------------------------------------------------------- 资产
  async saveAsset(name: string, data: Uint8Array): Promise<string> {
    const target = path.join(this.assetsDir, name);
    await writeBufferAtomic(target, data);
    return target;
  }

  assetPath(name: string): string {
    return path.join(this.assetsDir, name);
  }

  async assetExists(name: string): Promise<boolean> {
    return exists(path.join(this.assetsDir, name));
  }

  async avatarBytes(): Promise<Uint8Array | null> {
    try {
      return await fsp.readFile(path.join(this.assetsDir, AVATAR_FILE));
    } catch {
      return null;
    }
  }

  async coverBytes(): Promise<Uint8Array | null> {
    try {
      return await fsp.readFile(path.join(this.assetsDir, COVER_FILE));
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- 输出历史
  async readBuilds(): Promise<OutputRecord[]> {
    const rows = await readJson<OutputRecord[]>(path.join(this.storeDir, 'builds.json'), []);
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  }

  async appendBuild(record: OutputRecord): Promise<void> {
    const rows = await this.readBuilds();
    rows.unshift(record);
    await writeJsonAtomic(path.join(this.storeDir, 'builds.json'), rows.slice(0, 100), 1);
    await writeJsonAtomic(path.join(this.buildsDir, `${record.id}.json`), record, 1);
  }

  // ---------------------------------------------------------------- 概览
  async overview(): Promise<DataOverview> {
    const source = await this.readSource();
    let rows = await this.loadIndex();
    // 老工作区没有 index.json：按需从条目文件重建，别在界面上显示「没有本地数据」
    if (!rows.length && (await this.hasItems())) {
      await this.loadAllItems();
      rows = this.currentIndex();
    }
    const kinds: Record<string, number> = {};
    const topicCount = new Map<string, number>();
    let imageCount = 0;
    let withComments = 0;
    let failedCount = 0;
    for (const row of rows) {
      kinds[row.kind] = (kinds[row.kind] ?? 0) + 1;
      imageCount += row.images;
      if (row.commentsKept > 0) withComments += 1;
      if (row.failed) failedCount += 1;
      if (row.topic) topicCount.set(row.topic, (topicCount.get(row.topic) ?? 0) + 1);
    }
    const assets = walkSizeSync(this.assetsDir);
    let missingImageCount = 0;
    for (const name of await listDir(this.itemsDir, '.json')) {
      const record = await readJson<ItemRecord | null>(path.join(this.itemsDir, name), null);
      if (record?.images?.length && missingAssetFiles(record.images, this.assetsDir).length) missingImageCount += 1;
    }
    const meta = await this.readMeta<{ bookTitle?: string; archivedAt?: string; latestAt?: number }>({});
    return {
      bookTitle: meta.bookTitle,
      profile: source?.profile,
      itemCount: rows.length,
      withComments,
      failedCount,
      missingImageCount,
      imageCount,
      imageBytes: assets.bytes,
      topics: [...topicCount.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      kinds,
      lastUpdated: source?.updatedAt ?? meta.latestAt,
      hasStore: rows.length > 0,
    };
  }

  /** 目录里是否已经有内容（用于「重新排版」判断）。 */
  async hasItems(): Promise<boolean> {
    const names = await listDir(this.itemsDir, '.json');
    return names.length > 0;
  }
}

function toRow(record: ItemRecord): DataItemRow {
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    topic: record.topic,
    voteup: record.voteup || 0,
    commentCount: record.commentCount || 0,
    commentsKept: record.commentsKept ?? record.comments?.length ?? 0,
    createdAt: record.createdAt || 0,
    bodyLength: (record.bodyMd ?? '').length,
    url: record.url,
    images: record.images?.length ?? 0,
    failed: isFailedItem(record),
  };
}

/** 按条目 id 建立昵称映射，用于目录与章节排序。 */
export function indexById(items: ItemRecord[]): Map<string, ItemRecord> {
  const map = new Map<string, ItemRecord>();
  for (const item of items) map.set(String(item.id), item);
  return map;
}

/** 内容摘要（用于待分类清单预览）。 */
export function itemExcerpt(item: ItemRecord, limit = 200): string {
  return plainText(item.bodyMd ?? '', limit);
}

/** 新建一条空白条目记录（引擎回填）。 */
export function blankItem(kind: ItemKind, id: string): ItemRecord {
  return {
    id: String(id),
    kind,
    title: '',
    url: '',
    author: '',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd: '',
    images: [],
    fetchedAt: Date.now(),
  };
}

export function newBuildId(): string {
  return newId('build');
}

/** 把任意写法（主页链接 / url_token / 昵称）归一成可比较的 key。 */
export function normalizeTargetKey(raw: string): string {
  return (raw ?? '')
    .trim()
    .replace(/^https?:\/\/(?:www\.)?zhihu\.com\/column\//i, '')
    .replace(/^https?:\/\/zhuanlan\.zhihu\.com\/column\//i, '')
    .replace(/^https?:\/\/(?:www\.)?zhihu\.com\/(?:people|org)\//i, '')
    .replace(/^https?:\/\/zhuanlan\.zhihu\.com\//i, '')
    .replace(/^https?:\/\/(?:www\.)?xueqiu\.com\/u\//i, '')
    .split(/[/?#]/)[0]
    .trim()
    .toLowerCase();
}

export interface FindWorkspaceOptions {
  /**
   * 目标对不上时，是否退回「输出目录里只有一个文集就用它」。
   *
   * 数据浏览 / 离线重排需要这条兜底（用户写了个昵称也该能跑）；
   * 「打开目录」不需要——那会把别人的书打开，看着像 bug。
   */
  fallbackSingle?: boolean;
  /** 只找该来源的文集：默认 authored；赞同任务不能误用原创文集。 */
  source?: ContentSource;
  /** 引擎包隔离：同作者不同引擎各是一本书。 */
  packId?: string;
}

/**
 * 在输出目录里按 target 找已有文集（离线重排 / 数据浏览都靠它）。
 *
 * 匹配放宽到「token / 昵称 / 目录名 / 原始目标」四种写法，并且：
 * 只有一个文集时直接返回它——用户点「重新排版」时不该因为写了个昵称就报错。
 */
export async function findWorkspaceByTarget(
  outputDir: string,
  target: string,
  options: FindWorkspaceOptions = {},
): Promise<WorkspaceStore | null> {
  const key = normalizeTargetKey(target);
  const wantedSource: ContentSource = options.source === 'liked' ? 'liked' : 'authored';
  const matches: WorkspaceStore[] = [];
  const candidates: WorkspaceStore[] = [];
  let entries: string[] = [];
  try {
    entries = await fsp.readdir(outputDir);
  } catch {
    return null;
  }
  for (const name of entries.sort()) {
    const root = path.join(outputDir, name);
    try {
      const stat = await fsp.stat(root);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }
    const store = new WorkspaceStore(root);
    const source = await store.readSource();
    if (!source) continue;
    // 旧 source.json 没有 source 字段：一律视为作者原创。
    if ((source.source === 'liked' ? 'liked' : 'authored') !== wantedSource) continue;
    if (options.packId && source.packId && source.packId !== options.packId) continue;
    candidates.push(store);
    const keys = [
      normalizeTargetKey(source.target ?? ''),
      normalizeTargetKey(source.token ?? ''),
      normalizeTargetKey(source.profile?.screenName ?? ''),
      normalizeTargetKey(name),
    ].filter(Boolean);
    // 兼容「昵称-id」目录名：用户只填昵称或只填 id 时也能对上。
    const dashed = name.match(/^(.*)-([^-]+)$/);
    if (dashed) {
      keys.push(normalizeTargetKey(dashed[1]!), normalizeTargetKey(dashed[2]!));
    }
    if (key && keys.includes(key)) matches.push(store);
  }
  if (matches.length) return matches[0] as WorkspaceStore;
  if (options.fallbackSingle === false) return null;
  return candidates.length === 1 ? (candidates[0] as WorkspaceStore) : null;
}

/** 把引擎返回的评论树做一次防御性清洗：去掉空节点，限制层数。 */
export function sanitizeComments(nodes: CommentNode[] | undefined, depth = 0): CommentNode[] {
  if (!nodes || depth > 3) return [];
  const out: CommentNode[] = [];
  for (const node of nodes) {
    if (!node) continue;
    out.push({
      id: String(node.id ?? ''),
      author: node.author || '匿名用户',
      authorToken: node.authorToken,
      authorBadge: node.authorBadge,
      voteup: Number(node.voteup ?? 0) || 0,
      time: node.time ?? '',
      text: node.text ?? '',
      isAuthor: Boolean(node.isAuthor),
      isPinned: Boolean(node.isPinned),
      isCollapsed: Boolean(node.isCollapsed),
      replyTotal: Number(node.replyTotal ?? 0) || 0,
      replies: sanitizeComments(node.replies, depth + 1),
    });
  }
  return out;
}
