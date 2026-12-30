"""知乎引擎日志桥测试：技能内部 logger 的警告要进入 NDJSON 事件流。"""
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
            logging.getLogger('zhihu_session').warning('页面求值超时')
            return {'engine': {'id': 'zhihu-spyder'}}

        conn = FakeConn()
        work = queue.Queue()
        for cmd in ('hello', 'shutdown'):
            work.put(engine.Request(conn, 'r1', cmd, {}, 'tok'))

        bridge = runtime.BufferingLogBridge()
        engine.configure_logging(bridge)
        with patch('adapter.Adapter.hello', new=hello_with_warning):
            engine.worker_loop(work, None, bridge)

        events = [json.loads(line) for line in conn.lines]
        logs = [event['msg'] for event in events if event.get('t') == 'log']
        self.assertTrue(any('页面求值超时' in msg for msg in logs))


if __name__ == '__main__':
    unittest.main()
