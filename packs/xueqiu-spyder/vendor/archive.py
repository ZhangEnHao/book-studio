"""归档层：把一篇篇文章写成 Markdown、维护目录索引与元数据。

目录约定（与方案一致）::

    <用户目录>/
        00_目录.md
        _meta.json
        _topics.json
        _assets/
        _raw/
        01_主题名/2024-05-06-标题.md
"""
import json
import logging
import os
import re
from datetime import datetime

logger = logging.getLogger(__name__)

INVALID_CHARS = re.compile(r'[\\/:*?"<>|\r\n\t\x00-\x1f]')
MULTI_SPACE = re.compile(r"\s+")

ASSETS_DIR = "_assets"
RAW_DIR = "_raw"
INDEX_NAME = "00_目录.md"
META_NAME = "_meta.json"
TOPICS_NAME = "_topics.json"

MAX_NAME_LEN = 80


def sanitize_component(text, max_len=MAX_NAME_LEN):
    """清洗成合法的 Windows 文件名片段。"""
    text = (text or "").strip()
    text = INVALID_CHARS.sub("_", text)
    text = MULTI_SPACE.sub(" ", text).strip()
    text = text.replace("【", "[").replace("】", "]")
    text = text.strip(" ._")
    if len(text) > max_len:
        text = text[:max_len].rstrip(" ._")
    return text or "无标题"


def ms_to_datetime(ms):
    try:
        return datetime.fromtimestamp((ms or 0) / 1000)
    except (ValueError, OSError, TypeError):
        return datetime(1970, 1, 1)


def date_string(ms):
    return ms_to_datetime(ms).strftime("%Y-%m-%d")


def time_string(ms):
    return ms_to_datetime(ms).strftime("%Y-%m-%d %H:%M")


def build_filename(created_at, title, taken=None):
    """【发表时间-原文标题】.md"""
    taken = taken if taken is not None else set()
    stem = f"{date_string(created_at)}-{sanitize_component(title)}"
    candidate = stem
    index = 2
    while candidate.lower() in taken:
        candidate = f"{stem}-{index}"
        index += 1
    taken.add(candidate.lower())
    return candidate + ".md"


def _yaml_value(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value)
    if text == "" or re.search(r'[:#\[\]{}"\'\\]|^\s|\s$', text):
        return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return text


class Archive:
    def __init__(self, root):
        self.root = os.path.abspath(root)
        self.assets_dir = os.path.join(self.root, ASSETS_DIR)
        self.raw_dir = os.path.join(self.root, RAW_DIR)
        for path in (self.root, self.assets_dir, self.raw_dir):
            os.makedirs(path, exist_ok=True)

    # ---------- 原始数据缓存 ----------
    def raw_path(self, name):
        return os.path.join(self.raw_dir, name)

    def save_raw_json(self, name, data):
        path = self.raw_path(name)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        return path

    def load_raw_json(self, name):
        path = self.raw_path(name)
        if not os.path.exists(path):
            return None
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as exc:
            logger.warning(f"读取缓存失败 {path}: {exc}")
            return None

    # ---------- 资产 ----------
    def save_asset(self, filename, data):
        path = os.path.join(self.assets_dir, filename)
        with open(path, "wb") as f:
            f.write(data)
        return path

    def asset_path(self, filename):
        return os.path.join(self.assets_dir, filename)

    # ---------- 文章 ----------
    def write_article(self, article, topic_dir, filename):
        """写单个 Markdown，返回 (绝对路径, 相对路径)。

        topic_dir 可能带二级目录（如 01_投资标的/中远海控），
        正文里的图片相对路径要按实际深度回退。
        """
        topic_path = os.path.join(self.root, *topic_dir.replace("\\", "/").split("/"))
        os.makedirs(topic_path, exist_ok=True)
        path = os.path.join(topic_path, filename)
        up = "../" * (len(topic_dir.replace("\\", "/").split("/")))

        body = article.get("body", "")
        for url, local in (article.get("image_map") or {}).items():
            body = body.replace(url, f"{up}{ASSETS_DIR}/{local}")

        lines = [
            "---",
            f"title: {_yaml_value(article.get('title', ''))}",
            f"date: {_yaml_value(time_string(article.get('created_at')))}",
            f"author: {_yaml_value(article.get('author', ''))}",
            f"source: {_yaml_value(article.get('url', ''))}",
            f"status_id: {_yaml_value(article.get('id', ''))}",
            f"is_column: {_yaml_value(bool(article.get('is_column')))}",
            f"topic: {_yaml_value(article.get('topic', ''))}",
        ]
        if article.get("series"):
            lines.append(f"series: {_yaml_value(article['series'])}")
            if article.get("series_no") is not None:
                lines.append(f"series_no: {int(article['series_no'])}")
        lines += [
            f"reply_count: {int(article.get('reply_count') or 0)}",
            f"like_count: {int(article.get('like_count') or 0)}",
            "---",
            "",
            f"# {article.get('title', '无标题')}",
            "",
        ]
        meta_bits = [
            time_string(article.get("created_at")),
            f"评论 {int(article.get('reply_count') or 0)}",
            f"点赞 {int(article.get('like_count') or 0)}",
        ]
        if article.get("url"):
            meta_bits.append(f"[原文]({article['url']})")
        lines.append("> " + " · ".join(meta_bits))
        lines.append("")

        if article.get("retweeted_from"):
            lines.append(f"> 转发自 @{article['retweeted_from']}")
            lines.append("")

        lines.append(body.strip())
        lines.append("")

        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(lines))

        rel = os.path.join(topic_dir, filename).replace("\\", "/")
        return path, rel

    # ---------- 索引 ----------
    def write_index(self, meta, topics, articles_by_id):
        lines = [
            f"# {meta.get('book_title') or (meta.get('screen_name', '') + '雪球文集')}",
            "",
            f"> 作者：{meta.get('screen_name', '')}　|　用户主页：{meta.get('profile_url', '')}  ",
            f"> 归档时间：{meta.get('archived_at', '')}  ",
            f"> 共 {meta.get('article_count', 0)} 篇，分 {len(topics)} 个主题（按投资角度）  ",
        ]
        if meta.get("description"):
            lines.append(f"> 简介：{meta['description']}")
        lines += ["", "---", ""]

        for topic in topics:
            lines.append(f"## {topic['name']}（{len(topic['articles'])} 篇）")
            lines.append("")
            groups = topic.get("groups") or [
                {"name": "", "articles": topic["articles"], "dir": topic["dir"]}]
            for group in groups:
                if group.get("name"):
                    lines.append(f"### {group['name']}（{len(group['articles'])} 篇）")
                    lines.append("")
                    prefix = group["dir"]
                else:
                    prefix = group["dir"]
                for art_id in group["articles"]:
                    art = articles_by_id.get(str(art_id))
                    if not art:
                        continue
                    rel = art.get("rel_path", "")
                    link = rel.replace(" ", "%20") if rel else ""
                    lines.append(
                        f"- [{date_string(art.get('created_at'))} {art.get('title', '')}]({link})")
                lines.append("")

        path = os.path.join(self.root, INDEX_NAME)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(lines))
        return path

    def write_meta(self, meta):
        path = os.path.join(self.root, META_NAME)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)
        return path


def image_filename(status_id, index, url):
    """img-<状态ID>-<n>.<ext>"""
    ext = ".jpg"
    cleaned = (url or "").split("?")[0]
    m = re.search(r"\.(png|jpe?g|gif|webp|bmp)$", cleaned, re.I)
    if m:
        ext = "." + m.group(1).lower().replace("jpeg", "jpg")
    return f"img-{status_id}-{index}{ext}"
