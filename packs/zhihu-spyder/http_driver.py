"""免 Chrome 的 HTTP 抓取驱动（只用标准库）。

三条路，按顺序自动降级，每一步都会在日志里说清楚自己在干什么：

1. **JSON 接口 + 签名**：有 cookie 且有签名器（`ZHIHU_STUDIO_SIGNER_CMD`）时，
   按知乎的 x-zse-93/96 规则签名后直接调 `/api/v4/...`；
2. **JSON 接口 + 纯 cookie**：不少部署下带上 cookie 即可（少一道签名校验）；
   返回 403/602 就认为被拦，进入 3；
3. **HTML/SSR 兜底**：直接请求内容页与列表页，从 `js-initialData` 里取数据。
   这条路不需要任何签名，只需要 cookie —— 也就是「不装 Chrome 也能抓」的关键。

分页一律走 `pagination.PaginationPolicy`（游标 + 节流 + 容错），
所以 1000 条以上不会因为「一次性并发枚举 offset」而整批失败。
"""
import html
import json
import http.client
import io
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from pagination import PageOutcome, PaginationPolicy, as_https
from pacer import Pacer

try:
    from liked import normalize_liked_activity
except ImportError:  # 直接以包根目录运行时，纯归一化模块位于 vendor/
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor"))
    from liked import normalize_liked_activity

ZHIHU_HOME = (os.environ.get("ZHIHU_STUDIO_BASE_URL") or "https://www.zhihu.com").rstrip("/")
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
)
X_ZSE_93 = "101_3_3.0"

KIND_API = {"answer": "answers", "article": "articles", "pin": "pins"}
KIND_LIST_PAGE = {"answer": "answers", "article": "posts", "pin": "pins"}

# 非增量翻页时，连续多少页「整页都是已抓过的内容」才认为真的到底了。
# 知乎的分页游标是近似的：2026-12-14 实测同一账号 offset=20 回吐 38 条、
# offset=40 回吐 36 条（其中 19 条是前页出现过的），第 5 页整页重复，
# 而第 6 页之后还有 93 条没拿到。见一页重复就停 = 丢内容。
REPEAT_PAGE_LIMIT = 6


def _liked_item_to_contract(item):
    """liked.normalize_liked_activity 的结果 → 宿主 camelCase 契约（HTTP 驱动直出）。"""
    contract = {
        "id": str(item.get("id") or ""),
        "kind": item.get("type", "answer"),
        "url": item.get("url", ""),
        "title": item.get("title", ""),
        "question": item.get("question", ""),
        "createdAt": int(item.get("created_at") or 0),
        "voteup": int(item.get("voteup") or 0),
        "commentCount": int(item.get("comment_count") or 0),
        "author": item.get("author", ""),
        "authorToken": item.get("author_token", ""),
    }
    column = _column_to_contract(item.get("column"))
    if column:
        contract["column"] = column
    return contract


def _column_to_contract(value):
    """文章所属知乎专栏 → 精简契约（只取归类/溯源要用的字段，不搬简介/头像）。"""
    if not isinstance(value, dict):
        return None
    title = str(value.get("title") or "").strip()
    column_id = str(value.get("id") or value.get("urlToken") or "").strip()
    if not title and not column_id:
        return None
    out = {"id": column_id, "title": title}
    url = str(value.get("url") or "").strip()
    if url:
        out["url"] = url
    count = value.get("articlesCount")
    if isinstance(count, (int, float)) and count > 0:
        out["articlesCount"] = int(count)
    return out


class SignatureRequired(Exception):
    """接口需要签名/登录，当前配置做不到。

    fatal=True：分页策略见到它会直接上抛，让上层降级到 HTML 路径，
    而不是把它当成可重试的页失败（早先就是这样静默重试到放弃的）。
    """

    fatal = True


class HttpDriverError(Exception):
    """网络或解析类失败。"""


class AccountDestroyed(HttpDriverError):
    """账号已注销（HTTP 410 / 310000 AccountDestroyError 或 UserRegulateError）。

    fatal=True：分页策略与适配器见它会立刻上抛，不再重试、也不误导用户去刷新登录态
    或回落浏览器——知乎服务端已明确不再提供该账号的历史内容。
    """

    fatal = True


def _is_account_destroyed(status, body=b""):
    """精确识别「账号已注销」终态，避免把 410 当普通网络抖动重试。"""
    if int(status or 0) == 410:
        return True
    text = body.decode("utf-8", "replace") if isinstance(body, (bytes, bytearray)) else str(body or "")
    if "310000" not in text:
        return False
    try:
        error = (json.loads(text) or {}).get("error") or {}
    except Exception:  # noqa: BLE001
        return False
    return str(error.get("code")) == "310000" or error.get("name") in ("AccountDestroyError", "UserRegulateError")


class _ConnectionPool:
    """按线程复用的 HTTP/HTTPS 长连接。

    为什么按线程存：图片下载时 HttpDriver 会被多个工作线程同时使用，
    `http.client.HTTPConnection` 不是线程安全的；每个线程一条自己的连接
    既不用加锁排队，又能在同一线程的后续请求里省掉重复 TLS 握手。
    所有连接都登记一份，引擎关停时统一 `.close()`（否则进程退出前会挂着空闲 socket）。
    """

    def __init__(self):
        self._local = threading.local()
        self._created = []
        self._lock = threading.Lock()

    def _bucket(self):
        bucket = getattr(self._local, "conns", None)
        if bucket is None:
            bucket = {}
            self._local.conns = bucket
        return bucket

    def acquire(self, scheme, host, port, timeout):
        key = (scheme, host, port)
        bucket = self._bucket()
        conn = bucket.get(key)
        if conn is None:
            if scheme == "https":
                conn = http.client.HTTPSConnection(host, port, timeout=timeout)
            else:
                conn = http.client.HTTPConnection(host, port, timeout=timeout)
            bucket[key] = conn
            with self._lock:
                self._created.append(conn)
        else:
            conn.timeout = timeout
            if conn.sock is not None:
                try:
                    conn.sock.settimeout(timeout)
                except OSError:
                    pass
        return conn, key

    def discard(self, key):
        conn = self._bucket().pop(key, None)
        if conn is not None:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass

    def close_all(self):
        with self._lock:
            created = list(self._created)
            self._created.clear()
        for conn in created:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass


def _strip_cookie_noise(cookie):
    return " ".join((cookie or "").split())


def _extract_d_c0(cookie):
    for part in (cookie or "").split(";"):
        piece = part.strip()
        if piece.startswith("d_c0="):
            return piece[len("d_c0="):].strip()
    return ""


def cookies_to_header(cookies):
    """把 Playwright/CDP 的 cookie 列表拼成 HTTP `Cookie:` 头。

    只取知乎域：浏览器上下文里还躺着别的站点 cookie，
    混进来会让请求头超长，也可能被服务端判为异常。
    空值或无名项直接跳过——宁缺一条，不发坏头。
    """
    parts = []
    for item in cookies or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        domain = str(item.get("domain") or "").strip().lower()
        if domain and "zhihu.com" not in domain:
            continue
        parts.append("%s=%s" % (name, str(item.get("value") or "")))
    return "; ".join(parts)


