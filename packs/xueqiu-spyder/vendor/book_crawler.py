"""文集抓取层：在 XueqiuCrawler 之上补齐"整本归档"所需的能力。

不修改原有 crawler.py（保持个股大V功能零风险），只做扩展：

- 目标解析：主页 URL / /u/<uid> / 虚荣路径 / 数字 ID / 用户名 统一成数字 UID
- 用户资料：昵称、简介、粉丝数、头像原图地址
- 全量分页：一直翻到没有更多为止，支持断点停止条件
- 帖子详情：正文 HTML（专栏文章正文在详情页，列表接口只给摘要）
- 二进制下载：头像与正文图片（复用浏览器 Cookie，绕过防盗链）
"""
import logging
import random
import re
import time

import config
import pacer
from crawler import XueqiuCrawler, CrawlerError

logger = logging.getLogger(__name__)

# 头像地址形如 https://xavatar.imedao.com/...jpg!100.png，剥掉后缀即原图
_AVATAR_SUFFIX = re.compile(r"!\d+(?:x\d+)?\.[A-Za-z0-9]+$")

_TIMELINE_JS = """
async (args) => {
    try {
        const url = '/v4/statuses/user_timeline.json?user_id=' + encodeURIComponent(args.uid)
            + '&page=' + args.page + '&count=' + args.count + (args.extra || '');
        const resp = await fetch(url, {credentials: 'include'});
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('json')) {
            return {ok: false, error: 'HTTP ' + resp.status + ' 非 JSON（可能被风控或未登录）'};
        }
        const data = await resp.json();
        if (data.error_code) {
            return {ok: false, error: data.error_description || String(data.error_code)};
        }
        const list = data.statuses || data.list || [];
        return {ok: true, statuses: list, count: data.count || 0, maxPage: data.maxPage || 0};
    } catch (e) {
        return {ok: false, error: String(e)};
    }
}
"""

_COLUMN_JS = """
async (args) => {
    try {
        // 专栏页（/u/<uid>/column）用的就是这个"原发长文"接口，能翻到 maxPage 页
        const url = '/statuses/original/timeline.json?user_id=' + encodeURIComponent(args.uid)
            + '&page=' + args.page + '&count=' + args.count;
        const resp = await fetch(url, {credentials: 'include'});
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('json')) {
            return {ok: false, error: 'HTTP ' + resp.status + ' 非 JSON（可能被风控或未登录）'};
        }
        const data = await resp.json();
        if (data.error_code) {
            return {ok: false, error: data.error_description || String(data.error_code)};
        }
        const list = data.statuses || data.list || [];
        return {ok: true, statuses: list, count: data.count || 0, maxPage: data.maxPage || 0};
    } catch (e) {
        return {ok: false, error: String(e)};
    }
}
"""

_PROFILE_JS = """
async (args) => {
    const out = {screen_name: '', description: '', followers: 0, status_count: 0,
                 avatar: '', avatar_dom: '', address: ''};
    // 登录态下 show.json 可用，匿名会返回 10022，忽略即可
    try {
        const resp = await fetch('/user/show.json?user_id=' + encodeURIComponent(args.uid),
                                 {credentials: 'include'});
        const ct = resp.headers.get('content-type') || '';
        if (ct.includes('json')) {
            const raw = await resp.json();
            if (!raw.error_code) {
                const u = raw.user || raw;
                out.screen_name = u.screen_name || '';
                out.description = u.description || '';
                out.followers = u.followers_count || 0;
                out.status_count = u.status_count || 0;
                out.avatar = u.profile_image_url || u.photo || '';
            }
        }
    } catch (e) {}

    // DOM 兜底（匿名也能拿到，雪球个人主页是服务端渲染）
    const nameEl = document.querySelector('.profiles__hd__info h2, .user-name, h1');
    if (!out.screen_name && nameEl) out.screen_name = (nameEl.textContent || '').trim();

    const avatarEl = document.querySelector('.profiles__hd__avatar img, .avatar img, img.avatar');
    if (avatarEl) {
        out.avatar_dom = avatarEl.getAttribute('src') || avatarEl.getAttribute('data-src') || '';
    }
    if (!out.avatar_dom) {
        const anyImg = Array.from(document.querySelectorAll('img')).find(
            i => (i.getAttribute('src') || '').indexOf('xavatar') >= 0);
        if (anyImg) out.avatar_dom = anyImg.getAttribute('src');
    }

    if (!out.description) {
        const descEl = document.querySelector(
            '.profiles__hd__info > p, .user-desc, .profile__desc, .user__desc');
        if (descEl) out.description = (descEl.textContent || '').trim();
    }
    if (!out.followers) {
        const nums = Array.from(document.querySelectorAll('.friendship-number li a strong'))
            .map(e => (e.textContent || '').replace(/[^0-9]/g, ''));
        if (nums.length >= 2) out.followers = parseInt(nums[1], 10) || 0;
    }
    const addr = document.querySelector('.profiles__address');
    if (addr) out.address = (addr.textContent || '').trim();

    if (!out.screen_name) {
        const t = document.title || '';
        out.screen_name = t.replace(/\\s*-\\s*雪球.*$/, '').trim();
    }
    return out;
}
"""

