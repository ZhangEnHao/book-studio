"""引擎命令看门狗测试（2026-12-30 10:50 静待花开十八载「90000ms 无响应」回归）。

后台 Chrome 渲染进程卡死时，Playwright 的 cookies()/new_cdp_session()/CDP send()
可能连 CDP timeout 都救不了，传输层永久阻塞；引擎必须在宿主 90s 空闲超时前
给出明确失败并清理专用 Chrome，下一轮才能自动恢复。
"""
import json
import os
import queue
import socket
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

    def test_command_watchdog_reports_stuck_and_cleans_chrome(self):
        sink = FakeSink()
        cleaned = []
        exited = []
        wd = engine.CommandWatchdog(
            sink, 'item.detail', timeout_s=0.3,
            on_stuck=lambda: cleaned.append(True),
            exit_process=lambda code: exited.append(code),
        )
        wd.start()
        try:
            deadline = __import__('time').monotonic() + 3
            while not cleaned and __import__('time').monotonic() < deadline:
                __import__('time').sleep(0.05)
        finally:
            wd.stop()

        self.assertEqual(cleaned, [True], '超时应清理卡死的专用 Chrome')
        self.assertEqual(exited, [1], '超时应退出引擎进程，让宿主下轮重启干净实例')
        self.assertTrue(wd.triggered)
        self.assertTrue(any(event.get('code') == 'ENGINE_STUCK' for event in sink.events))
        self.assertTrue(any('卡死' in event.get('msg', '') for event in sink.events))

    def test_command_watchdog_stays_quiet_when_command_finishes(self):
        sink = FakeSink()
        wd = engine.CommandWatchdog(
            sink, 'hello', timeout_s=0.3,
            on_stuck=lambda: None, exit_process=lambda code: None,
        )
        wd.start()
        wd.stop()
        __import__('time').sleep(0.4)
        self.assertFalse(wd.triggered)
        self.assertEqual(sink.events, [])

    def test_handler_runs_on_worker_thread_not_watchdog_thread(self):
        """回归：Playwright sync API 绑定线程，命令绝不能跑在看门狗新建的线程里。"""
        class FakeConn:
            def __init__(self):
                self.lines = []

            def sendall(self, data):
                self.lines.append(data.decode('utf-8'))

        conn = FakeConn()
        work = queue.Queue()
        work.put(engine.Request(conn, 'r1', 'hello', {}, 'tok'))
        work.put(engine.Request(conn, 'r2', 'shutdown', {}, 'tok'))
        seen = []
        worker_thread = threading.current_thread().ident

        def hello_on_worker(_self, _args):
            seen.append((threading.current_thread().ident, threading.current_thread().name))
            return {}

        with patch('adapter.Adapter.hello', new=hello_on_worker):
            engine.worker_loop(work, None, runtime.BufferingLogBridge(), command_timeout_s=5)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0][0], worker_thread, '命令必须在调用 worker_loop 的同一线程执行')
        self.assertNotEqual(seen[0][1], 'xueqiu-watchdog')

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

    def test_cdp_browser_close_reaches_reused_chrome(self):
        """复用的 Chrome 没有 pid 文件时，也能通过专用端口的 CDP Browser.close 关闭。"""
        received = []

        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.bind(('127.0.0.1', 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        def serve():
            conn, _ = srv.accept()
            try:
                conn.recv(4096)
                conn.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n')
                frame = conn.recv(4096)
                mask = frame[2:6]
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(frame[6:]))
                received.append(payload.decode('utf-8'))
            finally:
                conn.close()

        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        ws_url = 'ws://127.0.0.1:%d/devtools/browser/abc' % port
        with patch.object(crawler_module, 'DEBUG_PORT', port), \
                patch.object(crawler_module.urllib.request, 'urlopen',
                             return_value=unittest.mock.Mock(
                                 __enter__=lambda self: unittest.mock.Mock(
                                     read=lambda: json.dumps({'webSocketDebuggerUrl': ws_url}).encode('utf-8')),
                                 __exit__=lambda self, *a: None)):
            self.assertTrue(crawler_module._cdp_close_browser())
        thread.join(timeout=3)
        srv.close()
        self.assertTrue(any('Browser.close' in msg for msg in received), received)

    def test_reset_stuck_chrome_only_touches_own_pid_file(self):
        pid_file = os.path.join(PACK_DIR, 'xueqiu-chrome.pid')
        with patch.object(crawler_module, 'chrome_pid_file', return_value=pid_file), \
                patch.object(crawler_module, '_cdp_close_browser', return_value=False), \
                patch('builtins.open', unittest.mock.mock_open(read_data='99999999')), \
                patch('os.remove') as remove:
            self.assertTrue(crawler_module.reset_stuck_chrome())
            remove.assert_called_once_with(pid_file)
        with patch.object(crawler_module, 'chrome_pid_file', return_value=pid_file), \
                patch.object(crawler_module, '_cdp_close_browser', return_value=True), \
                patch('builtins.open', side_effect=FileNotFoundError):
            self.assertTrue(crawler_module.reset_stuck_chrome(), '复用的 Chrome 也应由 CDP 兜底关闭')


if __name__ == '__main__':
    unittest.main()
