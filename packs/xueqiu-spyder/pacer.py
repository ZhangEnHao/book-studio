"""自适应节奏器：让请求快慢由服务器反馈决定，而不是一个固定常数。

为什么放在包里：真正 sleep 的是包（http_driver / pagination），
宿主无法插入请求之间的等待。放宿主会造成「宿主以为在限速、包其实在狂奔」。

设计取向 —— 安全优先于快：
- 收紧是渐进的（每次乘 tighten_ratio），拉长是立即的（乘 relax_ratio，且 > 1/tighten_ratio）；
- 下限不为 0：再顺也不连发；
- 只把真正的压力信号当限流：403 / 429 / 5xx / 明显变慢；
  404 这类「内容不存在」不计入，否则会把正常损耗误读成风控。

档 3：宿主注入 ZHIHU_STUDIO_COORDINATOR_* 时，多个引擎进程共用一份全局节奏：
每次请求前 acquire() 向协调器申请授权（集中发令牌，避免同时醒来），
每次结果 on_success/on_throttle 回报给协调器（一处遇压、全员退让）。
没有这些环境变量时完全退回原有本地节奏，旧包/演示包不受影响。
"""

import json
import os
import socket
import threading
import time

import random

_SHARED = None
_SHARED_LOCK = threading.Lock()


def get_pacer():
    """包级共享节奏器：与宿主全局协调器对接，没有协调器时用本地自适应间隔。"""
    global _SHARED
    with _SHARED_LOCK:
        if _SHARED is None:
            delay = float(os.environ.get("BOOK_STUDIO_REQUEST_DELAY") or os.environ.get("ZHIHU_REQUEST_DELAY") or "1.0")
            _SHARED = Pacer(initial_ms=max(400, int(delay * 1000)), min_ms=400)
        return _SHARED


def wait(seconds):
    """请求之间的等待：有协调器时取令牌，否则走本地统一睡眠入口。"""
    seconds = max(0.0, float(seconds or 0))
    pacer = get_pacer()
    if pacer._coordinator is not None:
        pacer.acquire(jitter=seconds)
    elif seconds > 0:
        time.sleep(seconds)  # pacing-ok: 节奏器统一睡眠入口（全局令牌授权或本地间隔）


class CoordinatorClient:
    """与宿主 RequestCoordinator 通信的极简客户端（每次请求一条新连接，天然线程安全）。"""

    def __init__(self, host, port, token, run_id):
        self.host = host
        self.port = int(port)
        self.token = token
        self.run_id = run_id

    def call(self, cmd, **extra):
        payload = {"token": self.token, "cmd": cmd, "runId": self.run_id}
        payload.update(extra)
        request = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        with socket.create_connection((self.host, self.port), timeout=5) as conn:
            conn.sendall(request)
            buffer = b""
            while not buffer.endswith(b"\n"):
                chunk = conn.recv(65536)
                if not chunk:
                    break
                buffer += chunk
        if not buffer:
            raise RuntimeError("协调器没有响应")
        reply = json.loads(buffer.decode("utf-8").strip())
        if not reply.get("ok"):
            raise RuntimeError("协调器拒绝：%s" % reply.get("error", "UNKNOWN"))
        return reply


def coordinator_from_env():
    port = os.environ.get("ZHIHU_STUDIO_COORDINATOR_PORT", "").strip()
    token = os.environ.get("ZHIHU_STUDIO_COORDINATOR_TOKEN", "").strip()
    host = os.environ.get("ZHIHU_STUDIO_COORDINATOR_HOST", "127.0.0.1").strip()
    run_id = os.environ.get("ZHIHU_STUDIO_RUN_ID", "").strip()
    if not port or not token or not run_id:
        return None
    try:
        return CoordinatorClient(host, int(port), token, run_id)
    except ValueError:
        return None


