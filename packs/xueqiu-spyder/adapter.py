"""雪球技能绑定层：把本地 xueqiu-spyder 的抓取能力包成宿主 NDJSON 协议命令。

刻意不修改技能的核心抓取语义——`vendor/` 是 `C:\\Users\\git\\.dsh\\skills\\xueqiu-spyder`
的副本，只把分页等待接进全局节奏器、并让 Chrome 路径按需探测。
字段名在这一层统一转成宿主的 camelCase 契约。
"""
import logging
import os
import re
import sys
import time

logger = logging.getLogger(__name__)

PACK_DIR = os.path.dirname(os.path.abspath(__file__))
VENDOR_DIR = os.path.join(PACK_DIR, "vendor")

# 必须在导入 vendor.crawler 之前设好：模块加载时会读这些环境变量
_base_port = int(os.environ.get("BOOK_STUDIO_DEBUG_PORT") or os.environ.get("ZHIHU_DEBUG_PORT") or "9223")
os.environ.setdefault("XUEQIU_DEBUG_PORT", str(_base_port + 1))
_data_dir = os.environ.get("BOOK_STUDIO_DATA_DIR") or os.environ.get("ZHIHU_STUDIO_DATA_DIR") or PACK_DIR
os.environ.setdefault("XUEQIU_PROFILE_DIR", os.path.join(_data_dir, "xueqiu-browser-profile"))
_chrome = os.environ.get("BOOK_STUDIO_CHROME_PATH") or os.environ.get("ZHIHU_CHROME_PATH")
if _chrome:
    os.environ.setdefault("XUEQIU_CHROME_PATH", _chrome)

# 包根目录必须排在 vendor/ 前面：同名模块以包自己的为准（如 cover.py）。
# 引擎进程启动时已把 PACK_DIR 放进 sys.path，若只补插 VENDOR_DIR，vendor/cover.py
# 会盖过包根 cover.py，`compose_cover(..., style=...)` 参数对不上，封面就合成不出来。
for _path in (VENDOR_DIR, PACK_DIR):
    if _path in sys.path:
        sys.path.remove(_path)
    sys.path.insert(0, _path)

import config as skill_config  # noqa: E402
import pacer  # noqa: E402

_delay = os.environ.get("BOOK_STUDIO_REQUEST_DELAY") or os.environ.get("ZHIHU_REQUEST_DELAY")
if _delay:
    try:
        skill_config.REQUEST_DELAY = max(0.3, float(_delay))
    except ValueError:
        pass

import archive as skill_archive  # noqa: E402
import htmldown as skill_htmldown  # noqa: E402
from book_crawler import BookCrawler, parse_target  # noqa: E402
from crawler import CrawlerError  # noqa: E402


class CoverUnsupported(RuntimeError):
    """缺 Pillow——宿主据此退回文字封面页，而不是当成失败。"""


class CoverFailed(RuntimeError):
    """封面这次没合成出来。"""


def to_ms(value):
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        return 0
    if number <= 0:
        return 0
    return int(number * 1000) if number < 1e11 else int(number)


def is_column(status):
    if status.get("is_column") or status.get("title"):
        return True
    target = str(status.get("target") or "")
    return bool(re.fullmatch(r"/\d+/\d+", target))


