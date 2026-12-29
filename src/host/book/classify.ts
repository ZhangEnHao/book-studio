/**
 * 主题分类（规则式，**不依赖大模型**）。
 *
 * 规则就是项目自带的 `rules/classify-rules.json`：主题名 + 关键词 + 权重 + 强信号词。
 * 它是本项目的一个数据文件（能改、能评审、能测），不是某次模型输出的产物；
 * 某本书想用自己的规则，就把它放到那本书目录的 `_classify_rules.json` 里覆盖。
 *
 * 判定顺序：系列识别 → 标题句式 → 标题关键词为主、正文关键词为辅打分 → 低于门槛归「其他」。
 * 也可以用分类表（`_taxonomy.json`）整本接管分类，未被覆盖的仍按规则补齐。
 */
import fs from 'node:fs';
import path from 'node:path';

import type { ItemRecord } from '../../shared/contracts.js';
import { PROJECT_ROOT } from '../config.js';
import { countOccurrences, plainText } from '../util/text.js';
import { discoverWords, type DiscoverOptions } from './discover.js';
import { KeywordMatcher } from './matcher.js';
import { orderSeriesItems, planSeries } from './series.js';

export const OTHER_TOPIC = '其他';
/** 分类算法版本：2=支持「之第N部 / 第N部」；3=系列目录名不再带「系列专题」前缀；4=单词主题 + 新词发现兜底；5=平台/写作分层 + 发现层标题准入；6=自动发现仅候选、人工表才建主题；7=语料 IDF 加权；8=标题句式规则 + 置信度门槛；9=标题专属词 + 正文降权/饱和计数；10=知乎专栏归属成组 + 篇章叙述顺序（含缺号篇章的唯一补全）；11=知乎专栏按专栏名一律成类，不限同一专栏的篇数；12=编号前缀连载（主干+序号）成组并支持「的」/空格归一；13=两段式领域闸口：标题句式仍全局优先，关键词打分按领域限制候选主题；14=括号编号连载（主干（N）：副标题）成组；15=无专栏文章按同标题主干并入已知专栏；16=ASCII 词按词边界匹配（通识词表扩容到 29 个主题）；17=按天/周/期计数的连载（主干（第 N 天）·副标题）成组，同名无序号篇当引子排最前；18=尾部「第N<量词>」不限量词（更/季/讲/夜…），问句不算；19=兜底主题「评价」：规则判不出来且标题是「如何评价/如何看待」时归它；20=规则可声明公司词表，标题命中的上市公司按公司名单独成章（达到最少篇数时）。 */
export const CLASSIFIER_VERSION = 20;
/** 归入具体主题所需的最低分（规则文件里的 `minScore` 才是权威值，这里只作默认）。 */
export const MIN_SCORE = 3;

/** 每本书可选的规则覆盖文件（放在该书目录下）。 */
export const RULES_OVERRIDE_FILE = '_classify_rules.json';

/**
 * 分类规则来自项目自带的 `rules/classify-rules.json`（也可被工作区里的同名文件覆盖）。
 *
 * 这样「分类规则」是本项目的一项功能而不是某次模型输出：它是仓库里的一个数据文件，
 * 能改、能评审、能测试，改完立刻生效，不需要训练、不需要联网、不调用任何大模型。
 */
