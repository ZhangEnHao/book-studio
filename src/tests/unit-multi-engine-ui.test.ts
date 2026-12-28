/** 双引擎界面：新建任务选引擎、按链接自动认领、内容类型与登录文案随引擎变化。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { asElement, installDomStub, type StubElement } from './helpers/dom-stub.js';
import type { PackInfo } from '../shared/contracts.js';
import * as tasksView from '../web/views/tasks/index.js';
import * as settingsView from '../web/views/settings.js';
import { store as webStore } from '../web/store.js';

function pack(id: string, name: string, loginLabel: string): PackInfo {
  const xueqiu = id === 'xueqiu-spyder';
  return {
    id,
    name,
    shortName: xueqiu ? '雪球' : '知乎',
    version: '1.0.0',
    loginLabel,
    protocol: 1,
    available: true,
    dir: `C:/packs/${id}`,
    probe: { ok: true, python: 'python', pythonVersion: '3.13.1', missing: [] },
    runtime: { command: ['{python}', '-u', 'engine.py'] },
    capabilities: xueqiu
      ? { sources: ['author_articles', 'author_answers', 'author_activity'], features: ['browser_login', 'auth_status', 'profile', 'images', 'selftest', 'cover'] }
      : { sources: ['author_answers', 'author_articles', 'author_liked', 'column'], features: ['browser_login', 'auth_status', 'cookie_import', 'http_driver', 'profile', 'comments', 'images', 'selftest', 'cover'] },
    urlPatterns: xueqiu
      ? ['^https?://(?:www\\.)?xueqiu\\.com/']
      : ['^https?://(?:www\\.)?zhihu\\.com/'],
  };
}

const packs = [pack('zhihu-spyder', '知乎文集抓取', '登录知乎'), pack('xueqiu-spyder', '雪球文集抓取', '登录雪球')];
const profile = { token: '1720252828', screenName: '治雨', answersCount: 40, articlesCount: 20, profileUrl: 'https://xueqiu.com/u/1720252828' };

const info = {
  version: '1.0.0',
  dataDir: 'C:/data',
  outputDir: 'C:/data/output',
  packs,
  settings: {
    dataDir: 'C:/data',
    outputDir: 'C:/data/output',
    pythonPath: 'python',
    chromePath: '',
    chromeDebugPort: 9223,
    requestDelay: 2,
    detailConcurrency: 1,
    imageConcurrency: 4,
    serverPort: 8790,
    openOutputOnFinish: false,
    defaultImageMode: 'original',
    enabledPacks: [],
    activePackId: 'xueqiu-spyder',
    theme: 'dark',
  },
  platform: 'win32 x64',
  node: 'v24.0.0',
};

const state = { info, tasks: { tasks: [], activeRuns: [] }, progress: new Map(), stages: new Map(), logs: [], connected: true };

/** 每条测试独立安装/还原 DOM 桩与 fetch，避免 --test-isolation=none 下污染其它测试文件。 */
async function withHarness(run: (ctx: { root: StubElement; posted: Array<{ key: string; body: unknown }>; requestedUrls: string[] }) => Promise<void> | void): Promise<void> {
  const globalAny = globalThis as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  for (const key of ['document', 'window', 'HTMLElement', 'Element', 'Node', 'Event', 'fetch', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', '__studio']) {
    saved.set(key, globalAny[key]);
  }
  const stub = installDomStub();
  const savedStoreState = webStore.state;
  stub.document.registerMountPoint('app');
  stub.document.registerMountPoint('toast-root');
  globalAny.__studio = { store: { state } };
  const posted: Array<{ key: string; body: unknown }> = [];
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requestedUrls.push(`${method} ${url}`);
    let data: unknown = { ok: true, data: {} };
    if (url.includes('/api/info')) data = { ok: true, data: info };
    else if (url.includes('/api/tasks') && method === 'GET') data = { ok: true, data: state.tasks };
    else if (url.includes('/api/logs')) data = { ok: true, data: { entries: [], lastSeq: 0, stats: {}, stages: [] } };
    else if (url.includes('/api/engine/auth-status')) data = { ok: true, data: { loggedIn: true, name: '雪球用户' } };
    else if (url.includes('/api/engine/selftest')) data = { ok: true, data: { ok: true, checks: [] } };
    else if (url.includes('/api/engine/login')) {
      requestedUrls.push(`BODY ${JSON.stringify(body)}`);
      data = { ok: true, data: { loggedIn: true, name: '雪球用户' } };
    }
    else if (url.includes('/recognize')) data = { ok: true, data: profile };
    else if (url.includes('/api/tasks') && method === 'POST') {
      posted.push({ key: 'POST /api/tasks', body });
      data = { ok: true, data: { ...(body as object), id: 'task-new' } };
    }
    return {
      ok: true,
      status: 200,
      json: async () => data,
      text: async () => JSON.stringify(data),
      headers: { get: () => 'application/json' },
    } as unknown as Response;
  }) as typeof fetch;
  try {
    await run({ root: stub.document.getElementById('app') as unknown as StubElement, posted, requestedUrls });
  } finally {
    webStore.set(savedStoreState);
    for (const [key, value] of saved) {
      if (value === undefined) delete globalAny[key];
      else globalAny[key] = value;
    }
  }
}

