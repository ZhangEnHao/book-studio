/**
 * 系列识别与叙述顺序（通用规则，不认识任何具体作者或作品）。
 *
 * 证据按可靠性排序：
 * 1. 标题自身带系列名与回/章序号（《甲》第一回、甲之三、甲（2）…）；
 * 2. 知乎文章自带的专栏归属：专栏名就是分类名，同一专栏的所有文章都归到该专栏名下（不限篇数）；
 * 3. 只写「第二章：…」的篇章：只有当一组已有明确起点的篇章恰好缺这个序号时才补入，
 *    且这种补全必须在候选之间唯一，避免把别处的散篇硬凑进来。
 *
 * 排序是「读故事」的顺序，不是热度：引子/序章在最前，章回按数字升序（支持中文数字与阿拉伯数字），
 * 没有序号的文章再按发表时间升序兜底；同名同序号按条目 id 稳定。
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

const INTRO_WORDS = '引子|序章|序幕|楔子|序言|前言|前传|开篇';
const BRACKETED_INTRO = new RegExp(
  `^[《「『]\\s*([^》」』]{2,40})\\s*[》」』]\\s*(?:${INTRO_WORDS})(?:[：:，,。.、\\s]|$)`,
);
const PLAIN_INTRO = new RegExp(`^(?:${INTRO_WORDS})(?:[：:，,。.、\\s]|$)`);
// 「之三」「之第一部」后面必须是边界；否则「水之两重令」「无价之宝」里的普通字词会被当成序号。
const ZHI_MARKER = new RegExp(
  `之\\s*(?:第\\s*)?([${CN_NUMERAL}]{1,8})\\s*(?:[部篇讲章回卷集节幕])?(?=$|[\\s：:，,。.、；;！!？?（(])`,
);
const DI_MARKER = new RegExp(`第\\s*([${CN_NUMERAL}]{1,8})\\s*[部篇讲章回卷集节幕]`);

function cleanPrefix(text: string): string {
  return normalizeSeriesName(
    text
      .trim()
      .replace(/^[：:，,、.。\-—·\s]+|[：:，,、.。\-—·\s]+$/g, ''),
  );
}

/**
 * 标题里的系列证据。
 *
 * 返回 `[系列名, 叙述序号]`：引子/序章记 0，第一回/第一部记 1；只要序号没有系列名时系列名为 null。
 * 不是连载标记返回 `[null, null]`。
 */
export function seriesMarker(title: string): [string | null, number | null] {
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
    return [head.length >= 2 ? head : null, cnToInt(tail[1] as string)];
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
    if (name.length >= 2) {
      const bucket = titleGroups.get(name) ?? [];
      bucket.push(id);
      titleGroups.set(name, bucket);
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