_DETAIL_JS = """
() => {
    const bodySels = ['.article__bd__detail', '.article__bd', '#articleContent',
                      '.status-content', '.status__content', '.detail__content',
                      '.article__content', '.mb20'];
    let el = null, used = '';
    for (const sel of bodySels) {
        const c = document.querySelector(sel);
        if (c && (c.innerText || '').trim().length > 0) { el = c; used = sel; break; }
    }
    const titleSels = ['.article__bd__title', '.status-title', '.article__title', 'h1'];
    let title = '';
    for (const sel of titleSels) {
        const t = document.querySelector(sel);
        if (t && (t.textContent || '').trim()) { title = t.textContent.trim(); break; }
    }
    const imgs = [];
    if (el) {
        for (const img of el.querySelectorAll('img')) {
            const src = img.getAttribute('data-src') || img.getAttribute('src')
                || img.getAttribute('data-original') || '';
            if (src) imgs.push(src);
        }
    }
    return {
        ok: !!el, selector: used, title: title,
        html: el ? el.innerHTML : '',
        text: el ? (el.innerText || '').trim() : '',
        images: imgs,
    };
}
"""


def parse_target(raw):
    """把用户给的任意写法规整成 ('uid', id) / ('vanity', path) / ('name', 关键词)。"""
    s = (raw or "").strip().strip('"\'')
    if not s:
        raise CrawlerError("目标为空")
    if s.isdigit():
        return "uid", s

    m = re.match(r"^(?:https?://)?(?:www\.)?(?:xueqiu\.com|雪球\.com)/(.*)$", s, re.I)
    path = m.group(1) if m else s
    path = path.split("?")[0].split("#")[0].strip("/")
    parts = [p for p in path.split("/") if p]

    if not parts:
        return "name", s
    if parts[0] in ("u", "user", "people") and len(parts) > 1:
        value = parts[1]
    elif parts[0] in ("statuses", "status", "S", "quote"):
        raise CrawlerError(f"这不是用户主页地址: {raw}")
    else:
        value = parts[0]

    if value.isdigit():
        return "uid", value
    if re.fullmatch(r"[A-Za-z0-9_\-]{2,40}", value) and "/" not in value:
        return "vanity", "/u/" + value
    return "name", value


