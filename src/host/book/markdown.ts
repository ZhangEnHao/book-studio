/**
 * Markdown → XHTML 渲染器（零依赖）。
 *
 * 覆盖范围按知乎正文的实际情况裁剪：标题、段落、引用（可嵌套）、有序/无序列表（可嵌套）、
 * 代码块、行内代码、加粗/斜体/删除线、链接、图片、分隔线、GFM 表格。
 * 输出保证是**良构 XML**（自闭合标签、属性转义），这样 EPUB 打包不会因为一处裸 `&` 整本书报废。
 *
 * 与 zhihu-spyder 的行为差异：那里用 Python `markdown` + `nl2br`，所以段落内换行保留为 <br/>；
 * 这里保持同样的语义（正文里的换行通常是有意义的断句）。
 */

export function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;');
}

const PLACEHOLDER = '\u0000';

interface InlineState {
  /** 已生成的标签先存起来，后面的裸链接、强调规则不能再改到属性里的地址。 */
  tokens: string[];
}

function stash(state: InlineState, html: string): string {
  const index = state.tokens.push(html) - 1;
  return `${PLACEHOLDER}${index}${PLACEHOLDER}`;
}

function restoreTokens(text: string, state: InlineState): string {
  return text.replace(new RegExp(`${PLACEHOLDER}(\\d+)${PLACEHOLDER}`, 'g'), (_match, index: string) => {
    return restoreTokens(state.tokens[Number(index)] ?? '', state);
  });
}

function applyEmphasis(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
}

function withLineBreaks(text: string, state: InlineState): string {
  return text.replace(/\n/g, () => stash(state, '<br/>'));
}

/** 链接文字已在主流程里转义过；里面只补上换行与强调，不再解析链接（避免 <a> 套 <a>）。 */
function renderLinkLabel(label: string, state: InlineState): string {
  return applyEmphasis(withLineBreaks(label.replace(/^\n+|\n+$/g, ''), state));
}

function renderInline(source: string): string {
  const state: InlineState = { tokens: [] };
  let text = source ?? '';

  // 1. 行内代码先摘出来，避免里面的 `*`、`[` 被后面的规则误伤
  text = text.replace(/`([^`]+)`/g, (_match, code: string) => stash(state, `<code>${escapeHtml(code)}</code>`));

  // 2. 转义（此时 URL 里的 & 会变成 &amp;，在 XHTML 属性里是正确的）
  text = escapeHtml(text);

  // 3. 图片。生成的标签立即存成占位符：否则后面地址里的 __ 会被当成加粗，改坏 src。
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_match, alt: string, src: string) => {
    return stash(state, `<img src="${src.replace(/"/g, '%22')}" alt="${alt}"/>`);
  });

  // 4. 链接（外链不加 target，电子书阅读器自己处理）。
  //    知乎视频卡的外链文字里有缩略图和视频地址，且跨多行；段落必须整段送入这里。
  text = text.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_match, label: string, href: string) => {
    const rendered = renderLinkLabel(label, state);
    return stash(state, `<a href="${href.replace(/"/g, '%22')}">${rendered || href}</a>`);
  });

  // 5. 裸链接补成可点（正文里偶尔直接写 URL）。已经生成的链接、图片都是占位符，不会被二次包链。
  text = text.replace(/(^|[\s>])(https?:\/\/[^\s<]+)/g, (_match, lead: string, url: string) => {
    return `${lead}${stash(state, `<a href="${url.replace(/"/g, '%22')}">${url}</a>`)}`;
  });

  // 6. 段内换行与强调。强调只作用于剩下还未生成的文字与占位符，碰不到标签属性。
  text = applyEmphasis(withLineBreaks(text, state));

  // 7. 还原代码、图片、链接（链接文字里可能还嵌着图片的占位符，所以递归还原）
  return restoreTokens(text, state);
}

interface ListFrame {
  ordered: boolean;
  index: number;
}

