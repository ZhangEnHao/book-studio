/**
 * 封面副标题：同时交代「最后更新」（已收录内容的最新发表时间）和「归档时间」。
 *
 * 封面有三条用户看得见的路径，文案必须一致：
 * 1. 引擎包 `cover.render` 合成图片（联网成书）；
 * 2. 宿主离线重排时本机调用同一个 `cover.py`；
 * 3. 没有头像或无法合成图片时，EPUB 里的文字封面页。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { coverXhtml, type RenderContext } from '../host/book/render.js';
import { DEFAULT_STAGES } from '../host/pipeline/stages.js';
import type { BuildState, StageDef, StageHooks } from '../host/pipeline/registry.js';
import { AVATAR_FILE, COVER_FILE, WorkspaceStore } from '../host/workspace/store.js';
import { nowString } from '../host/util/text.js';
import type { BookMeta, ItemRecord, TaskConfig } from '../shared/contracts.js';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const PACK_DIR = path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder');
const XUEQIU_PACK_DIR = path.join(PROJECT_ROOT, 'packs', 'xueqiu-spyder');
const SUBTITLE = '最后更新：2024-01-02 08:00\n归档时间：2026-01-01 10:00';

function pythonWithPillow(): string | null {
  for (const candidate of [process.env.ZHIHU_STUDIO_PYTHON || 'python', 'python3', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import PIL, sys; sys.stdout.write("ok")'], { encoding: 'utf8' });
    if (probe.status === 0 && (probe.stdout ?? '').includes('ok')) return candidate;
  }
  return null;
}

const PYTHON = pythonWithPillow();

function makeMeta(overrides: Partial<BookMeta> = {}): BookMeta {
  return {
    bookTitle: '测试文集',
    subtitle: '共 1 篇 · 1 个主题',
    author: '测试作者',
    screenName: '测试作者',
    headline: '',
    profileUrl: 'https://www.zhihu.com/people/tester',
    archivedAt: '2026-01-01 10:00',
    latestAt: new Date(2024, 0, 2, 8, 0).getTime(),
    earliestAt: new Date(2024, 0, 2, 8, 0).getTime(),
    latestLabel: '2024-01-02 08:00',
    sortLabel: '时间降序',
    articleCount: 1,
    answerCount: 1,
    postCount: 0,
    topicCount: 1,
    years: '2024',
    totalVoteup: 1,
    totalComments: 0,
    keptComments: 0,
    volume: 1,
    volumeCount: 1,
    topics: [{ name: '全部文章', count: 1 }],
    ranking: [],
    ...overrides,
  };
}

const hooks: StageHooks = {
  report: () => undefined,
  signal: new AbortController().signal,
  isCancelled: () => false,
  throwIfCancelled: () => undefined,
};

function stageOf(id: 'cover' | 'order'): StageDef {
  const stage = DEFAULT_STAGES.find((candidate) => candidate.id === id);
  assert.ok(stage, `缺少 ${id} 阶段`);
  return stage;
}

function makeState(store: WorkspaceStore, overrides: Partial<BuildState> = {}): BuildState {
  return {
    task: {
      id: 'task-1',
      target: 'https://www.zhihu.com/people/tester',
      name: '测试文集',
      kinds: ['answer', 'article'],
      sort: [{ field: 'createdAt', direction: 'desc' }],
    } as TaskConfig,
    settings: { pythonPath: '' } as never,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } as never,
    engine: null,
    store,
    outputDir: store.root,
    items: [],
    pending: [],
    topics: [],
    warnings: [],
    offline: false,
    stats: { fetched: 0, cached: 0, skipped: 0, failed: 0, commentFetched: 0, commentCached: 0 },
    cancelled: false,
    ...overrides,
  };
}

async function withStore(fn: (store: WorkspaceStore, dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-subtitle-'));
  try {
    await fn(new WorkspaceStore(path.join(dir, '测试作者')), dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

test('封面文字页：副标题位置同时显示最后更新和归档时间', () => {
  const ctx: RenderContext = {
    meta: makeMeta(),
    topics: [],
    itemsById: new Map(),
    keepImages: false,
    volumeIndex: 1,
    volumeCount: 1,
  };
  const html = coverXhtml(ctx, { hasAvatar: false, hasCoverImage: false });
  assert.match(html, /<p class="cover-updated">最后更新：2024-01-02 08:00<\/p>/);
  assert.match(html, /<p class="cover-archived">归档时间：2026-01-01 10:00<\/p>/);
  assert.doesNotMatch(html, /最新一篇/, '封面不再只写「最新一篇」');
});

test('封面文字页：没有内容时间时仍保留两项标签', () => {
  const ctx: RenderContext = {
    meta: makeMeta({ latestLabel: '' }),
    topics: [],
    itemsById: new Map(),
    keepImages: false,
    volumeIndex: 1,
    volumeCount: 1,
  };
  const html = coverXhtml(ctx, { hasAvatar: false, hasCoverImage: false });
  assert.match(html, /<p class="cover-updated">最后更新：—<\/p>/);
  assert.match(html, /<p class="cover-archived">归档时间：2026-01-01 10:00<\/p>/);
});

test('封面合成（引擎）：副标题传入最后更新和归档时间', async () => {
  await withStore(async (store) => {
    await fsp.writeFile(store.assetPath(AVATAR_FILE), Buffer.from('avatar'));
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    const engine = {
      call: async (cmd: string, args: Record<string, unknown>) => {
        calls.push({ cmd, args });
        return { width: 1200, height: 1725, style: 'blur', titleSize: 104, subtitleSize: 34 };
      },
    } as unknown as BuildState['engine'];
    const state = makeState(store, { engine, meta: makeMeta() });

    await stageOf('cover').run(state, hooks);

    assert.equal(calls.length, 1, '有头像且引擎可用时应合成一次封面');
    assert.equal(calls[0]?.cmd, 'cover.render');
    assert.equal(calls[0]?.args.subtitle, SUBTITLE);
  });
});

test(
  '封面合成（离线重排）：本机生成的图片同样带最后更新和归档时间',
  { skip: PYTHON ? false : '没有可用的 Python + Pillow' },
  async () => {
    await withStore(async (store, dir) => {
      const avatar = store.assetPath(AVATAR_FILE);
      const made = spawnSync(
        PYTHON as string,
        [
          '-c',
          [
            'from PIL import Image',
            'im = Image.new("RGB", (200, 200))',
            'px = im.load()',
            'for y in range(200):',
            '    for x in range(200):',
            '        px[x, y] = (40 + x, 60 + y, 90)',
            `im.save(${JSON.stringify(avatar)})`,
          ].join('\n'),
        ],
        { encoding: 'utf8' },
      );
      assert.equal(made.status, 0, made.stderr);

      const state = makeState(store, {
        meta: makeMeta(),
        offline: true,
        coverPy: path.join(PACK_DIR, 'cover.py'),
        settings: { pythonPath: PYTHON } as never,
      });
      await stageOf('cover').run(state, hooks);

      const actual = store.assetPath(COVER_FILE);
      assert.ok(fs.existsSync(actual), '离线重排应写出封面图');

      // 用同一张头像、同一个渲染器直接合成期望副标题，再逐字节比对：
      // 只验证生成了图片还不够，必须证明图上写的是新文案。
      const expected = path.join(dir, 'expected-cover.jpg');
      const rendered = spawnSync(
        PYTHON as string,
        [
          '-c',
          [
            'import sys',
            `sys.path.insert(0, ${JSON.stringify(PACK_DIR)})`,
            'import cover',
            `cover.compose_cover(${JSON.stringify(avatar)}, ${JSON.stringify('测试文集')}, ${JSON.stringify(SUBTITLE)},`,
            `                   out_path=${JSON.stringify(expected)}, style="blur")`,
          ].join('\n'),
        ],
        { encoding: 'utf8' },
      );
      assert.equal(rendered.status, 0, rendered.stderr);
      assert.ok(
        fs.readFileSync(actual).equals(fs.readFileSync(expected)),
        '离线重排的封面应与写入「最后更新 + 归档时间」的期望图一致',
      );
    });
  },
);

test(
  '封面合成（雪球离线重排）：包根 cover.py 存在并能合成封面',
  { skip: PYTHON ? false : '没有可用的 Python + Pillow' },
  async () => {
    const coverPy = path.join(XUEQIU_PACK_DIR, 'cover.py');
    assert.ok(fs.existsSync(coverPy), '雪球包根应有 cover.py（离线重排直接调用它）');
    await withStore(async (store) => {
      const avatar = store.assetPath(AVATAR_FILE);
      const made = spawnSync(
        PYTHON as string,
        [
          '-c',
          [
            'from PIL import Image',
            `Image.new("RGB", (160, 160), (30, 80, 120)).save(${JSON.stringify(avatar)})`,
          ].join('\n'),
        ],
        { encoding: 'utf8' },
      );
      assert.equal(made.status, 0, made.stderr);

      const state = makeState(store, {
        meta: makeMeta({ bookTitle: '雪球测试文集' }),
        offline: true,
        coverPy,
        settings: { pythonPath: PYTHON } as never,
      });
      await stageOf('cover').run(state, hooks);

      assert.ok(fs.existsSync(store.assetPath(COVER_FILE)), '雪球离线重排应写出封面图');
    });
  },
);

test('归档时间：元数据记录本机时间，封面不会比实际早八小时', async () => {
  await withStore(async (store) => {
    const createdAt = new Date(2024, 0, 2, 8, 0).getTime();
    const item: ItemRecord = {
      id: '1',
      kind: 'answer',
      title: '一篇回答',
      url: 'https://www.zhihu.com/question/1/answer/1',
      author: '测试作者',
      createdAt,
      voteup: 1,
      commentCount: 0,
      bodyMd: '正文',
      images: [],
      fetchedAt: createdAt,
    };
    const before = nowString();
    const state = makeState(store, {
      items: [item],
      profile: {
        token: 'tester',
        screenName: '测试作者',
        profileUrl: 'https://www.zhihu.com/people/tester',
        answersCount: 1,
        articlesCount: 0,
      },
    });
    await stageOf('order').run(state, hooks);
    const after = nowString();

    assert.ok(state.meta, '排序阶段应写出书籍元数据');
    assert.ok(
      [before, after].includes(state.meta.archivedAt),
      `归档时间应是运行时的本机时间（${before} / ${after}），实际 ${state.meta.archivedAt}`,
    );
    assert.equal(state.meta.latestLabel, '2024-01-02 08:00');
  });
});