class BookCrawler(XueqiuCrawler):
    """在真实 Chrome 里完成"整本归档"需要的抓取动作。"""

    # ---------- 目标解析 ----------
    def resolve_target(self, raw):
        kind, value = parse_target(raw)
        if kind == "uid":
            return value, ""
        if kind == "vanity":
            uid = self.resolve_user_id(value)
            if not uid:
                raise CrawlerError(f"无法解析用户地址: {raw}")
            return uid, ""
        uid, name = self.find_user_id(value)
        return uid, name

    # ---------- 用户资料 ----------
    def get_profile(self, user_id):
        page = self._browser.contexts[0].new_page()
        try:
            page.goto(f"https://xueqiu.com/u/{user_id}",
                      wait_until="domcontentloaded", timeout=20000)
            try:
                page.wait_for_selector(".user-name, .user__name", timeout=6000)
            except Exception:
                pass
            info = page.evaluate(_PROFILE_JS, {"uid": str(user_id)})
        except Exception as exc:
            logger.warning(f"读取用户资料失败: {exc}")
            info = {}
        finally:
            page.close()

        avatar = (info.get("avatar") or info.get("avatar_dom") or "").strip()
        if avatar.startswith("//"):
            avatar = "https:" + avatar
        name = (info.get("screen_name") or "").strip() or str(user_id)
        return {
            "user_id": str(user_id),
            "screen_name": name,
            "description": (info.get("description") or "").strip(),
            "followers_count": info.get("followers") or 0,
            "status_count": info.get("status_count") or 0,
            "avatar_url": avatar,
            "profile_url": f"https://xueqiu.com/u/{user_id}",
        }

    def avatar_candidates(self, url):
        """头像原图优先，失败再退回到带尺寸后缀的缩略图。"""
        if not url:
            return []
        if url.startswith("//"):
            url = "https:" + url
        out = []
        raw = _AVATAR_SUFFIX.sub("", url)
        if raw != url:
            out.append(raw)
        out.append(url)
        return out

    # ---------- 列表分页 ----------
    def iter_timeline(self, user_id, max_pages=None, page_size=None, delay=None,
                      stop_when=None, extra="", source="timeline"):
        """逐页产出 statuses 列表。

        source="timeline"：/u/<uid> 动态接口（extra="&type=2" 为专栏 tab，但只有 10 页）
        source="column"  ：/u/<uid>/column 专栏页用的"原发长文"接口，能翻到底（约 22 页）
        stop_when(statuses) 返回 True 时提前结束（增量续爬靠这个）
        """
        page_size = page_size or 20  # 匿名态上限就是 20，传 50 会直接返回"用户未登录"
        delay = config.REQUEST_DELAY if delay is None else delay
        limit = max_pages if max_pages else 10 ** 6
        js = _COLUMN_JS if source == "column" else _TIMELINE_JS
        warm_url = (f"https://xueqiu.com/{user_id}/column" if source == "column"
                    else f"https://xueqiu.com/u/{user_id}")

        page = self._browser.contexts[0].new_page()
        try:
            # 预热：先走一次首页，让雪球下发匿名 token，再进目标页
            page.goto(config.XUEQIU_HOME, wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(1500)
            page.goto(warm_url, wait_until="domcontentloaded", timeout=20000)
            try:
                page.wait_for_selector(".timeline__item, .profiles__hd__info, .column__item",
                                       timeout=10000)
            except Exception:
                pass
            page.wait_for_timeout(1200)

            for page_num in range(1, limit + 1):
                result = None
                for attempt in range(1, 4):
                    # 加一点抖动，长扫描时更像人
                    pacer.wait(delay * (1 + page_num * 0.05) + random.uniform(0, 0.4))
                    result = page.evaluate(js, {
                        "uid": str(user_id), "page": page_num,
                        "count": page_size, "extra": extra,
                    })
                    if result.get("ok"):
                        break
                    message = str(result.get("error") or "")
                    if "频率" in message or "太频繁" in message:
                        wait = 4 * attempt
                        logger.warning(f"第 {page_num} 页被限流，{wait}s 后重试（{attempt}/3）")
                        pacer.wait(wait)
                        continue
                    if "非 JSON" in message or "未登录" in message:
                        # 风控拦截（HTTP 200 但非 JSON）或匿名 token 失效：重新预热再试
                        logger.warning(f"第 {page_num} 页被风控/未登录（{message}），"
                                       f"预热后重试（{attempt}/3）")
                        try:
                            page.goto(config.XUEQIU_HOME, wait_until="domcontentloaded",
                                      timeout=20000)
                            page.wait_for_timeout(2500)
                            page.goto(f"https://xueqiu.com/u/{user_id}",
                                      wait_until="domcontentloaded", timeout=20000)
                            page.wait_for_timeout(2500)
                        except Exception:
                            pass
                        pacer.wait(6 * attempt)
                        continue
                    break

                if not result or not result.get("ok"):
                    logger.warning(f"列表第 {page_num} 页失败: "
                                   f"{(result or {}).get('error')}")
                    break

                statuses = result.get("statuses") or []
                if not statuses:
                    break
                yield page_num, statuses
                if stop_when and stop_when(statuses):
                    logger.info(f"第 {page_num} 页已无新内容，增量续爬停止")
                    break
        finally:
            page.close()

    # ---------- 帖子详情 ----------
    def fetch_detail(self, target_path, retries=2):
        """打开详情页抓正文。target_path 形如 /1720252828/376934652。"""
        if not target_path:
            return {}
        url = target_path if target_path.startswith("http") else "https://xueqiu.com" + target_path

        for attempt in range(1, retries + 1):
            detail = self._fetch_detail_once(url)
            if detail.get("ok"):
                return detail
            if attempt < retries:
                wait = 5 * attempt
                logger.warning(f"详情页重试 {target_path}（{wait}s 后第 {attempt + 1} 次）")
                pacer.wait(wait)
        logger.warning(f"详情页未匹配到正文容器: {target_path}")
        return {}

    def _fetch_detail_once(self, url):
        page = self._browser.contexts[0].new_page()
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=25000)
            try:
                page.wait_for_selector(
                    ".article__bd__detail, .article__bd, .status-content, #articleContent",
                    timeout=8000,
                )
            except Exception:
                pass
            return page.evaluate(_DETAIL_JS) or {}
        except Exception as exc:
            logger.warning(f"详情页抓取异常 {url}: {exc}")
            return {}
        finally:
            page.close()

    # ---------- 生命周期 ----------
    def close(self):
        """只断开 Playwright，不关闭浏览器。

        原 crawler.close() 会 browser.close()，把用户正在用的 Chrome 一起关掉；
        文集流程经常需要多次续跑，浏览器留着更友好。
        """
        try:
            if self._pw:
                self._pw.stop()
        except Exception:
            pass
        self._browser = None
        self._pw = None

    # ---------- 二进制下载 ----------
    def fetch_binary(self, url, referer="https://xueqiu.com/"):
        """用浏览器上下文里的 Cookie 下载图片，返回 bytes 或 None。"""
        if not url:
            return None
        if url.startswith("//"):
            url = "https:" + url
        headers = {
            "Referer": referer,
            "User-Agent": config.USER_AGENT,
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        }
        try:
            ctx = self._browser.contexts[0]
            resp = ctx.request.get(url, headers=headers, timeout=30000)
            if resp.ok:
                body = resp.body()
                if body and len(body) > 512:
                    return body
            logger.warning(f"图片下载失败 {url} -> HTTP {resp.status}")
        except Exception as exc:
            logger.warning(f"图片下载异常 {url}: {exc}")

        # 兜底：在页面里 fetch 成 dataURL
        try:
            page = self._browser.contexts[0].new_page()
            try:
                page.goto("https://xueqiu.com/", wait_until="domcontentloaded", timeout=15000)
                data_url = page.evaluate(
                    """async (u) => {
                        try {
                            const r = await fetch(u, {credentials: 'include'});
                            const b = await r.blob();
                            return await new Promise((res, rej) => {
                                const fr = new FileReader();
                                fr.onload = () => res(fr.result);
                                fr.onerror = () => rej(new Error('reader'));
                                fr.readAsDataURL(b);
                            });
                        } catch (e) { return ''; }
                    }""",
                    url,
                )
            finally:
                page.close()
            if data_url and "," in data_url:
                import base64
                return base64.b64decode(data_url.split(",", 1)[1])
        except Exception as exc:
            logger.warning(f"图片兜底下载失败 {url}: {exc}")
        return None
