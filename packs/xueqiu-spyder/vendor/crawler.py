import base64
import json
import socket
import time
import re
import logging
import subprocess
import os
import urllib.parse
import urllib.request
from playwright.sync_api import sync_playwright

import config
import pacer

logger = logging.getLogger(__name__)

# Playwright 的 page.evaluate 没有 timeout：标签页渲染进程卡住、或页面内 fetch 永不返回时，
# 调用会永久阻塞，宿主只能靠 90s 空闲超时报「引擎无响应」。
# 所有页面求值改走 CDP Runtime.evaluate（带 timeout），复用标签前先限时探活。
PROBE_TIMEOUT_MS = 2500
EVAL_TIMEOUT_MS = 15000


def bounded_eval(page, expression, timeout_ms=EVAL_TIMEOUT_MS):
    """带超时的页面求值；复用每页一个 CDP 会话，避免反复 attach/detach 抖动卡死 Chrome。"""
    session = getattr(page, "_xueqiu_cdp", None)
    if session is None:
        session = page.context.new_cdp_session(page)
        try:
            setattr(page, "_xueqiu_cdp", session)
        except Exception:
            pass
    try:
        reply = session.send("Runtime.evaluate", {
            "expression": expression,
            "returnByValue": True,
            "awaitPromise": True,
            "timeout": int(timeout_ms),
        })
    except Exception:
        try:
            delattr(page, "_xueqiu_cdp")
        except Exception:
            pass
        raise
    if reply.get("exceptionDetails"):
        raise RuntimeError(str(reply["exceptionDetails"].get("text") or "页面求值异常"))
    return reply.get("result", {}).get("value")


def chrome_launch_command(chrome_path, debug_port, profile_dir):
    """单实例 Chrome 启动命令行：最小化、不抢焦点，且刻意不使用无头模式。

    无头指纹更容易触发雪球风控；保留独立持久化配置与真实浏览器指纹，
    只在后台最小化运行，兼顾账户安全与不打扰用户其他操作。
    """
    return [
        chrome_path,
        f"--remote-debugging-port={debug_port}",
        f"--user-data-dir={profile_dir}",
        "--start-minimized",
        "--no-first-run",
        "--no-default-browser-check",
        config.XUEQIU_HOME,
    ]


def should_launch_chrome(cdp_ready):
    """已有调试端口就复用，绝不重复拉起第二个 Chrome。"""
    return not cdp_ready


def wait_for_cdp(probe, timeout=15.0, interval=0.25, sleeper=time.sleep):
    deadline = time.time() + max(0.0, timeout)
    while True:
        try:
            if probe():
                return True
        except Exception:
            pass
        if time.time() >= deadline:
            return False
        sleeper(interval)


def pick_healthy_page(context, prefer_home=True):
    """跳过并关掉所有卡死的标签，优先复用雪球主页；没有就新开一个。

    详情页标签可能停在「暂时下线」等异常页面上，渲染进程或 fetch 卡死后不能用
    普通 page.evaluate 探活（它没有超时，会连带把整个引擎拖死）。
    """
    candidates = list(context.pages)
    if prefer_home:
        candidates.sort(key=lambda item: 0 if (item.url or "").rstrip("/") == config.XUEQIU_HOME.rstrip("/") else 1)
    healthy = None
    for page in candidates:
        try:
            if page.is_closed() or "xueqiu.com" not in page.url:
                continue
            bounded_eval(page, "1+1", timeout_ms=PROBE_TIMEOUT_MS)
            if healthy is None:
                healthy = page
        except Exception:
            try:
                page.close(timeout=PROBE_TIMEOUT_MS)
            except Exception:
                pass
    if healthy is not None:
        return healthy
    page = context.new_page()
    if "xueqiu.com" not in page.url:
        page.goto(config.XUEQIU_HOME, wait_until="domcontentloaded", timeout=15000)
    return page

def chrome_pid_file():
    """记录本引擎亲自拉起的雪球调试 Chrome 的 pid（不碰用户自己的浏览器）。"""
    return os.path.join(os.path.dirname(USER_DATA_DIR) or ".", "xueqiu-chrome.pid")


