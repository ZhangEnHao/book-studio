"""统一节奏器：累积疲劳 + 风控冷却 + 全局协调（新引擎直接复制本文件即可）。

为什么放在包里：真正 sleep 的是包（http_driver / vendor/session / book_crawler），
宿主无法插入请求之间的等待。放宿主会造成「宿主以为在限速、包其实在狂奔」。

策略（与 src/host/engine/coordinator.ts 逐项一致，详见 docs/pacing-policy.md）：
- 起始间隔取用户设置的 requestDelay（默认 2s），连续成功按 tighten_ratio 缓慢收紧；
- 下限随本会话累计请求数按 log2 渐进抬高（累积疲劳）：跑得越久越保守。
  不用「前 N 篇慢、之后加速」——风控按会话累计窗口触发，越到后面越不能快；
- 403/429/5xx/567 或静默风控（200 空正文/验证页）立刻 ×throttle_ratio 退让，
  并进入至少 20 次请求的冷却期（期间禁止加速），连续风控指数退避直到上限 30s；
- 只把真正的压力信号当限流：404/410 是内容不存在，不计入。

档 3：宿主注入 ZHIHU_STUDIO_COORDINATOR_* 时，多个引擎进程共用宿主 RequestCoordinator
的同一份全局节奏与累计次数：每次请求前 acquire() 申请授权，结果经 on_success /
on_throttle / on_risk 回报（一处遇压、全员退让并冷却）。没有环境变量时退回本地同款策略。
"""

import json
import math
import os
import socket
import threading
import time

