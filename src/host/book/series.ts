/**
 * 系列识别与叙述顺序（通用规则，不认识任何具体作者或作品）。
 *
 * 证据按可靠性排序：
 * 1. 标题自身带系列名与回/章/天序号（《甲》第一回、甲之三、甲（2）、甲（第30天）…），或编号前缀连载（甲1：…）；
 * 2. 知乎文章自带的专栏归属：专栏名就是分类名，同一专栏的所有文章都归到该专栏名下（不限篇数）；
 * 3. 只写「第二章：…」的篇章：只有当一组已有明确起点的篇章恰好缺这个序号时才补入，
 *    且这种补全必须在候选之间唯一，避免把别处的散篇硬凑进来。
 *
 * 排序是「读故事」的顺序，不是热度：引子/序章在最前，章回按数字升序（支持中文数字与阿拉伯数字），
 * 没有序号的文章再按发表时间升序兜底；同名同序号按条目 id 稳定。
 * 与系列同名、标题里没写序号的那篇（总述/开篇）当引子（0）排在最前。
 */
import type { ItemRecord } from '../../shared/contracts.js';

const SERIES_BOOK = /《([^》]{2,24})》/g;
const CN_NUMERAL = '零〇一二两三四五六七八九十百千万\\d';

const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CN_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/** 中文/阿拉伯数字 → 整数（用于回/章/部/节等序号）。 */
export function cnToInt(text: string): number | null {
  const value = (text ?? '').trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value);
  let total = 0;
  let section = 0;
  let current = 0;
  let saw = false;
  for (const char of value) {
    if (char in CN_DIGIT) {
      current = CN_DIGIT[char] as number;
      saw = true;
      continue;
    }
    const unit = CN_UNIT[char];
    if (!unit) return null;
    saw = true;
    if (unit === 10000) {
      total += (section + (current || 1)) * unit;
      section = 0;
    } else {
      section += (current || 1) * unit;
    }
    current = 0;
  }
  return saw ? total + section + current : null;
}

/** 系列名统一去掉书名号/引号/首尾标点，与既有目录口径（楼层的另一边）一致。 */
export function normalizeSeriesName(name: string | null | undefined): string {
  return (name ?? '').trim().replace(/^[《「『【\s]+|[》」』】\s]+$/g, '').trim();
}

/**
 * 编号前缀连载：「主干 + 序号」贴在标题前部，序号后面跟冒号/空格/标点。
 *
 * 雪球专栏常见这种写法（如「投资交易之道1：投资本质四句话」「中远海控22 基本面…」），
 * 知乎专栏也常见「主干（16）：副标题」「主干：（4）副标题」，
 * 序号可能出现在第二个冒号前（「我与考拉有个约会 澳洲：第三次的遇见5：阅尽千帆」），
 * 因此沿分隔符逐个尝试前缀，而不是只取第一个冒号前的内容。
 */
const NUMBERED_SEPARATOR = /[：:，,。.\s\-—（()）【\[|]/;
// 裸数字连载只认 1–2 位：3 位以上贴近汉字的数字基本是年份（「巴菲特1979」曾被误拆成「巴菲特1」+979）。
// 三位序号仍由括号形式（BRACKETED_NUMBER，如「（100）」）与「第N天」规则覆盖。
const TRAILING_NUMBER = /^(.{2,30}?)\s*(\d{1,2}|[一二三四五六七八九十百零两]{1,6})$/;
const BRACKETED_NUMBER = /^(.{2,30}?)\s*[（(]\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,6})\s*[)）]$/;
const QUESTION_START = /^(?:如何|为什么|怎么|怎样|什么|谁|是否|哪些|哪个|多少|聊聊|谈谈|关于|推荐|请问)/;

/** 编号连载的分组键：忽略「的」、空格与标点，归并「资本运营恪守的原则」/「资本运营恪守原则」。 */
export function seriesGroupKey(name: string | null | undefined): string {
  return normalizeSeriesName(name)
    .replace(/[\s：:，,。.、\-—·（）()【】\[\]「」『』]/g, '')
    .replace(/的/g, '')
    .toLowerCase();
}