export interface ClassifyRules {
  version: number;
  description?: string;
  minScore: number;
  /** Top1 与 Top2 的最小分差；小于它时归「其他」，避免勉强归类。 */
  minMargin?: number;
  titleWeight: number;
  bodyLimit: number;
  /** 正文命中相对标题的权重倍数（默认 1；小于 1 表示标题优先）。 */
  bodyWeight?: number;
  /** 正文里同一个词最多计几次（默认 5；长回答反复提同一个词不该无限加分）。 */
  bodyKeywordCap?: number;
  /** 标题里没有任何主题信号、只靠正文时，正文得分要达到这个门槛（默认 0=不额外设限）。 */
  bodyOnlyMinScore?: number;
  strongKeywords: string[];
  /** 标题句式规则：命中后优先于关键词打分，适合“如何评价作品”这类明确问法。 */
  titlePatterns?: Array<{ topic: string; match: string; priority?: number }>;
  /** 两段式领域闸口：标题命中某领域后，只在列出的主题里做关键词打分；句式规则仍全局优先。 */
  domains?: Array<{ domain: string; match: string; topics: string[] }>;
  /**
   * 兜底主题：规则判不出来（本该归「其他」）时，标题命中 `match` 就归到 `topic`。
   * 用于「如何评价某人/某事」这类**没有领域词**的看法题——它们是形式题，不是领域题。
   * 只在没有别的主题能判时生效：`如何评价这部电影` 仍归影视，`如何看待新能源汽车` 仍归汽车。
   */
  fallback?: { topic: string; match: string };
  /**
   * keywords 同时用于标题与正文；titleOnly 只用于标题。
   * 像「学习」「孩子」「关注」这类词放在正文里到处都是，只适合判断标题主题。
   */
  topics: Array<{ name: string; keywords: string[]; titleOnly?: string[] }>;
  /**
   * 上市公司归属：标题命中公司名或别名时，按公司名单独成章（内容自带归属，优先于主题规则）。
   * 由引擎包词表声明，适用于任意作者；只有达到 `companyMinDocs` 篇才真正成章，
   * 否则该篇仍按主题规则归类，避免一稿一章。
   */
  companyTopics?: Array<{ name: string; aliases?: string[] }>;
  /** 上市公司单独成章所需的最少篇数（默认 2）。 */
  companyMinDocs?: number;
  /** 可选的章节呈现顺序（精确主题名，依次靠前）；「其他」始终垫底。 */
  topicOrder?: string[];
}

const RULES_FILE = 'classify-rules.json';
const RULES_DIRS = [
  path.join(PROJECT_ROOT, 'rules'),
  path.join(PROJECT_ROOT, 'dist', 'rules'),
];

let cachedRules: ClassifyRules | null = null;
let cachedOverrideStamp = '';

function fileStamp(file: string | undefined): string {
  if (!file) return '';
  try {
    return `${file}|${fs.statSync(file).mtimeMs}`;
  } catch {
    return `${file}|missing`;
  }
}

function readRulesFile(file: string): ClassifyRules | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as ClassifyRules;
    if (!Array.isArray(parsed?.topics) || !parsed.topics.length) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 取当前生效的分类规则。
 *
 * `overridePath` 是工作区里的覆盖文件（`<书目录>/_classify_rules.json`）：
 * 某本书想用自己的分类规则，就在那本书目录里放一份，优先级高于项目自带规则。
 */
export function loadClassifyRules(overridePath?: string): ClassifyRules {
  const stamp = [overridePath && fileStamp(overridePath), ...RULES_DIRS.map(fileStamp)]
    .filter(Boolean)
    .join(';');
  if (cachedRules && cachedOverrideStamp === stamp) return cachedRules;

  let rules: ClassifyRules | null = null;
  if (overridePath) rules = readRulesFile(overridePath);
  if (!rules) {
    for (const dir of RULES_DIRS) {
      rules = readRulesFile(path.join(dir, RULES_FILE));
      if (rules) break;
    }
  }
  if (!rules) {
    // 规则文件缺失时的兜底：宁可少分类，也不让整轮任务失败
    rules = { version: 1, minScore: 3, titleWeight: 4, bodyLimit: 6000, strongKeywords: [], topics: [] };
    loggerWarnOnce('分类规则文件缺失，已退化为「全部归其他」：rules/classify-rules.json');
  }
  cachedRules = rules;
  cachedOverrideStamp = stamp;
  return rules;
}

/** 分类签名：算法版本 + 规则内容。用于判断旧缓存是否还能复用。 */
export function classifySignature(rules: ClassifyRules): string {
  return JSON.stringify({
    classifier: CLASSIFIER_VERSION,
    rulesVersion: rules.version,
    minScore: rules.minScore,
    minMargin: rules.minMargin ?? 0,
    titleWeight: rules.titleWeight,
    bodyLimit: rules.bodyLimit,
    bodyWeight: rules.bodyWeight ?? 1,
    bodyKeywordCap: rules.bodyKeywordCap ?? 5,
    bodyOnlyMinScore: rules.bodyOnlyMinScore ?? 0,
    strongKeywords: rules.strongKeywords,
    titlePatterns: rules.titlePatterns ?? [],
    domains: rules.domains ?? [],
    fallback: rules.fallback ?? null,
    topics: rules.topics.map(({ name, keywords, titleOnly }) => [name, keywords, titleOnly ?? []]),
    companyTopics: rules.companyTopics ?? [],
    companyMinDocs: rules.companyMinDocs ?? 2,
  });
}

let warned = false;
function loggerWarnOnce(message: string): void {
  if (warned) return;
  warned = true;
  console.warn(`[classify] ${message}`);
}

