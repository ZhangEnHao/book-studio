#!/usr/bin/env node
/**
 * 可控测试引擎：实现与真实引擎相同的 NDJSON 协议，用来确定性验证多任务并行。
 *
 * 与 demo-offline 的区别：可以只让某一个目标卡在 source.list，
 * 直到测试放开闸门文件才继续，从而「同时跑两个任务」不依赖时序和睡眠。
 *
 * 这是系统边界替身（外部引擎进程），不是对宿主内部类的 mock。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const PORT_FILE = process.env.ZHIHU_STUDIO_PORTFILE ?? '';
const TOKEN = process.env.ZHIHU_STUDIO_TOKEN ?? '';
const GATE_FILE = process.env.ZHIHU_STUDIO_GATE_FILE ?? '';
const GATE_TARGET = process.env.ZHIHU_STUDIO_GATE_TARGET ?? '';
const SILENT_CMD = process.env.ZHIHU_STUDIO_SILENT_CMD ?? '';
const RUNTIME_DIR = process.env.ZHIHU_STUDIO_RUNTIME_DIR ?? '';

// 记录本进程收到的协调器环境变量，供宿主装配测试断言（只读观测，不改变协议行为）
if (RUNTIME_DIR) {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(RUNTIME_DIR, `gated-env-${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      coordinatorHost: process.env.ZHIHU_STUDIO_COORDINATOR_HOST || '',
      coordinatorPort: process.env.ZHIHU_STUDIO_COORDINATOR_PORT || '',
      coordinatorToken: process.env.ZHIHU_STUDIO_COORDINATOR_TOKEN || '',
    }),
  );
}

function send(socket, payload) {
  socket.write(`${JSON.stringify(payload)}\n`);
}

function tokenOf(target) {
  const text = String(target ?? '').trim();
  const hit = /\/people\/([^/?#]+)/.exec(text);
  return hit ? hit[1] : text || 'demo-author';
}

function profileOf(token) {
  return {
    token,
    screenName: `测试作者 ${token}`,
    headline: '并行测试用',
    description: '',
    avatarUrl: '',
    profileUrl: `https://www.zhihu.com/people/${token}`,
    answersCount: 1,
    articlesCount: 0,
    pinsCount: 0,
    followersCount: 1,
    source: 'gated',
  };
}

function shouldGate(token) {
  if (!GATE_FILE) return false;
  if (!GATE_TARGET) return true;
  return GATE_TARGET.split(',').map((item) => item.trim()).includes(token);
}

async function waitForGate() {
  if (!GATE_FILE) return;
  const deadline = Date.now() + 60000;
  while (!fs.existsSync(GATE_FILE)) {
    if (Date.now() > deadline) throw new Error('等待闸门超时');
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
}

async function handle(socket, request) {
  const { id, cmd, args = {} } = request;
  try {
    if (SILENT_CMD && cmd === SILENT_CMD) {
      // 模拟引擎收到命令后既不回事件也不回结果；靠客户端空闲超时或取消断开
      await new Promise((resolve) => setTimeout(resolve, 120000));
      return;
    }
    if (cmd === 'hello') {
      send(socket, {
        id,
        t: 'result',
        data: {
          engine: { id: 'gated-engine', version: '1.0.0', protocol: 1 },
          capabilities: {
            sources: ['author_answers', 'author_articles', 'author_liked'],
            features: ['profile', 'images'],
          },
        },
      });
      return;
    }
    if (cmd === 'auth.status') {
      send(socket, { id, t: 'result', data: { loggedIn: true, name: '测试用户' } });
      return;
    }
    if (cmd === 'auth.cookie') {
      send(socket, { id, t: 'result', data: { cookie: 'z_c0=gated-test', loggedIn: true, note: '' } });
      return;
    }
    if (cmd === 'profile.resolve') {
      const token = tokenOf(args.target);
      send(socket, { id, t: 'result', data: profileOf(token) });
      return;
    }
    if (cmd === 'source.list') {
      const token = tokenOf(args.target);
      if (shouldGate(token)) await waitForGate();
      const item = {
        id: `item-${token}`,
        kind: 'answer',
        url: `https://www.zhihu.com/question/1/answer/item-${token}`,
        title: `${token} 的回答`,
        createdAt: 1700000000000,
        voteup: 10,
        commentCount: 0,
        author: profileOf(token).screenName,
        authorToken: token,
      };
      send(socket, { id, t: 'item', item });
      send(socket, { id, t: 'stats', req: { ms: 5, sleepMs: 0, status: 200, bytes: 100, kind: 'list' } });
      send(socket, { id, t: 'result', data: { items: [item] } });
      return;
    }
    if (cmd === 'item.detail') {
      const itemId = String(args.id ?? '');
      send(socket, {
        id,
        t: 'result',
        data: {
          item: {
            id: itemId,
            kind: args.kind ?? 'answer',
            title: args.title ?? itemId,
            url: args.url ?? `https://www.zhihu.com/question/1/answer/${itemId}`,
            bodyMd: `正文：${itemId}`,
            images: [],
            detailRoute: 'gated',
          },
        },
      });
      send(socket, { id, t: 'stats', req: { ms: 5, sleepMs: 0, status: 200, bytes: 100, kind: 'detail' } });
      return;
    }
    if (cmd === 'asset.fetch') {
      const dir = String(args.dir ?? '');
      const name = String(args.name ?? 'asset.png');
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), '');
      }
      send(socket, { id, t: 'result', data: { path: path.join(dir, name), bytes: 0 } });
      return;
    }
    if (cmd === 'shutdown') {
      send(socket, { id, t: 'result', data: { closed: true } });
      socket.end();
      setTimeout(() => process.exit(0), 50);
      return;
    }
    send(socket, { id, t: 'error', code: 'UNKNOWN_COMMAND', message: `未知命令：${cmd}` });
  } catch (error) {
    send(socket, { id, t: 'error', code: 'INTERNAL', message: String(error?.message ?? error) });
  }
}

const server = net.createServer((socket) => {
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (!line) continue;
      try {
        const request = JSON.parse(line);
        if (TOKEN && request.token && request.token !== TOKEN) {
          send(socket, { id: request.id, t: 'error', code: 'FORBIDDEN', message: 'token 不匹配' });
          continue;
        }
        void handle(socket, request);
      } catch (error) {
        send(socket, { id: 'r0', t: 'error', code: 'BAD_REQUEST', message: String(error) });
      }
    }
  });
  socket.on('error', () => undefined);
});

server.listen(0, '127.0.0.1', () => {
  if (PORT_FILE) {
    fs.mkdirSync(path.dirname(PORT_FILE) || '.', { recursive: true });
    fs.writeFileSync(
      PORT_FILE,
      JSON.stringify({ port: server.address().port, token: TOKEN, engine: 'gated-engine', protocol: 1, pid: process.pid }),
    );
  }
});
