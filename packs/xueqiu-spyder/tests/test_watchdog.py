"""引擎命令看门狗测试（2026-12-30 10:50 静待花开十八载「90000ms 无响应」回归）。

后台 Chrome 渲染进程卡死时，Playwright 的 cookies()/new_cdp_session()/CDP send()
可能连 CDP timeout 都救不了，传输层永久阻塞；引擎必须在宿主 90s 空闲超时前
给出明确失败并清理专用 Chrome，下一轮才能自动恢复。
"""
import json
import os
import queue
import sys
import threading
import unittest
from unittest.mock import patch

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VENDOR_DIR = os.path.join(PACK_DIR, 'vendor')
for _path in (VENDOR_DIR, PACK_DIR):
    if _path not in sys.path:
        sys.path.insert(0, _path)

import crawler as crawler_module
import engine
import runtime


class FakeSink:
    def __init__(self):
        self.events = []

    def log(self, msg, **kwargs):
        self.events.append({'t': 'log', 'msg': msg, **kwargs})

    def error(self, code, message, **kwargs):
        self.events.append({'t': 'error', 'code': code, 'message': message, **kwargs})

    def result(self, data):
        self.events.append({'t': 'result', 'data': data})


class WatchdogTest(unittest.TestCase):
    def setUp(self):
        engine.STOP.clear()

    def tearDown(self):
        engine.STOP.set()

    def test_run_handler_reports_stuck_and_cleans_chrome(self):
        sink = FakeSink()
        cleaned = []
        exited = []
        gate = threading.Event()

        def stuck_handler(_args):
            gate.wait(10)

        try:
            with self.assertRaises(TimeoutError):
                engine.run_handler(
                    stuck_handler, {}, sink, 'item.detail', timeout_s=0.3,
                    on_stuck=lambda: cleaned.append(True),
                    exit_process=lambda code: exited.append(code),
                )
        finally:
            gate.set()

        self.assertEqual(cleaned, [True], '超时应清理卡死的专用 Chrome')
        self.assertEqual(exited, [1], '超时应退出引擎进程，让宿主下轮重启干净实例')
        self.assertTrue(any(event.get('code') == 'ENGINE_STUCK' for event in sink.events))
        self.assertTrue(any('卡死' in event.get('msg', '') for event in sink.events))

    def test_run_handler_normal_result_and_exception(self):
        sink = FakeSink()
        self.assertEqual(engine.run_handler(lambda a: a['x'] + 1, {'x': 41}, sink, 'hello'), 42)

        def boom(_args):
            raise ValueError('坏参数')

        with self.assertRaisesRegex(ValueError, '坏参数'):
            engine.run_handler(boom, {}, sink, 'hello')
        self.assertEqual(sink.events, [])

    def test_worker_loop_uses_watchdog(self):
        class FakeConn:
            def __init__(self):
                self.lines = []

            def sendall(self, data):
                self.lines.append(data.decode('utf-8'))

        conn = FakeConn()
        work = queue.Queue()
        work.put(engine.Request(conn, 'r1', 'hello', {}, 'tok'))
        gate = threading.Event()
        cleaned = []
        exited = []

        def stuck_hello(_self, _args):
            gate.wait(10)

        try:
            with patch('adapter.Adapter.hello', new=stuck_hello):
                engine.worker_loop(
                    work, None, runtime.BufferingLogBridge(),
                    on_stuck=lambda: cleaned.append(True),
                    exit_process=lambda code: (exited.append(code), engine.STOP.set()),
                    command_timeout_s=0.3,
                )
        finally:
            gate.set()

        events = [json.loads(line) for line in conn.lines]
        self.assertTrue(any(event.get('code') == 'ENGINE_STUCK' for event in events))
        self.assertEqual(cleaned, [True])
        self.assertEqual(exited, [1])

    def test_reset_stuck_chrome_only_touches_own_pid_file(self):
        pid_file = os.path.join(PACK_DIR, 'xueqiu-chrome.pid')
        with patch.object(crawler_module, 'chrome_pid_file', return_value=pid_file), \
                patch('builtins.open', unittest.mock.mock_open(read_data='99999999')), \
                patch('os.remove') as remove:
            self.assertTrue(crawler_module.reset_stuck_chrome())
            remove.assert_called_once_with(pid_file)
        with patch.object(crawler_module, 'chrome_pid_file', return_value=pid_file), \
                patch('builtins.open', side_effect=FileNotFoundError):
            self.assertFalse(crawler_module.reset_stuck_chrome(), '没有 pid 文件时不应报错')


if __name__ == '__main__':
    unittest.main()