/** 清掉缓存（改了规则文件或换了工作区时调用，测试里也用得上）。 */
export function resetClassifyRules(): void {
  cachedRules = null;
  cachedOverrideStamp = '';
}

/**
 * 分类规则的解析顺序：书目录覆盖 > 引擎包领域规则 > 项目全局规则。
 *
 * 引擎包通过 `pack.json` 的 `classifyRules` 提供面向本平台的通用领域词表
 * （例如雪球的投资角度），宿主不需要写站点名或站点专属分支；
 * 路径必须留在包目录内，防止清单被改动时越界读取。
 */
export function resolveClassifyRulesPath(
  pack: { dir?: string; classifyRules?: string } | undefined,
  bookOverridePath?: string,
): string | undefined {
  if (bookOverridePath) return bookOverridePath;
  const rel = pack?.classifyRules?.trim();
  if (!rel || !pack?.dir || path.isAbsolute(rel)) return undefined;
  const root = path.resolve(pack.dir);
  const resolved = path.resolve(root, rel);
  return resolved.startsWith(root + path.sep) ? resolved : undefined;
}

const ASCII_WORD = /^[a-z0-9]+$/i;
const ALNUM = /[a-z0-9]/i;

/**
 * 关键词命中次数。纯 ASCII 词（ai / hr / 5g / gdp）要求词边界：
 * 否则「ai」会命中「said」「email」，「hr」会命中「three」。
 * 中文没有词边界，保持子串匹配。
 */
function countKeyword(text: string, word: string): number {
  if (!text || !word) return 0;
  if (!ASCII_WORD.test(word)) return countOccurrences(text, word);
  const haystack = text.toLowerCase();
  const needle = word.toLowerCase();
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    const before = index > 0 ? haystack[index - 1] : '';
    const after = haystack[index + needle.length] ?? '';
    if (!ALNUM.test(before) && !ALNUM.test(after)) count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function hits(text: string, keywords: string[], cap?: number, perWordCap = 5): number {
  if (!text) return 0;
  let total = 0;
  let raw = 0;
  for (const word of keywords) {
    if (!word) continue;
    const count = Math.min(countKeyword(text, word), perWordCap);
    if (!count) continue;
    raw += count;
    total += count;
    if (cap && raw >= cap) break;
  }
  return total;
}

function strongHits(text: string, strong: string[]): number {
  if (!text || !strong.length) return 0;
  let total = 0;
  for (const word of strong) {
    if (countKeyword(text, word)) total += 1;
  }
  return total;
}

/** 公司上下文词：短别名不在句首时，需要这些词才认定是讲这家公司。 */
const COMPANY_CONTEXT = /公司|股份|集团|股票|股价|股民|年报|季报|中报|财报|业绩|市值|估值|分红|公告|调研|董事长|股东|减持|回购|造假|上市|破产|营收|利润|现金流|资产|负债|业务|券商|基金/;
/** 标题首个分隔符前的主干（用于判断短别名是否是标题主语）。 */
const TITLE_HEAD = /[：:，,。.、；;（(\s\-—|]/;

/** 短别名（如「茅台」「腾讯」）只有在某个标题分句开头，或带公司上下文时才算公司归属。 */
function shortAliasIsSubject(title: string, alias: string): boolean {
  const clauses = title.split(TITLE_HEAD).map((part) => part.trim()).filter(Boolean);
  if (clauses.some((clause) => clause.startsWith(alias))) return true;
  return clauses.some((clause) =>
    clause.includes(alias) && COMPANY_CONTEXT.test(title) && !/几十只|与|和|等/.test(clause),
  );
}

/**
 * 标题里的上市公司归属：命中公司名或别名时取最长匹配，避免「海螺」抢「海螺水泥」、
 * 「中国石化」被更短的别名抢走。纯 ASCII 名称按词边界匹配。
 * 短别名额外要求它是标题主语，防止「市场涌现几十只茅台与腾讯」把文章塞进「贵州茅台」章。
 */
function companyTopicFor(title: string, rules: ClassifyRules): string | null {
  const companies = rules.companyTopics;
  if (!companies?.length || !title) return null;
  let best: { name: string; length: number } | null = null;
  for (const company of companies) {
    if (!company?.name) continue;
    for (const alias of [company.name, ...(company.aliases ?? [])]) {
      if (!alias || countKeyword(title, alias) <= 0) continue;
      if (alias.length < 3 && !shortAliasIsSubject(title, alias)) continue;
      if (!best || alias.length > best.length) best = { name: company.name, length: alias.length };
    }
  }
  return best?.name ?? null;
}

/** 统计标题里命中各上市公司的篇数，达到门槛的公司才单独成章。 */
function eligibleCompanyTopics(items: ItemRecord[], rules: ClassifyRules): Set<string> {
  const minDocs = rules.companyMinDocs ?? 2;
  const counts = new Map<string, number>();
  for (const item of items) {
    const name = companyTopicFor(item.title ?? '', rules);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, count]) => count >= minDocs).map(([name]) => name));
}