import random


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
    """累积疲劳 + 风控冷却的自适应节奏器（本地与协调器模式共用同一套对外方法）。"""

    DEFAULT_SLOW_MS = 1500
    FATIGUE_RATIO = 0.7
    FATIGUE_SLOPE = 0.25
    FATIGUE_WINDOW = 100.0
    THROTTLE_RATIO = 2.5
    COOLDOWN_REQUESTS = 20
    COOLDOWN_EXTEND = 10
    COOLDOWN_MAX = 60

    def __init__(
        self,
        initial_ms=2000,
        min_ms=400,
        max_ms=30000,
        tighten_ratio=0.92,
        relax_ratio=2.0,
        slow_ms=None,
        throttle_ratio=THROTTLE_RATIO,
        cooldown_requests=COOLDOWN_REQUESTS,
    ):
        self.min_ms = max(1, int(min_ms))
        self.max_ms = max(self.min_ms, int(max_ms))
        self.tighten_ratio = float(tighten_ratio)
        self.relax_ratio = float(relax_ratio)
        # 拉长必须比收紧更狠，否则抖动一圈就回到原点
        if self.relax_ratio <= 1.0 / max(1e-6, self.tighten_ratio):
            self.relax_ratio = 1.0 / max(1e-6, self.tighten_ratio) * 1.5
        self.throttle_ratio = float(throttle_ratio)
        self.cooldown_requests = max(1, int(cooldown_requests))
        self.slow_ms = int(slow_ms if slow_ms is not None else self.DEFAULT_SLOW_MS)
        self.base_ms = self._clamp(int(initial_ms))
        self._interval_ms = self.base_ms
        self._throttle_count = 0
        self._request_count = 0
        self._cooldown_until = 0
        self._cooldown_floor_ms = 0
        self._pressure_streak = 0
        self.in_cooldown = False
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

    def _in_cooldown(self):
        return self._cooldown_until > 0 and self._request_count < self._cooldown_until

    def _fatigue_floor(self):
        factor = 1.0 + self.FATIGUE_SLOPE * math.log2(
            1.0 + self._request_count / self.FATIGUE_WINDOW
        )
        return self._clamp(int(self.base_ms * self.FATIGUE_RATIO * factor))

    def _effective_floor(self):
        fatigue = self._fatigue_floor()
        return max(fatigue, self._cooldown_floor_ms) if self._in_cooldown() else fatigue

    # ---------------------------------------------------------------- 授权
    def acquire(self, attempt=0, jitter=0.0):
        """请求前等待：全局协调器发令牌；无协调器时用本地节奏。返回实际等待秒数。"""
        if self._coordinator is not None:
            try:
                reply = self._coordinator.call("acquire")
                self._request_count += 1
                with self._lock:
                    self._interval_ms = self._clamp(int(reply.get("intervalMs", self._interval_ms)))
                    self.in_cooldown = bool(reply.get("cooldown", False))
                wait = max(0.0, float(reply.get("waitMs", 0))) / 1000.0
                # 重试退避仍要随次数增长；首次请求完全听协调器的令牌时刻
                if int(attempt) > 1:
                    wait = max(wait, self.current_seconds() * (1 + 0.12 * (int(attempt) - 1)))
            except Exception:  # noqa: BLE001  协调器异常不能拖垮抓取：退回本地节奏
                wait = self._local_acquire(attempt)
        else:
            wait = self._local_acquire(attempt)
        wait += max(0.0, float(jitter or 0))
        if wait > 0:
            time.sleep(wait)  # pacing-ok: 节奏器统一睡眠入口（全局令牌授权或本地间隔）
        return wait

    def _local_acquire(self, attempt=0):
        with self._lock:
            self._request_count += 1
            if self._cooldown_until and self._request_count >= self._cooldown_until:
                self._cooldown_until = 0
                self._cooldown_floor_ms = 0
                self._pressure_streak = 0
                self.in_cooldown = False
            self._interval_ms = max(self._interval_ms, self._effective_floor())
            self.in_cooldown = self._in_cooldown()
            wait = (self._interval_ms / 1000.0) * (1 + 0.12 * max(0, int(attempt) - 1))
        return wait

    # ---------------------------------------------------------------- 反馈
    def on_success(self, elapsed_ms=0):
        """一次成功：响应慢则退让，否则慢慢收紧（不低于累积疲劳/冷却下限）。"""
        if self._coordinator is not None:
            return self._report(0, elapsed_ms, False)
        with self._lock:
            floor = self._effective_floor()
            if elapsed_ms and elapsed_ms >= self.slow_ms:
                self._interval_ms = self._clamp(max(int(self._interval_ms * self.relax_ratio), floor))
            else:
                self._interval_ms = self._clamp(max(int(self._interval_ms * self.tighten_ratio), floor))
            return self._interval_ms

    def on_throttle(self, status=0):
        """压力信号：立刻拉长并冷却。404/410 是内容问题，不算压力。"""
        if int(status or 0) in (404, 410):
            return self.current_ms()
        if self._coordinator is not None:
            return self._report(status, 0, False)
        return self._pressure(status)

    def on_risk(self):
        """静默风控（200 空正文 / 验证页 / 567）：与 403 同级，立刻退让并冷却。"""
        if self._coordinator is not None:
            return self._report(0, 0, True)
        return self._pressure(567)

    def _pressure(self, status=0):
        with self._lock:
            self._throttle_count += 1
            self._pressure_streak = self._pressure_streak + 1 if self._in_cooldown() else 1
            floor = self._effective_floor()
            raised = max(
                int(self._interval_ms * self.throttle_ratio),
                int(floor * (1 + 0.25 * self._pressure_streak)),
            )
            self._interval_ms = self._clamp(raised)
            self._cooldown_floor_ms = max(floor, int(self._interval_ms * 0.85))
            self._cooldown_until = self._request_count + min(
                self.cooldown_requests + self.COOLDOWN_EXTEND * (self._pressure_streak - 1),
                self.COOLDOWN_MAX,
            )
            self.in_cooldown = True
            return self._interval_ms

    def _report(self, status, elapsed_ms, risk):
        try:
            reply = self._coordinator.call(
                "report", status=int(status or 0), elapsedMs=int(elapsed_ms or 0), risk=bool(risk)
            )
            with self._lock:
                self._interval_ms = self._clamp(int(reply.get("intervalMs", self._interval_ms)))
                self.in_cooldown = bool(reply.get("cooldown", False))
                if self.is_throttle_status(status) or risk:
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
        if code in (403, 429, 567):
            return True
        return 500 <= code <= 599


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
    """请求之间的等待：seconds 是调用方建议的额外节奏，实际间隔由统一节奏器决定。"""
    seconds = max(0.0, float(seconds or 0))
    pacer = get_pacer()
    if pacer._coordinator is not None:
        pacer.acquire(jitter=seconds)
    elif seconds > 0:
        # 本地模式下同样走节奏器：取两者较大值，让累积疲劳与风控冷却生效
        pacer.acquire(jitter=max(0.0, seconds - pacer.current_seconds()))


def report_risk():
    """上报静默风控（200 空正文/验证页/567），让所有引擎同步退让并冷却。"""
    try:
        get_pacer().on_risk()
    except Exception:  # noqa: BLE001
        pass
