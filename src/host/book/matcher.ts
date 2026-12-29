/**
 * 关键词单遍多模式匹配（Aho-Corasick），用于分类打分与语料统计。
 *
 * 契约：结果与逐词 `countKeyword` 完全一致——中文子串匹配、大小写不敏感、
 * 同一词非重叠计数；纯 ASCII 词额外要求前后不是字母或数字。
 * 把「每个词各扫一遍全文」变成「每个文本只扫一遍」，语义不变、速度大幅提升。
 */
import { countOccurrences } from '../util/text.js';

const ASCII_WORD = /^[a-z0-9]+$/i;
const ALNUM = /[a-z0-9]/;

interface Node {
  next: Map<string, number>;
  fail: number;
  /** 词典后缀链：指向最近的、有输出的失败节点（0 表示无）。 */
  dict: number;
  out: number[];
}

/** 与旧实现逐词匹配的结果逐项核对，用于测试与性能改动的安全性验证。 */
export function countKeywordReference(text: string, word: string): number {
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

export class KeywordMatcher {
  private readonly nodes: Node[];
  private readonly words: string[];
  private readonly ascii: boolean[];
  private readonly lastPos: Int32Array;

  constructor(words: Iterable<string>) {
    this.words = [];
    this.ascii = [];
    const seen = new Set<string>();
    for (const raw of words) {
      const word = (raw ?? '').toLowerCase();
      if (!word || seen.has(word)) continue;
      seen.add(word);
      this.words.push(word);
      this.ascii.push(ASCII_WORD.test(word));
    }
    this.nodes = [{ next: new Map(), fail: 0, dict: 0, out: [] }];
    for (let i = 0; i < this.words.length; i += 1) {
      let state = 0;
      for (const ch of this.words[i]) {
        let next = this.nodes[state].next.get(ch);
        if (next === undefined) {
          next = this.nodes.length;
          this.nodes[state].next.set(ch, next);
          this.nodes.push({ next: new Map(), fail: 0, dict: 0, out: [] });
        }
        state = next;
      }
      this.nodes[state].out.push(i);
    }
    this.buildLinks();
    this.lastPos = new Int32Array(this.words.length);
  }

  private buildLinks(): void {
    const queue: number[] = [];
    for (const next of this.nodes[0].next.values()) {
      this.nodes[next].fail = 0;
      this.nodes[next].dict = 0;
      queue.push(next);
    }
    for (let head = 0; head < queue.length; head += 1) {
      const state = queue[head];
      for (const [ch, next] of this.nodes[state].next) {
        let fail = this.nodes[state].fail;
        while (fail !== 0 && !this.nodes[fail].next.has(ch)) fail = this.nodes[fail].fail;
        const candidate = this.nodes[fail].next.get(ch);
        this.nodes[next].fail = candidate !== undefined && candidate !== next ? candidate : 0;
        this.nodes[next].dict = this.nodes[this.nodes[next].fail].out.length
          ? this.nodes[next].fail
          : this.nodes[this.nodes[next].fail].dict;
        queue.push(next);
      }
    }
  }

  /** 返回「词 → 出现次数」，只包含命中的词；计数规则与旧逐词扫描一致。 */
  counts(text: string): Map<string, number> {
    const result = new Map<string, number>();
    if (!text || !this.words.length) return result;
    const lower = text.toLowerCase();
    this.lastPos.fill(-1);
    let state = 0;
    for (let i = 0; i < lower.length; i += 1) {
      const ch = lower[i];
      let next = this.nodes[state].next.get(ch);
      while (state !== 0 && next === undefined) {
        state = this.nodes[state].fail;
        next = this.nodes[state].next.get(ch);
      }
      state = next ?? 0;
      for (let node = this.nodes[state].out.length ? state : this.nodes[state].dict;
        node !== 0;
        node = this.nodes[node].dict) {
        for (const idx of this.nodes[node].out) {
          const start = i - this.words[idx].length + 1;
          if (start < this.lastPos[idx]) continue;
          this.lastPos[idx] = start + this.words[idx].length;
          if (this.ascii[idx]) {
            const before = start > 0 ? lower[start - 1] : '';
            const after = i + 1 < lower.length ? lower[i + 1] : '';
            if (ALNUM.test(before) || ALNUM.test(after)) continue;
          }
          result.set(this.words[idx], (result.get(this.words[idx]) ?? 0) + 1);
        }
      }
    }
    return result;
  }
}