function selectValue(select: StubElement, value: string): void {
  (select as unknown as { value: string }).value = value;
  select.fire('change');
}

function valueOf(select: StubElement): string {
  const direct = (select as unknown as { value?: string }).value;
  if (direct !== undefined) return direct;
  return select.querySelectorAll('option').find((option) => option.getAttribute('selected') !== null)?.getAttribute('value') ?? '';
}

function optionsOf(select: StubElement): string[] {
  return select.querySelectorAll('option').map((option) => option.getAttribute('value') ?? '');
}

function openNewTask(root: StubElement): StubElement {
  const view = tasksView.mountTasksView({
    toast: () => undefined,
    navigate: () => undefined,
    refresh: async () => undefined,
  } as never);
  const element = asElement(view.root);
  view.update(state as never);
  const newButton = element.querySelectorAll('button').find((button) => button.textContent === '新建任务');
  assert.ok(newButton, '应有新建任务按钮');
  newButton!.fire('click');
  const panel = element.querySelector('[data-drawer="panel"]') as StubElement;
  assert.ok(panel, '应有抽屉面板');
  root.append(element);
  return panel;
}

test('新建任务：默认跟随设置页选中的引擎，内容类型与登录文案都随引擎变化', async () => {
  await withHarness(async ({ posted }) => {
    const panel = openNewTask(asElement(globalThis.document.getElementById('app')));
    const packSelect = panel.querySelector('[data-field="packId"]') as StubElement;
    assert.ok(packSelect, '两个引擎时应显示引擎选择');
    assert.equal(valueOf(packSelect), 'xueqiu-spyder', '新建任务默认用设置页选中的引擎');
    assert.deepEqual(optionsOf(packSelect), ['zhihu-spyder', 'xueqiu-spyder']);

    const typeSelect = panel.querySelector('[data-field="contentType"]') as StubElement;
    assert.deepEqual(optionsOf(typeSelect), ['column', 'posts', 'status'], '雪球只显示三种内容类型');
    assert.equal(valueOf(typeSelect), 'column', '雪球默认专栏长文');
    const commentSwitch = panel.querySelectorAll('label.switch').find((label) => label.textContent.includes('抓评论'));
    assert.equal(commentSwitch?.style.display, 'none', '雪球不支持评论时隐藏评论开关');

    selectValue(typeSelect, 'posts');
    const targetInput = panel.querySelector('[data-field="target"]') as StubElement;
    (targetInput as unknown as { value: string }).value = '治雨';
    targetInput.fire('input');
    posted.length = 0;
    const saveButton = panel.querySelectorAll('button').find((button) => button.textContent === '保存');
    assert.ok(saveButton);
    saveButton!.fire('click');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const saved = posted.find((entry) => entry.key === 'POST /api/tasks')?.body as {
      packId: string;
      contentType: string;
      kinds: string[];
    } | undefined;
    assert.equal(saved?.packId, 'xueqiu-spyder');
    assert.equal(saved?.contentType, 'posts');
    assert.deepEqual(saved?.kinds, ['answer', 'article']);

    // 切到知乎：内容类型列表与评论开关跟着变
    const packSelect2 = panel.querySelector('[data-field="packId"]') as StubElement;
    selectValue(packSelect2, 'zhihu-spyder');
    const typeSelect2 = panel.querySelector('[data-field="contentType"]') as StubElement;
    assert.deepEqual(optionsOf(typeSelect2), ['answer', 'article', 'mix', 'liked', 'zhihu_column']);
    const commentSwitch2 = panel.querySelectorAll('label.switch').find((label) => label.textContent.includes('抓评论'));
    assert.equal(commentSwitch2?.style.display, '', '知乎支持评论时显示评论开关');
  });
});

