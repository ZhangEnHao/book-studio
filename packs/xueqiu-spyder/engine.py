"""xueqiu-spyder 引擎服务进程（NDJSON 协议）。

职责边界与 zhihu-spyder 相同：抓取 + 封面合成；分类、排序、排版、装书都在宿主。
主线程监听 TCP，工作线程串行执行命令并实时回传 log/progress/item/stats/result。
"""
import json
import os
import sys
import threading
import time
import traceback

PACK_DIR = os.path.dirname(os.path.abspath(__file__))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import runtime  # noqa: E402

STOP = threading.Event()
# 宿主空闲超时 90s；引擎命令必须更早给出明确结论，否则用户只看到「引擎无响应」。
COMMAND_TIMEOUT_S = 45


class CommandWatchdog:
    """独立监控线程盯住工作线程里的命令，超时报错并自愈。

    关键：**不能把 Playwright 命令挪到看门狗线程里跑**。Playwright sync API 绑定在
    创建 `sync_playwright()` 的那个线程/greenlet；每换一个线程执行命令都会让驱动
    「Playwright connection closed」，反而逼着每轮重建浏览器会话、把 Chrome 拖死。
    所以命令始终留在 worker_loop 线程，看门狗只负责计时和超时收尾。
    """

    def __init__(self, sink, cmd, timeout_s=COMMAND_TIMEOUT_S, on_stuck=None, exit_process=None):
        self.sink = sink
        self.cmd = cmd
        self.timeout_s = timeout_s
        self.on_stuck = on_stuck
        self.exit_process = exit_process
        self.done = threading.Event()
        self.triggered = False

    def start(self):
        threading.Thread(target=self._watch, name='xueqiu-watchdog', daemon=True).start()

    def stop(self):
        self.done.set()

    def _watch(self):
        deadline = time.monotonic() + self.timeout_s
        while not self.done.wait(0.1):  # pacing-ok: 看门狗轮询，不是 HTTP 请求
            if STOP.is_set():
                return
            if time.monotonic() < deadline:
                continue
            self.triggered = True
            self.sink.log(
                '命令 %s 超过 %ss 无响应，雪球后台浏览器可能已卡死，正在清理并重启…'
                % (self.cmd, self.timeout_s),
                level='warn', scope='session',
            )
            self.sink.error('ENGINE_STUCK', '雪球后台浏览器无响应，已自动清理，请重试')
            if self.on_stuck:
                self.on_stuck()
            if self.exit_process:
                self.exit_process(1)
            return


class Request:
    __slots__ = ("conn", "request_id", "cmd", "args", "token", "done")

    def __init__(self, conn, request_id, cmd, args, token):
        self.conn = conn
        self.request_id = request_id
        self.cmd = cmd
        self.args = args or {}
        self.token = token or ""
        self.done = threading.Event()


def configure_logging(bridge):
    handler = logging.StreamHandler(stream=bridge)
    handler.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.handlers = []
    root.addHandler(handler)
    root.setLevel(logging.INFO)


import logging  # noqa: E402


