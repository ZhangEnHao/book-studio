/**
 * 新词发现：从「其他」里的文章提取反复出现的内容词，生成单词主题。
 *
 * 纯 JS 实现（n-gram + TF-IDF 思路），不依赖分词库、模型或网络。
 * 只给「规则没覆盖」的文章兜底：一个词至少在 minDocs 篇里出现才成主题。
 */
import type { ItemRecord } from '../../shared/contracts.js';
import { plainText } from '../util/text.js';

export interface DiscoverOptions {
  /** 至少多少篇出现才成主题，默认 3。 */
  minDocs?: number;
  /** 最多返回多少个主题，默认 12。 */
  maxTopics?: number;
  /** n-gram 最小长度，默认 2。 */
  ngramMin?: number;
  /** n-gram 最大长度，默认 4。 */
  ngramMax?: number;
  /** 正文最多看多少字，默认 3000。 */
  bodyLimit?: number;
  /** 已知词（规则主题关键词）：它们不再作为新主题出现。 */
  knownWords?: string[];
}

export interface DiscoveredTopic {
  name: string;
  items: string[];
  score: number;
}

/** 虚词、平台词、泛指词：它们不可能是主题。 */
const STOPWORDS = new Set([
  '我们', '你们', '他们', '咱们', '自己', '大家', '别人', '人家', '什么', '怎么', '为什么',
  '这个', '那个', '这些', '那些', '因为', '所以', '但是', '如果', '虽然', '而且', '然后',
  '就是', '不是', '还是', '这样', '那样', '可以', '应该', '已经', '可能', '觉得', '认为',
  '知道', '看到', '来说', '来看', '而言', '问题', '事情', '东西', '样子', '时候', '现在',
  '以后', '之前', '之后', '一个', '一种', '一些', '很多', '非常', '特别', '真的', '其实',
  '回答', '文章', '作者', '知乎', '回答者', '提问', '题目', '评论', '点赞', '关注', '收藏',
  '是否', '有没有', '如何', '哪些', '哪个', '多少', '为什么', '怎么办', '怎样', '为啥',
]);

const RUN = /[\u4e00-\u9fa5a-z0-9]+/gi;

interface Gram {
  word: string;
  /** 在词边界（空格/标点/串首串尾）出现，说明更像完整词而不是碎片。 */
  standalone: boolean;
}

function ngrams(text: string, min: number, max: number): Gram[] {
  const out: Gram[] = [];
  for (const match of text.toLowerCase().match(RUN) ?? []) {
    const run = match;
    for (let size = min; size <= max; size += 1) {
      for (let i = 0; i + size <= run.length; i += 1) {
        out.push({
          word: run.slice(i, i + size),
          standalone: i === 0 && i + size === run.length,
        });
      }
    }
  }
  return out;
}

function itemText(item: ItemRecord, bodyLimit: number): { title: string; body: string } {
  return {
    title: (item.title ?? '').toLowerCase(),
    body: plainText(item.bodyMd ?? '', bodyLimit).toLowerCase(),
  };
}

/**
 * 从条目里发现反复出现的词。
 *
 * 返回的主题名是一个 2–4 字词，items 是命中的条目 id（按输入顺序）。
 */
export function discoverWords(items: ItemRecord[], options: DiscoverOptions = {}): DiscoveredTopic[] {
  const minDocs = options.minDocs ?? 3;
  const maxTopics = options.maxTopics ?? 12;
  const ngramMin = options.ngramMin ?? 2;
  const ngramMax = options.ngramMax ?? 4;
  const bodyLimit = options.bodyLimit ?? 3000;
  const known = new Set((options.knownWords ?? []).map((word) => word.toLowerCase()));

  if (items.length < minDocs) return [];

  // 每个候选词：df（出现篇数）与 tf（总次数）；标题命中额外加权。
  const docs = new Map<string, Map<string, number>>();
  const totalTf = new Map<string, number>();
  const standaloneTf = new Map<string, number>();
  for (const item of items) {
    const { title, body } = itemText(item, bodyLimit);
    const counts = new Map<string, number>();
    for (const gram of ngrams(title, ngramMin, ngramMax)) {
      counts.set(gram.word, (counts.get(gram.word) ?? 0) + 2); // 标题定调，权重更高
      if (gram.standalone) standaloneTf.set(gram.word, (standaloneTf.get(gram.word) ?? 0) + 2);
    }
    for (const gram of ngrams(body, ngramMin, ngramMax)) {
      counts.set(gram.word, (counts.get(gram.word) ?? 0) + 1);
      if (gram.standalone) standaloneTf.set(gram.word, (standaloneTf.get(gram.word) ?? 0) + 1);
    }
    for (const [word, tf] of counts) {
      if (STOPWORDS.has(word) || known.has(word)) continue;
      const doc = docs.get(word) ?? new Map<string, number>();
      doc.set(String(item.id), tf);
      docs.set(word, doc);
      totalTf.set(word, (totalTf.get(word) ?? 0) + tf);
    }
  }

  const candidates = [...docs.entries()]
    .map(([name, doc]) => ({
      name,
      doc,
      df: doc.size,
      tf: totalTf.get(name) ?? 0,
      standalone: standaloneTf.get(name) ?? 0,
      score: doc.size * Math.log1p(totalTf.get(name) ?? 0),
    }))
    .filter((entry) => entry.df >= minDocs);

  // 长短词重叠：短词已覆盖同样文章时，丢掉更长的派生词（考研 / 考研党）。
  const kept = candidates.filter((entry) => {
    // 反向：短词只是碎片（没有独立出现）时，丢掉短词，保留完整词（黑社 / 黑社会）。
    if (entry.standalone === 0 && candidates.some((other) => {
      return other !== entry && other.name.includes(entry.name) && other.name.length > entry.name.length && other.standalone > 0;
    })) return false;
    return !candidates.some((other) => {
      if (other === entry || other.name.length >= entry.name.length) return false;
      if (!entry.name.includes(other.name)) return false;
      // 短词只是碎片时，不能反过来把完整词丢掉（黑社 / 黑社会）。
      if (other.standalone === 0 && entry.standalone > 0) return false;
      return other.df >= entry.df - 1;
    });
  });

  kept.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name));
  return kept.slice(0, maxTopics).map((entry) => ({
    name: entry.name,
    items: items.filter((item) => entry.doc.has(String(item.id))).map((item) => String(item.id)),
    score: Number(entry.score.toFixed(2)),
  }));
}

/** 发现层签名：改变参数就需要重算旧缓存。 */
export function discoverySignature(options: DiscoverOptions = {}): string {
  return JSON.stringify({
    discovery: 1,
    minDocs: options.minDocs ?? 3,
    maxTopics: options.maxTopics ?? 12,
    ngramMin: options.ngramMin ?? 2,
    ngramMax: options.ngramMax ?? 4,
    bodyLimit: options.bodyLimit ?? 3000,
  });
}