class Pacer:
    DEFAULT_SLOW_MS = 1500

    def __init__(
        self,
        initial_ms=2000,
        min_ms=400,
        max_ms=12000,
        tighten_ratio=0.85,
        relax_ratio=2.0,
        slow_ms=None,
    ):
        self.min_ms = max(1, int(min_ms))
        self.max_ms = max(self.min_ms, int(max_ms))
        self.tighten_ratio = float(tighten_ratio)
        self.relax_ratio = float(relax_ratio)
        # 拉长必须比收紧更狠，否则抖动一圈就回到原点
        if self.relax_ratio <= 1.0 / max(1e-6, self.tighten_ratio):
            self.relax_ratio = 1.0 / max(1e-6, self.tighten_ratio) * 1.5
        self.slow_ms = int(slow_ms if slow_ms is not None else self.DEFAULT_SLOW_MS)
        self._interval_ms = self._clamp(int(initial_ms))
        self._throttle_count = 0
        self._lock = threading.Lock()
        self._coordinator = coordinator_from_env()

    # ---------------------------------------------------------------- 读数
    def _clamp(self, value):
        return int(max(self.min_ms, min(self.max_ms, value)))

    def current_ms(self):
        with self._lock:
            return self._interval_ms

    def current_seconds(self):
        return self.current_ms() / 1000.0

    def throttle_count(self):
        with self._lock:
            return self._throttle_count

    # ---------------------------------------------------------------- 授权
    def acquire(self, attempt=0, jitter=0.0):
        """请求前等待：全局协调器发令牌；无协调器时用本地节奏。返回实际等待秒数。"""
        if self._coordinator is not None:
            try:
                reply = self._coordinator.call("acquire")
                with self._lock:
                    self._interval_ms = self._clamp(int(reply.get("intervalMs", self._interval_ms)))
                wait = max(0.0, float(reply.get("waitMs", 0))) / 1000.0
                # 重试退避仍要随次数增长；首次请求完全听协调器的令牌时刻
                if int(attempt) > 1:
                    wait = max(wait, self.current_seconds() * (1 + 0.12 * (int(attempt) - 1)))
            except Exception:  # noqa: BLE001  协调器异常不能拖垮抓取：退回本地节奏
                wait = self.current_seconds() * (1 + 0.12 * max(0, int(attempt) - 1))
        else:
            wait = self.current_seconds() * (1 + 0.12 * max(0, int(attempt) - 1))
        wait += max(0.0, float(jitter or 0))
        if wait > 0:
            time.sleep(wait)  # pacing-ok: 节奏器统一睡眠入口（全局令牌授权或本地间隔）
        return wait

    # ---------------------------------------------------------------- 反馈
    def on_success(self, elapsed_ms=0):
        """一次成功：响应慢则退让，否则慢慢收紧。"""
        if self._coordinator is not None:
            return self._report(0, elapsed_ms)
        with self._lock:
            if elapsed_ms and elapsed_ms >= self.slow_ms:
                self._interval_ms = self._clamp(int(self._interval_ms * self.relax_ratio))
            else:
                self._interval_ms = self._clamp(int(self._interval_ms * self.tighten_ratio))
            return self._interval_ms

    def on_throttle(self, status=0):
        """压力信号：立刻拉长。404/410 是内容问题，不算压力。"""
        if int(status or 0) in (404, 410):
            return self.current_ms()
        if self._coordinator is not None:
            return self._report(status, 0)
        with self._lock:
            self._throttle_count += 1
            self._interval_ms = self._clamp(int(self._interval_ms * self.relax_ratio))
            return self._interval_ms

    def _report(self, status, elapsed_ms):
        try:
            reply = self._coordinator.call("report", status=int(status or 0), elapsedMs=int(elapsed_ms or 0))
            with self._lock:
                self._interval_ms = self._clamp(int(reply.get("intervalMs", self._interval_ms)))
                if self.is_throttle_status(status):
                    self._throttle_count += 1
            return self._interval_ms
        except Exception:  # noqa: BLE001
            return self.current_ms()

    # ---------------------------------------------------------------- 判定
    @staticmethod
    def is_throttle_status(status):
        try:
            code = int(status)
        except (TypeError, ValueError):
            return False
        if code in (403, 429):
            return True
        return 500 <= code <= 599