/** 标题句式规则：命中后直接定主题，优先级高于关键词和语料 IDF。 */
function matchTitlePattern(title: string, rules: ClassifyRules): string | null {
  const patterns = [...(rules.titlePatterns ?? [])].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const known = new Set(rules.topics.map((topic) => topic.name));
  for (const pattern of patterns) {
    if (!pattern?.match || !known.has(pattern.topic)) continue;
    try {
      if (new RegExp(pattern.match, 'i').test(title ?? '')) return pattern.topic;
    } catch {
      // 规则里的坏正则不能让整轮任务失败，跳过即可。
    }
  }
  return null;
}

/** 语料级 IDF：一个词出现在越多文章里，区分度越低。 */
interface CorpusStats {
  idf: Map<string, number>;
  /** 全部规则词的单遍匹配器，标题与正文各扫一遍即可取得所有词的出现次数。 */
  matcher: KeywordMatcher;
}

function buildCorpusStats(items: ItemRecord[], rules: ClassifyRules): CorpusStats {
  const words = new Set<string>();
  for (const topic of rules.topics) {
    for (const word of [...(topic.keywords ?? []), ...(topic.titleOnly ?? [])]) if (word) words.add(word);
  }
  for (const word of rules.strongKeywords ?? []) if (word) words.add(word);

  const matcher = new KeywordMatcher(words);
  const total = items.length || 1;
  const df = new Map<string, number>();
  for (const word of words) df.set(word, 0);
  for (const item of items) {
    const text = `${item.title ?? ''} ${plainText(item.bodyMd ?? '', rules.bodyLimit || 6000)}`;
    for (const word of matcher.counts(text).keys()) df.set(word, (df.get(word) ?? 0) + 1);
  }

  const idf = new Map<string, number>();
  for (const word of words) {
    const seen = df.get(word) ?? 0;
    // 出现在所有文章里的词仍有 0.75 的低权重；越少见权重越高。
    // 下限不能太低，否则单篇新文章里的明确标题词会被 minScore 误杀。
    idf.set(word, Math.log((total + 1) / (seen + 1)) + 0.75);
  }
  return { idf, matcher };
}

function weightedHits(
  text: string,
  keywords: string[],
  idf: Map<string, number>,
  cap?: number,
  perWordCap = 5,
): number {
  if (!text) return 0;
  let total = 0;
  let raw = 0;
  for (const word of keywords) {
    if (!word) continue;
    const count = countKeyword(text, word);
    if (!count) continue;
    const limited = Math.min(count, perWordCap);
    total += limited * (idf.get(word) ?? 1);
    raw += limited;
    if (cap && raw >= cap) break;
  }
  return total;
}

/** 与 weightedHits 完全同序同上限，只是次数来自单遍匹配结果。 */
function weightedHitsFromCounts(
  counts: Map<string, number>,
  keywords: string[],
  idf: Map<string, number>,
  cap?: number,
  perWordCap = 5,
): number {
  let total = 0;
  let raw = 0;
  for (const word of keywords) {
    if (!word) continue;
    const count = counts.get(word.toLowerCase()) ?? 0;
    if (!count) continue;
    const limited = Math.min(count, perWordCap);
    total += limited * (idf.get(word) ?? 1);
    raw += limited;
    if (cap && raw >= cap) break;
  }
  return total;
}

interface TopicEvidence {
  /** 标题关键词（含标题专属词）+ 强信号加权。 */
  title: number;
  /** 正文关键词，已乘正文权重。 */
  body: number;
  total: number;
}