def derive_title(status, markdown_body=""):
    title = str(status.get("title") or "").strip()
    if title:
        return title
    plain = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", markdown_body or "")
    plain = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", plain)
    plain = re.sub(r"[#>*`~|]+", " ", plain)
    plain = re.sub(r"[（(]\s*[)）]", " ", plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    if not plain:
        return "雪球动态 %s" % skill_archive.date_string(status.get("created_at") or 0)
    return plain[:24].strip() or "雪球动态 %s" % skill_archive.date_string(status.get("created_at") or 0)


def status_url(status):
    target = str(status.get("target") or "")
    if target.startswith("http"):
        return target
    if target.startswith("/"):
        return "https://xueqiu.com" + target
    return "https://xueqiu.com/statuses/" + str(status.get("id") or "")


def status_body(status):
    """从列表/详情 JSON 的 status 里取正文 HTML，并判断是否只是摘要、必须补详情。

    雪球列表接口里 `description`（HTML 摘要）与 `text`（纯文本）都可能被截断；
    专栏长文（有 title 或 /<uid>/<id> 的 target）列表只给一段问答/开头摘要，
    即使不以 ... 结尾也不是正文。空标签、只有图片的内容同样不能算完整正文。
    """
    desc = str(status.get("description") or "")
    text = str(status.get("text") or "")
    html = desc if len(desc) >= len(text) else text
    plain = re.sub(r"<[^>]+>", "", desc).strip()
    truncated = (
        not html.strip()
        or not plain
        or is_column(status)
        or (not text.strip() and plain.endswith(("...", "…")))
    )
    return html, truncated


def profile_to_contract(profile):
    return {
        "token": str(profile.get("user_id") or ""),
        "screenName": str(profile.get("screen_name") or ""),
        "headline": "",
        "description": str(profile.get("description") or ""),
        "avatarUrl": str(profile.get("avatar_url") or ""),
        "profileUrl": str(profile.get("profile_url") or ""),
        "answersCount": int(profile.get("status_count") or 0),
        "articlesCount": 0,
        "pinsCount": 0,
        "followersCount": int(profile.get("followers_count") or 0),
        "source": "xueqiu",
    }


def status_to_ref(status):
    user = status.get("user") or {}
    return {
        "id": str(status.get("id") or status.get("status_id") or ""),
        "kind": "article" if is_column(status) else "answer",
        "url": status_url(status),
        "title": derive_title(status, str(status.get("description") or status.get("text") or "")),
        "createdAt": to_ms(status.get("created_at")),
        "voteup": int(status.get("like_count") or 0),
        "commentCount": int(status.get("reply_count") or 0),
        "author": str(status.get("screen_name") or user.get("screen_name") or ""),
        "authorToken": str(status.get("user_id") or user.get("id") or ""),
    }


def _module_version(name):
    try:
        module = __import__(name)
    except Exception:
        return None
    return getattr(module, "__version__", "已安装")


class Adapter:
    """一个进程一个 Adapter：浏览器会话、资料缓存与列表正文缓存跨命令复用。"""

    def __init__(self, sink=None, crawler=None):
        self.sink = sink
        self.crawler = crawler
        self._injected_crawler = crawler is not None
        self.profile_cache = {}
        # 列表接口已带出的 status 原文；正文完整时可直接用，省掉逐篇联网请求。
        self.status_cache = {}
        # 连续空正文计数：200 空正文也可能是风控，连续 3 篇即停本轮
        self._empty_detail_streak = 0

    def bind(self, sink):
        self.sink = sink

    def _blocked_error(self, reason="HTTP 567 安全策略拦截"):
        # 567 / 安全验证页 / 连续空正文都是风控：立刻通知统一节奏器退让并冷却
        pacer.report_risk()
        message = (
            "雪球暂时限制了本机访问（%s），本次抓取已停止；"
            "请等待几小时后再试，或先用雪球 App 确认账号正常" % reason
        )
        self.sink and self.sink.log(message, level="warn", scope="detail")
        return CrawlerError(message)

    def _record_detail_body(self, body_md):
        if (body_md or "").strip():
            self._empty_detail_streak = 0
            return
        self._empty_detail_streak += 1
        pacer.report_risk()
        if self._empty_detail_streak >= 3:
            raise self._blocked_error("连续 3 篇正文为空，疑似被风控")

    @staticmethod
    def _crawler_alive(crawler):
        """缓存的抓取器还连着浏览器、且有可用上下文吗？

        Chrome 被关掉后，进程里缓存的 Playwright 连接对象还在：
        - 彻底断开时 contexts 会变成空列表，继续拿 contexts[0] 就是 IndexError；
        - 正常关闭时 is_connected()/contexts 可能还来不及更新，需要发一次本地 CDP 读取确认上下文真能用。

        但 cookies() 偶发 CDP 抖动不能当成「连接已死」：每次误判都会重建 Playwright 驱动、
        反复 attach 同一个 Chrome，正是 2026-12-30 学知利行任务反复卡死前的固定前兆。
        这里对瞬时错误重试一次，并把原因写进日志，避免静默重建。
        """
        browser = getattr(crawler, "_browser", None)
        if browser is None or not browser.is_connected():
            return False
        contexts = browser.contexts
        if not contexts:
            return False
        for attempt in range(2):
            try:
                contexts[0].cookies()
                return True
            except Exception as error:  # noqa: BLE001
                text = str(error)
                if attempt == 0:
                    time.sleep(0.2)  # pacing-ok: 本地 CDP 探活重试，不是 HTTP 请求
                    continue
                logger.warning("浏览器探活失败（判定断开）：%s", text[:200])
                return False
        return False

    @staticmethod
    def _browser_context(crawler):
        """取当前浏览器上下文；连接恰好在这时断掉时给出可读的抓取错误。"""
        if not Adapter._crawler_alive(crawler):
            raise CrawlerError("浏览器连接已断开，请重试")
        return crawler._browser.contexts[0]

    def _ensure_crawler(self):
        if self.crawler is not None:
            if self._injected_crawler:
                return self.crawler
            if self._crawler_alive(self.crawler):
                return self.crawler
        if self.crawler is not None:
            if self.sink:
                self.sink.log("浏览器连接已断开，正在重新连接…", level="warn", scope="session")
            try:
                self.crawler.close()
            except Exception:
                pass
            self.crawler = None
        if self.sink:
            self.sink.log("正在连接本机 Chrome（调试端口 %s）…" % os.environ.get("XUEQIU_DEBUG_PORT"), scope="session")
        try:
            self.crawler = BookCrawler()
        except CrawlerError:
            raise
        except Exception as error:  # noqa: BLE001
            raise CrawlerError("连接浏览器失败：%s" % error)
        return self.crawler

    def _login_cookies(self):
        crawler = self._ensure_crawler()
        ctx = self._browser_context(crawler)
        cookies = {item["name"]: item["value"] for item in ctx.cookies(["https://xueqiu.com"])}
        return cookies

    # ------------------------------------------------------------ 命令
    def hello(self, args):
        import platform

        features = ["browser_login", "auth_status", "profile", "images", "incremental", "selftest"]
        if _module_version("PIL") is not None:
            features.append("cover")
        return {
            "engine": {"id": "xueqiu-spyder", "version": "1.0.0", "protocol": 1},
            "runtime": {
                "python": sys.version.split()[0],
                "platform": platform.platform(),
                "skillDir": VENDOR_DIR,
                "playwright": _module_version("playwright"),
                "pillow": _module_version("PIL"),
            },
            "capabilities": {
                "sources": ["author_articles", "author_answers", "author_activity"],
                "features": features,
            },
        }

    def auth_status(self, args):
        cookies = self._login_cookies()
        logged = bool(cookies.get("u") or cookies.get("xq_a_token"))
        return {
            "loggedIn": logged,
            "name": cookies.get("u", ""),
            "note": "" if logged else "雪球匿名可读；如果要抓登录后可见的内容，点「登录雪球」一次即可",
        }

    def auth_login(self, args):
        timeout_ms = int(args.get("timeoutMs") or 180000)
        crawler = self._ensure_crawler()
        ctx = self._browser_context(crawler)
        page = ctx.new_page()
        try:
            page.goto("https://xueqiu.com/", wait_until="domcontentloaded", timeout=20000)
            self.sink and self.sink.log("已打开雪球登录页，请在浏览器里完成登录", scope="auth")
            deadline = time.time() + max(10, timeout_ms // 1000)
            while time.time() < deadline:
                cookies = {item["name"]: item["value"] for item in ctx.cookies(["https://xueqiu.com"])}
                if cookies.get("u") or cookies.get("xq_a_token"):
                    name = cookies.get("u", "")
                    self.sink and self.sink.log("雪球登录成功：%s" % (name or "(已登录)"), scope="auth")
                    return {"loggedIn": True, "name": name}
                self.sink and self.sink.progress("auth.login", int(time.time()), int(deadline), "等待登录…")
                pacer.wait(2)  # pacing-ok: 登录轮询，不是 HTTP 请求
            return {"loggedIn": False, "name": ""}
        finally:
            try:
                page.close()
            except Exception:
                pass

    def profile_resolve(self, args):
        target = str(args.get("target") or "").strip()
        if not target:
            raise ValueError("目标为空")
        crawler = self._ensure_crawler()
        uid, _hint = crawler.resolve_target(target)
        profile = self.profile_cache.get(uid)
        if profile is None:
            profile = profile_to_contract(crawler.get_profile(uid))
            self.profile_cache[uid] = profile
        return {"profile": profile}

    def source_list(self, args):
        kind = str(args.get("kind") or "article")
        if kind not in ("article", "answer", "activity"):
            raise ValueError("未知内容类型：%s" % kind)
        uid = str(args.get("target") or "").strip()
        if not uid:
            raise ValueError("缺少作者标识")
        max_pages = args.get("maxPages")
        limit = int(max_pages) if max_pages else None
        known = {str(value) for value in (args.get("knownIds") or []) if str(value).strip()}
        stop_on_known = bool(args.get("stopOnKnownPage")) and bool(known)
        source = "column" if kind == "article" else "timeline"

        def wanted(status):
            if kind == "article":
                return is_column(status)
            if kind == "answer":
                return not is_column(status)
            return True

        def stop_when(statuses):
            return stop_on_known and all(str(item.get("id")) in known for item in statuses)

        crawler = self._ensure_crawler()
        count = 0
        pages = 0
        for page_num, statuses in crawler.iter_timeline(uid, max_pages=limit, stop_when=stop_when, source=source):
            pages = page_num
            for status in statuses:
                if str(status.get("id") or ""):
                    self.status_cache[str(status["id"])] = status
                if not wanted(status):
                    continue
                ref = status_to_ref(status)
                if not ref["id"] or (stop_on_known and ref["id"] in known):
                    continue
                count += 1
                self.sink.item(ref)
                self.sink.stats(ms=0, status=200, kind="list")
            if self.sink:
                self.sink.progress("list.%s" % kind, count, 0, "已列出 %d 条" % count)
        self.sink and self.sink.log(
            "%s 列表完成：取到 %d 条（%d 页）" % (kind, count, pages), scope="list"
        )
        return {"count": count, "totals": count, "mode": "browser"}

    def item_detail(self, args):
        item_id = str(args.get("id") or "")
        url = str(args.get("url") or "")
        if not item_id or not url:
            raise ValueError("缺少 id 或 url")
        image_mode = str(args.get("imageMode") or "original")
        assets_dir = str(args.get("assetsDir") or "")
        status = self.status_cache.get(item_id) or {}
        html, truncated = status_body(status)
        title = str(status.get("title") or args.get("title") or "").strip()
        route = "list"
        detail = {}

        # 路由顺序：列表缓存 → 同页详情 JSON 接口 → 单次 DOM 兜底。
        # 任何一步拿到可读正文就停，绝不为了一篇正文反复导航详情页。
        body_md, images = skill_htmldown.html_to_markdown(html)
        if truncated or not body_md.strip():
            crawler = self._ensure_crawler()
            api = crawler.fetch_status_detail(item_id)
            if api and api.get("blocked"):
                raise self._blocked_error(str(api.get("error") or "HTTP 567 安全策略拦截"))
            if api and api.get("ok"):
                api_html = str(api.get("html") or api.get("text") or "")
                api_md, api_images = skill_htmldown.html_to_markdown(api_html)
                if api_md.strip():
                    html, body_md, images = api_html, api_md, api_images
                    title = title or str(api.get("title") or "").strip()
                    route = "api"
            if route == "list":
                detail = crawler.fetch_detail(url) or {}
                if detail.get("blocked"):
                    raise self._blocked_error(str(detail.get("error") or "HTTP 567 安全策略拦截"))
                dom_html = str(detail.get("html") or "")
                dom_md, dom_images = skill_htmldown.html_to_markdown(dom_html)
                if dom_md.strip():
                    html, body_md, images = dom_html, dom_md, dom_images
                    title = title or str(detail.get("title") or "").strip()
                    route = "dom"
            if route == "list" and truncated:
                # 列表缓存只是摘要，详情接口与详情页都没拿到正文：绝对不能把摘要当完整正文写进书里。
                # 清空正文并计入连续失败，宿主会标为失败、跳过成书、连续 3 篇急停，下次自动补抓。
                self.sink and self.sink.log(
                    "只拿到列表摘要，详情接口与详情页均不可用：%s" % url, level="warn", scope="detail"
                )
                html, body_md, images = "", "", []
        self._record_detail_body(body_md)
        if not body_md.strip():
            self.sink and self.sink.log("正文为空：%s" % url, level="warn", scope="detail")
        saved = []
        if image_mode != "none" and images and assets_dir:
            crawler = self._ensure_crawler()
            os.makedirs(assets_dir, exist_ok=True)
            for index, img_url in enumerate(images[:30], 1):
                name = skill_archive.image_filename(item_id, index, img_url)
                path = os.path.join(assets_dir, name)
                if os.path.exists(path) and os.path.getsize(path) > 512:
                    saved.append({"url": img_url, "file": name, "bytes": os.path.getsize(path), "route": "cache"})
                    continue
                data = crawler.fetch_binary(img_url, referer=url)
                if not data:
                    continue
                with open(path, "wb") as handle:
                    handle.write(data)
                saved.append({"url": img_url, "file": name, "bytes": len(data), "route": "download"})
                self.sink.stats(ms=0, status=200, bytes_=len(data), kind="image")
        user = status.get("user") or {}
        return {
            "item": {
                "id": item_id,
                "kind": args.get("kind") or ("article" if is_column({"target": url}) else "answer"),
                "title": title or str(args.get("title") or "").strip(),
                "url": url,
                "author": str(args.get("author") or status.get("screen_name") or user.get("screen_name") or ""),
                "authorToken": str(status.get("user_id") or user.get("id") or ""),
                "createdAt": to_ms(status.get("created_at")),
                "voteup": int(status.get("like_count") or 0),
                "commentCount": int(status.get("reply_count") or 0),
                "bodyMd": body_md,
                "images": saved,
                "detailRoute": route,
                "warnings": [] if body_md.strip() else ["正文为空"],
            }
        }

    def comments_fetch(self, args):
        raise RuntimeError("雪球引擎不支持抓评论")

    def asset_fetch(self, args):
        url = str(args.get("url") or "")
        target_dir = str(args.get("dir") or "")
        name = str(args.get("name") or "asset.bin")
        referer = str(args.get("referer") or "https://xueqiu.com/")
        if not url or not target_dir:
            raise ValueError("缺少 url 或 dir")
        crawler = self._ensure_crawler()
        candidates = crawler.avatar_candidates(url)
        data = None
        for candidate in candidates:
            data = crawler.fetch_binary(candidate, referer=referer)
            if data:
                break
        if not data:
            raise CrawlerError("下载失败：%s" % url)
        os.makedirs(target_dir, exist_ok=True)
        path = os.path.join(target_dir, name)
        with open(path, "wb") as handle:
            handle.write(data)
        return {"path": path, "bytes": len(data)}

    def cover_render(self, args):
        image_path = str(args.get("imagePath") or "")
        out_dir = str(args.get("outDir") or "")
        name = str(args.get("name") or "cover.jpg")
        title = str(args.get("title") or "")
        subtitle = str(args.get("subtitle") or "")
        style = str(args.get("style") or "blur")
        if not out_dir or not image_path:
            raise ValueError("缺少 imagePath 或 outDir")
        if not os.path.isfile(image_path):
            raise CoverFailed("图片不存在：%s" % image_path)
        try:
            import cover as cover_mod  # noqa: F811
        except Exception as error:  # noqa: BLE001
            raise CoverUnsupported("缺 Pillow，无法合成封面：%s" % error)
        os.makedirs(out_dir, exist_ok=True)
        out_path = os.path.join(out_dir, name)
        info = cover_mod.compose_cover(image_path, title, subtitle, out_path=out_path, style=style)
        width, height = info.get("size") or (0, 0)
        box = info.get("image_box") or (0, 0, 0, 0)
        return {
            "path": out_path,
            "bytes": int(info.get("bytes") or 0),
            "width": int(width),
            "height": int(height),
            "style": info.get("style", style),
            "mode": info.get("mode", ""),
            "titleSize": int(info.get("title_size") or 0),
            "subtitleSize": int(info.get("subtitle_size") or 0),
            "titleLines": list(info.get("title_lines") or []),
            "subtitleLines": list(info.get("subtitle_lines") or []),
            "imageBox": [int(box[0]), int(box[1]), int(box[2]), int(box[3])],
            "ink": info.get("ink", ""),
        }

    def selftest(self, args):
        checks = []

        def add(name, ok, detail=""):
            checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})

        add("技能目录", os.path.isdir(VENDOR_DIR), VENDOR_DIR)
        add("playwright", _module_version("playwright") is not None, _module_version("playwright") or "未安装")
        add("Pillow", _module_version("PIL") is not None, _module_version("PIL") or "未安装")
        add("Chrome/Edge", bool(os.environ.get("XUEQIU_CHROME_PATH")), os.environ.get("XUEQIU_CHROME_PATH") or "未找到")
        md, images = skill_htmldown.html_to_markdown("<p>你好 <b>雪球</b></p><img src='https://xavatar.imedao.com/a.jpg'>")
        add("HTML→Markdown", "你好" in md and len(images) == 1, md[:40])
        add("目标解析", parse_target("https://xueqiu.com/u/1720252828") == ("uid", "1720252828"), "支持链接 / UID / 昵称")
        sample = {
            "id": 376934652,
            "created_at": 1715000000000,
            "title": "《小兵张嘎学财务》之一",
            "description": "<p>正文</p>",
            "target": "/1720252828/376934652",
            "like_count": 12,
            "reply_count": 3,
            "screen_name": "治雨",
            "user_id": 1720252828,
        }
        ref = status_to_ref(sample)
        add(
            "列表归一化",
            ref["id"] == "376934652"
            and ref["kind"] == "article"
            and ref["createdAt"] == 1715000000000
            and ref["voteup"] == 12
            and ref["commentCount"] == 3
            and ref["author"] == "治雨"
            and ref["url"] == "https://xueqiu.com/1720252828/376934652",
            "专栏长文 → article",
        )
        short = dict(sample)
        short.pop("title", None)
        short["target"] = ""
        short["description"] = "今天聊两句"
        add("动态归一化", status_to_ref(short)["kind"] == "answer", "短动态 → answer")
        return {"checks": checks, "ok": all(item["ok"] for item in checks)}

    def shutdown(self, args):
        try:
            if self.crawler is not None:
                self.crawler.close()
        except Exception:
            pass
        self.crawler = None
        return {"closed": True}