test('设置页：登录按钮与登录态查询都按当前选中的引擎走', async () => {
  await withHarness(async ({ requestedUrls }) => {
    const view = settingsView.mountSettingsView({
      toast: () => undefined,
      navigate: () => undefined,
      refresh: async () => undefined,
    } as never);
    const root = asElement(view.root);
    view.update(state as never);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const loginButton = root.querySelectorAll('button').find((button) => button.textContent === '登录雪球');
    assert.ok(loginButton, '当前引擎是雪球时按钮文案应为「登录雪球」');
    assert.ok(
      requestedUrls.some((url) => url.includes('/api/engine/auth-status?packId=xueqiu-spyder')),
      `登录态查询要带上当前引擎：${requestedUrls.join(' | ')}`,
    );
  });
});

test('新建任务：粘贴链接自动切换到对应引擎', async () => {
  await withHarness(async () => {
    const panel = openNewTask(asElement(globalThis.document.getElementById('app')));
    const packSelect = panel.querySelector('[data-field="packId"]') as StubElement;
    const typeSelect = panel.querySelector('[data-field="contentType"]') as StubElement;
    const targetInput = panel.querySelector('[data-field="target"]') as StubElement;

    assert.equal(valueOf(packSelect), 'xueqiu-spyder', '默认雪球');
    (targetInput as unknown as { value: string }).value = 'https://www.zhihu.com/people/solana';
    targetInput.fire('input');
    assert.equal(valueOf(packSelect), 'zhihu-spyder', '知乎链接自动切知乎引擎');
    assert.deepEqual(optionsOf(typeSelect), ['answer', 'article', 'mix', 'liked', 'zhihu_column'], '内容类型同步切换');

    (targetInput as unknown as { value: string }).value = 'https://xueqiu.com/u/1720252828';
    targetInput.fire('input');
    assert.equal(valueOf(packSelect), 'xueqiu-spyder', '雪球链接自动切雪球引擎');
    assert.deepEqual(optionsOf(typeSelect), ['column', 'posts', 'status']);

    (targetInput as unknown as { value: string }).value = '治雨';
    targetInput.fire('input');
    assert.equal(valueOf(packSelect), 'xueqiu-spyder', '昵称不猜测引擎，保持当前选择');
  });
});

test('设置页：每个引擎卡片自带登录、状态与自检，不再有顶部独立登录块', async () => {
  await withHarness(async ({ requestedUrls }) => {
    const view = settingsView.mountSettingsView({
      toast: () => undefined,
      navigate: () => undefined,
      refresh: async () => undefined,
    } as never);
    const root = asElement(view.root);
    view.update(state as never);
    await new Promise((resolve) => setTimeout(resolve, 30));

    const cards = root.querySelectorAll('[data-pack-card]');
    assert.equal(cards.length, 2, '每个可见引擎各一张卡片');
    for (const card of cards) {
      const id = card.getAttribute('data-pack-card');
      assert.ok(card.querySelectorAll('button').some((b) => b.textContent.includes('登录')), `${id} 卡片应有登录按钮`);
      assert.ok(card.querySelectorAll('button').some((b) => b.textContent.includes('检查登录状态')), `${id} 卡片应有状态检查`);
      assert.ok(card.querySelectorAll('button').some((b) => b.textContent.includes('运行自检')), `${id} 卡片应有运行自检`);
    }
    // 顶部不再有独立的登录卡
    assert.equal(root.querySelectorAll('[data-login-card]').length, 0);
    // 两个引擎的登录态各自查询
    assert.ok(requestedUrls.some((url) => url.includes('/api/engine/auth-status?packId=zhihu-spyder')));
    assert.ok(requestedUrls.some((url) => url.includes('/api/engine/auth-status?packId=xueqiu-spyder')));

    const xueqiuCard = cards.find((card) => card.getAttribute('data-pack-card') === 'xueqiu-spyder')!;
    const loginButton = xueqiuCard.querySelectorAll('button').find((b) => b.textContent.includes('登录'));
    loginButton!.fire('click');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.ok(requestedUrls.some((url) => url.includes('BODY') && url.includes('"packId":"xueqiu-spyder"')), '登录应带当前引擎 packId');
  });
});