/** 编号前缀连载的标题证据；不是连载标记返回 `[null, null]`。 */
export function numberedSeriesMarker(title: string): [string | null, number | null] {
  const text = (title ?? '').trim();
  if (!text) return [null, null];
  const boundaries = [text.length];
  for (let i = 0; i < text.length; i += 1) {
    if (NUMBERED_SEPARATOR.test(text[i] as string)) boundaries.push(i);
  }
  boundaries.sort((a, b) => a - b);
  // 括号编号优先于裸数字：「马尼拉湾的夕阳（16）：…」若在「）」前截断会先被裸数字
  // 误读成「马尼拉湾的夕阳（」，先把所有边界里的括号编号都试完再回退裸数字。
  for (const pattern of [BRACKETED_NUMBER, TRAILING_NUMBER]) {
    for (const boundary of boundaries) {
      const prefix = cleanPrefix(text.slice(0, boundary));
      const match = pattern.exec(prefix);
      if (!match) continue;
      const stem = cleanPrefix(match[1] as string);
      // 冒号后的「（1）」多半是篇内分节（如「资本运营恪守的原则1：能力圈原则（1）」），
      // 不该盖过前面真正的编号前缀；同样不对过长主干用括号数字认系列。
      if (pattern === BRACKETED_NUMBER && (stem.includes('：') || stem.includes(':') || stem.length > 20)) continue;
      const bare = seriesGroupKey(stem);
      if (bare.length < 3 || /^\d/.test(bare) || /\d$/.test(bare) || QUESTION_START.test(bare)) continue;
      const number = cnToInt(match[2] as string);
      if (number === null || number <= 0) continue;
      // 序号后面还紧跟着数字 => 是年份/编号的一部分（「巴菲特1979」不是「巴菲特19」第79期）。
      const afterDigits = prefix.slice(match[0].length);
      if (/^\d/.test(afterDigits)) continue;
      return [stem, number];
    }
  }
  return [null, null];
}

/**
 * 标题前段的系列主干键（用于和已知专栏里的文章按标题认亲）。
 * 优先取编号连载的主干，其次取第一个分隔符前的片段（如「马尼拉湾的夕阳：“双标”…」）。
 */
export function titleStemKey(title: string | null | undefined): string | null {
  const text = (title ?? '').trim();
  if (!text) return null;
  let stem = numberedSeriesMarker(text)[0];
  if (!stem) {
    for (let i = 0; i < text.length; i += 1) {
      if (NUMBERED_SEPARATOR.test(text[i] as string)) {
        stem = cleanPrefix(text.slice(0, i));
        break;
      }
    }
  }
  if (!stem || QUESTION_START.test(stem)) return null;
  const key = seriesGroupKey(stem);
  return key.length >= 3 && !/^\d/.test(key) ? key : null;
}

const INTRO_WORDS = '引子|序章|序幕|楔子|序言|前言|前传|开篇';const BRACKETED_INTRO = new RegExp(
  `^[《「『]\\s*([^》」』]{2,40})\\s*[》」』]\\s*(?:${INTRO_WORDS})(?:[：:，,。.、\\s]|$)`,
);
const PLAIN_INTRO = new RegExp(`^(?:${INTRO_WORDS})(?:[：:，,。.、\\s]|$)`);
// 「之三」「之第一部」后面必须是边界；否则「水之两重令」「无价之宝」里的普通字词会被当成序号。
const ZHI_MARKER = new RegExp(
  `之\\s*(?:第\\s*)?([${CN_NUMERAL}]{1,8})\\s*(?:[部篇讲章回卷集节幕])?(?=$|[\\s：:，,。.、；;！!？?（(])`,
);
const DI_MARKER = new RegExp(`第\\s*([${CN_NUMERAL}]{1,8})\\s*[部篇讲章回卷集节幕]`);

/**
 * 「第 N <量词>」式连载：「主干（第30天）」「主干（第100天·收官）」「主干（第3更）」。
 *
 * 量词不写死：天/周/月/期/季/讲/更/夜… 都是同一结构，写死一份清单就会漏掉新写法。
 * 可靠的是**位置**——序号必须收在标题尾部（括号内可带副标题后缀），
 * 这就把「第一天上班」「第二天就下跌」「第一次参展」这类句子中间的叙述序数排除在外。
 */