/** 语料版打分：每个关键词乘以它在当前语料里的 IDF，并把标题/正文证据分开记下。 */
function evidenceInCorpus(title: string, body: string, rules: ClassifyRules, stats: CorpusStats): Record<string, TopicEvidence> {
  const scores: Record<string, TopicEvidence> = {};
  const head = title ?? '';
  const tail = (body ?? '').slice(0, rules.bodyLimit || 6000);
  const headCounts = stats.matcher.counts(head);
  const tailCounts = stats.matcher.counts(tail);
  const strong = rules.strongKeywords ?? [];
  const bodyWeight = rules.bodyWeight ?? 1;
  const bodyKeywordCap = rules.bodyKeywordCap ?? 5;
  for (const topic of rules.topics) {
    const keywords = topic.keywords ?? [];
    const titleKeywords = [...keywords, ...(topic.titleOnly ?? [])];
    const headScore = weightedHitsFromCounts(headCounts, titleKeywords, stats.idf, 12) * (rules.titleWeight || 4);
    const strongOfTopic = strong.filter((word) => titleKeywords.includes(word));
    const strongBoost = strongOfTopic.length ? weightedHitsFromCounts(headCounts, strongOfTopic, stats.idf, 6) * 2 : 0;
    const bodyScore = weightedHitsFromCounts(tailCounts, keywords, stats.idf, 8, bodyKeywordCap) * bodyWeight;
    const titleScore = headScore + strongBoost;
    scores[topic.name] = { title: titleScore, body: bodyScore, total: titleScore + bodyScore };
  }
  return scores;
}

/**
 * 两段式领域闸口：标题命中某领域时，只在列出的主题里做关键词打分。
 * 闸口里的主题必须都在当前规则里（单本覆盖或测试自定义词表可能只有少数主题，此时忽略闸口）。
 */
function findDomainTopics(title: string, rules: ClassifyRules): Set<string> | undefined {
  const known = new Set(rules.topics.map((topic) => topic.name));
  for (const gate of rules.domains ?? []) {
    if (!gate.topics.every((name) => known.has(name))) continue;
    try {
      if (new RegExp(gate.match, 'i').test(title ?? '')) return new Set(gate.topics);
    } catch {
      // 坏正则不能让整轮任务失败，跳过即可。
    }
  }
  return undefined;
}

/**
 * 兜底主题：规则判不出来时的去处（如「如何评价…」「如何看待…」这类看法题）。
 * 主题必须在词表里；正则写坏了就当没有，不能让整轮分类失败。
 */
function fallbackTopic(title: string, rules: ClassifyRules): string {
  const fallback = rules.fallback;
  if (!fallback?.topic || !fallback.match) return OTHER_TOPIC;
  if (!rules.topics.some((topic) => topic.name === fallback.topic)) return OTHER_TOPIC;
  try {
    return new RegExp(fallback.match, 'i').test(title ?? '') ? fallback.topic : OTHER_TOPIC;
  } catch {
    return OTHER_TOPIC;
  }
}

