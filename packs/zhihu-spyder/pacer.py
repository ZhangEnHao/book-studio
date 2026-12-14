"""自适应节奏器：让请求快慢由服务器反馈决定，而不是一个固定常数。

为什么放在包里：真正 sleep 的是包（http_driver / pagination），
宿主无法插入请求之间的等待。放宿主会造成「宿主以为在限速、包其实在狂奔」。

设计取向 —— 安全优先于快：
- 收紧是渐进的（每次乘 tighten_ratio），拉长是立即的（乘 relax_ratio，且 > 1/tighten_ratio）；
- 下限不为 0：再顺也不连发；
- 只把真正的压力信号当限流：403 / 429 / 5xx / 明显变慢；
  404 这类「内容不存在」不计入，否则会把正常损耗误读成风控。
"""

import threading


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

    # ---------------------------------------------------------------- 反馈
    def on_success(self, elapsed_ms=0):
        """一次成功：响应慢则退让，否则慢慢收紧。"""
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
        with self._lock:
            self._throttle_count += 1
            self._interval_ms = self._clamp(int(self._interval_ms * self.relax_ratio))
            return self._interval_ms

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
