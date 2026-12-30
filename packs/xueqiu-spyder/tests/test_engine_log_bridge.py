"""引擎日志桥测试：技能内部 logger 的警告必须进入 NDJSON 事件流。

此前 BufferingLogBridge 从未 flush_to(sink)，风控与超时警告只攒在内存里，
宿主的 90s 空闲超时便表现为「毫无原因的无响应」。
"""
import json
import logging
import os
import queue
import sys
import unittest
from unittest.mock import patch

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import engine
import runtime


class FakeConn:
    def __init__(self):
        self.lines = []

    def sendall(self, data):
        self.lines.append(data.decode('utf-8'))


class EngineLogBridgeTest(unittest.TestCase):
    def setUp(self):
        engine.STOP.clear()

    def tearDown(self):
        engine.STOP.set()

    def test_worker_flushes_skill_logs_to_current_sink(self):
        def hello_with_warning(self, _args):
            logging.getLogger('book_crawler').warning('详情 JSON 请求异常/超时 123: timeout')
            return {'engine': {'id': 'xueqiu-spyder'}}

        conn = FakeConn()
        work = queue.Queue()
        for cmd in ('hello', 'shutdown'):
            req = engine.Request(conn, 'r1', cmd, {}, 'tok')
            work.put(req)

        bridge = runtime.BufferingLogBridge()
        engine.configure_logging(bridge)
        with patch('adapter.Adapter.hello', new=hello_with_warning):
            engine.worker_loop(work, None, bridge)

        events = [json.loads(line) for line in conn.lines]
        logs = [event['msg'] for event in events if event.get('t') == 'log']
        self.assertTrue(any('详情 JSON 请求异常/超时' in msg for msg in logs),
                        '技能 logger.warning 必须写到当前请求的 log 事件')
        self.assertTrue(any(event.get('t') == 'result' for event in events))


if __name__ == '__main__':
    unittest.main()