function classifyTextInCorpus(
  title: string,
  body: string,
  minScore: number | undefined,
  rules: ClassifyRules,
  stats: CorpusStats,
  allowed?: Set<string>,
): [string, number] {
  const evidence = evidenceInCorpus(title, body, rules, stats);
  const floor = minScore ?? rules.minScore ?? 3;
  let bestName = OTHER_TOPIC;
  let bestScore = 0;
  let secondScore = 0;
  let bestTitle = 0;
  for (const topic of rules.topics) {
    if (allowed && !allowed.has(topic.name)) continue;
    const hit = evidence[topic.name] ?? { title: 0, body: 0, total: 0 };
    const score = hit.total;
    if (score > bestScore) {
      secondScore = bestScore;
      bestName = topic.name;
      bestScore = score;
      bestTitle = hit.title;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  if (bestScore <= 0 || bestScore < floor) return [fallbackTopic(title, rules), bestScore];
  // 标题完全没命中任何主题词时，正文必须给出足够强的证据；否则长回答里的顺带提及会把整篇带走。
  if (bestTitle <= 0 && bestScore < (rules.bodyOnlyMinScore ?? 0)) return [fallbackTopic(title, rules), bestScore];
  if ((rules.minMargin ?? 0) > 0 && bestScore - secondScore < (rules.minMargin ?? 0)) {
    return [fallbackTopic(title, rules), bestScore];
  }
  return [bestName, bestScore];
}

function evidenceRaw(title: string, body: string, rules: ClassifyRules): Record<string, TopicEvidence> {
  const evidence: Record<string, TopicEvidence> = {};
  const head = title ?? '';
  const tail = (body ?? '').slice(0, rules.bodyLimit || 6000);
  const strong = rules.strongKeywords ?? [];
  const bodyWeight = rules.bodyWeight ?? 1;
  const bodyKeywordCap = rules.bodyKeywordCap ?? 5;
  for (const topic of rules.topics) {
    const keywords = topic.keywords ?? [];
    const titleKeywords = [...keywords, ...(topic.titleOnly ?? [])];
    const headHits = hits(head, titleKeywords, 12);
    const strongOfTopic = strong.filter((word) => titleKeywords.includes(word));
    const strongBoost = strongOfTopic.length ? hits(head, strongOfTopic, 6) * 2 : 0;
    const titleScore = headHits * (rules.titleWeight || 4) + strongBoost;
    const bodyScore = hits(tail, keywords, 8, bodyKeywordCap) * bodyWeight;
    evidence[topic.name] = { title: titleScore, body: bodyScore, total: titleScore + bodyScore };
  }
  return evidence;
}

/** 各主题的得分：标题命中权重更高，强信号词再额外 ×2，正文只取前 bodyLimit 字。 */
export function angleScores(title: string, body: string, rules: ClassifyRules = loadClassifyRules()): Record<string, number> {
  const evidence = evidenceRaw(title, body, rules);
  return Object.fromEntries(Object.entries(evidence).map(([name, hit]) => [name, hit.total]));
}

/**
 * 返回 [主题名, 分数]。
 *
 * 取得分最高的主题。标题命中是主证据；正文降权且同词饱和计数，避免长回答里顺带
 * 提及的词抢走主题。分数低于 `minScore`、分差不足 `minMargin`，或标题完全零信号
 * 且正文低于 `bodyOnlyMinScore` 时归「其他」——准确优先于硬归类。
 */
export function classifyText(
  title: string,
  body: string,
  minScore?: number,
  rules: ClassifyRules = loadClassifyRules(),
): [string, number] {
  const evidence = evidenceRaw(title, body, rules);
  const floor = minScore ?? rules.minScore ?? 3;
  let bestName = OTHER_TOPIC;
  let bestScore = 0;
  let bestTitle = 0;
  for (const topic of rules.topics) {
    const hit = evidence[topic.name] ?? { title: 0, body: 0, total: 0 };
    const score = hit.total;
    if (score > bestScore) {
      bestName = topic.name;
      bestScore = score;
      bestTitle = hit.title;
    }
  }
  if (bestScore <= 0 || bestScore < floor) return [fallbackTopic(title, rules), bestScore];
  if (bestTitle <= 0 && bestScore < (rules.bodyOnlyMinScore ?? 0)) return [fallbackTopic(title, rules), bestScore];
  return [bestName, bestScore];
}

/** 规则里定义的主题名（按文件里的顺序）。 */
export function topicNames(rules: ClassifyRules = loadClassifyRules()): string[] {
  return rules.topics.map((topic) => topic.name);
}


// ---------------------------------------------------------------- 系列
// 系列识别与叙述顺序的通用规则集中在 series.ts；这里沿用原有导出名，规则升级时缓存签名会失效。
export { cnToInt, detectSeries, normalizeSeriesName, planSeries, orderSeriesItems, seriesMarker } from './series.js';
export type { SeriesPlan, SeriesSeat } from './series.js';

// ---------------------------------------------------------------- 分组
export interface TopicDraft {
  name: string;
  dir: string;
  items: string[];
  kind: 'topic' | 'series';
}

export interface ClassifyResult {
  topics: TopicDraft[];
  /** 每条内容的分主题理由，供界面展示。 */
  assignments: Map<string, { topic: string; score: number; series?: string }>;
  /** 新词发现层产出的主题（词 → 条目 id），供工作区落盘与人工修改。 */
  discovered?: Record<string, string[]>;
}

/** buildTopics 的可选「新词发现」接入参数。 */
export interface ClassifyDiscoverOptions {
  /** 自动从「其他」里发现候选词；只写入发现表，不创建正式主题。 */
  autoDiscover?: boolean;
  /** 用户手改过的发现表（词 → 条目 id）：唯一能创建正式主题的发现表。 */
  discoveredTopics?: Record<string, string[]>;
  /** 传给发现层的参数（最少篇数、最多主题数等）。 */
  discoverOptions?: DiscoverOptions;
}

/**
 * 规则分类（等价于 classify.build_topics）。
 *
 * `rules` 由调用方传入（通常是本书的规则：项目自带 + 可选的工作区覆盖），
 * 不传就用当前生效的那份，方便测试与「改完规则立即重排」。
 */
export function buildTopics(
  items: ItemRecord[],
  minScore?: number,
  rules: ClassifyRules = loadClassifyRules(),
  discovery: ClassifyDiscoverOptions = {},
): ClassifyResult {
  const seriesPlan = planSeries(items);
  const byTopic = new Map<string, string[]>();
  const seriesBucket = new Map<string, string[]>();
  const assignments = new Map<string, { topic: string; score: number; series?: string }>();
  const itemById = new Map(items.map((item) => [String(item.id), item]));
  const corpus = buildCorpusStats(items, rules);
  const companies = eligibleCompanyTopics(items, rules);

  for (const item of items) {
    const id = String(item.id);
    // 条目对象可能被重复分类；先清掉上一次的系列标记，避免改规则后残留。
    delete item.series;
    delete item.seriesNo;
    const seat = seriesPlan.byId.get(id);
    if (seat) {
      const bucket = seriesBucket.get(seat.name) ?? [];
      bucket.push(id);
      seriesBucket.set(seat.name, bucket);
      item.series = seat.name;
      item.seriesNo = seat.number;
      // 系列内容也要有主题；目录里只显示系列名，不再带「系列专题」前缀
      item.topic = seat.name;
      assignments.set(id, { topic: item.topic, score: 0, series: seat.name });
      continue;
    }
    // 标题里的上市公司归属是内容自带归属，优先于主题句式与关键词。
    const company = companyTopicFor(item.title ?? '', rules);
    if (company && companies.has(company)) {
      item.topic = company;
      assignments.set(id, { topic: company, score: 0 });
      const bucket = byTopic.get(company) ?? [];
      bucket.push(id);
      byTopic.set(company, bucket);
      continue;
    }
    // 标题句式规则仍全局优先；只有进入关键词打分时才按领域闸口收窄候选。
    const patternTopic = matchTitlePattern(item.title ?? '', rules);
    const allowed = findDomainTopics(item.title ?? '', rules);
    const [topic, score] = patternTopic
      ? [patternTopic, minScore ?? rules.minScore ?? 4]
      : classifyTextInCorpus(item.title ?? '', bodyOf(item), minScore, rules, corpus, allowed);
    item.topic = topic;
    assignments.set(id, { topic, score });
    const bucket = byTopic.get(topic) ?? [];
    bucket.push(id);
    byTopic.set(topic, bucket);
  }

  // 新词发现：自动结果只作为候选写入发现表，**不直接进入目录**。
  // 只有人工表 _discovered_topics_manual.json 才允许创建正式主题。
  // 原因：n-gram 会把「没有 / 一下 / 20」这类高频片段误判成主题，实测反复出现。
  const discovered: Record<string, string[]> = {};
  const knownWords = [
    ...rules.topics.flatMap((topic) => [...(topic.keywords ?? []), ...(topic.titleOnly ?? [])]),
    ...(rules.strongKeywords ?? []),
  ];
  if (discovery.autoDiscover) {
    // 只从「其他」里找词会漏掉本书真正的领域骨架（那些词已被规则接住，或散在多个主题里）。
    // 候选从全书标题里发现，但仍只写入候选表，绝不自动成章。
    for (const found of discoverWords(items, {
      maxTopics: 12,
      ...discovery.discoverOptions,
      knownWords,
    })) {
      discovered[found.name] = found.items;
    }
  }
  for (const [name, ids] of Object.entries(discovery.discoveredTopics ?? {})) {
    discovered[name] = ids.map(String);
  }

  // 只应用人工发现表：人工指定不受最少篇数限制，且可以覆盖规则分类。
  for (const [name, ids] of Object.entries(discovery.discoveredTopics ?? {})) {
    const bucket = byTopic.get(name) ?? [];
    for (const id of ids) {
      const item = itemById.get(String(id));
      if (!item || item.series) continue;
      for (const [oldName, oldIds] of byTopic) {
        if (oldIds.includes(String(id))) byTopic.set(oldName, oldIds.filter((entry) => entry !== String(id)));
      }
      item.topic = name;
      assignments.set(String(id), { topic: name, score: 0 });
      bucket.push(String(id));
    }
    if (bucket.length) byTopic.set(name, bucket);
  }

  const topics: TopicDraft[] = [];
  for (const [name, ids] of seriesBucket) {
    topics.push({
      name,
      dir: name,
      items: orderSeriesItems(ids, itemById),
      kind: 'series',
    });
  }
  for (const [name, ids] of byTopic) {
    if (!ids.length) continue;
    topics.push({ name, dir: name, items: ids, kind: 'topic' });
  }

  topics.sort((a, b) => {
    if ((a.kind === 'series') !== (b.kind === 'series')) return a.kind === 'series' ? -1 : 1;
    if (a.items.length !== b.items.length) return b.items.length - a.items.length;
    return a.name.localeCompare(b.name);
  });
  numberTopics(topics);
  return { topics, assignments, discovered };
}

export function numberTopics(topics: TopicDraft[]): void {
  topics.forEach((topic, index) => {
    const bare = topic.dir.includes('_') ? topic.dir.split('_').slice(1).join('_') : topic.dir;
    topic.dir = `${String(index + 1).padStart(2, '0')}_${bare || topic.name}`;
  });
}

/** 分类表解析：{"主题":[id...]} 或 {id:"主题"} 都支持。 */
export function parseTaxonomy(raw: unknown): Record<string, string[]> {
  const payload = (raw ?? {}) as Record<string, unknown>;
  const keys = Object.keys(payload).filter((key) => !key.startsWith('_'));
  const allArrays = keys.every((key) => Array.isArray(payload[key]));
  const mapping: Record<string, string[]> = {};
  if (allArrays) {
    for (const key of keys) mapping[key] = (payload[key] as unknown[]).map((id) => String(id));
    return mapping;
  }
  for (const key of keys) {
    const topic = String(payload[key]);
    const bucket = mapping[topic] ?? [];
    bucket.push(key);
    mapping[topic] = bucket;
  }
  return mapping;
}

/**
 * 用分类表接管分类，未覆盖的按规则补齐。
 *
 * 知乎专栏/连载属于内容自带归属，优先于用户分类表：分类表只接管没有成组系列的内容。
 * 这样既保留「专栏单独成组」的目录语义，也不让自定义主题把同一专栏的文章拆散。
 */
export function applyTaxonomy(
  items: ItemRecord[],
  taxonomy: Record<string, string[]>,
  topup = true,
  rules: ClassifyRules = loadClassifyRules(),
): ClassifyResult {
  const assigned = new Map<string, string>();
  for (const [topic, ids] of Object.entries(taxonomy)) {
    for (const id of ids) assigned.set(String(id), topic);
  }
  const groups = new Map<string, string[]>();
  const seriesBucket = new Map<string, string[]>();
  const itemById = new Map(items.map((item) => [String(item.id), item]));
  const seriesPlan = planSeries(items);
  const assignments = new Map<string, { topic: string; score: number; series?: string }>();
  const companies = eligibleCompanyTopics(items, rules);

  for (const item of items) {
    const id = String(item.id);
    // 条目可能被重复分类；先清掉上一次的系列标记，避免改分类表后残留。
    delete item.series;
    delete item.seriesNo;
    const seat = seriesPlan.byId.get(id);
    if (seat) {
      const bucket = seriesBucket.get(seat.name) ?? [];
      bucket.push(id);
      seriesBucket.set(seat.name, bucket);
      item.series = seat.name;
      item.seriesNo = seat.number;
      item.topic = seat.name;
      assignments.set(id, { topic: seat.name, score: 0, series: seat.name });
      continue;
    }
    // 上市公司归属与连载一样属于内容自带归属，优先于分类表。
    const company = companyTopicFor(item.title ?? '', rules);
    let topic = company && companies.has(company) ? company : assigned.get(id);
    let score = 0;
    if (!topic) {
      if (!topup) continue;
      const [autoTopic, autoScore] = classifyText(item.title ?? '', bodyOf(item));
      topic = autoTopic;
      score = autoScore;
    }
    item.topic = topic;
    assignments.set(id, { topic, score });
    const bucket = groups.get(topic) ?? [];
    bucket.push(id);
    groups.set(topic, bucket);
  }

  const topics: TopicDraft[] = [];
  for (const [name, ids] of seriesBucket) {
    topics.push({
      name,
      dir: name,
      items: orderSeriesItems(ids, itemById),
      kind: 'series',
    });
  }
  for (const [name, ids] of groups) {
    topics.push({
      name,
      dir: name.includes('/') ? (name.split('/').pop() as string) : name,
      items: ids,
      kind: 'topic',
    });
  }
  topics.sort((a, b) => {
    if ((a.kind === 'series') !== (b.kind === 'series')) return a.kind === 'series' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  numberTopics(topics);
  return { topics, assignments };
}

/** 分类打分只看标题和前 6000 字正文，避免长文拖慢整体速度。 */
function bodyOf(item: ItemRecord): string {
  return plainText(item.bodyMd ?? '', 6000);
}