const UNIT_CHAR = '\\u4e00-\\u9fa5';
const BRACKETED_UNIT_TAIL = new RegExp(
  `[（(]\\s*第\\s*([${CN_NUMERAL}]{1,6})\\s*[${UNIT_CHAR}]\\s*(?:[·・，,、。:：\\-—\\s][^（）()]*)?[)）]\\s*$`,
);
const BARE_UNIT_TAIL = new RegExp(
  `(?:^|[\\s，,。.、；;：:—\\-·－])第\\s*([${CN_NUMERAL}]{1,6})\\s*[${UNIT_CHAR}]\\s*$`,
);

function cleanPrefix(text: string): string {
  return normalizeSeriesName(
    text
      .trim()
      .replace(/^[：:，,、.。\-—·\s（(]+|[：:，,、.。\-—·\s]+$/g, ''),
  );
}

/**
 * 标题里的系列证据。
 *
 * 返回 `[系列名, 叙述序号]`：引子/序章记 0，第一回/第一部记 1；只要序号没有系列名时系列名为 null。
 * 不是连载标记返回 `[null, null]`。
 */
export function seriesMarker(title: string): [string | null, number | null] {
  const explicit = explicitSeriesMarker(title);
  return explicit[0] || explicit[1] !== null ? explicit : numberedSeriesMarker(title);
}

/** 强标题证据：《X》/之N/第N章/（N）；不含较弱的编号前缀启发式。 */
export function explicitSeriesMarker(title: string): [string | null, number | null] {
  const text = (title ?? '').trim();
  if (!text) return [null, null];
  const books = [...text.matchAll(SERIES_BOOK)].map((match) => match[1] as string);
  if (books.length >= 2) return [normalizeSeriesName(books[0]) || null, null];

  const intro = BRACKETED_INTRO.exec(text);
  if (intro) return [normalizeSeriesName(intro[1]) || null, 0];
  if (PLAIN_INTRO.test(text)) return [null, 0];

  const tail = /[（(]\s*([一二三四五六七八九十百零○〇\d]{1,4})\s*[)）]\s*$/.exec(text);
  if (tail) {
    const head = cleanPrefix(text.slice(0, tail.index));
    // 「资本运营恪守的原则1：能力圈原则（1）」里的（1）是篇内分节，不是系列序号；
    // 整串带冒号或过长时，交给编号前缀规则去认真正的主干序号。
    if (head.includes('：') || head.includes(':') || head.length > 20) {
      return [null, null];
    }
    return [head.length >= 2 ? head : null, cnToInt(tail[1] as string)];
  }
  // 「主干（第30天）」「主干（第3更）」：带量词的尾部序号。问句形式（「如何评价…第二期」）不算。
  const unitTail = BRACKETED_UNIT_TAIL.exec(text) ?? BARE_UNIT_TAIL.exec(text);
  if (unitTail) {
    const head = cleanPrefix(text.slice(0, unitTail.index));
    const number = cnToInt(unitTail[1] as string);
    if (head.length >= 2 && number !== null && number > 0 && !QUESTION_START.test(head)) {
      return [head, number];
    }
  }
  const zhi = ZHI_MARKER.exec(text);
  if (zhi) {
    const head = cleanPrefix(text.slice(0, zhi.index));
    return [head.length >= 2 ? head : null, cnToInt(zhi[1] as string)];
  }
  const di = DI_MARKER.exec(text);
  if (di) {
    const head = cleanPrefix(text.slice(0, di.index));
    return [head.length >= 2 ? head : null, cnToInt(di[1] as string)];
  }
  return [null, null];
}

/** 标题系列成组的准入阈值：一个连载至少出现这么多篇才凭标题成组；专栏归属不受此限制。 */
export const SERIES_MIN_DOCS = 3;

export type SeriesSeatSource = 'title' | 'column' | 'inferred';

export interface SeriesSeat {
  /** 归一后的系列/专栏名（不带书名号）。 */
  name: string;
  /** 引子=0，第 N 回/章=N，没有序号=null。 */
  number: number | null;
  source: SeriesSeatSource;
}

export interface SeriesPlan {
  byId: Map<string, SeriesSeat>;
  /** 最终成组的系列名（不含不足篇数的短专栏/零散篇章）。 */
  names: Set<string>;
}

interface TitleMark {
  name: string | null;
  number: number | null;
}

/**
 * 算出哪些条目属于哪个系列，以及各自在故事里的序号。
 *
 * 纯函数，不修改条目，不联网：输入只有标题与已抓到的专栏归属（可选）。
 */
export function planSeries(items: ItemRecord[], minDocs = SERIES_MIN_DOCS): SeriesPlan {
  const marks = new Map<string, TitleMark>();
  const titleById = new Map<string, string>();
  const titleGroups = new Map<string, string[]>();
  const columnGroups = new Map<string, string[]>();

  for (const item of items) {
    const id = String(item.id);
    const title = item.title ?? '';
    titleById.set(id, title);
    const [rawName, number] = seriesMarker(title);
    const name = normalizeSeriesName(rawName);
    marks.set(id, { name: name.length >= 2 ? name : null, number });
    const [explicitRaw] = explicitSeriesMarker(title);
    const explicitName = normalizeSeriesName(explicitRaw);
    if (explicitName.length >= 2) {
      const bucket = titleGroups.get(explicitName) ?? [];
      bucket.push(id);
      titleGroups.set(explicitName, bucket);
    }
    if (item.kind === 'article') {
      const column = normalizeSeriesName(item.column?.title);
      if (column.length >= 2) {
        const bucket = columnGroups.get(column) ?? [];
        bucket.push(id);
        columnGroups.set(column, bucket);
      }
    }
  }

  const assigned = new Map<string, SeriesSeat>();
  const countAssigned = (name: string): number => {
    let count = 0;
    for (const seat of assigned.values()) if (seat.name === name) count += 1;
    return count;
  };

  // 1) 标题自身证据充分（≥ minDocs）的系列。
  for (const [name, ids] of titleGroups) {
    if (ids.length < minDocs) continue;
    for (const id of ids) {
      assigned.set(id, { name, number: marks.get(id)?.number ?? null, source: 'title' });
    }
  }

  // 与系列同名、但标题里没写序号的那篇（总述 / 开篇 / 第 0 篇）当引子归队，排在有序号的篇目前面。
  // 只认归一后完全同名的标题，不做模糊匹配。
  const byTitleKey = new Map<string, string[]>();
  for (const item of items) {
    const key = seriesGroupKey(item.title);
    if (!key) continue;
    const bucket = byTitleKey.get(key) ?? [];
    bucket.push(String(item.id));
    byTitleKey.set(key, bucket);
  }
  for (const name of titleGroups.keys()) {
    if ((titleGroups.get(name) ?? []).length < minDocs) continue;
    for (const id of byTitleKey.get(seriesGroupKey(name)) ?? []) {
      if (assigned.has(id)) continue;
      assigned.set(id, { name, number: 0, source: 'title' });
    }
  }

  // 2) 知乎专栏归属：文章自带 column 元数据，同一专栏一律按专栏名成类，不限篇数。
  //    已被标题证据分进另一个系列的条目，不被更大的专栏名吞并。
  for (const [name, ids] of columnGroups) {
    const eligible = ids.filter((id) => {
      const hit = assigned.get(id);
      return !hit || hit.name === name;
    });
    if (!eligible.length) continue;
    for (const id of eligible) {
      if (!assigned.has(id)) {
        assigned.set(id, { name, number: marks.get(id)?.number ?? null, source: 'column' });
      }
    }
  }

  // 2.3) 专栏认亲：专栏里已有文章带出标题主干（如「马尼拉湾的夕阳：（3）…」），
  //      没挂 column 元数据但同主干的篇章（「马尼拉湾的夕阳（14）：…」）并入该专栏，
  //      不另起一个标题系列，也不散进规则主题。主干同时指向多个专栏时不猜。
  const columnStem = new Map<string, string | null>();
  for (const [name, ids] of columnGroups) {
    for (const id of ids) {
      if (assigned.get(id)?.name !== name) continue;
      const key = titleStemKey(titleById.get(id));
      if (!key) continue;
      const prev = columnStem.get(key);
      if (prev === undefined) columnStem.set(key, name);
      else if (prev !== name) columnStem.set(key, null);
    }
  }
  if (columnStem.size) {
    for (const item of items) {
      const id = String(item.id);
      if (assigned.has(id)) continue;
      const name = titleStemKey(item.title);
      const columnName = name ? columnStem.get(name) : undefined;
      if (columnName) {
        assigned.set(id, { name: columnName, number: marks.get(id)?.number ?? null, source: 'column' });
      }
    }
  }

  // 2.5) 编号前缀连载（雪球常见「主干+序号：副标题」），证据弱于专栏元数据与书名号标记。
  //      归一「的」与空格差异；两篇都带递增序号即可成组，否则要求至少 3 篇且 ≥2 篇带序号。
  const numberedCandidates = new Map<string, Array<{ id: string; name: string; number: number | null }>>();
  for (const item of items) {
    const id = String(item.id);
    if (assigned.has(id)) continue;
    const [name, number] = numberedSeriesMarker(item.title ?? '');
    if (!name) continue;
    const key = seriesGroupKey(name);
    if (!key) continue;
    const bucket = numberedCandidates.get(key) ?? [];
    bucket.push({ id, name, number });
    numberedCandidates.set(key, bucket);
  }
  for (const bucket of numberedCandidates.values()) {
    const numbered = bucket.filter((entry) => typeof entry.number === 'number');
    const distinctNumbers = new Set(numbered.map((entry) => entry.number));
    const enough = (bucket.length >= 3 && numbered.length >= 2)
      || (bucket.length >= 2 && numbered.length === bucket.length && distinctNumbers.size >= 2);
    if (!enough) continue;
    const frequencies = new Map<string, number>();
    for (const entry of bucket) frequencies.set(entry.name, (frequencies.get(entry.name) ?? 0) + 1);
    const displayName = [...frequencies.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))[0]?.[0] as string;
    for (const entry of bucket) {
      assigned.set(entry.id, { name: displayName, number: entry.number, source: 'title' });
    }
    // 同系列里偶尔有一篇总述/前言没写序号（如「资本运营恪守的原则」），
    // 标题归一后与系列主干完全一致时一并归队；模糊前缀匹配不做，免得误吞别的文章。
    const key = seriesGroupKey(displayName);
    for (const item of items) {
      const id = String(item.id);
      if (assigned.has(id) || seriesGroupKey(item.title) !== key) continue;
      assigned.set(id, { name: displayName, number: null, source: 'title' });
    }
  }

  // 3) 只有「第 N 章/回」的散篇：给已有明确开头的系列补缺，或把写在标题里的起始篇章补成组。
  //    必须是书名号标出的作品/专栏名，且抽取出的序号能与已有篇章连续衔接。
  const isBookLike = (name: string, ids: string[]): boolean =>
    ids.some((id) => {
      const title = (titleById.get(id) ?? '').trim();
      return title.startsWith(`《${name}》`) || title.startsWith(`「${name}」`) || title.startsWith(`『${name}』`);
    });

  const candidates: Array<{ name: string; bootstrapIds: string[]; allowExtend: boolean }> = [];
  for (const [name, ids] of titleGroups) {
    if (ids.length < 2 || !isBookLike(name, ids)) continue;
    const current = countAssigned(name);
    if (current >= minDocs) candidates.push({ name, bootstrapIds: [], allowExtend: false });
    // 已成组的系列只补内部缺号，不向组外继续延伸，免得把别处同号的散篇认领过来；
    // 仅有开头两篇、正要靠标题序号补成组时才允许向后衔接。
    else if (current === 0) candidates.push({ name, bootstrapIds: ids, allowExtend: true });
  }

  const orphanByNumber = new Map<number, string[]>();
  for (const item of items) {
    const id = String(item.id);
    if (assigned.has(id)) continue;
    const mark = marks.get(id);
    if (mark?.name || typeof mark?.number !== 'number') continue;
    const number = mark.number;
    if (!Number.isInteger(number) || number <= 0) continue;
    const bucket = orphanByNumber.get(number) ?? [];
    bucket.push(id);
    orphanByNumber.set(number, bucket);
  }

  const claims: Array<{ name: string; bootstrapIds: string[]; chosen: string[]; total: number }> = [];
  if (orphanByNumber.size) {
    for (const candidate of candidates) {
      const known = new Set<number>();
      const memberIds = new Set<string>();
      for (const [id, seat] of assigned) {
        if (seat.name !== candidate.name) continue;
        memberIds.add(id);
        const number = marks.get(id)?.number;
        if (typeof number === 'number' && Number.isInteger(number) && number > 0) known.add(number);
      }
      for (const id of candidate.bootstrapIds) {
        memberIds.add(id);
        const number = marks.get(id)?.number;
        if (typeof number === 'number' && Number.isInteger(number) && number > 0) known.add(number);
      }
      // 连载要有明确的起点（第一回/第一章）；孤立的第 N 篇不猜。
      if (!known.has(1)) continue;
      const highestKnown = Math.max(...known);
      const merged = new Set(known);
      const chosen: string[] = [];
      let next = 1;
      while (merged.has(next)) next += 1;
      // 同号散篇有多篇时不能确定归属，整段放弃。
      for (;;) {
        if (!candidate.allowExtend && next > highestKnown) break;
        const bucket = orphanByNumber.get(next);
        if (!bucket || bucket.length !== 1) break;
        const id = bucket[0] as string;
        chosen.push(id);
        merged.add(next);
        next += 1;
        while (merged.has(next)) next += 1;
      }
      if (!chosen.length) continue;
      const total = memberIds.size + chosen.length;
      if (total < minDocs) continue;
      claims.push({ ...candidate, chosen, total });
    }
  }

  // 只接受没有争议的补全：同一散篇若同时能被两个系列认领，就都不动。
  if (claims.length) {
    const contested = new Map<string, number>();
    for (const claim of claims) {
      for (const id of claim.chosen) contested.set(id, (contested.get(id) ?? 0) + 1);
    }
    for (const claim of claims) {
      if (!claim.chosen.every((id) => (contested.get(id) ?? 0) === 1)) continue;
      for (const id of claim.bootstrapIds) {
        if (!assigned.has(id)) {
          assigned.set(id, { name: claim.name, number: marks.get(id)?.number ?? null, source: 'title' });
        }
      }
      for (const id of claim.chosen) {
        assigned.set(id, { name: claim.name, number: marks.get(id)?.number ?? null, source: 'inferred' });
      }
    }
  }

  const names = new Set<string>();
  for (const seat of assigned.values()) names.add(seat.name);
  return { byId: assigned, names };
}