def _cdp_close_browser():
    """通过雪球专用调试端口发 CDP Browser.close（覆盖非本引擎拉起、复用的 Chrome）。"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{DEBUG_PORT}/json/version", timeout=2) as resp:
            ws_url = json.load(resp).get("webSocketDebuggerUrl") or ""
        if not ws_url.startswith("ws://"):
            return False
        host_port, ws_path = ws_url[5:].split("/", 1)
        host, port = host_port.split(":")
        sock = socket.create_connection((host, int(port)), timeout=3)
        try:
            key = base64.b64encode(os.urandom(16)).decode("ascii")
            handshake = (
                f"GET /{ws_path} HTTP/1.1\r\nHost: {host_port}\r\n"
                f"Upgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
            )
            sock.sendall(handshake.encode("ascii"))
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = sock.recv(4096)
                if not chunk:
                    return False
                buf += chunk
            payload = json.dumps({"id": 1, "method": "Browser.close"}).encode("utf-8")
            mask = os.urandom(4)
            masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
            sock.sendall(bytes([0x81, 0x80 | len(payload)]) + mask + masked)
            return True
        finally:
            sock.close()
    except Exception:
        return False


def reset_stuck_chrome():
    """卡死自愈：只结束雪球专用调试端口上的 Chrome，绝不碰用户自己的浏览器。"""
    closed = False
    pid_file = chrome_pid_file()
    try:
        with open(pid_file, "r", encoding="utf-8") as handle:
            pid = int(handle.read().strip())
    except (OSError, ValueError):
        pid = None
    if pid is not None:
        try:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=8,
                    check=False,
                )
            else:
                os.kill(pid, 9)
            closed = True
        except Exception:
            pass
        try:
            os.remove(pid_file)
        except OSError:
            pass
    # 复用的 Chrome 没有 pid 文件，用 CDP Browser.close 兜底
    return _cdp_close_browser() or closed


def _find_chrome():
    """按常见安装位置定位 Chrome/Edge 可执行文件"""
    candidates = [
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
        os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
        os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
        os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
        os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    raise RuntimeError("未找到 Chrome/Edge 可执行文件，请设置环境变量 XUEQIU_CHROME_PATH")


try:
    CHROME_PATH = os.environ.get("XUEQIU_CHROME_PATH") or _find_chrome()
except RuntimeError:
    CHROME_PATH = ""
USER_DATA_DIR = os.environ.get(
    "XUEQIU_PROFILE_DIR",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), ".chrome-debug-profile"),
)
DEBUG_PORT = int(os.environ.get("XUEQIU_DEBUG_PORT", "9222"))


class CrawlerError(Exception):
    pass


class XueqiuCrawler:
    """通过连接本地 Chrome 调试端口来复用真实浏览器环境，绕过 WAF"""

    def __init__(self):
        self._pw = None
        self._browser = None
        self._page = None
        self._connect_chrome()

    def _connect_chrome(self):
        """复用运行中的调试 Chrome；没有才在跨进程锁内启动单个最小化实例。"""
        if should_launch_chrome(self._cdp_ready()):
            logger.info("未检测到调试端口，正在启动最小化 Chrome（全进程只启一次）...")
            self._launch_chrome_once()
        self._pw = sync_playwright().start()
        try:
            self._browser = self._pw.chromium.connect_over_cdp(
                f"http://127.0.0.1:{DEBUG_PORT}"
            )
        except Exception as exc:
            raise CrawlerError(f"连接本机 Chrome 失败：{exc}")
        self._page = pick_healthy_page(self._browser.contexts[0])

    @staticmethod
    def _cdp_ready():
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{DEBUG_PORT}/json/version", timeout=0.6) as resp:
                return resp.status == 200
        except Exception:
            return False

    def _launch_chrome_once(self):
        """跨进程锁 + 二次探测：避免登录检查与抓取进程同时各拉起一个 Chrome。"""
        lock_path = os.path.join(os.path.dirname(USER_DATA_DIR) or ".", "xueqiu-chrome.lock")
        os.makedirs(os.path.dirname(lock_path) or ".", exist_ok=True)
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
            else:
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX)
            try:
                if not should_launch_chrome(self._cdp_ready()):
                    return
                self._launch_chrome()
                if not wait_for_cdp(self._cdp_ready, timeout=15.0):
                    raise CrawlerError(f"Chrome 调试端口 {DEBUG_PORT} 未就绪")
                logger.info("Chrome 启动并连接成功")
            finally:
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)

    def _launch_chrome(self):
        """以调试模式启动 Chrome（最小化、非无头）"""
        if not CHROME_PATH:
            raise CrawlerError("未找到 Chrome/Edge 可执行文件，请设置 XUEQIU_CHROME_PATH")
        cmd = chrome_launch_command(CHROME_PATH, DEBUG_PORT, USER_DATA_DIR)
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
        )
        try:
            with open(chrome_pid_file(), "w", encoding="utf-8") as handle:
                handle.write(str(proc.pid))
        except OSError:
            pass

    def _fetch_json(self, url, params=None):
        """在浏览器内 fetch API，返回 JSON"""
        query = "&".join(f"{k}={v}" for k, v in (params or {}).items())
        full_url = f"{url}?{query}" if query else url

        for attempt in range(config.MAX_RETRIES):
            pacer.wait(config.REQUEST_DELAY)
            try:
                result = self._page.evaluate(
                    """async (url) => {
                        try {
                            const resp = await fetch(url);
                            const ct = resp.headers.get('content-type') || '';
                            if (!ct.includes('json')) {
                                return {ok: false, error: 'not json'};
                            }
                            return {ok: true, data: await resp.json()};
                        } catch(e) {
                            return {ok: false, error: e.message};
                        }
                    }""",
                    full_url,
                )

                if result.get("ok"):
                    return result["data"]

                logger.warning(f"API 请求失败: {result.get('error')} (attempt {attempt + 1})")
            except Exception as e:
                if attempt == config.MAX_RETRIES - 1:
                    raise CrawlerError(f"请求失败 ({full_url}): {e}")
                pacer.wait(2 ** attempt)

        raise CrawlerError(f"超过最大重试次数: {full_url}")

    def get_stock_posts(self, symbol, sort="reply", page=1, count=None):
        """获取某只股票的讨论帖"""
        if count is None:
            count = config.POSTS_PER_PAGE
        params = {
            "symbol": symbol,
            "sort": sort,
            "source": "all",
            "count": count,
            "page": page,
        }
        data = self._fetch_json(config.SEARCH_STATUS_URL, params)
        return data.get("list", [])

    def get_user_posts(self, user_id, page=1, count=None):
        """获取用户的动态帖子"""
        if count is None:
            count = config.USER_POSTS_COUNT
        params = {
            "user_id": user_id,
            "page": page,
            "count": count,
        }
        data = self._fetch_json(config.USER_TIMELINE_URL, params)
        if data.get("error_code"):
            logger.warning(f"用户 {user_id} API 错误: {data.get('error_description', data.get('error_code'))}")
            return []
        statuses = data.get("statuses", [])
        return statuses if statuses else data.get("list", [])

    def get_user_all_posts(self, user_id, max_pages=10):
        """通过导航到用户主页来获取其帖子（绕过登录限制）"""
        user_page = self._browser.contexts[0].new_page()
        all_statuses = []
        try:
            user_page.goto(
                f"https://xueqiu.com/u/{user_id}",
                wait_until="domcontentloaded",
                timeout=15000,
            )
            try:
                user_page.wait_for_selector(".user-name", timeout=5000)
            except Exception:
                user_page.wait_for_timeout(1000)

            for page_num in range(1, max_pages + 1):
                pacer.wait(config.REQUEST_DELAY)
                result = user_page.evaluate(
                    """async (args) => {
                        try {
                            const resp = await fetch(
                                `/v4/statuses/user_timeline.json?user_id=${args.uid}&page=${args.page}&count=20`
                            );
                            const ct = resp.headers.get('content-type') || '';
                            if (!ct.includes('json')) return {ok: false, error: 'not json'};
                            const data = await resp.json();
                            if (data.error_code) return {ok: false, error: data.error_description};
                            return {ok: true, statuses: data.statuses || [], count: data.count};
                        } catch(e) { return {ok: false, error: e.message}; }
                    }""",
                    {"uid": user_id, "page": page_num},
                )
                if not result.get("ok"):
                    logger.warning(f"用户 {user_id} 第 {page_num} 页失败: {result.get('error')}")
                    break
                statuses = result.get("statuses", [])
                if not statuses:
                    break
                all_statuses.extend(statuses)
                logger.info(f"  第 {page_num} 页获取 {len(statuses)} 条 (共 {len(all_statuses)})")
        finally:
            user_page.close()
        return all_statuses

    def get_post_full_text(self, target):
        """访问帖子详情页获取完整内容，target 如 /5243796549/376934652"""
        detail_page = self._browser.contexts[0].new_page()
        try:
            detail_page.goto(
                f"https://xueqiu.com{target}",
                wait_until="domcontentloaded",
                timeout=15000,
            )
            try:
                detail_page.wait_for_selector(".article__bd__detail", timeout=5000)
            except Exception:
                pass
            text = detail_page.evaluate("""() => {
                const el = document.querySelector('.article__bd__detail');
                return el ? el.textContent.trim() : '';
            }""")
            return text
        except Exception as e:
            logger.warning(f"获取帖子详情失败 {target}: {e}")
            return ""
        finally:
            detail_page.close()

    def enrich_posts_full_text(self, posts):
        """对 description 被截断的帖子，访问详情页补全内容"""
        for post in posts:
            desc = post.get("description", "") or ""
            text = post.get("text", "") or ""
            target = post.get("target", "")
            # 如果 text 为空且 description 以 ... 结尾，说明被截断
            if not text and desc.endswith("...") and target:
                pacer.wait(config.REQUEST_DELAY)
                full = self.get_post_full_text(target)
                if full:
                    post["text"] = full
                    logger.info(f"  补全帖子 {target} ({len(full)} 字)")
        return posts

    def get_user_info(self, user_id):
        """获取用户基本信息"""
        user_page = self._browser.contexts[0].new_page()
        try:
            user_page.goto(
                f"https://xueqiu.com/u/{user_id}",
                wait_until="domcontentloaded",
                timeout=15000,
            )
            try:
                user_page.wait_for_selector(".user-name", timeout=5000)
            except Exception:
                pass
            info = user_page.evaluate("""() => {
                let name = document.querySelector('.user-name')?.textContent?.trim() || '';
                if (!name) {
                    const title = document.title || '';
                    if (title.includes(' - 雪球')) name = title.replace(' - 雪球', '').trim();
                }
                return {screen_name: name};
            }""")
            return info
        finally:
            user_page.close()

    def search_user(self, keyword):
        """搜索用户，返回 [{name, href, uid}] 列表"""
        encoded = urllib.parse.quote(keyword)
        url = f"https://xueqiu.com/k?q={encoded}&forceRedirect=1&page=1&type=user"
        search_page = self._browser.contexts[0].new_page()
        try:
            search_page.goto(url, wait_until="domcontentloaded", timeout=15000)
            try:
                search_page.wait_for_selector(
                    ".search__user__card__content, a.user-name", timeout=5000
                )
            except Exception:
                pass
            users = search_page.evaluate("""() => {
                const cards = document.querySelectorAll('.search__user__card__content');
                const result = [];
                for (const card of cards) {
                    const nameEl = card.querySelector('.user-name');
                    const descEl = card.querySelector('p');
                    result.push({
                        name: nameEl ? nameEl.textContent.trim() : '',
                        href: nameEl ? nameEl.getAttribute('href') : '',
                        desc: descEl ? descEl.textContent.trim().substring(0, 80) : ''
                    });
                }
                if (!result.length) {
                    const anchors = document.querySelectorAll('a.user-name');
                    for (const a of anchors) {
                        result.push({
                            name: a.textContent.trim(),
                            href: a.getAttribute('href') || ''
                        });
                    }
                }
                return result;
            }""")
            # 解析 href 中的 uid
            for u in users:
                u["uid"] = self._extract_uid_from_href(u.get("href", ""))
            return users
        finally:
            search_page.close()

    def _extract_uid_from_href(self, href):
        """从 href 中提取数字 uid，如 /u/1234 -> '1234'"""
        if not href:
            return ""
        m = re.match(r"/u/(\d+)", href)
        if m:
            return m.group(1)
        # 虚荣路径如 /zzyandsnow，需要 resolve
        return ""

    def resolve_user_id(self, vanity_path):
        """将虚荣路径（如 /zzyandsnow）解析为数字 user_id"""
        resolve_page = self._browser.contexts[0].new_page()
        try:
            resolve_page.goto(
                f"https://xueqiu.com{vanity_path}",
                wait_until="domcontentloaded",
                timeout=15000,
            )
            try:
                resolve_page.wait_for_selector(".user-name", timeout=5000)
            except Exception:
                pass
            # 从跳转后的 URL 或页面内容提取数字 ID
            final_url = resolve_page.url
            m = re.search(r"/u/(\d+)", final_url)
            if m:
                return m.group(1)
            # 从页面 JS 变量中提取
            uid = resolve_page.evaluate("""() => {
                const m = document.body?.innerHTML?.match(/"id":(\\d{5,})/);
                return m ? m[1] : '';
            }""")
            return uid or ""
        finally:
            resolve_page.close()

    def find_user_id(self, keyword):
        """搜索用户名并返回第一个精确匹配的数字 uid"""
        users = self.search_user(keyword)
        if not users:
            raise CrawlerError(f"未找到用户: {keyword}")
        # 优先精确匹配
        target = None
        for u in users:
            if u["name"] == keyword:
                target = u
                break
        if not target:
            target = users[0]
            logger.info(f"未精确匹配，使用第一个结果: {target['name']}")
        # 如果已有数字 uid 直接返回
        if target.get("uid"):
            return target["uid"], target["name"]
        # 否则解析虚荣路径
        href = target.get("href", "")
        if href:
            uid = self.resolve_user_id(href)
            if uid:
                return uid, target["name"]
        raise CrawlerError(f"无法解析用户ID: {target}")

    def get_user_all_posts_with_info(self, user_id, max_pages=10):
        """在同一个页面中获取用户信息和所有帖子，避免重复导航"""
        user_page = self._browser.contexts[0].new_page()
        all_statuses = []
        screen_name = str(user_id)
        try:
            user_page.goto(
                f"https://xueqiu.com/u/{user_id}",
                wait_until="domcontentloaded",
                timeout=15000,
            )
            try:
                user_page.wait_for_selector(".user-name", timeout=5000)
            except Exception:
                pass

            # 在同一页面获取用户名
            screen_name = user_page.evaluate("""() => {
                let name = document.querySelector('.user-name')?.textContent?.trim() || '';
                if (!name) {
                    const title = document.title || '';
                    if (title.includes(' - 雪球')) name = title.replace(' - 雪球', '').trim();
                }
                return name;
            }""") or str(user_id)

            # 在同一页面分页获取帖子
            for page_num in range(1, max_pages + 1):
                pacer.wait(config.REQUEST_DELAY)
                result = user_page.evaluate(
                    """async (args) => {
                        try {
                            const resp = await fetch(
                                `/v4/statuses/user_timeline.json?user_id=${args.uid}&page=${args.page}&count=20`
                            );
                            const ct = resp.headers.get('content-type') || '';
                            if (!ct.includes('json')) return {ok: false, error: 'not json'};
                            const data = await resp.json();
                            if (data.error_code) return {ok: false, error: data.error_description};
                            return {ok: true, statuses: data.statuses || [], count: data.count};
                        } catch(e) { return {ok: false, error: e.message}; }
                    }""",
                    {"uid": user_id, "page": page_num},
                )
                if not result.get("ok"):
                    logger.warning(f"用户 {user_id} 第 {page_num} 页失败: {result.get('error')}")
                    break
                statuses = result.get("statuses", [])
                if not statuses:
                    break
                all_statuses.extend(statuses)
                logger.info(f"  第 {page_num} 页获取 {len(statuses)} 条 (共 {len(all_statuses)})")
        finally:
            user_page.close()
        return screen_name, all_statuses

    def close(self):
        """断开浏览器连接"""
        try:
            if self._browser:
                self._browser.close()
            if self._pw:
                self._pw.stop()
        except Exception:
            pass
