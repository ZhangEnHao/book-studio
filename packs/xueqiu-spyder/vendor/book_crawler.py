"""文集抓取层：在 XueqiuCrawler 之上补齐"整本归档"所需的能力。

不修改原有 crawler.py（保持个股大V功能零风险），只做扩展：

- 目标解析：主页 URL / /u/<uid> / 虚荣路径 / 数字 ID / 用户名 统一成数字 UID
- 用户资料：昵称、简介、粉丝数、头像原图地址
- 全量分页：一直翻到没有更多为止，支持断点停止条件
- 帖子详情：正文 HTML（专栏文章正文在详情页，列表接口只给摘要）
- 二进制下载：头像与正文图片（复用浏览器 Cookie，绕过防盗链）
"""
import json
import logging
import random
import re
import time

import config
import pacer
from crawler import CrawlerError, PROBE_TIMEOUT_MS, XueqiuCrawler, bounded_eval, pick_healthy_page

logger = logging.getLogger(__name__)

# 头像地址形如 https://xavatar.imedao.com/...jpg!100.png，剥掉后缀即原图
_AVATAR_SUFFIX = re.compile(r"!\d+(?:x\d+)?\.[A-Za-z0-9]+$")

# PC 雪球安全策略拦截时的页面与提示；命中后停止连续请求，避免把限制时间拖长
_BLOCKED_MESSAGE = "雪球暂时限制了本机访问（HTTP 567 安全策略拦截），请稍后再试或检查登录状态；连续抓取会延长限制"
_BLOCKED_CHECK_JS = """
const blocked = (resp, text) => {
    const status = resp && resp.status ? resp.status : 200;
    const body = String(text || '').slice(0, 800);
    if (status === 567) {
        return {ok: false, blocked: true, error: 'HTTP ' + status + ' 安全策略拦截（访问提示）'};
    }
    if (body.includes('请求异常已被安全策略拦截') || body.includes('访问提示 - 雪球')
        || body.includes('Security Verification') || body.includes('EO-Bot-Captcha-Token')
        || body.includes('Protected by Tencent Cloud EdgeOne')) {
        return {ok: false, blocked: true, error: 'HTTP ' + status + ' 安全验证/风控拦截'};
    }
    return null;
};
"""

_TIMELINE_JS = """
async (args) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), args.timeoutMs || 15000);
    try {
        const url = '/v4/statuses/user_timeline.json?user_id=' + encodeURIComponent(args.uid)
            + '&page=' + args.page + '&count=' + args.count + (args.extra || '');
        const resp = await fetch(url, {credentials: 'include', signal: ctrl.signal});
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('json')) {
            const text = await resp.text();
            """ + _BLOCKED_CHECK_JS + """
            const hit = blocked(resp, text);
            if (hit) return hit;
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
    } finally {
        clearTimeout(timer);
    }
}
"""

_COLUMN_JS = """
async (args) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), args.timeoutMs || 15000);
    try {
        // 专栏页（/u/<uid>/column）用的就是这个"原发长文"接口，能翻到 maxPage 页
        const url = '/statuses/original/timeline.json?user_id=' + encodeURIComponent(args.uid)
            + '&page=' + args.page + '&count=' + args.count;
        const resp = await fetch(url, {credentials: 'include', signal: ctrl.signal});
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('json')) {
            const text = await resp.text();
            """ + _BLOCKED_CHECK_JS + """
            const hit = blocked(resp, text);
            if (hit) return hit;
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
    } finally {
        clearTimeout(timer);
    }
}
"""

_PROFILE_JS = """
async (args) => {
    const out = {id: '', screen_name: '', description: '', followers: 0, status_count: 0,
                 avatar: '', source: ''};
    const uid = String(args.uid || '');
    const accept = (user, source) => {
        if (!user) return false;
        const id = String(user.id || user.user_id || '');
        if (!id || id !== uid) return false;
        out.id = id;
        out.screen_name = user.screen_name || '';
        out.description = user.description || '';
        out.followers = user.followers_count || 0;
        out.status_count = user.status_count || 0;
        out.avatar = user.profile_image_url || user.photo || '';
        out.source = source;
        return Boolean(out.screen_name);
    };

    // 按目标 id 查询。旧写法 user_id= 在登录态下会忽略参数、返回当前登录账号（张冠李戴）。
    try {
        const resp = await fetch('/user/show.json?id=' + encodeURIComponent(uid),
                                 {credentials: 'include'});
        const ct = resp.headers.get('content-type') || '';
        if (ct.includes('json')) {
            const raw = await resp.json();
            if (!raw.error_code && accept(raw.user || raw, 'show')) return out;
        }
    } catch (e) {}

    // 兜底：目标作者的动态列表里，每条 status.user 就是发帖人；同样只认 id 匹配的那一个。
    try {
        const resp = await fetch('/v4/statuses/user_timeline.json?user_id=' + encodeURIComponent(uid)
                                 + '&page=1&count=5', {credentials: 'include'});
        const ct = resp.headers.get('content-type') || '';
        if (ct.includes('json')) {
            const data = await resp.json();
            const statuses = data.statuses || data.list || [];
            for (const status of statuses) {
                if (status && accept(status.user, 'timeline')) return out;
            }
        }
    } catch (e) {}
    return out;
}
"""