/** 标题自身能认出的系列（≥ minDocs 篇）。专栏与缺号篇章的合并见 planSeries。 */
export function detectSeries(items: ItemRecord[], minDocs = SERIES_MIN_DOCS): Set<string> {
  return planSeries(items, minDocs).names;
}

/** 叙述顺序：引子=0 → 第1章/回 → 第2章…；无序号者按发表时间升序兜底。 */
export function orderSeriesItems(ids: string[], itemsById: Map<string, ItemRecord>): string[] {
  const rank = (item: ItemRecord | undefined): number | null => {
    if (!item) return null;
    // 分组时已算好的序号（含引子 0、补号与专栏内序号）优先于再从标题里推一遍。
    if (typeof item.seriesNo === 'number' && Number.isFinite(item.seriesNo)) return item.seriesNo;
    const number = seriesMarker(item.title ?? '')[1];
    return typeof number === 'number' && Number.isFinite(number) ? number : null;
  };
  return [...ids].sort((left, right) => {
    const a = itemsById.get(left);
    const b = itemsById.get(right);
    const an = rank(a);
    const bn = rank(b);
    if (an !== null && bn !== null && an !== bn) return an - bn;
    if ((an !== null) !== (bn !== null)) return an !== null ? -1 : 1;
    const at = Number(a?.createdAt ?? 0);
    const bt = Number(b?.createdAt ?? 0);
    if (at !== bt) return at - bt;
    return String(left).localeCompare(String(right));
  });
}