def worker_loop(work_queue, log_file, bridge,
                on_stuck=None, exit_process=None, command_timeout_s=COMMAND_TIMEOUT_S):
    import adapter as adapter_module
    import crawler as crawler_module
    from crawler import CrawlerError

    if on_stuck is None:
        on_stuck = crawler_module.reset_stuck_chrome
    if exit_process is None:
        exit_process = os._exit

    binding = adapter_module.Adapter(sink=None)
    while not STOP.is_set():
        try:
            request = work_queue.get(timeout=0.5)
        except Exception:
            continue
        if request is None:
            break
        sink = runtime.Sink(request.conn, request.request_id, log_file=log_file)
        # 把技能内部 logger 的日志接到当前请求：否则风控/超时警告只攒在 BufferingLogBridge 里，
        # 宿主的 90s 空闲超时看起来就成了「毫无原因的无响应」。
        bridge.flush_to(sink)
        binding.bind(sink)
        try:
            handler = getattr(binding, {
                "hello": "hello",
                "auth.status": "auth_status",
                "auth.login": "auth_login",
                "profile.resolve": "profile_resolve",
                "source.list": "source_list",
                "item.detail": "item_detail",
                "comments.fetch": "comments_fetch",
                "asset.fetch": "asset_fetch",
                "cover.render": "cover_render",
                "selftest": "selftest",
                "shutdown": "shutdown",
            }.get(request.cmd), None)
            if handler is None:
                sink.error("UNKNOWN_COMMAND", "未知命令：%s" % request.cmd)
                request.done.set()
                continue
            watchdog = CommandWatchdog(
                sink, request.cmd, timeout_s=command_timeout_s,
                on_stuck=on_stuck, exit_process=exit_process,
            )
            watchdog.start()
            try:
                data = handler(request.args)
            finally:
                watchdog.stop()
            sink.result(data)
            if request.cmd == "shutdown":
                STOP.set()
                request.done.set()
                break
        except runtime.ClientGone:
            print("请求方已断开，停止当前工作：%s" % request.cmd, file=sys.stderr, flush=True)
        except adapter_module.CoverUnsupported as error:
            sink.error("COVER_UNSUPPORTED", str(error))
        except adapter_module.CoverFailed as error:
            sink.error("COVER_FAILED", str(error))
        except CrawlerError as error:
            sink.error("CRAWL_FAILED", str(error), retryable=True)
        except ValueError as error:
            sink.error("BAD_ARGS", str(error))
        except Exception as error:  # noqa: BLE001
            detail = "".join(traceback.format_exception(type(error), error, error.__traceback__))[-4000:]
            sink.error("INTERNAL", str(error), detail=detail)
        finally:
            request.done.set()
    try:
        binding.shutdown({})
    except Exception:
        pass


def main():
    port_file = os.environ.get("BOOK_STUDIO_PORTFILE") or os.environ.get("ZHIHU_STUDIO_PORTFILE", "")
    expected_token = os.environ.get("BOOK_STUDIO_TOKEN") or os.environ.get("ZHIHU_STUDIO_TOKEN", "")
    runtime_dir = os.environ.get("BOOK_STUDIO_RUNTIME_DIR") or os.environ.get("ZHIHU_STUDIO_RUNTIME_DIR", PACK_DIR)
    os.makedirs(runtime_dir, exist_ok=True)
    log_file = os.path.join(runtime_dir, "engine-%s.log" % os.getpid())

    bridge = runtime.BufferingLogBridge()
    configure_logging(bridge)
    print("xueqiu-spyder engine starting: pid=%s python=%s" % (os.getpid(), sys.version.split()[0]), file=sys.stderr, flush=True)

    server, port = runtime.bind_ephemeral()
    if port_file:
        os.makedirs(os.path.dirname(port_file) or ".", exist_ok=True)
        runtime.write_portfile(port_file, port, expected_token)

    import queue
    work_queue = queue.Queue()
    worker = threading.Thread(target=worker_loop, args=(work_queue, log_file, bridge), name="xueqiu-worker", daemon=True)
    worker.start()

    server.settimeout(1.0)
    try:
        while not STOP.is_set():
            try:
                conn, _address = server.accept()
            except Exception:
                continue
            threading.Thread(target=handle_connection, args=(conn, work_queue, expected_token), daemon=True).start()
    finally:
        STOP.set()
        work_queue.put(None)
        try:
            server.close()
        except Exception:
            pass
        worker.join(timeout=10)
        if port_file and os.path.exists(port_file):
            try:
                os.remove(port_file)
            except OSError:
                pass


def handle_connection(conn, work_queue, expected_token):
    conn.settimeout(None)
    try:
        payload = runtime.read_request(conn)
        if not payload:
            conn.close()
            return
        token = str(payload.get("token") or "")
        if expected_token and token != expected_token:
            sink = runtime.Sink(conn, payload.get("id") or "?")
            sink.error("FORBIDDEN", "token 不匹配")
            conn.close()
            return
        request = Request(
            conn,
            str(payload.get("id") or "r0"),
            str(payload.get("cmd") or ""),
            payload.get("args") or {},
            token,
        )
        work_queue.put(request)
        while not request.done.is_set() and not STOP.is_set():
            time.sleep(0.05)  # pacing-ok: 主循环空转轮询，不是 HTTP 请求
    except Exception as error:  # noqa: BLE001
        print("connection error: %s" % error, file=sys.stderr, flush=True)
    finally:
        try:
            conn.shutdown(1)
        except OSError:
            pass
        try:
            conn.close()
        except OSError:
            pass


if __name__ == "__main__":
    main()
