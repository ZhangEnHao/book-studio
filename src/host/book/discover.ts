/**
 * 新词发现：从标题里用纯统计（PMI + 边界熵）发现反复出现的领域词。
 *
 * 旧实现按 n-gram 词频排序，实测会吐出「一条 / 不能 / 还有 / 越来越」这类
 * 高频转折字碎片；现在只以标题为证据，要求词内共现强、左右邻字自由。
 * 自动结果只作为候选写入 `_discovered_topics.json`，**不直接进入目录**，
 * 只有人工确认表 `_discovered_topics_manual.json` 才允许创建正式主题。
 */
import type { ItemRecord } from '../../shared/contracts.js';
import { discoverTitleTerms } from './terms.js';

export interface DiscoverOptions {
  /** 至少多少篇出现才成主题，默认 4。 */
  minDocs?: number;
  /** 兼容旧字段：标题-only 发现不再单独要求正文标题双门槛，但保留以兼容调用方。 */
  minTitleDocs?: number;
  /** 最多返回多少个主题，默认 6。 */
  maxTopics?: number;
  /** 兼容旧字段：新算法内部固定 2–6 字。 */
  ngramMin?: number;
  ngramMax?: number;
  /** 兼容旧字段：新算法只看标题，不读正文。 */
  bodyLimit?: number;
  /** 已知词（规则主题关键词）：它们不再作为新主题出现。 */
  knownWords?: string[];
}

export interface DiscoveredTopic {
  name: string;
  items: string[];
  score: number;
}

/** 从条目里发现可成章的领域词。返回的主题名是 2–6 字词，items 是命中的条目 id。 */
export function discoverWords(items: ItemRecord[], options: DiscoverOptions = {}): DiscoveredTopic[] {
  return discoverTitleTerms(items, {
    minDocs: options.minDocs,
    maxTerms: options.maxTopics,
    knownWords: options.knownWords,
  }).map(({ name, items: hitIds, score }) => ({ name, items: hitIds, score }));
}

/** 发现层签名：改变参数就需要重算旧缓存。 */
export function discoverySignature(options: DiscoverOptions = {}): string {
  return JSON.stringify({
    discovery: 5,
    minDocs: options.minDocs ?? 4,
    minTitleDocs: options.minTitleDocs ?? 2,
    maxTopics: options.maxTopics ?? 6,
    ngramMin: options.ngramMin ?? 2,
    ngramMax: options.ngramMax ?? 6,
    bodyLimit: options.bodyLimit ?? 3000,
  });
}
