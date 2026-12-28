/**
 * 自动分卷：单本书条目太多时按主题顺序切卷（对应 zhihuhelp 的「自动分卷」）。
 * 单卷时产物直接落在书籍根目录，多卷时每卷一个 `第N卷/` 子目录，阅读与分享都更省事。
 */
import type { ItemRecord } from '../../shared/contracts.js';
import type { TopicDraft } from '../book/classify.js';

export interface VolumePlan {
  index: number;
  count: number;
  topics: TopicDraft[];
  items: ItemRecord[];
  /** 相对书籍根目录的子目录名（单卷为空串）。 */
  dirName: string;
}

export interface EpubVolumePlan extends VolumePlan {
  /** 单篇就超过体积上限、无法再拆开的篇目 id（仅供日志提示，不丢篇）。 */
  oversized: string[];
}

export interface EpubVolumeOptions {
  topics: TopicDraft[];
  itemsById: Map<string, ItemRecord>;
  /** 每篇预计进 EPUB 的字节数（正文 XHTML + 分摊到的图片字节）。 */
  itemBytes: Map<string, number>;
  /** 每卷最大字节数；<=0 不限。 */
  maxBytes?: number;
  /** 每卷最多篇数；<=0 不限（来自任务的「单本最多 N 篇分卷」）。 */
  maxItems?: number;
  /** 单卷固定开销（封面/目录/OPF 等），用来给体积预算留余量。 */
  overheadBytes?: number;
}

const DEFAULT_OVERHEAD_BYTES = 256 * 1024;

/**
 * EPUB 按实际体积分卷：逐主题、逐篇累加估算字节，超预算就开新卷。
 *
 * 与「按篇数分卷」不同，这里算的是真正决定微信读书能否导入的字节数；
 * 图片体积按「首次引用的篇目」分摊，避免跨篇共用同一张图时被重复计算。
 * 单篇自身就超过上限时只能独占一卷（不能把一篇文章劈开），通过 oversized 提示。
 */
export function planEpubVolumes(options: EpubVolumeOptions): EpubVolumePlan[] {
  const { topics, itemsById, itemBytes } = options;
  const overhead = options.overheadBytes ?? DEFAULT_OVERHEAD_BYTES;
  const budget = options.maxBytes && options.maxBytes > 0 ? Math.max(1, options.maxBytes - overhead) : Infinity;
  const maxItems = options.maxItems && options.maxItems > 0 ? options.maxItems : Infinity;
  const allItems = collect(topics, itemsById);

  if (budget === Infinity && maxItems === Infinity) {
    return [{ index: 1, count: 1, topics, items: allItems, dirName: '', oversized: [] }];
  }

  const chunks: Array<{ topics: TopicDraft[]; oversized: string[] }> = [];
  let currentTopics: TopicDraft[] = [];
  let currentBytes = 0;
  let currentItems = 0;
  let oversized: string[] = [];
  /** 每个主题已经在几卷里出现过：0 = 原名，1 =「（续1）」，依此类推。 */
  const topicVolumes = new Map<string, number>();

  const flush = (): void => {
    if (currentItems === 0) return;
    chunks.push({ topics: currentTopics, oversized });
    currentTopics = [];
    currentBytes = 0;
    currentItems = 0;
    oversized = [];
  };

  for (const topic of topics) {
    for (const id of topic.items) {
      const cost = itemBytes.get(id) ?? 0;
      if (currentItems > 0 && (currentBytes + cost > budget || currentItems + 1 > maxItems)) flush();
      let target = currentTopics.find(
        (item) => item.name === topic.name || item.name.startsWith(`${topic.name}（续`),
      );
      if (!target) {
        const seq = topicVolumes.get(topic.name) ?? 0;
        target = { ...topic, name: seq === 0 ? topic.name : `${topic.name}（续${seq}）`, items: [] };
        currentTopics.push(target);
        topicVolumes.set(topic.name, seq + 1);
      }
      target.items.push(id);
      currentBytes += cost;
      currentItems += 1;
      if (cost > budget) {
        oversized.push(id);
        flush();
      }
    }
  }
  flush();

  const count = chunks.length;
  return chunks.map((chunk, index) => ({
    index: index + 1,
    count,
    topics: renumber(chunk.topics),
    items: collect(chunk.topics, itemsById),
    dirName: count > 1 ? `第${index + 1}卷` : '',
    oversized: chunk.oversized,
  }));
}

export function planVolumes(
  topics: TopicDraft[],
  itemsById: Map<string, ItemRecord>,
  limit: number,
): VolumePlan[] {
  const total = topics.reduce((sum, topic) => sum + topic.items.length, 0);
  if (!limit || limit <= 0 || total <= limit || topics.length === 0) {
    return [
      {
        index: 1,
        count: 1,
        topics,
        items: collect(topics, itemsById),
        dirName: '',
      },
    ];
  }

  const volumeTopics: TopicDraft[][] = [];
  let current: TopicDraft[] = [];
  let currentCount = 0;
  let splitIndex = 0;

  const flush = (): void => {
    if (current.length) volumeTopics.push(current);
    current = [];
    currentCount = 0;
  };

  for (const topic of topics) {
    if (topic.items.length > limit) {
      // 单个主题就超限：拆成「主题（续N）」
      flush();
      let chunk = 0;
      for (let offset = 0; offset < topic.items.length; offset += limit) {
        chunk += 1;
        splitIndex += 1;
        const slice = topic.items.slice(offset, offset + limit);
        volumeTopics.push([
          {
            name: chunk === 1 ? topic.name : `${topic.name}（续${chunk}）`,
            dir: `${topic.dir}-${String(splitIndex).padStart(2, '0')}`,
            items: slice,
            kind: topic.kind,
          },
        ]);
      }
      continue;
    }
    if (currentCount + topic.items.length > limit) flush();
    current.push(topic);
    currentCount += topic.items.length;
  }
  flush();

  const count = volumeTopics.length;
  return volumeTopics.map((volumeTopicList, index) => ({
    index: index + 1,
    count,
    topics: renumber(volumeTopicList),
    items: collect(volumeTopicList, itemsById),
    dirName: `第${index + 1}卷`,
  }));
}

function renumber(topics: TopicDraft[]): TopicDraft[] {
  return topics.map((topic, index) => {
    const bare = topic.dir.includes('_') ? topic.dir.split('_').slice(1).join('_') : topic.dir;
    return { ...topic, dir: `${String(index + 1).padStart(2, '0')}_${bare}` };
  });
}

function collect(topics: TopicDraft[], itemsById: Map<string, ItemRecord>): ItemRecord[] {
  const out: ItemRecord[] = [];
  const seen = new Set<string>();
  for (const topic of topics) {
    for (const id of topic.items) {
      if (seen.has(id)) continue;
      seen.add(id);
      const item = itemsById.get(id);
      if (item) out.push(item);
    }
  }
  return out;
}
