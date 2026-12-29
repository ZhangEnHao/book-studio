/**
 * 纯统计标题术语发现（无模型、离线、确定性）。
 *
 * 用「互信息（PMI）+ 左右邻字熵」筛出真正成词的标题短语，
 * 解决旧 n-gram 按词频起名时冒出「一条」「不能」「还有」「越来越」这类虚词碎片的问题。
 * 只以标题为证据：正文里的高频转折字不参与命名。
 */
export interface TitleTermOptions {
  /** 至少多少篇标题出现才成候选；默认按语料规模自适应（不少于 3）。 */
  minDocs?: number;
  /** 最多返回多少个候选，默认 12。 */
  maxTerms?: number;
  /** 词的最短/最长字数，默认 2–6。 */
  minLength?: number;
  maxLength?: number;
  /** 已知词（规则词表）：不再作为新主题出现。 */
  knownWords?: string[];
}

export interface TitleTerm {
  name: string;
  /** 命中的条目 id（按输入顺序）。 */
  items: string[];
  /** 互信息：词内字共现强于随机组合的程度。 */
  pmi: number;
  /** 左右邻字熵的较小值：真词的上下文更自由，语法碎片更固定。 */
  boundary: number;
  score: number;
}

/** 虚词、问法框架、泛指词：它们不可能是章节名。 */
const STOPWORDS = new Set([
  '我们', '你们', '他们', '咱们', '自己', '大家', '别人', '人家', '什么', '怎么', '为什么',
  '这个', '那个', '这些', '那些', '因为', '所以', '但是', '如果', '虽然', '而且', '然后',
  '就是', '不是', '还是', '这样', '那样', '可以', '应该', '已经', '可能', '觉得', '认为',
  '知道', '看到', '来说', '来看', '而言', '问题', '事情', '东西', '样子', '时候', '现在',
  '以后', '之前', '之后', '一个', '一种', '一些', '很多', '非常', '特别', '真的', '其实',
  '回答', '文章', '作者', '知乎', '回答者', '提问', '题目', '评论', '点赞', '关注', '收藏',
  '是否', '有没有', '如何', '哪些', '哪个', '多少', '怎么办', '怎样', '为啥', '能否',
  '你的', '我的', '他的', '她的', '它的', '的人', '个人', '是一', '并不', '也是', '都是',
  '意识', '人的', '那么', '只是', '了一', '一样', '这种', '那种', '而已', '并且', '以及',
  '的话', '它们', '谁', '啥', '吗', '呢', '吧', '啊', '哦', '嗯', '哈',
  '没有', '一下', '后来', '不能', '还有', '到底', '最终', '一条', '存在', '开始', '感觉',
  '这一', '改变', '发展', '未来', '处理', '研究', '出现', '真实', '系列', '组织', '市场',
  '数据', '逻辑', '价值', '重要', '真正', '普通', '任何', '喜欢', '努力', '才能', '信息',
  '视频', '工程', '尺度', '时间', '思考', '观点', '越来越', '怎么样', '如何才能', '有哪些',
  '如何看待', '如何评价', '怎么看待', '能不能', '会不会', '是不是', '需要', '办法', '方法',
  '中国', '世界', '国家', '社会', '生活', '工作', '事情', '方面', '情况', '原因', '结果',
]);

/** 含这些字基本是语法碎片，不是名词性主题。 */
const FUNCTION_CHARS = new Set(
  '的了是也都并而则却又且若使让把被给从向对以为于之其此该么只个或等啊呢吧吗哦嗯哈不有在和与及就还太很更最'.split(''),
);

