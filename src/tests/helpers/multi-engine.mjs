#!/usr/bin/env node
/**
 * 双引擎路由测试替身：同一份脚本按 FAKE_PACK_ID 扮演不同引擎包。
 * 是系统边界替身（外部 NDJSON 进程），不是对宿主内部类的 mock。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const PORT_FILE = process.env.ZHIHU_STUDIO_PORTFILE ?? '';
const TOKEN = process.env.ZHIHU_STUDIO_TOKEN ?? '';
const RUNTIME_DIR = process.env.ZHIHU_STUDIO_RUNTIME_DIR ?? '';
const PACK_ID = process.env.FAKE_PACK_ID ?? 'pack-a';

if (RUNTIME_DIR) {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(RUNTIME_DIR, `multi-env-${PACK_ID}.json`),
    JSON.stringify({
      packId: PACK_ID,
      cookie: process.env.ZHIHU_STUDIO_COOKIE ?? '',
      driver: process.env.ZHIHU_STUDIO_DRIVER ?? '',
      chromePath: process.env.BOOK_STUDIO_CHROME_PATH ?? '',
      debugPort: process.env.BOOK_STUDIO_DEBUG_PORT ?? '',
    }),
  );
}

const CAPABILITIES = {
  'pack-a': {
    sources: ['author_answers', 'author_articles', 'author_liked'],
    features: ['browser_login', 'auth_status', 'cookie_import', 'http_driver', 'profile', 'images', 'selftest'],
  },
  'pack-b': {
    sources: ['author_articles', 'author_answers', 'author_activity'],
    features: ['browser_login', 'auth_status', 'profile', 'images', 'selftest', 'cover'],
  },
};

function send(socket, payload) {
  socket.write(`${JSON.stringify(payload)}\n`);
}

async function handle(socket, request) {
  const { id, cmd, args = {} } = request;
  const caps = CAPABILITIES[PACK_ID] ?? CAPABILITIES['pack-a'];
  const profile = {
    token: String(args.target ?? 'u1').replace(/^.*\//, ''),
    screenName: `作者-${PACK_ID}`,
    headline: '',
    description: '',
    avatarUrl: '',
    profileUrl: `https://example.com/${PACK_ID}`,
    answersCount: 1,
    articlesCount: 1,
    followersCount: 1,
  };
  try {
    if (cmd === 'hello') {
      send(socket, { id, t: 'result', data: { engine: { id: PACK_ID, version: '1.0.0', protocol: 1 }, capabilities: caps } });
      return;
    }
    if (cmd === 'auth.status' || cmd === 'auth.login') {
      send(socket, { id, t: 'result', data: { loggedIn: true, name: `登录-${PACK_ID}` } });
      return;
    }
    if (cmd === 'auth.cookie') {
      if (!caps.features.includes('cookie_import')) {
        send(socket, { id, t: 'error', code: 'UNKNOWN_COMMAND', message: '不支持 Cookie 导出' });
        return;
      }
      send(socket, { id, t: 'result', data: { cookie: `token=${PACK_ID}`, loggedIn: true, note: '' } });
      return;
    }
    if (cmd === 'profile.resolve') {
      send(socket, { id, t: 'result', data: { profile } });
      return;
    }
    if (cmd === 'source.list') {
      const kind = String(args.kind ?? 'answer');
      send(socket, {
        id,
        t: 'item',
        item: {
          id: `${PACK_ID}-${kind}-1`,
          kind: kind === 'activity' ? 'article' : (kind === 'article' ? 'article' : 'answer'),
          url: `https://example.com/${PACK_ID}/${kind}/1`,
          title: `${PACK_ID} 的 ${kind}`,
          createdAt: 1700000000000,
          voteup: 12,
          commentCount: 0,
          author: profile.screenName,
          authorToken: profile.token,
        },
      });
      send(socket, { id, t: 'result', data: { count: 1, totals: 1 } });
      return;
    }
    if (cmd === 'item.detail') {
      send(socket, {
        id,
        t: 'result',
        data: {
          item: {
            id: String(args.id ?? ''),
            kind: args.kind ?? 'answer',
            title: args.title ?? String(args.id ?? ''),
            url: args.url ?? '',
            author: profile.screenName,
            createdAt: 1700000000000,
            bodyMd: `来自 ${PACK_ID} 的正文`,
            images: [],
          },
        },
      });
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
    if (cmd === 'selftest') {
      send(socket, { id, t: 'result', data: { ok: true, checks: [{ name: PACK_ID, ok: true, detail: '' }] } });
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
      JSON.stringify({ port: server.address().port, token: TOKEN, engine: PACK_ID, protocol: 1, pid: process.pid }),
    );
  }
});