_DETAIL_JS = """
() => {
    """ + _BLOCKED_CHECK_JS + """
    const head = (document.title || '').slice(0, 200);
    const text = (document.body && document.body.innerText || '').slice(0, 800);
    const hit = blocked({status: 200}, head + '\\n' + text);
    if (hit) return hit;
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

# 在已预热、已登录的雪球页面里同源请求详情 JSON，复用真实浏览器指纹与 Cookie，
# 不新开标签页、不导航整页，避免触发风控与 25s 级别的页面加载超时。
_STATUS_DETAIL_JS = """
async (args) => {
    """ + _BLOCKED_CHECK_JS + """
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), args.timeoutMs || 10000);
    try {
        const resp = await fetch('/statuses/show.json?id=' + encodeURIComponent(args.id),
                                 {credentials: 'include', signal: ctrl.signal});
        const text = await resp.text();
        // 详情接口本身已返回 403「unknown error」（接口下线/限权），不代表整站风控，
        // 交给 DOM 详情页兜底；真正的 567 / EdgeOne 安全验证页仍按风控急停。
        if (resp.status === 403 && text.trim() === 'unknown error') {
            return {ok: false, error: 'HTTP 403 详情接口不可用'};
        }
        const hit = blocked(resp, text);
        if (hit) return hit;
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('json')) {
            return {ok: false, error: 'HTTP ' + resp.status + ' 非 JSON'};
        }
        const data = JSON.parse(text);
        if (data.error_code) return {ok: false, error: String(data.error_description || data.error_code)};
        const status = data.status || data;
        if (args.id && String(status.id || '') !== String(args.id)) {
            return {ok: false, error: '返回 id 与目标不一致'};
        }
        const html = String(status.description || status.text || '');
        return {ok: !!html.trim(), title: String(status.title || ''), html: html, text: String(status.text || '')};
    } catch (e) {
        return {ok: false, error: String(e)};
    } finally {
        clearTimeout(timer);
    }
}
"""

_IMAGE_DATA_URL_JS = """
async (u) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
        const r = await fetch(u, {credentials: 'include', signal: ctrl.signal});
        const b = await r.blob();
        return await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = () => rej(new Error('reader'));
            fr.readAsDataURL(b);
        });
    } catch (e) { return ''; }
    finally { clearTimeout(timer); }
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
        """读取目标用户资料；返回的 id 必须等于目标 UID，避免登录态下拿到当前登录账号。"""
        page = self._page
        try:
            if page is None or page.is_closed():
                page = self._browser.contexts[0].new_page()
                page.goto(config.XUEQIU_HOME, wait_until="domcontentloaded", timeout=20000)
                self._page = page
            info = page.evaluate(_PROFILE_JS, {"uid": str(user_id)}) or {}
        except Exception as exc:
            logger.warning(f"读取用户资料失败: {exc}")
            info = {}
        if str(info.get("id") or "") != str(user_id):
            if info.get("id") or info.get("screen_name"):
                logger.warning(f"忽略与目标 UID 不一致的用户资料: 目标 {user_id}，返回 {info.get('id')}")
            info = {}

        avatar = (info.get("avatar") or "").strip()
        if "," in avatar:
            avatar = avatar.split(",", 1)[0].strip()
        if avatar.startswith("//"):
            avatar = "https:" + avatar
        elif avatar.startswith("/"):
            avatar = "https://xavatar.imedao.com" + avatar
        elif avatar.startswith("community/"):
            avatar = "https://xavatar.imedao.com/" + avatar
        avatar = _AVATAR_SUFFIX.sub("", avatar)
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
                        "timeoutMs": int(config.REQUEST_TIMEOUT * 1000),
                    })
                    if result.get("ok"):
                        break
                    if result.get("blocked"):
                        pacer.report_risk()
                        raise CrawlerError(_BLOCKED_MESSAGE)
                    message = str(result.get("error") or "")
                    if "频率" in message or "太频繁" in message:
                        wait = 4 * attempt
                        pacer.report_risk()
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
                        pacer.report_risk()
                        pacer.wait(6 * attempt)
                        continue
                    break

                if not result or not result.get("ok"):
                    message = str((result or {}).get("error") or "")
                    logger.warning(f"列表第 {page_num} 页失败: {message}")
                    # 连续重试后仍被风控/限流：立刻停整轮，不要静默返回半截清单
                    if result and result.get("blocked"):
                        pacer.report_risk()
                        raise CrawlerError(_BLOCKED_MESSAGE)
                    if any(word in message for word in ("非 JSON", "未登录", "频率", "太频繁", "安全策略")):
                        pacer.report_risk()
                        raise CrawlerError(_BLOCKED_MESSAGE)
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
    def _usable_page(self):
        """复用已探活的主页标签；绝不盲选第一个 xueqiu.com 标签（它可能是卡死的详情页）。"""
        page = getattr(self, "_page", None)
        try:
            if page is not None and not page.is_closed() and "xueqiu.com" in page.url:
                bounded_eval(page, "1+1", timeout_ms=PROBE_TIMEOUT_MS)
                return page
        except Exception:
            try:
                page.close(timeout=PROBE_TIMEOUT_MS)
            except Exception:
                pass
            self._page = None
        logger.info("正在挑选可用的雪球标签页…")
        page = pick_healthy_page(self._browser.contexts[0])
        self._page = page
        return page

    def fetch_status_detail(self, status_id):
        """同源 fetch 详情 JSON（有节奏器授权），失败返回 None，交给上层兜底。"""
        if not status_id:
            return None
        pacer.wait(config.REQUEST_DELAY)
        try:
            logger.info("请求详情 JSON %s…", status_id)
            page = self._usable_page()
            args = {"id": str(status_id), "timeoutMs": int(config.REQUEST_TIMEOUT * 1000)}
            logger.info("详情 JSON 求值 %s…", status_id)
            result = bounded_eval(page, "(%s)(%s)" % (_STATUS_DETAIL_JS, json.dumps(args))) or {}
            if result.get("ok"):
                return result
            if result.get("blocked"):
                pacer.report_risk()
                return result
            logger.warning(f"详情 JSON 未拿到正文 {status_id}: {result.get('error')}")
        except Exception as exc:
            logger.warning(f"详情 JSON 请求异常/超时 {status_id}: {exc}")
            self._page = None  # 求值超时说明标签可能已卡死，下次重建
        return None

    def fetch_detail(self, target_path, retries=1):
        """DOM 兜底：复用单个详情页标签，短超时、不反复重试。

        正常路径走列表缓存或详情 JSON；这里只在两者都失败时才触发，
        目的不是快，而是有限度地兜底，避免每篇 25s×2 把整轮拖到几小时。
        """
        if not target_path:
            return {}
        url = target_path if target_path.startswith("http") else "https://xueqiu.com" + target_path

        for attempt in range(1, max(1, retries) + 1):
            detail = self._fetch_detail_once(url)
            if detail.get("blocked"):
                pacer.report_risk()
                return detail
            if detail.get("ok"):
                return detail
            if attempt < retries:
                pacer.wait(5 * attempt)
        logger.warning(f"详情页未匹配到正文容器: {target_path}")
        return {}

    def _fetch_detail_once(self, url):
        # 详情页直连 www 主域，避免 xueqiu.com 跳转时触发 EdgeOne 安全验证
        url = url.replace("https://xueqiu.com/", "https://www.xueqiu.com/", 1)
        page = getattr(self, "_detail_page", None)
        try:
            if page is None or page.is_closed():
                page = self._browser.contexts[0].new_page()
                self._detail_page = page
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=config.DETAIL_TIMEOUT * 1000)
            except Exception as exc:
                # 第三方脚本/验证脚本可能拖住 domcontentloaded；此时已渲染的 DOM 可能只是
                # 文章前半段，绝不能当完整正文写入缓存（否则增量运行会一直沿用半截正文）。
                # 只有识别到风控拦截才直接返回，其余按本次失败处理，计入连续失败、下次补抓。
                logger.warning(f"详情页加载超时 {url}: {exc}")
                try:
                    # 限时识别风控页；绝不在卡死标签上做无超时的二次求值
                    partial = bounded_eval(page, "(%s)()" % _DETAIL_JS, timeout_ms=PROBE_TIMEOUT_MS) or {}
                except Exception:
                    partial = {}
                if partial.get("blocked"):
                    return partial
                raise
            try:
                page.wait_for_selector(
                    ".article__bd__detail, .article__bd, .status-content, #articleContent, "
                    ".detail__content, .article__content, article",
                    timeout=6000,
                )
            except Exception:
                pass
            return bounded_eval(page, "(%s)()" % _DETAIL_JS, timeout_ms=5000) or {}
        except Exception as exc:
            if "加载超时" not in str(exc):
                logger.warning(f"详情页抓取异常 {url}: {exc}")
            # 卡死的标签页可能拖垮后续请求，下次重建
            try:
                page.close(timeout=PROBE_TIMEOUT_MS)
            except Exception:
                pass
            self._detail_page = None
            return {}

    # ---------- 生命周期 ----------
    def close(self):
        """只断开 Playwright，不关闭浏览器。

        原 crawler.close() 会 browser.close()，把用户正在用的 Chrome 一起关掉；
        文集流程经常需要多次续跑，浏览器留着更友好。
        """
        try:
            if getattr(self, "_detail_page", None) is not None:
                self._detail_page.close()
        except Exception:
            pass
        self._detail_page = None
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
                data_url = bounded_eval(page, "(%s)(%s)" % (_IMAGE_DATA_URL_JS, json.dumps(url)))
            finally:
                try:
                    page.close(timeout=PROBE_TIMEOUT_MS)
                except Exception:
                    pass
            if data_url and "," in data_url:
                import base64
                return base64.b64decode(data_url.split(",", 1)[1])
        except Exception as exc:
            logger.warning(f"图片兜底下载失败 {url}: {exc}")
        return None