const RUN = /[\u4e00-\u9fa5]+/g;
const PUNCT = /[《》「」『』（）()\[\]【】"'，。？！、：:；;·…—\-]/g;

function cleanTitle(title: string | undefined): string {
  return (title ?? '').toLowerCase().replace(PUNCT, ' ');
}

function ngrams(text: string, min: number, max: number): string[] {
  const out: string[] = [];
  for (const run of text.match(RUN) ?? []) {
    for (let size = min; size <= max; size += 1) {
      for (let i = 0; i + size <= run.length; i += 1) out.push(run.slice(i, i + size));
    }
  }
  return out;
}

function entropy(counts: Map<string, number>): number {
  let total = 0;
  for (const value of counts.values()) total += value;
  if (total <= 1) return 0;
  let value = 0;
  for (const count of counts.values()) value -= (count / total) * Math.log2(count / total);
  return value;
}

interface Candidate {
  name: string;
  docs: Set<number>;
  /** 作为完整连续段（独立成词）出现的篇数，用于区分「黑社」与「黑社会」。 */
  standalone: number;
  pmi: number;
  boundary: number;
  score: number;
}

export function discoverTitleTerms(
  items: Array<{ id: string; title?: string; bodyMd?: string }>,
  options: TitleTermOptions = {},
): TitleTerm[] {
  const minLength = options.minLength ?? 2;
  const maxLength = options.maxLength ?? 6;
  const minDocs = options.minDocs ?? Math.max(3, Math.ceil(items.length * 0.008));
  const maxTerms = options.maxTerms ?? 12;
  const known = new Set((options.knownWords ?? []).map((word) => word.toLowerCase()));
  if (items.length < minDocs) return [];

  const titles = items.map((item) => cleanTitle(item.title));
  const charCount = new Map<string, number>();
  let totalChars = 0;
  for (const title of titles) {
    for (const run of title.match(RUN) ?? []) {
      for (const ch of run) {
        charCount.set(ch, (charCount.get(ch) ?? 0) + 1);
        totalChars += 1;
      }
    }
  }
  totalChars = totalChars || 1;

  const docs = new Map<string, Set<number>>();
  const standalone = new Map<string, Set<number>>();
  const left = new Map<string, Map<string, number>>();
  const right = new Map<string, Map<string, number>>();
  for (let idx = 0; idx < titles.length; idx += 1) {
    const grams = new Set(ngrams(titles[idx], minLength, maxLength));
    for (const word of grams) {
      let set = docs.get(word);
      if (!set) {
        set = new Set();
        docs.set(word, set);
      }
      set.add(idx);
    }
    for (const run of titles[idx].match(RUN) ?? []) {
      let whole = standalone.get(run);
      if (!whole) {
        whole = new Set();
        standalone.set(run, whole);
      }
      whole.add(idx);
      for (const word of grams) {
        let pos = 0;
        while ((pos = run.indexOf(word, pos)) !== -1) {
          const l = pos > 0 ? run[pos - 1] : '^';
          const r = pos + word.length < run.length ? run[pos + word.length] : '$';
          if (!left.has(word)) left.set(word, new Map());
          if (!right.has(word)) right.set(word, new Map());
          left.get(word)!.set(l, (left.get(word)!.get(l) ?? 0) + 1);
          right.get(word)!.set(r, (right.get(word)!.get(r) ?? 0) + 1);
          pos += 1;
        }
      }
    }
  }

  // 正文里独立成词只用于「黑社 / 黑社会」这类碎片判断，不参与候选打分。
  for (let idx = 0; idx < items.length; idx += 1) {
    const body = cleanTitle(items[idx].bodyMd?.slice(0, 3000));
    for (const run of body.match(RUN) ?? []) {
      if (!docs.has(run)) continue;
      let whole = standalone.get(run);
      if (!whole) {
        whole = new Set();
        standalone.set(run, whole);
      }
      whole.add(idx);
    }
  }

  const candidates: Candidate[] = [];
  for (const [name, set] of docs) {
    if (set.size < minDocs) continue;
    if (STOPWORDS.has(name) || known.has(name)) continue;
    if ([...name].some((ch) => FUNCTION_CHARS.has(ch))) continue;
    const pWord = set.size / items.length;
    let pChars = 1;
    for (const ch of name) pChars *= (charCount.get(ch) ?? 0.5) / totalChars;
    const pmi = Math.log(pWord / Math.max(1e-12, pChars)) / Math.log(2);
    const boundary = Math.min(entropy(left.get(name) ?? new Map()), entropy(right.get(name) ?? new Map()));
    // 小样本（<20 篇）上下文单一，只按 PMI 与虚词表筛；真实语料才要求左右邻字自由。
    if (pmi < 2 || (items.length >= 20 && boundary < 0.6)) continue;
    candidates.push({
      name,
      docs: set,
      standalone: standalone.get(name)?.size ?? 0,
      pmi,
      boundary,
      score: set.size * pmi * (0.5 + boundary),
    });
  }

  // 短词只是更长完整词的碎片时（黑社 / 黑社会），丢短词保完整词。
  const usable = candidates.filter((candidate) =>
    candidate.standalone > 0
    || !candidates.some((other) =>
      other !== candidate
      && other.name.includes(candidate.name)
      && other.name.length > candidate.name.length
      && other.standalone > 0
      && other.docs.size >= candidate.docs.size - 1),
  );
  // 长短词重叠：短词已覆盖同样文章时丢掉长派生词（考研 / 考研党）。
  usable.sort((a, b) => a.name.length - b.name.length || b.score - a.score);
  const kept: Candidate[] = [];
  for (const candidate of usable) {
    if (kept.some((other) => candidate.name.includes(other.name) && other.docs.size >= candidate.docs.size - 1)) continue;
    // 小样本缺少上下文多样性，不用上下文熵卡两字词（否则固定搭配「考研党」会把「考研」也误杀）。
    if (items.length >= 20 && candidate.name.length <= 2 && candidate.boundary < 1.0) continue;
    kept.push(candidate);
  }
  kept.sort((a, b) => b.score - a.score);
  return kept.slice(0, maxTerms).map((candidate) => ({
    name: candidate.name,
    items: items.filter((item, idx) => candidate.docs.has(idx)).map((item) => String(item.id)),
    pmi: Number(candidate.pmi.toFixed(2)),
    boundary: Number(candidate.boundary.toFixed(2)),
    score: Number(candidate.score.toFixed(2)),
  }));
}