const RE_FENCE = /^\s{0,3}(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const RE_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RE_HR = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const RE_LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RE_TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

export interface RenderOptions {
  /** 是否保留图片（无图模式会把图片整段去掉）。 */
  keepImages?: boolean;
  /**
   * 标题层级偏移：正文里的 `##` 在「篇」这一页里应当落到 h3（篇名是 h2），
   * 所以篇页传 1；单独渲染正文（不套页面标题）时保持 0。
   */
  headingBase?: number;
}

export function renderMarkdown(markdown: string, options: RenderOptions = {}): string {
  const keepImages = options.keepImages !== false;
  const headingBase = Math.max(0, Math.min(5, options.headingBase ?? 0));
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let index = 0;

  const isBlockStart = (line: string): boolean =>
    RE_FENCE.test(line) ||
    RE_HEADING.test(line) ||
    RE_HR.test(line) ||
    RE_LIST.test(line) ||
    /^\s{0,3}>/.test(line);

  while (index < lines.length) {
    const line = lines[index] as string;

    if (!line.trim()) {
      index += 1;
      continue;
    }

    // ---------- 代码块
    const fence = RE_FENCE.exec(line);
    if (fence) {
      const marker = fence[1] as string;
      const language = fence[2] ? ` class="language-${escapeAttr(fence[2])}"` : '';
      const buffer: string[] = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s{0,3}${marker[0]}{3,}`).test(lines[index] as string)) {
        buffer.push(lines[index] as string);
        index += 1;
      }
      index += 1; // 跳过收尾围栏
      out.push(`<pre><code${language}>${escapeHtml(buffer.join('\n'))}</code></pre>`);
      continue;
    }

    // ---------- 分隔线
    if (RE_HR.test(line)) {
      out.push('<hr/>');
      index += 1;
      continue;
    }

    // ---------- 标题（按 headingBase 下沉，保证一页只出一个标题、层级不跳）
    const heading = RE_HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, (heading[1] as string).length + headingBase);
      out.push(`<h${level}>${renderInline(heading[2] as string)}</h${level}>`);
      index += 1;
      continue;
    }

    // ---------- 引用（可嵌套：递归处理内层）
    if (/^\s{0,3}>/.test(line)) {
      const buffer: string[] = [];
      while (index < lines.length && /^\s{0,3}>/.test(lines[index] as string)) {
        buffer.push((lines[index] as string).replace(/^\s{0,3}>\s?/, ''));
        index += 1;
      }
      out.push(`<blockquote>${renderMarkdown(buffer.join('\n'), options)}</blockquote>`);
      continue;
    }

    // ---------- 表格
    if (line.includes('|') && index + 1 < lines.length && RE_TABLE_SEP.test(lines[index + 1] as string)) {
      const headerCells = splitTableRow(line);
      index += 2;
      const bodyRows: string[][] = [];
      while (index < lines.length && (lines[index] as string).includes('|') && (lines[index] as string).trim()) {
        bodyRows.push(splitTableRow(lines[index] as string));
        index += 1;
      }
      const head = headerCells.map((cell) => `<th>${renderInline(cell)}</th>`).join('');
      const body = bodyRows
        .map((row) => `<tr>${row.map((cell) => `<td>${renderInline(cell)}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
      continue;
    }

    // ---------- 列表
    if (RE_LIST.test(line)) {
      const { html, consumed } = renderList(lines, index, options);
      out.push(html);
      index = consumed;
      continue;
    }

    // ---------- 段落（段落内换行保留为 <br/>，与 zhihu-spyder 的 nl2br 行为一致）
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] as string;
      if (!current.trim()) break;
      if (paragraph.length > 0 && isBlockStart(current)) break;
      paragraph.push(current.trim());
      index += 1;
    }
    // 整段一起做行内渲染：链接（例如知乎视频卡）可能跨多行；段内换行由 renderInline 变成 <br/>。
    out.push(`<p>${renderInline(paragraph.join('\n'))}</p>`);
  }

  let html = out.join('\n');
  if (!keepImages) {
    html = html.replace(/<img[^>]*\/>/g, '');
  }
  return html;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

interface ListItem {
  /** 一行的行内文本（续行会追加到这里，渲染时用 <br/> 连接）。 */
  lines: string[];
  children: ListNode | null;
}

interface ListNode {
  ordered: boolean;
  items: ListItem[];
}

function serializeList(node: ListNode): string {
  const tag = node.ordered ? 'ol' : 'ul';
  const items = node.items
    .map((item) => {
      const text = renderInline(item.lines.join('\n'));
      const child = item.children ? serializeList(item.children) : '';
      return `<li>${text}${child}</li>`;
    })
    .join('');
  return `<${tag}>${items}</${tag}>`;
}

/**
 * 列表按缩进建树再序列化：嵌套列表必须落在上一项的 <li> 内部，
 * 否则结构是「ul 里直接套 ul」，阅读器排版会跑偏。
 */
function renderList(
  lines: string[],
  start: number,
  _options: RenderOptions,
): { html: string; consumed: number } {
  const first = RE_LIST.exec(lines[start] as string) as RegExpExecArray;
  const baseIndent = (first[1] as string).length;
  const root: ListNode = { ordered: /^\d/.test(first[2] as string), items: [] };
  const stack: Array<{ depth: number; node: ListNode }> = [{ depth: 1, node: root }];
  let index = start;

  const top = (): { depth: number; node: ListNode } => stack[stack.length - 1] as { depth: number; node: ListNode };
  const lastItem = (): ListItem | null => {
    const items = top().node.items;
    return items.length ? (items[items.length - 1] as ListItem) : null;
  };

  while (index < lines.length) {
    const line = lines[index] as string;
    const match = RE_LIST.exec(line);
    if (!match) {
      // 列表项里的续行（缩进的非列表文本）并入上一项
      const item = lastItem();
      if (line.trim() && /^\s{2,}/.test(line) && item) {
        item.lines.push(line.trim());
        index += 1;
        continue;
      }
      break;
    }

    const indent = (match[1] as string).length;
    const ordered = /^\d/.test(match[2] as string);
    const content = (match[3] as string).trim();
    const depth = Math.max(1, Math.floor((indent - baseIndent) / 2) + 1);

    while (stack.length > depth) stack.pop();
    if (stack.length === depth) {
      // 同级：沿用当前列表（有序/无序标记变了就另起一个兄弟列表）
      const current = top();
      if (current.node.ordered !== ordered) {
        const parent = stack[stack.length - 2];
        const sibling: ListNode = { ordered, items: [] };
        if (parent) {
          const parentItem = parent.node.items[parent.node.items.length - 1];
          if (parentItem) parentItem.children = sibling;
        }
        current.node = sibling;
      }
    }
    while (stack.length < depth) {
      const parent = top();
      const item = lastItem();
      const child: ListNode = { ordered, items: [] };
      if (item) item.children = child;
      else parent.node.items.push({ lines: [''], children: child });
      stack.push({ depth: stack.length + 1, node: child });
    }

    top().node.items.push({ lines: [content], children: null });
    index += 1;
  }

  return { html: serializeList(root), consumed: index };
}

/** 正文里的图片链接换成 EPUB/HTML 内部路径。 */
export function rewriteImageUrls(markdown: string, mapping: Record<string, string>): string {
  if (!markdown) return '';
  let out = markdown;
  for (const [url, target] of Object.entries(mapping)) {
    if (!url) continue;
    out = out.split(url).join(target);
  }
  return out;
}

const RE_IMAGE_ONLY_LINE = /^[ \t]*!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)[ \t]*$/;

/**
 * 知乎图片地址归一：CDN 子域（pic1/picx/pica）、`/50/` 前缀、尺寸后缀与查询串
 * 都是同一张图的不同分发地址，不能当成两张不同的图片。
 * 非知乎地址保持原样，避免把 `?v=1` / `?v=2` 这类真正不同的图误合并。
 */
export function canonicalImageKey(url: string): string {
  const text = String(url ?? '').trim();
  if (!/^https?:\/\/[^/]*zhimg\.com\//i.test(text) && !/^\/\/[^/]*zhimg\.com\//i.test(text)) {
    return text;
  }
  return text
    .replace(/^(?:https?:)?\/\/[^/]+\//i, '')
    .replace(/^\d+\//, '')
    .replace(/_(?:\d+w|hd|xl|r|b|md|sd|xs|s|l)(?=\.[a-z0-9]+(?:[?&]|$))/i, '')
    .split('?')[0]!
    .toLowerCase();
}

/**
 * 折叠「同一位置连插两次」的相同图片（只处理相邻的同图，正文隔开的复用保留）。
 *
 * 旧缓存里有些 HTTP-SSR 正文把懒加载图与 noscript 兜底图各转了一次，
 * 甚至同一张图挂着 picx / pic1 两个 CDN 地址，下载成了两个不同文件名；
 * 直接渲染就会在 EPUB / HTML / Markdown 里连出两张一模一样的图。
 * 在排版阶段折叠一次，老数据不必重抓也能修好。
 */
export function collapseAdjacentDuplicateImages(markdown: string): string {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let lastImageKey: string | null = null;
  let pendingBlank = 0;
  let started = false;

  const flushBlank = (): void => {
    if (started) for (let i = 0; i < pendingBlank; i += 1) out.push('');
    pendingBlank = 0;
  };

  for (const line of lines) {
    const image = RE_IMAGE_ONLY_LINE.exec(line);
    if (image) {
      const key = canonicalImageKey(image[1] ?? '');
      if (key && key === lastImageKey) {
        pendingBlank = 0;
        continue;
      }
      flushBlank();
      out.push(line);
      lastImageKey = key;
      started = true;
      continue;
    }
    if (!line.trim()) {
      if (started) pendingBlank += 1;
      continue;
    }
    flushBlank();
    out.push(line);
    lastImageKey = null;
    started = true;
  }
  return out.join('\n');
}

/** 去掉没本地化的外部图片链接（避免电子书里出现死图）。 */
export function stripExternalImages(markdown: string): string {
  return stripImages(markdown, /!\[[^\]]*\]\((?:https?:)?\/\/[^)]*\)/g);
}

/** 去掉所有图片（无图模式）。 */
export function stripAllImages(markdown: string): string {
  return stripImages(markdown, /!\[[^\]]*\]\([^)]*\)/g);
}

/**
 * 摘掉图片。图片独占一行时连整行一起去掉：知乎视频卡的外链文字是
 * `[` / 缩略图 / 视频地址与说明，三行连在一起；如果只清空中间一行，会留下空行把链接拆成两段。
 * 行内的图片仍只删图片本身，不动前后文字。
 */
function stripImages(markdown: string, image: RegExp): string {
  const wholeLine = new RegExp(`^[ \\t]*${image.source}[ \\t]*(?:\\r?\\n|$)`, 'gm');
  return String(markdown ?? '').replace(wholeLine, '').replace(new RegExp(image.source, 'g'), '');
}
