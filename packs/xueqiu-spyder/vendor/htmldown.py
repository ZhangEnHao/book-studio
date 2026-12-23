"""极简 HTML -> Markdown 转换器（仅用标准库）。

雪球正文常见的标签是 p / br / a / strong / em / blockquote / img / ul / li / h1-h6。
这里做"够用且稳"的转换，不追求完整 CommonMark 语义：
- 所有块级标签都会切成独立段落
- <br> 当作段内换行（输出两个空格 + 换行，保留在渲染时的视觉换行）
- <a href> 保留为 [文字](链接)
- <img> 收集到 images 列表，src 交给调用方决定是否改写为本地路径
"""
from html.parser import HTMLParser
import re

HIDDEN_RE = re.compile(
    r'(?is)<(p|div|span|section)\b[^>]*style="[^"]*display\s*:\s*none[^"]*"[^>]*>.*?</\1\s*>')
SOURCE_PREFIX_RE = re.compile(
    r"^\s*来源[：:]\s*雪球App[，,]\s*作者[：:]\s*[^\s，,]{1,30}[，,]\s*")
EMOJI_HOSTS = ("assets.imedao.com/ugc/images/face/", "/images/emoji", "emoji_")


def _is_emoji(url):
    lower = (url or "").lower()
    return any(marker in lower for marker in EMOJI_HOSTS)

# 这些标签一出现就切断当前段落
BLOCK_TAGS = {
    "p", "div", "section", "article", "header", "footer", "main", "aside",
    "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol", "li",
    "pre", "figure", "figcaption", "tr", "table", "hr",
}
SKIP_TAGS = {"script", "style", "noscript", "svg", "iframe", "video", "audio"}
HEADING_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}


class HtmlToMarkdown(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []
        self.buf = []
        self.images = []
        self._skip_depth = 0
        self._pre_depth = 0
        self._quote_depth = 0
        self._lists = []          # [{'tag': 'ul'|'ol', 'index': int}]
        self._pending_prefix = ""  # 下一个块的前缀（列表符号 / 标题井号）
        self._href = []           # [(href, buf_index)]
        self._markers = []        # [(marker, buf_index)]
        self._table_row = None

    # ---------- 输出 ----------
    def _flush(self, force=False):
        raw = "".join(self.buf)
        self.buf = []
        text = " ".join(part.strip() for part in raw.split("\n") if part.strip())
        if not text and not force:
            self._pending_prefix = ""
            return
        if self._table_row is not None:
            self._table_row.append(text.replace("|", "/"))
            if not force:
                return
        prefix = self._pending_prefix
        self._pending_prefix = ""
        quote = "> " * self._quote_depth
        if text:
            self.blocks.append(f"{quote}{prefix}{text}")

    def _start_block(self, prefix=""):
        self._flush()
        self._pending_prefix = prefix

    # ---------- HTMLParser 回调 ----------
    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        a = dict(attrs)

        if tag in HEADING_TAGS:
            self._start_block("#" * int(tag[1]) + " ")
        elif tag in ("p", "div", "section", "article", "figure", "figcaption", "main", "aside"):
            self._start_block()
        elif tag == "br":
            if self._pre_depth:
                self.buf.append("\n")
            else:
                self._flush()
        elif tag == "hr":
            self._flush()
            self.blocks.append("---")
        elif tag == "blockquote":
            self._start_block()
            self._quote_depth += 1
        elif tag in ("ul", "ol"):
            self._start_block()
            self._lists.append({"tag": tag, "index": 0})
        elif tag == "li":
            if self._lists:
                cur = self._lists[-1]
                cur["index"] += 1
                mark = f"{cur['index']}. " if cur["tag"] == "ol" else "- "
            else:
                mark = "- "
            self._start_block("  " * max(0, len(self._lists) - 1) + mark)
        elif tag == "pre":
            self._flush()
            self._pre_depth += 1
            self.buf.append("```\n")
        elif tag == "code" and not self._pre_depth:
            self.buf.append("`")
        elif tag == "table":
            self._start_block()
            self._table_row = None
        elif tag == "tr":
            self._flush()
            self._table_row = []
        elif tag in ("td", "th"):
            if self._table_row is None:
                self._table_row = []
        elif tag == "a":
            href = (a.get("href") or "").strip()
            if href and not href.lower().startswith(("javascript:", "#")):
                if href.startswith("//"):
                    href = "https:" + href
                self._href.append((href, len(self.buf)))
        elif tag == "img":
            src = (a.get("data-src") or a.get("src") or a.get("data-original") or "").strip()
            if src:
                if src.startswith("//"):
                    src = "https:" + src
                # 表情符号是内联的小图，归档时丢掉，别混进正文图片
                if _is_emoji(src):
                    return
                self.images.append(src)
                self.buf.append(f"![图{len(self.images)}]({src})")
        elif tag in ("strong", "b"):
            self._markers.append(("**", len(self.buf)))
        elif tag in ("em", "i"):
            if not self._pre_depth:
                self._markers.append(("*", len(self.buf)))

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth:
            return

        if tag == "a" and self._href:
            href, idx = self._href.pop()
            if idx <= len(self.buf):
                text = "".join(self.buf[idx:]).strip()
                del self.buf[idx:]
                if text:
                    self.buf.append(f"[{text}]({href})")
        elif tag in ("strong", "b") and self._markers:
            self._close_marker()
        elif tag in ("em", "i") and self._markers:
            self._close_marker()
        elif tag == "code" and not self._pre_depth:
            self.buf.append("`")
        elif tag == "pre":
            self._pre_depth = max(0, self._pre_depth - 1)
            self.buf.append("\n```")
            self._flush()
        elif tag == "blockquote":
            self._flush()
            self._quote_depth = max(0, self._quote_depth - 1)
        elif tag in ("ul", "ol"):
            self._flush()
            if self._lists:
                self._lists.pop()
        elif tag == "tr":
            if self._table_row:
                self.blocks.append("| " + " | ".join(self._table_row) + " |")
            self._table_row = None
            self._pending_prefix = ""
        elif tag in BLOCK_TAGS:
            self._flush()

    def handle_data(self, data):
        if self._skip_depth:
            return
        if self._pre_depth:
            self.buf.append(data)
        else:
            self.buf.append(data.replace("\r", " ").replace("\n", " "))

    # ---------- 内部 ----------
    def _close_marker(self):
        marker, idx = self._markers.pop()
        if idx > len(self.buf):
            return
        self.buf.insert(idx, marker)
        self.buf.append(marker)

    def markdown(self):
        self._flush()
        out = []
        for block in self.blocks:
            block = block.rstrip()
            if block:
                out.append(block)
        return "\n\n".join(out).strip()


def html_to_markdown(html):
    """把一段 HTML 转成 Markdown，返回 (markdown, images)。"""
    if not html:
        return "", []
    html = HIDDEN_RE.sub("", html)
    parser = HtmlToMarkdown()
    parser.feed(html)
    parser.close()
    text = parser.markdown()
    text = SOURCE_PREFIX_RE.sub("", text)
    return text, [i for i in parser.images if not _is_emoji(i)]