class HttpDriver:
    """
    cookie 模式驱动。

    cookie：从浏览器复制出来的完整 Cookie 串（含 z_c0 / d_c0）。
    signer_cmd：可选的外部签名命令，stdin 收 JSON（{d_c0, url}），stdout 出 x-zse-96。
    """

    def __init__(self, sink, cookie="", signer_cmd="", delay=1.5, jitter=0.6, retries=3, timeout=30, log_prefix="http"):
        self.sink = sink
        self.cookie = _strip_cookie_noise(cookie) or _strip_cookie_noise(os.environ.get("ZHIHU_STUDIO_COOKIE", ""))
        self.signer_cmd = (signer_cmd or os.environ.get("ZHIHU_STUDIO_SIGNER_CMD", "")).strip()
        self.delay = float(delay or 1.5)
        self.jitter = float(jitter or 0.6)
        self.retries = int(retries or 3)
        self.timeout = int(timeout or 30)
        self.log_prefix = log_prefix
        # 节奏由服务器反馈决定：delay 只是起点，之后由 Pacer 收紧/拉长
        self.pacer = Pacer(initial_ms=int(self.delay * 1000))
        self._signature_blocked = False
        self._json_api_blocked = False
        # 内容页 SSR 一旦 403/风控，本轮其余正文不再逐篇试探 HTTP（减少无效请求与账号风险）
        self._http_blocked = False
        self._pool = _ConnectionPool()
        try:
            self._proxies = urllib.request.getproxies() or {}
        except Exception:  # noqa: BLE001
            self._proxies = {}

    # ------------------------------------------------------------ 基础设施
    def available(self):
        return bool(self.cookie)

    def http_available(self):
        """本轮 HTTP 正文路径是否还可用（403 后为 False，避免逐篇撞风控）。"""
        return bool(self.cookie) and not self._http_blocked

    def close(self):
        """释放连接池里所有空闲连接（引擎关停时调用）。"""
        try:
            self._pool.close_all()
        except Exception:  # noqa: BLE001
            pass

    def _log(self, msg, level="info"):
        try:
            self.sink.log(msg, level=level, scope=self.log_prefix)
        except Exception:
            pass

    def _progress(self, stage, done, total, msg=""):
        try:
            self.sink.progress(stage, done, total, msg)
        except Exception:
            pass

    def _headers(self, url, for_json=True):
        headers = {
            "User-Agent": UA,
            "Accept": "application/json, text/plain, */*" if for_json else "text/html,application/xhtml+xml",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Referer": ZHIHU_HOME + "/",
            "Cookie": self.cookie,
            "Connection": "keep-alive",
        }
        if for_json:
            # 签名版本（x-zse-93）与签名（x-zse-96）必须成对出现。
            # 只声明版本、不带签名，知乎会直接 403 10003「请求参数异常」——
            # 实测（2026-12-14，账号 9-31-77-69-50）：带 93 时列表/正文/评论全 403，
            # 同一份 Cookie 去掉 93 后全部 200。以前固定发 93，等于把好好的请求自己弄挂，
            # 于是整轮降级到 HTML 兜底，而 HTML 列表页里并没有条目 → 「没有可归档的内容」。
            signature = self._sign(url)
            if signature:
                headers["x-zse-93"] = X_ZSE_93
                headers["x-zse-96"] = signature
        return headers

    def _sign(self, url):
        """有签名器就走签名；没有就返回空（先试纯 cookie 请求）。"""
        if not self.signer_cmd:
            return ""
        try:
            parsed = urllib.parse.urlparse(url)
            path_with_query = parsed.path
            if parsed.query:
                path_with_query = "%s?%s" % (parsed.path, parsed.query)
            import subprocess

            payload = json.dumps({"d_c0": _extract_d_c0(self.cookie), "url": path_with_query})
            completed = subprocess.run(
                self.signer_cmd,
                input=payload.encode("utf-8"),
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                shell=isinstance(self.signer_cmd, str),
                timeout=20,
            )
            if completed.returncode != 0:
                self._log("签名器退出码 %s，改用纯 cookie 请求" % completed.returncode, level="warn")
                return ""
            return completed.stdout.decode("utf-8").strip()
        except Exception as error:  # noqa: BLE001
            self._log("签名器不可用：%s" % error, level="warn")
            return ""

    def _proxy_for(self, scheme, host):
        """系统/环境配置了代理时沿用 urllib（代理握手不归本池管）；直连才复用连接。"""
        proxy = self._proxies.get(scheme) or ""
        if not proxy:
            return ""
        try:
            if urllib.request.proxy_bypass(host):
                return ""
        except Exception:  # noqa: BLE001
            pass
        return proxy

    def _http_get(self, url, headers, timeout):
        """带重定向与连接复用的 GET，返回 (status, headers, body)。

        - 直连：线程内按 (scheme, host, port) 复用连接，并从池里去掉 `Connection: close`
          的响应；陈旧连接（服务端已关闭）会丢弃后重试一次。
        - 配置了代理：退回 urllib.request.urlopen，行为与改动前一致。
        - 4xx/5xx 统一抛 urllib.error.HTTPError，上层按状态码/重试策略处理。
        """
        current = url
        redirects = 0
        retried = False
        while True:
            parsed = urllib.parse.urlsplit(current)
            scheme = (parsed.scheme or "https").lower()
            host = parsed.hostname or ""
            if not host:
                raise HttpDriverError("请求地址缺少主机：%s" % current)
            if self._proxy_for(scheme, host):
                request = urllib.request.Request(current, headers=headers, method="GET")
                with urllib.request.urlopen(request, timeout=timeout) as response:
                    return int(response.status), dict(response.headers.items()), response.read()
            if scheme not in ("http", "https"):
                raise HttpDriverError("不支持的地址协议：%s" % scheme)
            path = parsed.path or "/"
            if parsed.query:
                path = "%s?%s" % (path, parsed.query)
            conn, key = self._pool.acquire(scheme, host, parsed.port, timeout)
            reused = conn.sock is not None
            try:
                conn.request("GET", path, headers=headers)
                response = conn.getresponse()
                body = response.read()
            except (http.client.HTTPException, ConnectionError) as error:
                self._pool.discard(key)
                if reused and not retried:
                    retried = True
                    continue
                raise HttpDriverError("请求失败：%s" % error)
            status = int(response.status)
            reason = response.reason or ""
            response_headers = dict(response.getheaders())
            if response.will_close:
                self._pool.discard(key)
            location = response_headers.get("Location") or response_headers.get("location")
            if status in (301, 302, 303, 307, 308) and location:
                redirects += 1
                if redirects > 5:
                    raise HttpDriverError("重定向次数过多：%s" % url)
                current = urllib.parse.urljoin(current, location)
                # 签名只对原始路径有效；跳转后的地址（如登录页）不能带旧签名
                headers = {
                    name: value for name, value in headers.items()
                    if name.lower() not in ("x-zse-93", "x-zse-96")
                }
                continue
            if status < 200 or status >= 300:
                raise urllib.error.HTTPError(current, status, reason, response_headers, io.BytesIO(body))
            return status, response_headers, body

    def _request(self, url, for_json=True, retries=None, kind=""):
        """带退避重试的 GET，返回 (status, body_bytes)。"""
        attempts = self.retries if retries is None else retries
        last_error = None
        sleep_total = 0.0
        for attempt in range(1, attempts + 1):
            started = time.monotonic()
            try:
                status, _response_headers, body = self._http_get(
                    url, self._headers(url, for_json=for_json), self.timeout
                )
                elapsed_ms = int(max(0.0, time.monotonic() - started) * 1000)
                self.pacer.on_success(elapsed_ms)
                self._report_stats(url, started, sleep_total, status, len(body), kind=kind)
                return status, body
            except urllib.error.HTTPError as error:
                body = b""
                try:
                    body = error.read()
                except Exception:
                    body = b""
                if _is_account_destroyed(error.code, body):
                    self._report_stats(url, started, sleep_total, error.code, len(body), kind=kind)
                    raise AccountDestroyed(
                        "该账号已注销，知乎已不提供其历史回答（HTTP %s / 310000）" % error.code
                    )
                # 401 与 403 一样是登录/风控信号，不能只当「签名问题」全速继续
                if error.code == 401 or Pacer.is_throttle_status(error.code):
                    self.pacer.on_throttle(error.code)
                self._report_stats(url, started, sleep_total, error.code, len(body), kind=kind)
                if error.code in (403, 401):
                    # 403/401 是登录或风控信号，不是「稍后再试就会好」的网络抖动。
                    # 真实日志里 HTML 兜底页每次 403 都要等 24s+36s，重试仍失败，
                    # 只会把用户的时间耗在注定失败的同一页上。立刻交给上层降级。
                    raise SignatureRequired("HTTP %s：需要签名或登录" % error.code)
                if error.code in (429, 500, 502, 503, 504):
                    last_error = HttpDriverError("HTTP %s" % error.code)
                elif error.code == 404:
                    raise HttpDriverError("HTTP 404：内容不存在或已删除")
                else:
                    last_error = HttpDriverError("HTTP %s %s" % (error.code, body[:120]))
            except Exception as error:  # noqa: BLE001
                last_error = HttpDriverError(str(error))
            if attempt < attempts:
                # 重试等待以「当前节奏」为基准：节奏已被 on_throttle 拉长，
                # 所以重试自然比常规请求更慢，不需要另设一套退避常数。
                wait = self.pacer.current_seconds() * (1 + attempt) + (0.4 * attempt)
                sleep_total += wait
                self._log("请求失败（第 %s 次），%.1fs 后重试：%s" % (attempt, wait, last_error), level="warn")
                self.pacer.acquire(attempt + 1, jitter=0.4 * attempt)
        raise last_error or HttpDriverError("请求失败：%s" % url)

    def _report_stats(self, url, started, sleep_seconds, status, size, kind=""):
        """S3：把「网络耗时 / 累计睡眠 / 状态码 / 字节」上报给宿主。

        只测这一条请求本身的网络时间，睡眠单独累计——这两项混在一起，
        「时间归因预算」就永远是一笔糊涂账。任何异常都吞掉：观测不许拖垮抓取。
        `kind` 用来区分列表翻页 / 正文 / 图片 / 翻页等待；旧调用方不传时宿主按 other 归。
        """
        try:
            payload = dict(
                ms=int(max(0.0, time.monotonic() - started) * 1000),
                sleep_ms=int(max(0.0, sleep_seconds) * 1000),
                status=int(status or 0),
                bytes_=int(size or 0),
                url=str(url),
            )
            if kind:
                payload["kind"] = str(kind)
            self.sink.stats(**payload)
        except Exception:
            pass

    def _get_json(self, url, retries=None, kind=""):
        status, body = self._request(url, for_json=True, retries=retries, kind=kind)
        try:
            return json.loads(body.decode("utf-8", "replace"))
        except Exception as error:  # noqa: BLE001
            raise HttpDriverError("响应不是 JSON（HTTP %s）：%s" % (status, error))

    def _get_html(self, url, retries=None, kind=""):
        status, body = self._request(url, for_json=False, retries=retries, kind=kind)
        return body.decode("utf-8", "replace")

    # ------------------------------------------------------------ 方法
    def auth_status(self):
        """用 /api/v4/me 判断 cookie 是否还活着；被拦时退化成「不知道」。"""
        if not self.cookie:
            return {"loggedIn": False, "name": "", "note": "未配置 Cookie（设置页可粘贴浏览器 Cookie）"}
        try:
            data = self._get_json("%s/api/v4/me?include=name,url_token" % ZHIHU_HOME, retries=1, kind="profile")
            return {"loggedIn": bool(data.get("name")), "name": data.get("name", ""), "note": ""}
        except SignatureRequired:
            return {"loggedIn": True, "name": "", "note": "接口需要签名，无法确认昵称（Cookie 可能仍然有效）"}
        except Exception as error:  # noqa: BLE001
            return {"loggedIn": False, "name": "", "note": str(error)}

    def profile(self, target):
        token = self._resolve_token(target)
        url = "%s/api/v4/members/%s?include=name,url_token,avatar_url,headline,description," \
              "articles_count,answer_count,answers_count,pins_count,follower_count" % (ZHIHU_HOME, token)
        try:
            data = self._get_json(url, kind="profile")
            return {
                "token": data.get("url_token") or token,
                "screenName": data.get("name") or token,
                "headline": data.get("headline") or "",
                "description": data.get("description") or "",
                "avatarUrl": data.get("avatar_url") or "",
                "profileUrl": "%s/people/%s" % (ZHIHU_HOME, data.get("url_token") or token),
                # 资料接口里回答数的字段名是单数 answer_count（2026-12-14 实测：
                # include=answer_count 返回 187，include=answers_count 什么也不返回）。
                # 复数写法保留兜底：SSR 与部分部署确实用 answers_count。
                "answersCount": int(data.get("answer_count") or data.get("answers_count") or 0),
                "articlesCount": int(data.get("articles_count") or 0),
                "pinsCount": int(data.get("pins_count") or 0),
                "followersCount": int(data.get("follower_count") or 0),
                "source": "http-api",
            }
        except AccountDestroyed:
            raise
        except SignatureRequired:
            self._log("资料接口需要签名，改用个人主页 SSR 取资料", level="warn")
            return self._profile_from_html(token)
        except Exception as error:  # noqa: BLE001
            self._log("资料接口失败（%s），改用个人主页 SSR" % error, level="warn")
            return self._profile_from_html(token)

    def _resolve_token(self, target):
        text = (target or "").strip().strip('"\'')
        match = re.match(r"^(?:https?://)?(?:www\.)?zhihu\.com/(?:people|org)/([A-Za-z0-9_\-]+)", text, re.I)
        if match:
            return match.group(1)
        if re.fullmatch(r"[A-Za-z0-9_\-]{2,60}", text) and not text.isdigit():
            return text
        if re.fullmatch(r"[0-9a-f]{32}", text):
            return text
        raise HttpDriverError("无法从「%s」解析出 url_token，请直接给主页链接" % target)

    def _profile_from_html(self, token):
        html = self._get_html("%s/people/%s" % (ZHIHU_HOME, token), kind="profile")
        data = _initial_state(html)
        entities = (data.get("entities") or {}) if data else {}
        # 真实页面（2026-12-14 实测）：资料在 entities.users[token]，entities.people 是空的；
        # 字段是 camelCase（name / urlToken / avatarUrl）。旧的 people + snake_case 写法
        # 只对早期样例成立，保留作兜底。
        record = (entities.get("users") or {}).get(token) or {}
        if not record:
            people = (entities.get("people") or {})
            record = people.get(token) or (list(people.values())[0] if people else {}) or {}
        if not record:
            raise HttpDriverError("个人主页里没解析到用户资料：%s" % token)
        counts = _tab_counts(html)
        return {
            "token": record.get("urlToken") or record.get("url_token") or token,
            "screenName": record.get("name") or record.get("screen_name") or token,
            "headline": record.get("headline") or "",
            "description": record.get("description") or "",
            "avatarUrl": record.get("avatarUrl") or record.get("avatar_url") or "",
            "profileUrl": "%s/people/%s" % (
                ZHIHU_HOME,
                record.get("urlToken") or record.get("url_token") or token,
            ),
            # 资料实体里没有计数（实测 users 记录不含任何 *count 字段）；
            # 「回答 188」只出现在标签栏与 og:description 里，所以按 HTML 取。
            "answersCount": _count_of(record, "answers_count", "answer_count", counts.get("answer", 0)),
            "articlesCount": _count_of(record, "articles_count", counts.get("article", 0)),
            "pinsCount": _count_of(record, "pins_count", counts.get("pin", 0)),
            "followersCount": int(record.get("follower_count") or record.get("followerCount") or 0),
            "source": "http-ssr",
        }

    # ------------------------------------------------------------ 专栏
    @staticmethod
    def resolve_column_id(target):
        """从专栏链接或 slug/id 解析出专栏标识。

        支持 `https://zhuanlan.zhihu.com/<slug>`、`https://zhuanlan.zhihu.com/column/<id>`、
        `https://www.zhihu.com/column/<id>`，以及裸 slug/id。
        `zhuanlan.zhihu.com/p/<id>` 是文章不是专栏，明确拒绝。
        """
        text = (target or "").strip().strip('"\'')
        match = re.match(
            r"^https?://(?:www\.)?zhihu\.com/column/([A-Za-z0-9_\-]+)",
            text,
            re.I,
        )
        if match:
            return match.group(1)
        match = re.match(r"^https?://zhuanlan\.zhihu\.com/(?!p/|api/)([A-Za-z0-9_\-]+)", text, re.I)
        if match:
            slug = match.group(1)
            if slug.lower() != "column":
                return slug
            match2 = re.match(r"^https?://zhuanlan\.zhihu\.com/column/([A-Za-z0-9_\-]+)", text, re.I)
            if match2:
                return match2.group(1)
        if re.fullmatch(r"[A-Za-z0-9_\-]{2,60}", text) and not text.isdigit():
            return text
        if re.fullmatch(r"\d{3,20}", text):
            return text
        raise HttpDriverError("无法从「%s」解析出专栏标识，请直接给专栏链接" % target)

    def column_profile(self, target):
        """取专栏元信息，合成宿主 AuthorProfile 契约（token = 专栏 id）。"""
        column_id = self.resolve_column_id(target)
        urls = [
            "%s/api/columns/%s" % (ZHIHU_HOME.rstrip("/").replace("www.zhihu.com", "zhuanlan.zhihu.com"),
                                   urllib.parse.quote(column_id)),
        ]
        data = None
        for index, url in enumerate(urls):
            try:
                data = self._get_json(url, retries=1 if index else None, kind="profile")
                if isinstance(data, dict) and (data.get("title") or data.get("id")):
                    break
                data = None
            except AccountDestroyed:
                raise
            except Exception as error:  # noqa: BLE001
                self._log("专栏资料接口失败（%s），改用专栏页 SSR" % error, level="warn")
                data = None
        if data is None:
            data = self._column_profile_from_html(column_id)
        real_id = str(data.get("id") or data.get("url_token") or column_id)
        title = str(data.get("title") or data.get("name") or real_id)
        description = str(data.get("description") or data.get("intro") or "")
        image = data.get("image_url") or data.get("avatar_url") or ""
        followers = data.get("followers") or data.get("follower_count") or 0
        # 专栏里装的可能是回答而不是文章（items_count 才是条目总数，articles_count 常为 0）；
        # 宿主只有一个 articlesCount 字段，用它承载「清单总条数」。
        count = data.get("items_count")
        if count is None:
            count = data.get("articles_count") or data.get("articlesCount") or 0
        return {
            "token": real_id,
            "screenName": title,
            "headline": description[:200],
            "description": description,
            "avatarUrl": image,
            "profileUrl": "%s/column/%s" % (
                ZHIHU_HOME.rstrip("/").replace("www.zhihu.com", "zhuanlan.zhihu.com"),
                real_id,
            ),
            "answersCount": 0,
            "articlesCount": int(count or 0),
            "pinsCount": 0,
            "followersCount": int(followers or 0) if isinstance(followers, (int, float)) else 0,
            "source": "http-column",
        }

    def _column_profile_from_html(self, column_id):
        """专栏页 SSR 兜底：从 js-initialData 里取专栏实体。"""
        url = "%s/column/%s" % (
            ZHIHU_HOME.rstrip("/").replace("www.zhihu.com", "zhuanlan.zhihu.com"),
            urllib.parse.quote(column_id),
        )
        html = self._get_html(url, kind="profile")
        state = _initial_state(html)
        entities = (state or {}).get("entities") or {}
        bucket = entities.get("columns") or {}
        record = bucket.get(str(column_id)) or (list(bucket.values())[0] if bucket else {}) or {}
        if not record:
            raise HttpDriverError("专栏页里没解析到专栏资料：%s" % column_id)
        return record

    def column_items(self, column_id, max_pages=None, page_size=20, seen=None, on_item=None, column_title=""):
        """列专栏内容（游标分页），按条目自身的 type 产出 answer/article/pin。

        2026-12-28 实测：专栏里装的多是**回答**而不是文章（例如 `c_1241439636796358656`：
        `items_count=20 / articles_count=0`）。`/api/v4/columns/<id>/articles` 只给文章，
        对这类专栏永远返回空；完整清单在 `/api/v4/columns/<id>/items`，是回答/文章/想法的混合列表。
        所以这里一律走 `/items`，按 `row['type']` 归一化。
        """
        label = "http.column"
        seen = seen if seen is not None else set()
        policy = PaginationPolicy(
            max_pages=max_pages,
            sleep_seconds=self.delay,
            jitter_seconds=0.6,
            repeat_limit=1 if seen else REPEAT_PAGE_LIMIT,
            interval_seconds=self.pacer.current_seconds,
            acquire_seconds=self.pacer.acquire,
            on_log=lambda msg, level="info": self._log(msg, level=level),
            on_progress=lambda done, total, msg: self._progress(label, done, total, msg),
        )
        first_url = "%s/api/v4/columns/%s/items?offset=0&limit=%s" % (
            ZHIHU_HOME,
            urllib.parse.quote(str(column_id)),
            int(page_size or 20),
        )

        def fetch_page(url):
            data = self._get_json(url, kind="list")
            if isinstance(data, dict) and data.get("error"):
                raise HttpDriverError("专栏接口返回错误：%s" % (data.get("error") or {}).get("message"))
            rows = data.get("data") or []
            paging = data.get("paging") or {}
            return PageOutcome(
                rows=rows,
                is_end=bool(paging.get("is_end")),
                next_url=as_https(paging.get("next")),
                total=int(paging.get("totals") or 0),
            )

        collected = []
        try:
            pages = policy.run(
                fetch_page,
                lambda raw: self._normalize_column_item(raw, column_id, column_title),
                first_url,
                seen=seen,
                label=label,
            )
            try:
                while True:
                    item = next(pages)
                    collected.append(item)
                    if on_item:
                        on_item(item)
            except StopIteration as finished:
                stop_reason = str(finished.value or "")
        except SignatureRequired:
            self._json_api_blocked = True
            self._log("专栏内容接口需要签名或登录（403/401），改用专栏页 SSR", level="warn")
            return self._column_items_via_html(column_id, seen, on_item, collected, column_title)
        return collected

    def _column_items_via_html(self, column_id, seen, on_item, collected=None, column_title=""):
        """专栏页 SSR 兜底：实测专栏页 js-initialData 里 answers/articles 都是空的，
        清单只能靠接口或浏览器渲染拿到，抓不到就明确停下让上层回落浏览器。"""
        collected = collected if collected is not None else []
        url = "%s/column/%s" % (
            ZHIHU_HOME.rstrip("/").replace("www.zhihu.com", "zhuanlan.zhihu.com"),
            urllib.parse.quote(str(column_id)),
        )
        html = self._get_html(url, kind="list")
        state = _initial_state(html)
        rows = []
        for kind in ("answer", "article", "pin"):
            rows.extend(_list_rows_from_state(state, kind))
        if not rows:
            self._log(
                "专栏页 SSR 里没有内容清单（清单要浏览器执行脚本才出现），HTTP 模式抓不到专栏内容",
                level="warn",
            )
            return collected
        for raw in rows:
            item = self._normalize_column_item(raw, column_id, column_title)
            if item is None:
                continue
            item_id = str(item.get("id") or "")
            if not item_id or item_id in seen:
                continue
            seen.add(item_id)
            collected.append(item)
            if on_item:
                on_item(item)
        return collected

    @staticmethod
    def _normalize_column_item(row, column_id, column_title=""):
        """专栏条目 → 宿主 ItemRef 契约（按 row['type'] 分派 answer / article / pin）。

        不支持的类型（如 zvideos）返回空 id 占位，让 PaginationPolicy 跳过而不是抛异常。
        """
        row = row or {}
        item_id = str(row.get("id") or "")
        if not item_id:
            return {"id": ""}
        raw_type = str(row.get("type") or "answer").strip().lower()
        author = row.get("author") if isinstance(row.get("author"), dict) else {}
        column = row.get("column") if isinstance(row.get("column"), dict) else {}
        column_info = _column_to_contract(column) or {
            "id": str(column.get("id") or column_id),
            "title": str(column.get("title") or column_title or ""),
        }
        created_at = _to_ms(row.get("created_time") or row.get("created"))
        voteup = row.get("voteup_count") if row.get("voteup_count") is not None else row.get("like_count")
        base = {
            "id": item_id,
            "createdAt": created_at,
            "voteup": int(voteup or 0),
            "commentCount": int(row.get("comment_count") or 0),
            "author": str(author.get("name") or "").strip(),
            "authorToken": str(author.get("url_token") or "").strip(),
            "column": column_info,
        }
        if raw_type == "article":
            base.update({
                "kind": "article",
                "url": "https://zhuanlan.zhihu.com/p/%s" % item_id,
                "title": str(row.get("title") or "").strip(),
                "question": "",
            })
            return base
        if raw_type == "answer":
            question = row.get("question") if isinstance(row.get("question"), dict) else {}
            qid = str(question.get("id") or "")
            question_title = str(question.get("title") or "").strip()
            base.update({
                "kind": "answer",
                "url": "%s/question/%s/answer/%s" % (ZHIHU_HOME, qid, item_id),
                "title": question_title or str(row.get("title") or "").strip(),
                "question": question_title,
            })
            return base
        if raw_type == "pin":
            base.update({
                "kind": "pin",
                "url": "%s/pin/%s" % (ZHIHU_HOME, item_id),
                "title": (str(row.get("excerpt_title") or row.get("excerpt") or "想法"))[:60],
                "question": "",
            })
            return base
        return {"id": ""}

    # ------------------------------------------------------------ 列表
    def liked_items(self, token, max_pages=None, page_size=10, seen=None, on_item=None):
        """该用户赞同过的回答/文章（混合活动流，按赞同动作时间倒序）。

        真实入口（2026-12-22 实测）：/api/v3/moments/<token>/activities。
        每页只有约 7 条且混着发布/关注/赞同想法等动作；只保留
        MEMBER_VOTEUP_ANSWER / MEMBER_VOTEUP_ARTICLE，并记下跳过数量。

        seen：已知内容 id 集合（增量续爬）。整页相关动作都是旧内容时停止翻页；
        页里只有关注/发布等无关动态不算「到底」，继续往后翻。
        """
        label = "http.liked"
        seen = seen if seen is not None else set()
        incremental = bool(seen)
        page_limit = int(max_pages) if max_pages else 0
        first_url = (
            "%s/api/v3/moments/%s/activities?limit=%s&offset=0&desktop=true&ws_qiangzhisafe=0"
            % (ZHIHU_HOME, urllib.parse.quote(str(token)), int(page_size or 10))
        )
        collected = []
        by_kind = {"answer": 0, "article": 0}
        skipped_other = 0
        pages = 0
        failures = 0
        url = first_url
        visited = set()

        while url:
            if page_limit and pages >= page_limit:
                self._log("赞同列表：%s" % ("达到页数上限（已抓 %s 条）" % len(collected)), level="info")
                break
            if url in visited:
                self._log("赞同列表：下一页地址重复，停止翻页（已抓 %s 条）" % len(collected), level="info")
                break
            try:
                data = self._get_json(url, kind="list")
                if not isinstance(data, dict):
                    raise HttpDriverError("赞同活动流返回的不是对象")
                if isinstance(data.get("error"), dict):
                    raise HttpDriverError("赞同活动流返回错误：%s" % (data.get("error") or {}).get("message"))
                paging = data.get("paging") or {}
                if paging.get("need_force_login"):
                    raise SignatureRequired("赞同活动流要求重新登录")
            except Exception as error:  # noqa: BLE001
                if getattr(error, "fatal", False):
                    raise
                failures += 1
                if failures >= self.retries:
                    self._log(
                        "赞同列表：连续 %s 页失败，停止翻页（已抓 %s 条）：%s" % (failures, len(collected), error),
                        level="warn",
                    )
                    break
                wait = self.pacer.current_seconds() * (1 + failures) + 0.4 * failures
                self._log("赞同列表第 %s 页失败（第 %s 次），%.1fs 后重试：%s" % (pages + 1, failures, wait, error), level="warn")
                self.pacer.acquire(failures + 1, jitter=0.4 * failures)
                continue
            failures = 0
            pages += 1
            visited.add(url)
            rows = data.get("data") or []
            fresh_here = 0
            relevant_here = 0
            other_here = 0
            page_counts = {"answer": 0, "article": 0}
            for raw in rows:
                item = normalize_liked_activity(raw)
                if item is None:
                    skipped_other += 1
                    other_here += 1
                    continue
                relevant_here += 1
                item_id = str(item.get("id") or "")
                if not item_id or item_id in seen:
                    continue
                seen.add(item_id)
                kind = item["type"]
                by_kind[kind] = by_kind.get(kind, 0) + 1
                page_counts[kind] = page_counts.get(kind, 0) + 1
                contract = _liked_item_to_contract(item)
                collected.append(contract)
                fresh_here += 1
                if on_item:
                    on_item(contract)
            self._log(
                "赞同列表：第 %s 页新增 %s 条（赞同回答 %s / 赞同文章 %s；跳过其他动态 %s；累计 %s）"
                % (pages, fresh_here, page_counts["answer"], page_counts["article"], other_here, len(collected))
            )
            self._progress(label, len(collected), 0, "已翻 %s 页 / 已抓 %s 条" % (pages, len(collected)))
            if incremental and relevant_here > 0 and fresh_here == 0:
                self._log(
                    "赞同列表：本页 %s 条赞同内容都已归档，停止继续翻页（本次新增 %s 条）"
                    % (relevant_here, len(collected)),
                    level="info",
                )
                break
            if paging.get("is_end"):
                break
            next_url = as_https(paging.get("next"))
            if not next_url:
                break
            if next_url in visited:
                self._log("赞同列表：下一页地址重复，停止翻页（已抓 %s 条）" % len(collected), level="info")
                break
            url = next_url
            gap = self.pacer.acquire()
            self._report_stats("page-gap:liked", time.monotonic(), gap, 0, 0, kind="gap")

        self._log(
            "赞同列表完成：共 %s 条（赞同回答 %s / 赞同文章 %s；跳过其他动态 %s 条）"
            % (len(collected), by_kind["answer"], by_kind["article"], skipped_other),
            level="info",
        )
        return collected

    def list_items(self, token, kind, max_pages=None, page_size=20, seen=None, on_item=None):
        """
        抓一条列表（回答/文章/想法）。

        先走游标分页的 JSON 接口（这是修 1000 条上限的关键：跟着 paging.next 走，
        不再按 offset 硬翻）。整条路被签名拦住时退到 HTML 分页。
        """
        label = "http.%s" % kind
        # 增量续爬时 seen 里带着「已经归档过」的 id：翻到一整页都是旧内容就该停。
        # 非增量（全新一轮）时 seen 一开始是空的，页面之间的重复只是知乎分页游标的
        # 近似性造成的——那时「整页重复」不代表到底了（真机第 5 页整页重复，后面还有 93 条）。
        incremental = bool(seen)
        policy = PaginationPolicy(
            max_pages=max_pages,
            sleep_seconds=self.delay,
            jitter_seconds=self.jitter,
            repeat_limit=1 if incremental else REPEAT_PAGE_LIMIT,
            # 页间等待也听节奏器的：否则翻页仍按固定 2 秒走，节奏器只管正文请求
            interval_seconds=self.pacer.current_seconds,
            acquire_seconds=self.pacer.acquire,
            on_log=lambda msg, level="info": self._log(msg, level=level),
            on_progress=lambda done, total, msg: self._progress(label, done, total, msg),
        )

        if self._json_api_blocked:
            return self._list_via_html(token, kind, max_pages, seen, on_item, policy)

        api_kind = KIND_API.get(kind, "answers")
        first_url = (
            "%s/api/v4/members/%s/%s?include=content,excerpt,voteup_count,comment_count"
            "&offset=0&limit=%s&sort_by=created" % (ZHIHU_HOME, token, api_kind, page_size)
        )

        def fetch_page(url):
            data = self._get_json(url, kind="list")
            if isinstance(data, dict) and data.get("error"):
                raise HttpDriverError("接口返回错误：%s" % (data.get("error") or {}).get("message"))
            rows = data.get("data") or []
            paging = data.get("paging") or {}
            return PageOutcome(
                rows=rows,
                is_end=bool(paging.get("is_end")),
                next_url=as_https(paging.get("next")),
                total=int(paging.get("totals") or 0),
            )

        collected = []
        seen = seen if seen is not None else set()
        total_known = {"value": 0}

        def fetch_page(url):
            data = self._get_json(url, kind="list")
            if isinstance(data, dict) and data.get("error"):
                raise HttpDriverError("接口返回错误：%s" % (data.get("error") or {}).get("message"))
            rows = data.get("data") or []
            paging = data.get("paging") or {}
            total_known["value"] = int(paging.get("totals") or total_known["value"] or 0)
            # 页数硬上限：总数已知后按「总数 / 每页」估三倍，挡住「一直给 next 却不再有新内容」
            # 的病态响应——观测不该把用户的任务卡死。
            if total_known["value"] and not policy.max_pages:
                policy.max_pages = max(20, (total_known["value"] // max(1, page_size) + 1) * 3)
            return PageOutcome(
                rows=rows,
                is_end=bool(paging.get("is_end")),
                next_url=as_https(paging.get("next")),
                total=total_known["value"],
            )

        stop_reason = ""
        try:
            pages = policy.run(fetch_page, lambda raw: self._normalize(kind, raw), first_url, seen=seen, label=label)
            try:
                while True:
                    item = next(pages)
                    collected.append(item)
                    if on_item:
                        on_item(item)
            except StopIteration as finished:
                # 生成器的返回值就是停下原因（pagination.run 的约定）
                stop_reason = str(finished.value or "")
        except SignatureRequired:
            self._json_api_blocked = True
            self._log("JSON 接口需要签名（403/401），转为 HTML 分页抓取（不需要签名）", level="warn")
            return self._list_via_html(token, kind, max_pages, seen, on_item, policy, collected=collected, on_item_cb=on_item)

        total = total_known["value"]
        # 「接口已经到底」与「被深分页拦住」必须分开：
        # - is_end / 没有下一页：接口自己说结束了。此时 len < 主页总数 是知乎侧不回吐
        #   （删除、审核中、仅特定人可见），再翻 HTML 也不会多，不该误报「深分页上限」。
        # - 其他停法（空页、连续重复页）且还有 next：这才是要兜底的场景。
        # - 到了用户设的页数上限：那是本来就要停，不是抓不全。
        api_exhausted = ("is_end" in stop_reason) or ("没有下一页" in stop_reason)
        reached_page_cap = "页数上限" in stop_reason
        if api_exhausted:
            if total and len(collected) < total:
                self._log(
                    "接口已到底：取到 %s / 主页显示 %s 条（差额是删除/审核中/仅特定人可见，知乎不回吐）"
                    % (len(collected), total),
                    level="info",
                )
            return collected
        if total and len(collected) < total and not reached_page_cap:
            self._log(
                "JSON 接口只给到 %s / %s 条（深分页上限），改用 HTML 分页续抓剩余部分"
                % (len(collected), total),
                level="warn",
            )
            return self._list_via_html(
                token,
                kind,
                max_pages,
                seen,
                on_item,
                policy,
                collected=collected,
                on_item_cb=on_item,
                start_page=max(1, len(collected) // page_size + 1),
            )
        if reached_page_cap and total and len(collected) < total:
            self._log(
                "按页数上限停在 %s / %s 条（不是被拦，本次没往下翻）" % (len(collected), total),
                level="info",
            )
        return collected

    def _list_via_html(
        self,
        token,
        kind,
        max_pages,
        seen,
        on_item,
        policy=None,
        collected=None,
        on_item_cb=None,
        start_page=1,
    ):
        """
        HTML 分页兜底：`/people/<token>/<tab>?page=N`。

        知乎的列表页即使 SSR 只给首屏，`?page=` 在多数部署下仍能翻到更早的内容；
        抓不到新内容就自然停下（repeat/empty 规则），不会死循环。
        """
        tab = KIND_LIST_PAGE.get(kind, "answers")
        page_no = int(start_page or 1)
        collected = collected if collected is not None else []
        seen = seen if seen is not None else set()
        emit = on_item_cb or on_item

        while True:
            if max_pages and page_no > max_pages:
                break
            url = "%s/people/%s/%s?page=%s&order=created" % (ZHIHU_HOME, token, tab, page_no)
            try:
                html = self._get_html(url, kind="list")
            except Exception as error:  # noqa: BLE001
                self._log("HTML 分页第 %s 页失败：%s" % (page_no, error), level="warn")
                break
            state = _initial_state(html)
            rows = _list_rows_from_state(state, kind)
            if not rows:
                # 实测（2026-12-14）：知乎的列表页 SSR 里没有条目，列表是浏览器里
                # 调接口现拼的。继续翻页只会白等，所以直接说清原因并停下。
                self._log(
                    "HTML 列表页第 %s 页里没有条目（知乎这个页面的清单要浏览器执行脚本才出现），"
                    "HTTP 模式抓不到清单" % page_no,
                    level="warn",
                )
                break
            fresh = []
            for raw in rows:
                item = self.normalize_from_state(kind, raw)
                item_id = str(item.get("id") or "")
                if not item_id or item_id in seen:
                    continue
                seen.add(item_id)
                fresh.append(item)
            if not fresh:
                self._log("HTML 分页第 %s 页没有新内容，停止（已抓 %s 条）" % (page_no, len(collected)), level="info")
                break
            for item in fresh:
                collected.append(item)
                if emit:
                    emit(item)
            self._progress(
                "http.%s" % kind, len(collected), 0, "HTML 第 %s 页 / 累计 %s 条" % (page_no, len(collected))
            )
            self._log("HTML 第 %s 页新增 %s 条（累计 %s）" % (page_no, len(fresh), len(collected)))
            page_no += 1
            # 页间等待由同一个节拍器给：与请求后间隔共享一个节奏，
            # 否则两处各自 sleep 会叠加成「隐形加倍等待」
            gap = self.pacer.acquire()
            self._report_stats("page-gap:%s" % kind, time.monotonic(), gap, 0, 0, kind="gap")
        return collected

    # ------------------------------------------------------------ 单篇正文
    def item_detail(self, kind, item_id, url, image_mode="hd", assets_dir=""):
        """正文：先试接口（需要签名），失败就走内容页 SSR —— 后者不需要签名。"""
        api_kind = KIND_API.get(kind, "answers")
        # 接口已被判定不可用（签名/限流）时不要再逐篇试探：
        # 那等于每篇白跑一次注定失败的请求——既费时间，也在反复暴露自己。
        if not self._json_api_blocked:
            try:
                data = self._get_json(
                    "%s/api/v4/%s/%s?include=content,voteup_count,comment_count,created_time,updated_time,title"
                    % (ZHIHU_HOME, api_kind, item_id),
                    kind="detail",
                )
                if isinstance(data, dict) and data.get("content"):
                    return self._detail_payload(kind, item_id, url, data, route="http-api")
            except SignatureRequired:
                # 正文接口也遇签名/403：整轮后续都别再来试了（列表路径同一开关）
                self._json_api_blocked = True
                self._log("正文接口需要签名（403/401），后续正文直接走内容页 SSR", level="warn")
            except Exception as error:  # noqa: BLE001
                self._log("正文接口不可用（%s），改用内容页 SSR" % error, level="warn")

        try:
            html = self._get_html(url, kind="detail")
        except SignatureRequired:
            self._http_blocked = True
            self._log("HTTP 内容页被 403/风控拦截，本轮其余正文改用浏览器模式（不再逐篇重试 HTTP）", level="warn")
            raise
        state = _initial_state(html)
        payload = _entity_from_state(state, kind, item_id)
        if payload and payload.get("content"):
            return self._detail_payload(kind, item_id, url, payload, route="http-ssr", html_text=html)
        # 最后兜底：直接从 HTML 里抠 .RichText 容器
        body_html = _extract_rich_text(html)
        if not body_html:
            raise HttpDriverError("内容页里没解析到正文：%s" % url)
        html_vote, html_comment = _stats_from_html(html)
        return {
            "id": str(item_id),
            "kind": kind,
            "title": _extract_title(html),
            "question": "",
            "url": url,
            "author": "",
            "createdAt": 0,
            "voteup": html_vote,
            "commentCount": html_comment,
            "bodyMd": _html_to_markdown(body_html),
            "images": [],
            "detailRoute": "http-dom",
        }

    def _detail_payload(self, kind, item_id, url, data, route, html_text=""):
        body_md = _html_to_markdown(data.get("content") or "")
        author = data.get("author") if isinstance(data.get("author"), dict) else {}
        question = data.get("question") if isinstance(data.get("question"), dict) else {}
        question_title = (question.get("title") or "").strip()
        title = (data.get("title") or "").strip()
        if kind == "answer" and question_title:
            # 回答的标题就是所属问题；详情接口的 title 字段有时是空或旧值。
            title = question_title
        voteup = _parse_count(data.get("voteup_count") or data.get("voteupCount"))
        comment_count = _parse_count(data.get("comment_count") or data.get("commentCount"))
        # SSR 的 js-initialData 常常只有正文，没有赞数/评论数；从页面按钮文案补齐
        # （与浏览器驱动 vendor/zhihu_crawler.py 的 _DOM_STATS_JS 对齐）。
        if (not voteup or not comment_count) and html_text:
            html_vote, html_comment = _stats_from_html(html_text)
            voteup = voteup or html_vote
            comment_count = comment_count or html_comment
        payload = {
            "id": str(item_id),
            "kind": kind,
            "title": title,
            "question": question_title,
            "url": url,
            "author": (author.get("name") or "").strip(),
            "authorToken": (author.get("url_token") or "").strip(),
            "createdAt": _to_ms(data.get("created_time") or data.get("created")),
            "voteup": voteup,
            "commentCount": comment_count,
            "bodyMd": body_md,
            "images": [],
            "detailRoute": route,
        }
        column = _column_to_contract(data.get("column"))
        if column:
            payload["column"] = column
        return payload

    # ------------------------------------------------------------ 评论
    def comments(self, kind, item_id, scan=100, top=50, replies=10):
        """评论接口一定需要签名；没有签名器时明确告诉用户，而不是静默失败。"""
        if not self.signer_cmd:
            raise SignatureRequired(
                "评论接口需要 x-zse-96 签名：请在设置里配置「签名器命令」，或改用浏览器模式抓评论"
            )
        api_kind = KIND_API.get(kind, "answers")
        url = (
            "%s/api/v4/comment_v5/%s/%s/root_comment?order_by=score&limit=10&offset=" % (ZHIHU_HOME, api_kind, item_id)
        )
        data = self._get_json(url, kind="comment")
        rows = data.get("data") or []
        comments = [_normalize_comment(raw) for raw in rows]
        counts = data.get("counts") or {}
        return {
            "comments": comments[:top],
            "scanned": len(comments),
            "total": int(counts.get("total_counts") or len(comments)),
            "authorReplies": sum(1 for comment in comments if comment.get("isAuthor")),
            "note": "HTTP 模式只取首页评论（需要更多请用浏览器模式）",
        }

    # ------------------------------------------------------------ 图片
    def fetch_binary(self, url, referer=""):
        if not url:
            return None
        text = url if not url.startswith("//") else "https:" + url
        started = time.monotonic()
        headers = {
            "User-Agent": UA,
            "Referer": referer or ZHIHU_HOME + "/",
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            "Cookie": self.cookie,
            "Connection": "keep-alive",
        }
        try:
            status, _response_headers, data = self._http_get(text, headers, self.timeout)
            self._report_stats(text, started, 0, status, len(data), kind="image")
            return data if data and len(data) > 256 else None
        except urllib.error.HTTPError as error:
            try:
                body = error.read() or b""
            except Exception:  # noqa: BLE001
                body = b""
            self._report_stats(text, started, 0, error.code, len(body), kind="image")
            self._log("图片下载失败（跳过）：%s（%s）" % (text, error), level="debug")
            return None
        except Exception as error:  # noqa: BLE001
            self._report_stats(text, started, 0, 0, 0, kind="image")
            self._log("图片下载失败（跳过）：%s（%s）" % (text, error), level="debug")
            return None

    # ------------------------------------------------------------ 标准化
    @staticmethod
    def _normalize(kind, row):
        row = row or {}
        if kind == "answer":
            question = row.get("question") or {}
            qid = question.get("id") or ""
            return {
                "id": str(row.get("id") or ""),
                "kind": "answer",
                "url": "%s/question/%s/answer/%s" % (ZHIHU_HOME, qid, row.get("id")),
                "title": (question.get("title") or "").strip(),
                "question": (question.get("title") or "").strip(),
                "createdAt": _to_ms(row.get("created_time") or row.get("created")),
                "voteup": int(row.get("voteup_count") or 0),
                "commentCount": int(row.get("comment_count") or 0),
            }
        if kind == "article":
            item = {
                "id": str(row.get("id") or ""),
                "kind": "article",
                "url": "https://zhuanlan.zhihu.com/p/%s" % row.get("id"),
                "title": (row.get("title") or "").strip(),
                "question": "",
                "createdAt": _to_ms(row.get("created") or row.get("created_time")),
                "voteup": int(row.get("voteup_count") or 0),
                "commentCount": int(row.get("comment_count") or 0),
            }
            column = _column_to_contract(row.get("column"))
            if column:
                item["column"] = column
            return item
        return {
            "id": str(row.get("id") or ""),
            "kind": kind,
            "url": "%s/pin/%s" % (ZHIHU_HOME, row.get("id")),
            "title": (row.get("excerpt_title") or row.get("excerpt") or "想法")[:60],
            "question": "",
            "createdAt": _to_ms(row.get("created") or row.get("created_time")),
            "voteup": int(row.get("like_count") or 0),
            "commentCount": int(row.get("comment_count") or 0),
        }

    def normalize_from_state(self, kind, record):
        """SSR 实体 → 条目。"""
        item = {
            "id": str(record.get("id") or ""),
            "kind": kind,
            "url": (record.get("url") or "").replace("api.zhihu.com", "www.zhihu.com") or "%s/%s" % (ZHIHU_HOME, record.get("id")),
            "title": (record.get("title") or record.get("excerpt_title") or "").strip(),
            "question": (record.get("question") or {}).get("title", "") if isinstance(record.get("question"), dict) else "",
            "createdAt": _to_ms(record.get("created_time") or record.get("created")),
            "voteup": int(record.get("voteup_count") or record.get("like_count") or 0),
            "commentCount": int(record.get("comment_count") or 0),
        }
        if kind == "article":
            column = _column_to_contract(record.get("column"))
            if column:
                item["column"] = column
        return item


# ---------------------------------------------------------------- 解析工具
_INITIAL_STATE_RE = re.compile(
    r'<script[^>]*id="js-initialData"[^>]*>(.*?)</script>', re.S | re.I
)
_RICH_TEXT_RE = re.compile(r'<div[^>]*class="[^"]*RichText[^"]*"[^>]*>(.*?)</div>', re.S | re.I)
_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.S | re.I)


def _initial_state(html):
    match = _INITIAL_STATE_RE.search(html or "")
    if not match:
        return {}
    try:
        return (json.loads(match.group(1)) or {}).get("initialState") or {}
    except Exception:
        return {}


# 详情页按钮上的统计文案：SSR 的 js-initialData 里没有，只能从 HTML 按钮上读
# （与浏览器驱动 vendor/zhihu_crawler.py 的 _DOM_STATS_JS / _first_number 对齐）
_SCRIPT_BLOCK_RE = re.compile(r"(?is)<(script|style|noscript)\b[^>]*>.*?</\1>")
_STAT_BLOCK_RE = re.compile(r"(?is)<(button|a|div|span)\b([^>]*)>(.*?)</\1>")
_STAT_ATTR_TEMPLATE = r"""(?i)\b%s\s*=\s*(?:"([^"]*)"|'([^']*)')"""


def _first_number(text):
    """从「赞同 1.2 万」「21 条评论」「1,234」里抠第一个数字。"""
    text = str(text or "").replace(",", "").replace(" ", "").strip()
    match = re.search(r"(\d+(?:\.\d+)?)(万|k|K)?", text)
    if not match:
        return 0
    value = float(match.group(1))
    unit = match.group(2)
    if unit == "万":
        value *= 10000
    elif unit and unit.lower() == "k":
        value *= 1000
    return int(value)


def _parse_count(value):
    """整数、数字字符串或「1.2万」等统一成整数。"""
    if value is None or value == "":
        return 0
    if isinstance(value, (int, float)):
        return int(value or 0)
    return _first_number(value)


def _attr_text(attrs, name):
    match = re.search(_STAT_ATTR_TEMPLATE % re.escape(name), attrs or "")
    return html.unescape((match.group(1) or match.group(2) or "")) if match else ""


def _stats_from_html(html_text):
    """从详情页 HTML 的按钮文案里取 (赞同数, 评论数)；取不到返回 (0, 0)。"""
    text = _SCRIPT_BLOCK_RE.sub(" ", html_text or "")
    vote = 0
    comment = 0
    for match in _STAT_BLOCK_RE.finditer(text):
        attrs, body = match.group(2), match.group(3)
        plain = html.unescape(re.sub(r"(?s)<[^>]+>", " ", body))
        plain = re.sub(r"\s+", " ", plain).strip()
        if len(plain) > 120:
            continue
        label = " ".join(
            filter(None, (_attr_text(attrs, "aria-label"), _attr_text(attrs, "title"), plain))
        )
        if not vote and (
            "VoteButton" in attrs
            or "赞同" in label
            or ("VoteButton" in attrs and plain.replace(",", "").isdigit())
        ):
            vote = _first_number(plain) or _first_number(label)
        if not comment and (
            re.search(r"""\bid=["']comment-count["']""", attrs, re.I)
            or "条评论" in label
            or ("评论" in label and any(ch.isdigit() for ch in label))
        ):
            comment = _first_number(plain) or _first_number(label)
        if vote and comment:
            break
    return vote, comment


def _list_rows_from_state(state, kind):
    entities = (state or {}).get("entities") or {}
    bucket_name = {"answer": "answers", "article": "articles", "pin": "pins"}.get(kind, "answers")
    bucket = entities.get(bucket_name) or {}
    return list(bucket.values())


# 主页标签栏：<a class="Tabs-link" href="/people/<token>/answers">回答<span class="Tabs-meta">188</span></a>
_TAB_COUNT_RE = re.compile(
    r'href="[^"]*/(answers|posts|pins|collections)"[^>]*>[^<]*<span[^>]*class="[^"]*Tabs-meta[^"]*"[^>]*>([\d,]+)</span>',
    re.I,
)
_OG_ANSWER_COUNT_RE = re.compile(r"回答数\s*([\d,]+)")


def _to_int(text):
    try:
        return int(str(text or "").replace(",", "").strip())
    except ValueError:
        return 0


def _tab_counts(html):
    """从主页标签栏取「回答 / 文章 / 想法」数量（实测唯一可靠的来源）。

    资料实体里没有计数；og:description 里只有回答数，拿来做兜底。
    """
    counts = {}
    for tab, raw in _TAB_COUNT_RE.findall(html or ""):
        key = {"answers": "answer", "posts": "article", "pins": "pin", "collections": "collection"}.get(
            tab.lower(), tab.lower()
        )
        counts.setdefault(key, _to_int(raw))
    if "answer" not in counts:
        meta = _OG_ANSWER_COUNT_RE.search(html or "")
        if meta:
            counts["answer"] = _to_int(meta.group(1))
    return counts


def _count_of(record, *candidates):
    """按顺序取第一个非空的计数字段；最后一项是 HTML 兜底值。"""
    *keys, fallback = candidates
    for key in keys:
        value = record.get(key)
        if value not in (None, ""):
            return int(value or 0)
    return int(fallback or 0)


def _entity_from_state(state, kind, item_id):
    entities = (state or {}).get("entities") or {}
    bucket_name = {"answer": "answers", "article": "articles", "pin": "pins"}.get(kind, "answers")
    bucket = entities.get(bucket_name) or {}
    record = bucket.get(str(item_id))
    if record:
        return record
    for candidate in bucket.values():
        if (candidate.get("content") or "").strip():
            return candidate
    return {}


def _extract_rich_text(html):
    match = _RICH_TEXT_RE.search(html or "")
    return match.group(1) if match else ""


def _extract_title(html):
    match = _TITLE_RE.search(html or "")
    if not match:
        return ""
    return re.sub(r"\s*-\s*知乎.*$", "", match.group(1)).strip()


def _to_ms(value):
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        return 0
    if number <= 0:
        return 0
    return int(number * 1000) if number < 1e11 else int(number)


_TAG_RE = re.compile(r"<[^>]+>")
_IMG_TAG_RE = re.compile(r"(?is)<img\b([^>]*)>")
_IMG_ATTR_RE = re.compile(r"""([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
_IMG_SRC_KEYS = ("data-actualsrc", "data-original", "data-default-watermark-src", "data-src", "src")


def _img_tag_to_markdown(match):
    """一个 <img> 标签只转一张图：按懒加载属性优先级取一次地址，不重复出图。"""
    attrs = {}
    for key, double, single in _IMG_ATTR_RE.findall(match.group(1)):
        attrs[key.lower()] = double or single
    url = ""
    for key in _IMG_SRC_KEYS:
        value = attrs.get(key, "").strip()
        if value and not value.lower().startswith("data:"):
            url = ("https:" + value) if value.startswith("//") else value
            break
    return "\n![](%s)\n" % url if url else ""


def _html_to_markdown(html):
    """极简 HTML → Markdown：够正文用，图片/公式交给上层再加工。"""
    text = html or ""
    # <noscript> 里的 <img> 是懒加载兜底图，和正文里的懒加载图是同一张：先整块摘掉，避免重复插图。
    text = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", "", text)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</p>", "\n\n", text)
    text = re.sub(r"(?i)<h([1-6])[^>]*>", lambda m: "\n" + "#" * int(m.group(1)) + " ", text)
    text = re.sub(r"(?i)</h[1-6]>", "\n\n", text)
    text = re.sub(r"(?i)<li[^>]*>", "\n- ", text)
    text = _IMG_TAG_RE.sub(_img_tag_to_markdown, text)
    text = re.sub(r"(?i)<a[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>", r"[\2](\1)", text, flags=re.S)
    text = re.sub(r"(?i)<(strong|b)[^>]*>", "**", text)
    text = re.sub(r"(?i)</(strong|b)>", "**", text)
    text = re.sub(r"(?i)<(em|i)[^>]*>", "*", text)
    text = re.sub(r"(?i)</(em|i)>", "*", text)
    text = _TAG_RE.sub("", text)
    text = (
        text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
    )
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _normalize_comment(raw):
    author = (raw.get("author") or {}) if isinstance(raw.get("author"), dict) else {}
    return {
        "id": str(raw.get("id") or ""),
        "author": author.get("name") or "匿名用户",
        "authorToken": author.get("url_token") or "",
        "voteup": int(raw.get("like_count") or raw.get("vote_count") or 0),
        "time": "",
        "text": _html_to_markdown(raw.get("content") or ""),
        "isAuthor": bool(raw.get("is_author")),
        "isPinned": bool(raw.get("top") or raw.get("is_author_top")),
        "replies": [],
    }
