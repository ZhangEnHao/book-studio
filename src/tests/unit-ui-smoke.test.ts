/**
 * 界面冒烟测试：用 DOM 桩把五个视图真正挂载一遍。
 *
 * 覆盖的是「跑起来不炸」：视图挂载、状态更新、按钮回调、日志控制台渲染与过滤。
 * 手写 DOM 的界面最容易栽在这类运行时错误上（例如某处 querySelector 返回 null、
 * 事件回调里拼错字段），而 TypeScript 是查不出来的。
 *
 * 注意：桩必须在 before 钩子里装、在 after 里还原——同一进程跑多个测试文件时，
 * 全局 document/fetch 被污染会直接把别的测试搞挂（这里踩过）。
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';

import { asElement, installDomStub, StubElement, type InstalledStub } from './helpers/dom-stub.js';

let stub: InstalledStub;
let root: StubElement;
let sleep: (ms: number) => Promise<void>;
let store: {
  state: never;
  setInfo: (value: unknown) => void;
  setTasks: (value: unknown) => void;
  upsertTask: (value: unknown) => void;
  setProgress: (taskId: string, progress: unknown, stages?: unknown) => void;
  appendLogs: (value: unknown) => void;
  setFilter: (value: unknown) => void;
};
let ctx: { toast: (message: string) => void; navigate: () => void; refresh: () => Promise<void> };
let views: {
  tasks: typeof import('../web/views/tasks/index.js');
  logs: typeof import('../web/views/logs.js');
  data: typeof import('../web/views/data.js');
  outputs: typeof import('../web/views/outputs.js');
  settings: typeof import('../web/views/settings.js');
  logconsole: typeof import('../web/components/logconsole.js');
  api: typeof import('../web/api.js');
};
const toasts: string[] = [];
/** 记下所有写请求体，用来断言界面到底提交了什么（保存链接的回归就靠它）。 */
const posted: Array<{ key: string; body: unknown }> = [];
/** 记下所有请求（含无 body 的 POST，比如「打开目录」），用来断言按钮真的调了接口。 */
const requested: string[] = [];
/** 记下完整 URL（含查询串），用来断言每页条数真的传给了接口。 */
const requestedUrls: string[] = [];

const recognizedProfile = {
  token: 'solana',
  screenName: 'Solana',
  profileUrl: 'https://www.zhihu.com/people/solana',
  answersCount: 12,
  articlesCount: 3,
  pinsCount: 1,
  followersCount: 100,
};

/** 把状态对象喂给视图（视图只读 state，不需要 store 的方法）。 */
let snapshot: unknown;

const info = {
  version: '1.0.0',
  dataDir: 'C:/data',
  outputDir: 'C:/data/output',
  packs: [
    {
      id: 'zhihu-spyder',
      // 与 packs/zhihu-spyder/pack.json 保持一致：界面上要显示中文名
      name: '知乎文集抓取',
      version: '1.0.0',
      loginLabel: '登录知乎',
      iconUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      available: true,
      dir: 'C:/pack',
      probe: { ok: true, python: 'python', pythonVersion: '3.13.1', missing: [] },
      capabilities: {
        sources: ['author_answers', 'author_articles', 'author_liked'],
        features: ['browser_login', 'auth_status', 'cookie_import', 'http_driver', 'profile', 'comments', 'images', 'selftest', 'cover'],
      },
      runtime: { command: ['{python}', 'engine.py'] },
      protocol: 1,
    },
    {
      // 演示引擎必须出现在夹具里，否则「设置页不展示它」的测试是假绿
      id: 'demo-offline',
      name: '离线演示引擎（demo-offline）',
      version: '1.0.0',
      available: true,
      dir: 'C:/demo',
      probe: { ok: true, python: 'python', pythonVersion: '3.13.1', missing: [] },
      capabilities: { sources: ['author_answers'], features: ['comments'] },
      runtime: { command: ['{node}', 'engine.mjs'] },
      protocol: 1,
    },
  ],
  settings: {
    dataDir: 'C:/data',
    pythonPath: 'python',
    chromePath: '',
    chromeDebugPort: 9223,
    requestDelay: 2,
    detailConcurrency: 1,
    imageConcurrency: 4,
    serverPort: 8790,
    openOutputOnFinish: false,
    defaultImageMode: 'hd',
    enabledPacks: [],
    activePackId: 'demo-offline',
    theme: 'light',
  },
  platform: 'win32 x64',
  node: 'v24.0.0',
};

const taskSnapshot = {
  tasks: [
    {
      config: {
        id: 'task-1',
        target: 'https://www.zhihu.com/people/demo',
        name: '演示文集',
        kinds: ['answer', 'article'],
        sort: [{ field: 'voteup', direction: 'desc' }],
        flat: false,
        withComments: true,
        commentScan: 100,
        commentTop: 50,
        commentReplies: 10,
        imageMode: 'hd',
        useTaxonomy: false,
        incremental: true,
        full: false,
        force: false,
        offline: false,
        volumeLimit: 0,
      },
      runtime: { taskId: 'task-1', status: 'success', message: '完成' },
    },
  ],
  activeRuns: [],
};

const logEntries = [
  { seq: 1, at: Date.now(), level: 'info', source: 'pipeline', msg: '▶ 阶段：配置' },
  { seq: 2, at: Date.now(), level: 'warn', source: 'engine:zhihu-spyder', msg: '接口返回 403，预热后重试' },
  { seq: 3, at: Date.now(), level: 'error', source: 'pipeline', msg: '任务失败：未登录' },
];

const responses: Record<string, unknown> = {
  'GET /api/info': info,
  'GET /api/tasks': taskSnapshot,
  'GET /api/logs': {
    entries: logEntries,
    lastSeq: 3,
    stats: { counts: { debug: 0, info: 1, warn: 1, error: 1 }, lastSeq: 3, buffered: 3 },
    stages: [],
  },
  'GET /api/tasks/task-1/data': {
    bookTitle: '演示文集',
    profile: {
      token: 'demo',
      screenName: '示例作者',
      profileUrl: 'https://www.zhihu.com/people/demo',
      answersCount: 10,
      articlesCount: 3,
    },
    itemCount: 11,
    failedCount: 2,
    withComments: 2,
    imageCount: 11,
    imageBytes: 1024,
    topics: [{ name: '副业与赚钱', count: 4 }],
    kinds: { answer: 8, article: 3 },
    hasStore: true,
  },
  'GET /api/tasks/task-1/items': {
    rows: [
      {
        id: '9001',
        kind: 'answer',
        title: '为什么劝你别在三十岁前创业',
        topic: '副业与赚钱',
        voteup: 1284,
        commentCount: 213,
        commentsKept: 2,
        createdAt: Date.now(),
        bodyLength: 100,
        url: 'https://x',
        images: 1,
      },
    ],
    total: 1,
    page: 1,
    pageSize: 60,
  },
  'GET /api/tasks/task-1/item': {
    id: '9001',
    kind: 'answer',
    title: '为什么劝你别在三十岁前创业',
    url: 'https://x',
    author: '示例作者',
    createdAt: Date.now(),
    voteup: 1284,
    commentCount: 213,
    bodyMd: '正文内容\n\n- 列表项',
    images: [],
    fetchedAt: Date.now(),
    comments: [{ id: 'c1', author: '读者', voteup: 3, time: '', text: '写得好', isAuthor: false, isPinned: false, replies: [] }],
  },
  'GET /api/tasks/task-1/topics': { topics: { 副业与赚钱: ['9001'] } },
  // 输出历史里刻意放一条**带 EPUB** 的记录：用来盯住「打开 EPUB 所在目录」这个重复按钮不再回来
  'GET /api/outputs': {
    records: [
      {
        id: 'build-1',
        taskId: 'task-1',
        bookTitle: '演示文集',
        outputDir: 'C:/data/output/示例作者',
        createdAt: Date.now(),
        status: 'success',
        message: '11 篇 · 1 卷 · 0 条提示',
        itemCount: 11,
        volumes: 1,
        epub: ['C:/data/output/示例作者/演示文集.epub'],
        markdownIndex: 'C:/data/output/示例作者/00_目录.md',
        bytes: 1024,
      },
    ],
  },
  'GET /api/books': {
    books: [
      {
        root: 'C:/data/output/Solana',
        name: 'Solana',
        overview: { itemCount: 24, topics: [], kinds: {} },
        bytes: 2048,
      },
    ],
  },
  'POST /api/tasks/task-1/open': { opened: true, path: 'C:/data/output/示例作者' },
  'GET /api/engine/auth-status': { loggedIn: true, name: '示例作者' },
  'GET /api/settings': info.settings,
};

before(async () => {
  stub = installDomStub();
  stub.document.registerMountPoint('app');
  stub.document.registerMountPoint('toast-root');

  const globalAny = globalThis as unknown as Record<string, unknown>;
  globalAny.fetch = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    const key = `${method} ${String(url).split('?')[0] ?? ''}`;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    if (body !== undefined) posted.push({ key, body });
    requested.push(key);
    requestedUrls.push(String(url));

    // 动态路径（任务 id 是随机的）在这里按前缀兜住
    let data = responses[key];
    if (data === undefined && /^POST \/api\/tasks\/[^/]+\/recognize$/.test(key)) data = recognizedProfile;
    if (data === undefined && /^POST \/api\/tasks\/[^/]+\/preview$/.test(key)) data = { items: [], kinds: {} };
    if (data === undefined && /^POST \/api\/tasks\/[^/]+\/(run|rebuild)$/.test(key)) data = { runId: 'r1' };
    if (data === undefined && key === 'POST /api/tasks') data = body;
    if (data === undefined && key === 'POST /api/settings') {
      // 保存设置：把提交的字段合并进当前设置再返回（与真实接口一致）
      const settings = { ...(info.settings as Record<string, unknown>), ...(body as Record<string, unknown>) };
      data = { settings, requiresRestart: false, paths: { dataDir: 'C:/data', outputDir: 'C:/data/output' } };
    }

    return {
      ok: true,
      status: 200,
      json: async () =>
        data === undefined ? { ok: false, error: { code: 'NOT_FOUND', message: key } } : { ok: true, data },
      text: async () => '',
    } as unknown as Response;
  };

  sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const storeModule = await import('../web/store.js');
  store = storeModule.store as unknown as typeof store;
  globalAny.__studio = { store: storeModule.store };
  store.setInfo(info as never);
  store.setTasks(taskSnapshot as never);
  store.appendLogs(logEntries as never);
  root = stub.document.registerMountPoint('mount');

  views = {
    tasks: await import('../web/views/tasks/index.js'),
    logs: await import('../web/views/logs.js'),
    data: await import('../web/views/data.js'),
    outputs: await import('../web/views/outputs.js'),
    settings: await import('../web/views/settings.js'),
    logconsole: await import('../web/components/logconsole.js'),
    api: await import('../web/api.js'),
  };

  ctx = {
    toast: (message: string) => toasts.push(message),
    navigate: () => undefined,
    refresh: async () => undefined,
  };
});

after(() => {
  stub.restore();
});

test('store：任务快照与日志追加', () => {
  const state = (store as unknown as { state: { tasks: { tasks: unknown[] }; logs: unknown[]; logCounts: Record<string, number> } }).state;
  assert.equal(state.tasks.tasks.length, 1);
  assert.equal(state.logs.length, 3);
  assert.equal(state.logCounts.error, 1);
  void root;
  void snapshot;
});

test('任务视图：挂载并渲染任务行与「新建任务」', () => {
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  assert.ok(element.querySelectorAll('.task-row').length >= 1, '应渲染任务行');
  const buttons = element.querySelectorAll('button');
  assert.ok(buttons.some((button) => button.textContent.includes('新建任务')));
  // 配置改成了右侧抽屉：未打开时页面上不应有抽屉
  assert.equal(element.querySelectorAll('[data-drawer="panel"]').length, 0, '默认不显示抽屉');
  // 新建按钮固定在卡片头，不在会滚动的任务列表里
  assert.ok(element.classList.contains('view-tasks'), '任务页应使用固定卡片头的布局');
  assert.equal(element.classList.contains('view-scroll'), false, '任务页不应再整页滚动');
  const card = element.querySelector('.task-card');
  const list = card?.querySelector('.task-list');
  const newTaskButton = buttons.find((button) => button.textContent.includes('新建任务'));
  assert.ok(card && list && newTaskButton, '应有任务卡片、任务列表和新建按钮');
  let ancestor = newTaskButton!.parent;
  while (ancestor && ancestor !== list) ancestor = ancestor.parent;
  assert.notEqual(ancestor, list, '「新建任务」必须在滚动列表之外');
});

test('任务视图：点「编辑」从右侧滑出抽屉（不再有页面下方的编辑卡）', async () => {
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  const editButton = element.querySelectorAll('button').find((button) => button.textContent === '编辑');
  assert.ok(editButton, '应有编辑按钮');
  editButton.fire('click');
  await sleep(5);

  const panel = element.querySelector('[data-drawer="panel"]');
  assert.ok(panel, '应出现抽屉面板');
  assert.equal(panel?.querySelector('.drawer-title')?.textContent, '任务配置');
  assert.ok(panel!.querySelectorAll('input').length >= 5, '抽屉里应有输入框');
  assert.ok(panel!.querySelectorAll('select').length >= 2);
  // 关闭按钮存在，且点它能收起抽屉
  const closeButton = panel!.querySelectorAll('button').find((button) => button.textContent === '×');
  assert.ok(closeButton, '抽屉应有关闭按钮');
  closeButton!.fire('click');
  assert.equal(element.querySelectorAll('[data-drawer="panel"]').length, 0, '点关闭后抽屉应移除');
});

/** 打开「新建任务」并返回抽屉面板。 */
function openNewTask(root: StubElement): StubElement {
  const newButton = root.querySelectorAll('button').find((button) => button.textContent === '新建任务');
  assert.ok(newButton, '应有新建任务按钮');
  newButton.fire('click');
  const panel = root.querySelector('[data-drawer="panel"]');
  assert.ok(panel, '应有抽屉面板');
  return panel as StubElement;
}

test('任务视图：新建任务里填的链接会被保存（回归：识别链接报「请先填写作者链接或昵称」）', async () => {
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  const listBefore = element.querySelector('.task-list');
  assert.ok(listBefore, '应有任务列表');
  listBefore!.scrollTop = 500;
  const editor = openNewTask(element);

  const targetInput = editor.querySelector('[data-field="target"]');
  assert.ok(targetInput, '应有目标输入框');
  const target = 'https://www.zhihu.com/people/4-73-85-48-9';
  // 模拟用户手输：只改 value 并派发 input，视图不会因此重渲染（这正是原来丢链接的场景）
  (targetInput as unknown as { value: string }).value = target;
  targetInput.fire('input');

  posted.length = 0;
  const saveButton = editor.querySelectorAll('button').find((button) => button.textContent === '保存');
  assert.ok(saveButton, '应有保存按钮');
  saveButton.fire('click');
  await sleep(80);

  // 没识别过就保存：会先识别，再保存（书名不为空）
  const saved = posted.filter((entry) => entry.key === 'POST /api/tasks').pop();
  assert.ok(saved, '应该发出保存请求');
  const payload = saved.body as { target: string; imageMode: string; kinds: string[] };
  assert.equal(payload.target, target, '保存的应该是输入框里刚填的链接');
  assert.equal(payload.imageMode, 'original', '图片质量默认原图');
  assert.deepEqual(payload.kinds, ['answer', 'article'], '默认内容类型 = 回答 + 文章（文集）');

  // 保存成功即结束这轮编辑：抽屉收起，回到列表看结果
  const panelAfter = element.querySelector('[data-drawer="panel"]');
  assert.equal(panelAfter, null, '保存成功后抽屉应收起');

  // 列表里出现保存后的任务（标题带书名，不再是「未命名」）
  const rowsAfter = element.querySelectorAll('.task-row');
  assert.ok(rowsAfter.length >= 1, '保存后列表应有任务行');
  assert.ok(
    rowsAfter.some((row) => /Solana的文集/.test(row.querySelector('.task-title-text')?.textContent ?? '')),
    '列表应显示保存后的书名',
  );
  // 新保存的任务就地排在最前：不用每次拉滚动条去找刚建的那一条
  assert.match(
    rowsAfter[0]?.querySelector('.task-title-text')?.textContent ?? '',
    /Solana的文集/,
    '新建的任务应出现在列表第一行',
  );
  const listAfter = element.querySelector('.task-list');
  assert.ok(listAfter, '保存后应仍有任务列表');
  assert.equal(listAfter!.scrollTop, 0, '新建任务后任务列表应回到顶部，卡片头保持可见');
});

test('任务视图：重跑旧任务也会回到顶部', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const list = element.querySelector('.task-list');
  assert.ok(list, '应有任务列表');
  list!.scrollTop = 500;
  requested.length = 0;
  const runButton = element.querySelectorAll('button').find((button) => button.textContent === '增量更新');
  assert.ok(runButton, '跑过的任务主按钮应写「增量更新」而不是「开始」');
  runButton!.fire('click');
  await sleep(20);
  assert.ok(requested.some((key) => /\/run$/.test(key)), '应发出运行请求');
  assert.equal(list!.scrollTop, 0, '重新运行后任务列表应回到顶部');

  list!.scrollTop = 500;
  requested.length = 0;
  const rebuildButton = element.querySelectorAll('button').find((button) => button.textContent === '重新排版');
  assert.ok(rebuildButton, '任务行应有「重新排版」按钮');
  rebuildButton!.fire('click');
  await sleep(20);
  assert.ok(requested.some((key) => /\/rebuild$/.test(key)), '应发出离线重排请求');
  assert.equal(list!.scrollTop, 0, '离线重排后任务列表也应回到顶部');
});

test('任务视图：运行状态刷新保留列表滚动位置，不把正在看的任务跳走', () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const listBefore = element.querySelector('.task-list');
  assert.ok(listBefore, '应有任务列表');
  listBefore!.scrollTop = 420;

  // 其他来源触发运行（SSE 状态推送）：卡片头/按钮需要更新，但滚动位置必须保留
  store.setTasks({
    tasks: [
      {
        config: taskSnapshot.tasks[0]!.config,
        runtime: { taskId: 'task-1', status: 'running', message: '正在抓取' },
      },
    ],
    activeRuns: [{ taskId: 'task-1', runId: 'r1' }],
  } as never);
  view.update((store as unknown as { state: never }).state);

  const listAfter = element.querySelector('.task-list');
  assert.ok(listAfter, '状态刷新后应仍有任务列表');
  assert.equal(listAfter!.scrollTop, 420, '运行中的状态刷新不应重置列表滚动位置');
  assert.equal(element.scrollTop, 0, '整页仍不滚动');
  store.setTasks(taskSnapshot as never);
});

test('任务视图：识别链接后书名按「昵称的文集」自动填充', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  const drawer = openNewTask(element);

  const targetInput = drawer.querySelector('[data-field="target"]');
  assert.ok(targetInput);
  (targetInput as unknown as { value: string }).value = 'Solana';
  targetInput.fire('input');

  const recognizeButton = drawer
    .querySelectorAll('button')
    .find((button) => button.textContent === '识别链接');
  assert.ok(recognizeButton, '抽屉里应有识别链接按钮');
  recognizeButton.fire('click');
  await sleep(40);

  // 识别成功**不关**抽屉：用户还要核对参数再保存
  const panelAfterRecognize = element.querySelector('[data-drawer="panel"]') as StubElement;
  assert.ok(panelAfterRecognize, '识别成功后抽屉应保持打开');
  const recognizedName = panelAfterRecognize.querySelector('[data-field="name"]');
  assert.equal(recognizedName?.getAttribute('value'), 'Solana的文集', '书名默认 = 昵称 + 的 + 内容类型');
  const bar = panelAfterRecognize.querySelector('[data-recognition]');
  assert.equal(bar?.getAttribute('data-recognition'), 'ok', '抽屉里应显示识别成功');

  store.setTasks(taskSnapshot as never);
});

test('任务视图：可选「赞同」，识别后自动填赞同合集，保存为 liked 来源', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  const drawer = openNewTask(element);

  const typeSelect = drawer.querySelector('[data-field="contentType"]') as StubElement & { value?: string };
  assert.ok(typeSelect, '应有内容类型下拉框');
  const typeOptions = typeSelect.querySelectorAll('option');
  assert.ok(
    typeOptions.some((option) => option.getAttribute('value') === 'liked' && /赞同/.test(option.textContent)),
    '内容类型里应出现「赞同」选项',
  );
  const hints = drawer.querySelectorAll('.hint').map((node) => node.textContent).join('\n');
  assert.ok(!/暂未支持：[^\n]*赞同/.test(hints), '赞同不应再列为暂未支持');

  typeSelect.value = 'liked';
  typeSelect.fire('change');
  const afterType = drawer.querySelectorAll('.hint').map((node) => node.textContent).join('\n');
  assert.match(afterType, /书名后缀：赞同合集/, '切换后提示应显示赞同合集');

  const targetInput = drawer.querySelector('[data-field="target"]');
  assert.ok(targetInput);
  (targetInput as unknown as { value: string }).value = 'Solana';
  targetInput.fire('input');
  const recognizeButton = drawer
    .querySelectorAll('button')
    .find((button) => button.textContent === '识别链接');
  assert.ok(recognizeButton);
  recognizeButton.fire('click');
  await sleep(40);

  const nameInput = drawer.querySelector('[data-field="name"]');
  assert.equal(nameInput?.getAttribute('value'), 'Solana的赞同合集', '书名默认由内容来源决定');

  posted.length = 0;
  const saveButton = drawer.querySelectorAll('button').find((button) => button.textContent === '保存');
  assert.ok(saveButton);
  saveButton.fire('click');
  await sleep(80);
  const saved = posted.filter((entry) => entry.key === 'POST /api/tasks').pop();
  assert.ok(saved, '应保存任务');
  const payload = saved.body as { source?: string; kinds?: string[]; name?: string };
  assert.equal(payload.source, 'liked');
  assert.deepEqual(payload.kinds, ['answer', 'article']);
  assert.equal(payload.name, 'Solana的赞同合集');

  store.setTasks(taskSnapshot as never);
});

test('任务视图：已保存的任务识别后，列表标题跟着更新（不再一直「未命名」）', async () => {
  // 用一份「名字为空」的已保存任务，复现用户看到的现象：列表叫「未命名」、抽屉里却已识别到作者
  store.setTasks({
    tasks: [{ config: { ...taskSnapshot.tasks[0]!.config, name: '', authorName: '' }, runtime: taskSnapshot.tasks[0]!.runtime }],
    activeRuns: [],
  } as never);

  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const rowBefore = element.querySelectorAll('.task-row')[0];
  assert.match(rowBefore.querySelector('.task-title-text')?.textContent ?? '', /未命名/, '一开始是未命名');

  element.querySelectorAll('button').find((button) => button.textContent === '编辑')!.fire('click');
  await sleep(5);
  const panel = element.querySelector('[data-drawer="panel"]') as StubElement;
  assert.ok(panel, '抽屉应打开');

  posted.length = 0;
  panel.querySelectorAll('button').find((button) => button.textContent === '识别链接')!.fire('click');
  await sleep(30);

  // 识别结果落库：基底是服务端那份任务，只覆盖 target/name/authorName
  const saved = posted.find((entry) => entry.key === 'POST /api/tasks');
  assert.ok(saved, '已保存的任务识别后应把书名落库');
  const payload = saved?.body as Record<string, unknown>;
  assert.equal(payload.name, 'Solana的文集', '书名按「昵称 + 内容类型」生成');
  assert.equal(payload.target, taskSnapshot.tasks[0]!.config.target, '链接保持不变');

  // 列表标题随识别结果更新
  const rowAfter = element.querySelectorAll('.task-row')[0];
  assert.match(rowAfter.querySelector('.task-title-text')?.textContent ?? '', /Solana的文集/);

  // 复原共享状态，避免影响后面的用例
  store.setTasks(taskSnapshot as never);
});

test('任务视图：列表键控复用，状态刷新不重建行 DOM', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const rowFirst = element.querySelectorAll('.task-row')[0];
  assert.ok(rowFirst, '应有任务行');

  // 模拟 SSE 推来一次新状态（运行中 + 新消息）
  store.setTasks({
    tasks: [
      {
        config: { ...taskSnapshot.tasks[0]!.config, name: '改过的书名' },
        runtime: { taskId: 'task-1', status: 'running', message: '抓取中' },
      },
    ],
    activeRuns: [{ taskId: 'task-1', runId: 'r1' }],
  } as never);
  view.update((store as unknown as { state: never }).state);

  const rowAfter = element.querySelectorAll('.task-row')[0];
  assert.equal(rowAfter, rowFirst, '同一任务的行应是同一个 DOM 节点（键控复用，不重建）');
  assert.equal(rowAfter.querySelector('.task-title-text')?.textContent, '改过的书名', '文本应被 patch');

  store.setTasks(taskSnapshot as never);
});

test('任务列表：新任务在前、旧任务在后', () => {
  const older = { ...taskSnapshot.tasks[0]!.config, id: 'task-old', name: '旧任务', createdAt: 1000 };
  const newer = { ...taskSnapshot.tasks[0]!.config, id: 'task-new', name: '新任务', createdAt: 2000 };
  store.setTasks({
    tasks: [{ config: older, runtime: { taskId: 'task-old', status: 'idle' } }],
    activeRuns: [],
  } as never);

  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  assert.deepEqual(
    element.querySelectorAll('.task-row').map((row) => row.getAttribute('data-task')),
    ['task-old'],
  );

  // 新建的任务就地插到最前（不等下一次 /api/tasks 拉取）
  store.upsertTask(newer as never);
  view.update((store as unknown as { state: never }).state);
  const order = element.querySelectorAll('.task-row').map((row) => row.getAttribute('data-task'));
  assert.deepEqual(order, ['task-new', 'task-old'], `新任务应排在最前，实际：${order.join(' / ')}`);

  store.setTasks(taskSnapshot as never);
});

test('任务列表：只有运行中的任务有进度条', () => {
  const older = { ...taskSnapshot.tasks[0]!.config, id: 'task-old', name: '旧任务', createdAt: 1000 };
  const newer = { ...taskSnapshot.tasks[0]!.config, id: 'task-new', name: '新任务', createdAt: 2000 };
  const tasks = [
    { config: newer, runtime: { taskId: 'task-new', status: 'idle' } },
    { config: older, runtime: { taskId: 'task-old', status: 'success' } },
  ];
  store.setTasks({ tasks, activeRuns: [] } as never);

  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  const barOf = (id: string): StubElement | null => {
    const row = element.querySelectorAll('.task-row').find((item) => item.getAttribute('data-task') === id);
    return row?.querySelector('.progress') ?? null;
  };

  assert.equal(barOf('task-new')?.style.display, 'none', '没跑的任务不该显示进度条');
  assert.equal(barOf('task-old')?.style.display, 'none', '跑完的任务也不该显示进度条');

  // 旧任务重新运行：只有它有进度条，进度只写在它的条上
  store.setTasks({ tasks, activeRuns: [{ taskId: 'task-old', runId: 'r1' }] } as never);
  store.setProgress('task-old', {
    runId: 'r1', taskId: 'task-old', stage: 'detail', stageTitle: '取正文',
    status: 'progress', done: 3, total: 10, message: '', updatedAt: Date.now(),
  } as never);
  view.update((store as unknown as { state: never }).state);
  assert.notEqual(barOf('task-old')?.style.display, 'none', '运行中的任务应显示进度条');
  assert.equal(barOf('task-new')?.style.display, 'none', '别的任务不该跟着出进度条');
  assert.equal(barOf('task-old')?.querySelector('[data-bar="task-old"]')?.style.width, '30%', '运行中进度应显示在这条上');
  assert.equal(barOf('task-new')?.querySelector('[data-bar="task-new"]')?.style.width, '0%', '别的任务不该有残留进度');

  // 运行结束：进度条收起来
  store.setTasks({ tasks, activeRuns: [] } as never);
  view.update((store as unknown as { state: never }).state);
  assert.equal(barOf('task-old')?.style.display, 'none', '跑完后进度条应收起来');

  // 同一个任务再跑一轮：不该先闪一下上一轮的 30%
  store.setTasks({ tasks, activeRuns: [{ taskId: 'task-old', runId: 'r2' }] } as never);
  view.update((store as unknown as { state: never }).state);
  assert.notEqual(barOf('task-old')?.style.display, 'none', '新一轮应显示进度条');
  assert.equal(barOf('task-old')?.querySelector('[data-bar="task-old"]')?.style.width, '0%', '新一轮应从 0 开始，不沿用上一轮进度');

  store.setTasks(taskSnapshot as never);
});

test('任务行：每个阶段标签都显示耗时，收尾不再只显示「0 秒」', () => {
  const stage = (
    id: string,
    title: string,
    elapsedMs: number,
  ): Record<string, unknown> => ({
    runId: 'r1',
    taskId: 'task-1',
    stage: id,
    stageTitle: title,
    status: 'success',
    done: 1,
    total: 1,
    message: '',
    updatedAt: Date.now(),
    elapsedMs,
  });
  const stages = [
    stage('config', '配置', 40),
    stage('list', '清单', 83400),
    stage('detail', '正文', 1520),
    stage('report', '收尾', 4),
  ];
  store.setTasks({
    tasks: [
      {
        config: taskSnapshot.tasks[0]!.config,
        runtime: {
          taskId: 'task-1',
          status: 'success',
          startedAt: 1000,
          finishedAt: 96000,
          message: '完成：11 篇 / 1 卷',
          progress: stages[stages.length - 1],
          stages,
        },
      },
    ],
    activeRuns: [],
  } as never);

  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const row = element.querySelectorAll('.task-row')[0];
  assert.ok(row, '应有任务行');
  const chipTexts = row.querySelectorAll('.stage-chip').map((chip) => chip.textContent);
  const joined = chipTexts.join(' | ');
  assert.match(joined, /配置\s*40ms/, `配置阶段应显示毫秒级耗时，实际：${joined}`);
  assert.match(joined, /清单\s*1m23s/, `清单阶段应显示耗时，实际：${joined}`);
  assert.match(joined, /正文\s*1\.5s/, `正文阶段应显示耗时，实际：${joined}`);
  assert.match(joined, /收尾\s*4ms/, `收尾阶段应显示毫秒而不是 0 秒，实际：${joined}`);

  assert.match(row.textContent ?? '', /总用时\s*1m35s/, '应显示本轮总用时');
  assert.match(row.textContent ?? '', /完成：11 篇/, '跑完后消息应显示运行摘要');
  assert.doesNotMatch(row.textContent ?? '', /耗时 0/, '不应再只显示「收尾耗时 0 秒」');

  store.setTasks(taskSnapshot as never);
});

test('任务行：运行态与普通态共用一行信息，进度和耗时不会新增行', () => {
  store.setTasks({
    tasks: [{ config: taskSnapshot.tasks[0]!.config, runtime: { taskId: 'task-1', status: 'idle' } }],
    activeRuns: [],
  } as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const idleRow = element.querySelectorAll('.task-row')[0];
  assert.ok(idleRow, '应有任务行');
  assert.equal(idleRow.querySelectorAll('.sub').length, 1, '普通态只应有一行辅助信息');
  const idleInfo = idleRow.querySelector('.task-info');
  assert.ok(idleInfo, '普通态应显示信息行');
  assert.match(idleInfo!.textContent ?? '', /www\.zhihu\.com\/people\/demo/, '普通态信息行显示目标链接');
  assert.equal(idleRow.querySelector('.progress')?.style.display, 'none', '普通态不显示进度条');
  assert.doesNotMatch(idleRow.querySelector('.title')?.textContent ?? '', /已运行/, '耗时不应挤进标题行改变高度');

  const startedAt = Date.now() - 65000;
  store.setTasks({
    tasks: [
      {
        config: taskSnapshot.tasks[0]!.config,
        runtime: {
          taskId: 'task-1',
          status: 'running',
          runId: 'r-layout',
          startedAt,
          message: '开始运行',
        },
      },
    ],
    activeRuns: [{ taskId: 'task-1', runId: 'r-layout' }],
  } as never);
  store.setProgress('task-1', {
    runId: 'r-layout', taskId: 'task-1', stage: 'detail', stageTitle: '取正文',
    status: 'progress', done: 1, total: 2,
    message: '正在抓取正文，说明文字再长也只占这一行，不能把任务卡片撑高',
    updatedAt: Date.now(), startedAt,
  } as never);
  view.update((store as unknown as { state: never }).state);

  const runningRow = element.querySelectorAll('.task-row')[0];
  assert.ok(runningRow, '运行中仍应有任务行');
  assert.equal(runningRow.querySelectorAll('.sub').length, 1, '运行态也不能多出一行说明');
  const runningInfo = runningRow.querySelector('.task-info');
  assert.ok(runningInfo, '运行态应复用同一信息行');
  assert.match(runningInfo!.textContent ?? '', /www\.zhihu\.com\/people\/demo/, '运行态仍保留目标链接');
  assert.match(runningInfo!.textContent ?? '', /取正文：正在抓取正文/, '运行信息应显示在同一行');
  assert.match(runningInfo!.textContent ?? '', /已运行\s*1m5s/, '运行耗时并入同一行右侧，不新增高度');
  assert.doesNotMatch(runningRow.querySelector('.title')?.textContent ?? '', /已运行/, '标题行不显示耗时，避免换行撑高卡片');
  assert.notEqual(runningRow.querySelector('.progress')?.style.display, 'none', '运行中显示贴在底边的进度条');

  store.setTasks(taskSnapshot as never);
});

test('任务列表：重启后已完成/已中断与未开始一眼可分，主按钮分别是增量更新与开始', () => {
  const now = Date.now();
  const base = taskSnapshot.tasks[0]!.config;
  const doneConfig = { ...base, id: 'task-done', name: '跑完的书', lastRunAt: now - 60000 };
  const interruptedConfig = { ...base, id: 'task-int', name: '上次跑一半的书', lastRunAt: now - 100000 };
  const freshConfig = { ...base, id: 'task-fresh', name: '没跑过的新书' };
  const doneStages = [
    {
      runId: 'r-done', taskId: 'task-done', stage: 'config', stageTitle: '配置',
      status: 'success', done: 0, total: 0, message: '', updatedAt: now, elapsedMs: 3,
    },
    {
      runId: 'r-done', taskId: 'task-done', stage: 'render', stageTitle: '写 Markdown',
      status: 'success', done: 524, total: 524, message: '', updatedAt: now, elapsedMs: 2900,
    },
  ];
  store.setTasks({
    tasks: [
      {
        config: doneConfig,
        runtime: {
          taskId: 'task-done', status: 'success', runId: 'r-done',
          startedAt: now - 60000, finishedAt: now - 1000,
          message: '完成：524 篇 / 1 卷', stages: doneStages, result: { durationMs: 59000 },
        },
      },
      {
        config: interruptedConfig,
        runtime: {
          taskId: 'task-int', status: 'interrupted', runId: 'r-int',
          startedAt: now - 100000,
          message: '上次运行未完成成书（已缓存 3120 篇），缓存保留，可继续增量更新',
        },
      },
      {
        config: freshConfig,
        runtime: { taskId: 'task-fresh', status: 'idle' },
      },
    ],
    activeRuns: [],
  } as never);

  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  const rowOf = (id: string): StubElement => {
    const row = element.querySelectorAll('.task-row').find((item) => item.getAttribute('data-task') === id);
    assert.ok(row, `应有任务行 ${id}`);
    return row;
  };
  const buttonTexts = (row: StubElement): string[] => row.querySelectorAll('button').map((button) => button.textContent);

  // 卡片头：用分类总数替代干巴巴的「有 N 个任务在运行 / 空闲」
  const summary = element.querySelector('.task-summary');
  assert.ok(summary, '卡片头应有状态总览');
  const summaryText = summary!.textContent ?? '';
  assert.match(summaryText, /已完成\s*1/);
  assert.match(summaryText, /未完成\s*1/);
  assert.match(summaryText, /未开始\s*1/);
  assert.doesNotMatch(element.querySelector('.card-head')?.textContent ?? '', /空闲|有 \d+ 个任务在运行/);

  const doneRow = rowOf('task-done');
  assert.equal(doneRow.querySelector('.chip')?.textContent, '已完成', '跑过的任务应显示已完成而不是未开始');
  assert.match(doneRow.querySelector('.task-info')?.textContent ?? '', /完成：524 篇 \/ 1 卷/);
  assert.match(doneRow.querySelector('.task-info')?.textContent ?? '', /今天 \d\d:\d\d/, '应标出上次跑完的时间');
  assert.match(doneRow.querySelector('.task-info')?.textContent ?? '', /总用时\s*59\.0s/);
  assert.ok(buttonTexts(doneRow).includes('增量更新'), '跑过的任务主按钮应说增量更新');
  assert.ok(!buttonTexts(doneRow).includes('开始'), '跑过的任务不该还写开始');
  assert.notEqual(doneRow.querySelector('.stage-strip')?.style.display, 'none', '有阶段快照的任务保留各阶段耗时');

  const intRow = rowOf('task-int');
  assert.equal(intRow.querySelector('.chip')?.textContent, '已中断');
  assert.match(intRow.querySelector('.task-info')?.textContent ?? '', /已缓存 3120 篇/);
  assert.match(intRow.querySelector('.task-info')?.textContent ?? '', /缓存保留/);
  assert.ok(buttonTexts(intRow).includes('增量更新'), '中断的任务缓存还在，再跑是增量继续');
  assert.equal(intRow.querySelector('.stage-strip')?.style.display, 'none', '没有阶段快照的老任务不显示一排灰色未开始');

  const freshRow = rowOf('task-fresh');
  assert.equal(freshRow.querySelector('.chip')?.textContent, '未开始');
  assert.ok(buttonTexts(freshRow).includes('开始'), '真正没跑过的任务主按钮才是开始');
  assert.ok(!buttonTexts(freshRow).includes('增量更新'));
  assert.equal(freshRow.querySelector('.stage-strip')?.style.display, 'none', '没跑过的任务不占一排阶段标签');

  // 极快失败时 SSE 可能只推到终态（前后 activeRuns 都为空）：总览数字也必须跟着刷新
  store.setTasks({
    tasks: [{
      config: doneConfig,
      runtime: { taskId: 'task-done', status: 'failure', message: 'HTTP 403：被风控拦截' },
    }],
    activeRuns: [],
  } as never);
  view.update((store as unknown as { state: never }).state);
  assert.match(element.querySelector('.task-summary')?.textContent ?? '', /失败\s*1/);
  const failedRow = rowOf('task-done');
  assert.equal(failedRow.querySelector('.chip')?.textContent, '失败');
  assert.match(failedRow.querySelector('.task-info')?.textContent ?? '', /失败：HTTP 403/);
  assert.ok(buttonTexts(failedRow).includes('增量更新'), '失败过的任务再跑仍沿用缓存（增量更新）');

  store.setTasks(taskSnapshot as never);
});

test('任务视图：任务行有「打开目录」，点了会请服务端打开该任务的产物目录', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const openButton = element
    .querySelectorAll('.task-row button')
    .find((button) => button.textContent === '打开目录');
  assert.ok(openButton, '每个任务行都应有「打开目录」按钮');

  requested.length = 0;
  const toastsBefore = toasts.length;
  openButton.fire('click');
  await sleep(30);

  assert.ok(
    requested.includes('POST /api/tasks/task-1/open'),
    `点「打开目录」应调用任务的打开接口，实际请求：${requested.join(' / ')}`,
  );
  // 目录由服务端解析，界面只把结果显示出来（别自己拼 output/<昵称>）
  assert.match(toasts[toasts.length - 1] ?? '', /C:\/data\/output\/示例作者/, '应提示实际打开的目录');
  assert.ok(toasts.length > toastsBefore);

  store.setTasks(taskSnapshot as never);
});

test('任务视图：识别/保存不会把「抓取与产出」的开关全部勾上', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  element.querySelectorAll('button').find((button) => button.textContent === '编辑')!.fire('click');
  await sleep(5);
  const panel = element.querySelector('[data-drawer="panel"]') as StubElement;

  // 关键契约：识别**不改动**这些开关。这里不假设默认值（快照里 withComments/incremental 本来是开的），
  // 只要求「识别前后勾选状态完全一致」——这才是不把开关误勾上的判据。
  // （用识别而不是保存来验证：保存成功会收起抽屉，那时已经无从检查表单。）
  const checkedState = (root: StubElement): boolean[] =>
    root
      .querySelectorAll('.switch')
      .map((node) => node.querySelector('input')?.getAttribute('checked') !== null);
  const before = checkedState(panel);
  assert.ok(before.length >= 6, '应有多个开关');

  panel.querySelectorAll('button').find((button) => button.textContent === '识别链接')!.fire('click');
  await sleep(50);

  const panelAfter = element.querySelector('[data-drawer="panel"]') as StubElement;
  assert.ok(panelAfter, '识别后抽屉应仍打开');
  const after = checkedState(panelAfter);
  assert.deepEqual(after, before, `识别不该改动「抓取与产出」的开关，改前 ${JSON.stringify(before)}、改后 ${JSON.stringify(after)}`);

  store.setTasks(taskSnapshot as never);
});

test('任务视图：没识别过就点保存，会先识别再保存（任务名不为空）', async () => {
  const unnamed = { ...taskSnapshot.tasks[0]!.config, name: '', authorName: '' };
  store.setTasks({ tasks: [{ config: unnamed, runtime: taskSnapshot.tasks[0]!.runtime }], activeRuns: [] } as never);

  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  element.querySelectorAll('button').find((button) => button.textContent === '编辑')!.fire('click');
  await sleep(5);
  const panel = element.querySelector('[data-drawer="panel"]') as StubElement;

  posted.length = 0;
  panel.querySelectorAll('button').find((button) => button.textContent === '保存')!.fire('click');
  await sleep(80);

  assert.ok(
    posted.some((entry) => /\/recognize$/.test(entry.key)),
    '没识别过就保存时应先调用识别',
  );
  const saved = posted.filter((entry) => entry.key === 'POST /api/tasks').pop();
  assert.ok(saved, '识别后应完成保存');
  assert.equal((saved?.body as Record<string, unknown>).name, 'Solana的文集', '保存的任务不应是空书名');

  store.setTasks(taskSnapshot as never);
});

test('任务视图：识别失败保持抽屉打开，并在抽屉里与提示条上说明原因', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  // 让识别失败
  const globalAny = globalThis as unknown as Record<string, unknown>;
  const original = globalAny.fetch;
  globalAny.fetch = async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({ ok: false, error: { code: 'ENGINE_TIMEOUT', message: '引擎超时' } }),
      text: async () => '',
    }) as unknown as Response;

  try {
    element.querySelectorAll('button').find((button) => button.textContent === '编辑')!.fire('click');
    await sleep(5);
    const panel = element.querySelector('[data-drawer="panel"]') as StubElement;
    const before = toasts.length;
    panel.querySelectorAll('button').find((button) => button.textContent === '识别链接')!.fire('click');
    await sleep(50);

    assert.ok(element.querySelectorAll('[data-drawer="panel"]').length > 0, '识别失败时抽屉应保持打开');
    assert.ok(toasts.length > before, '识别失败应有提示');
    assert.match(toasts[toasts.length - 1] ?? '', /识别失败/);

    const bar = panel.querySelector('[data-recognition]');
    assert.equal(bar?.getAttribute('data-recognition'), 'error', '抽屉里应显示识别失败');
    assert.match(bar?.textContent ?? '', /识别失败/);
  } finally {
    globalAny.fetch = original;
    store.setTasks(taskSnapshot as never);
  }
});

test('任务视图：点遮罩不关闭抽屉（避免误触丢掉正在填的内容）', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  element.querySelectorAll('button').find((button) => button.textContent === '编辑')!.fire('click');
  await sleep(5);
  const overlay = element.querySelector('[data-drawer="overlay"]') as StubElement;
  assert.ok(overlay, '应有遮罩');

  overlay.fire('mousedown');
  await sleep(5);
  assert.ok(element.querySelector('[data-drawer="panel"]'), '点遮罩后抽屉应仍打开');

  // 「×」是显式关闭：没有未保存修改时直接关
  const panel = element.querySelector('[data-drawer="panel"]') as StubElement;
  panel.querySelectorAll('button').find((button) => button.textContent === '×')!.fire('click');
  await sleep(5);
  assert.equal(element.querySelectorAll('[data-drawer="panel"]').length, 0, '点 × 应关闭抽屉');

  store.setTasks(taskSnapshot as never);
});

test('任务视图：有未保存修改时点「取消」会先确认，选“取消”则留在抽屉里', async () => {
  store.setTasks(taskSnapshot as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  element.querySelectorAll('button').find((button) => button.textContent === '编辑')!.fire('click');
  await sleep(5);
  let panel = element.querySelector('[data-drawer="panel"]') as StubElement;

  // 改一处 → 变成「有未保存修改」
  const targetInput = panel.querySelector('[data-field="target"]')!;
  (targetInput as unknown as { value: string }).value = 'https://www.zhihu.com/people/changed';
  targetInput.fire('input');

  const globalAny = globalThis as unknown as Record<string, unknown>;
  const originalConfirm = globalAny.confirm;
  let asked = 0;
  globalAny.confirm = () => {
    asked += 1;
    return false; // 用户选择「不放弃」
  };

  try {
    panel.querySelectorAll('button').find((button) => button.textContent === '取消')!.fire('click');
    await sleep(5);
    assert.equal(asked, 1, '有未保存修改时应弹一次确认');
    assert.ok(element.querySelector('[data-drawer="panel"]'), '选择不放弃时抽屉应仍在');

    // 用户确认放弃后才真正关闭
    globalAny.confirm = () => {
      asked += 1;
      return true;
    };
    panel = element.querySelector('[data-drawer="panel"]') as StubElement;
    panel.querySelectorAll('button').find((button) => button.textContent === '取消')!.fire('click');
    await sleep(5);
    assert.equal(element.querySelectorAll('[data-drawer="panel"]').length, 0, '确认放弃后应关闭');
  } finally {
    globalAny.confirm = originalConfirm;
    store.setTasks(taskSnapshot as never);
  }
});

test('日志视图：控制台渲染 + 过滤 + 清空', async () => {
  const view = views.logs.mountLogsView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  await sleep(20);

  assert.ok(element.querySelector('.log-viewport'), '应有日志视口');
  assert.ok(element.querySelector('.log-toolbar'), '应有工具栏');
  assert.equal(element.querySelectorAll('.log-row').length, 3);

  // 日志只给用户看「发生了什么」；导出诊断是 agent 排错时自己找日志的事，
  // 不该让用户多点一步、也不该把「日志」这个技术概念摆给他。
  const toolbarLabels = element.querySelectorAll('.log-toolbar button').map((button) => button.textContent);
  assert.ok(
    !toolbarLabels.some((label) => label.includes('诊断')),
    `日志工具栏不该有诊断导出，实际：${toolbarLabels.join(' / ')}`,
  );

  // 过滤到 error：只剩 1 行（视图是被动渲染，这里手动推一次状态）
  store.setFilter({ minLevel: 'error' } as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(5);
  assert.equal(element.querySelectorAll('.log-row').length, 1);

  store.setFilter({ minLevel: 'info' } as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(5);

  const clearButton = element.querySelectorAll('button').find((button) => button.textContent === '清空显示');
  assert.ok(clearButton);
  clearButton?.fire('click');
  await sleep(10);

  // 运行中：阶段标签要带每个节点的耗时（数据来自 store.stages，不是只有当前那一条）
  store.setTasks({ tasks: taskSnapshot.tasks, activeRuns: [{ taskId: 'task-1', runId: 'r1' }] } as never);
  store.setProgress(
    'task-1',
    {
      runId: 'r1',
      taskId: 'task-1',
      stage: 'detail',
      stageTitle: '正文',
      status: 'success',
      done: 1,
      total: 1,
      message: '',
      updatedAt: Date.now(),
      elapsedMs: 1520,
    } as never,
    [
      {
        runId: 'r1',
        taskId: 'task-1',
        stage: 'list',
        stageTitle: '清单',
        status: 'success',
        done: 1,
        total: 1,
        message: '',
        updatedAt: Date.now(),
        elapsedMs: 83400,
      },
      {
        runId: 'r1',
        taskId: 'task-1',
        stage: 'detail',
        stageTitle: '正文',
        status: 'success',
        done: 1,
        total: 1,
        message: '',
        updatedAt: Date.now(),
        elapsedMs: 1520,
      },
    ] as never,
  );
  view.update((store as unknown as { state: never }).state);
  await sleep(5);
  const stageTexts = element.querySelectorAll('.stage-chip').map((chip) => chip.textContent).join(' | ');
  assert.match(stageTexts, /清单\s*1m23s/, `日志页阶段标签应显示耗时，实际：${stageTexts}`);
  assert.match(stageTexts, /正文\s*1\.5s/, `日志页阶段标签应显示耗时，实际：${stageTexts}`);

  store.setTasks(taskSnapshot as never);
  void toasts;
});

test('日志控制台：追加大量日志只渲染可见窗口', () => {
  const console = new views.logconsole.LogConsole(
    { minLevel: 'debug', source: '', text: '', taskId: '', followCurrent: false },
    {
      onClear: () => undefined,
      onOpenOutputDir: () => undefined,
      onFilterChange: () => undefined,
    },
  );
  const element = asElement(console.root);
  const viewport = element.querySelector('.log-viewport') as StubElement;
  viewport.clientHeight = 440;
  const entries = Array.from({ length: 2000 }, (_, index) => ({
    seq: index + 1,
    at: Date.now(),
    level: 'info' as const,
    source: 'pipeline',
    msg: `第 ${index + 1} 条日志内容`,
  }));
  console.setEntries(entries);
  const rendered = element.querySelectorAll('.log-row').length;
  assert.ok(rendered > 0, '应该有行被渲染');
  assert.ok(rendered < 80, `只应渲染可见窗口，实际 ${rendered} 行`);
});

test('日志控制台：详情能收起，点同一行也能收起', () => {
  const console = new views.logconsole.LogConsole(
    { minLevel: 'debug', source: '', text: '', taskId: '', followCurrent: false },
    {
      onClear: () => undefined,
      onOpenOutputDir: () => undefined,
      onFilterChange: () => undefined,
    },
  );
  console.attachSelection();
  const element = asElement(console.root);
  const viewport = element.querySelector('.log-viewport') as StubElement;
  viewport.clientHeight = 440;
  console.setEntries([
    { seq: 1, at: Date.now(), level: 'info', source: 'pipeline', msg: '第一条' },
    { seq: 2, at: Date.now(), level: 'warn', source: 'host', msg: '第二条' },
  ]);

  const row = element.querySelectorAll('.log-row')[0] as StubElement;
  const clickHandlers = (viewport as unknown as { listeners: Map<string, Array<(event: unknown) => void>> })
    .listeners.get('click') ?? [];
  const clickRow = (): void => {
    for (const handler of clickHandlers) handler({ target: row, type: 'click' });
  };
  const detail = (): StubElement => element.querySelector('.log-detail') as StubElement;
  const currentRow = (): StubElement => element.querySelectorAll('.log-row')[0] as StubElement;

  clickRow();
  assert.equal(detail().classList.contains('hidden'), false, '点日志行应展开详情');
  assert.ok(currentRow().classList.contains('selected'), '选中的行应高亮');
  const close = detail().querySelector('button');
  assert.equal(close?.textContent, '收起', '详情里应有看得见的收起按钮');
  close?.fire('click');
  assert.equal(detail().classList.contains('hidden'), true, '点「收起」应收起详情');
  assert.ok(!currentRow().classList.contains('selected'), '收起后不该还留着选中高亮');

  clickRow();
  assert.equal(detail().classList.contains('hidden'), false, '再点该行应重新展开');
  clickRow();
  assert.equal(detail().classList.contains('hidden'), true, '点同一行应收起，不用非得找按钮');
  assert.ok(!currentRow().classList.contains('selected'), '收起后选中态应清掉');
});

test('数据视图：概览 + 列表 + 详情', async () => {
  const view = views.data.mountDataView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  await sleep(40);
  assert.ok(element.querySelector('.split'), '应有两栏布局');
  assert.ok(element.querySelector('table'), '应有内容表格');
  const row = element.querySelectorAll('tbody tr')[0];
  assert.ok(row, '应有数据行');
  row.fire('click');
  await sleep(20);
});

test('数据视图：失败项只提示与筛选，补抓统一走任务页的增量更新', async () => {
  const view = views.data.mountDataView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  await sleep(40);

  const buttons = element.querySelectorAll('button').map((button) => button.textContent ?? '');
  assert.ok(!buttons.includes('补抓失败项'), '数据浏览页不该另起一个补抓按钮打断操作动线');
  assert.ok(buttons.some((text) => text.includes('仅看失败')), '仍应能筛出失败项查看');
  const chips = element.querySelectorAll('.chip').map((chip) => chip.textContent ?? '');
  assert.ok(chips.some((text) => text.includes('正文失败 2') && text.includes('增量更新')), '失败提示应指引用增量更新补抓');
});

test('数据视图：分类编辑能切回内容列表，且能选每页条数', async () => {
  const view = views.data.mountDataView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  await sleep(40);

  const findButton = (label: string): StubElement | undefined =>
    element.querySelectorAll('button').find((button) => button.textContent === label);

  findButton('分类编辑')?.fire('click');
  await sleep(20);
  assert.ok(element.querySelector('textarea'), '分类编辑应显示分类表');
  assert.ok(!element.querySelector('table'), '分类编辑时不该还留着内容列表');

  findButton('内容列表')?.fire('click');
  await sleep(20);
  assert.ok(element.querySelector('table'), '切回内容列表应重新出现表格');
  assert.ok(!element.querySelector('textarea'), '不该还留着分类编辑的输入框');

  const pageSizeSelect = element
    .querySelectorAll('select')
    .find((select) => asElement(select).querySelectorAll('option').some((option) => option.textContent === '120 条/页'));
  assert.ok(pageSizeSelect, '内容列表应有「每页多少条」');
  requestedUrls.length = 0;
  const select = asElement(pageSizeSelect);
  (select as unknown as { value: string }).value = '120';
  const handlers = (select as unknown as { listeners: Map<string, Array<(event: unknown) => void>> })
    .listeners.get('change') ?? [];
  for (const handler of handlers) handler({ type: 'change', target: pageSizeSelect });
  await sleep(30);
  assert.ok(
    requestedUrls.some((url) => url.includes('pageSize=120')),
    `改每页条数应真的传给接口，实际：${requestedUrls.join(' / ')}`,
  );
});

test('输出视图与设置视图能挂载', async () => {
  const outputs = views.outputs.mountOutputsView(ctx as never);
  outputs.update((store as unknown as { state: never }).state);
  await sleep(20);
  assert.ok(asElement(outputs.root).querySelectorAll('.card').length >= 2);

  const settings = views.settings.mountSettingsView(ctx as never);
  settings.update((store as unknown as { state: never }).state);
  await sleep(20);
  const settingsRoot = asElement(settings.root);
  assert.ok(settingsRoot.classList.contains('view-scroll'), '设置页仍由整页滚动容器承载，滚动条留在页面最右侧');
  assert.ok(settingsRoot.classList.contains('view-settings'), '设置页应有独立作用域类，宽度调整不波及其它页面');
  assert.ok(settingsRoot.querySelectorAll('.card').length >= 3);
  const settingsCards = settingsRoot.children.filter(
    (child): child is StubElement => child instanceof StubElement && child.classList.contains('card'),
  );
  assert.deepEqual(
    settingsCards.map((card) => card.querySelector('h2')?.textContent),
    ['抓取引擎', '常用设置', '关于与诊断'],
    '三张卡片应直接挂在设置页滚动容器下，宽度规则才能全部命中且不压到外层',
  );
  assert.ok(settingsRoot.querySelectorAll('button').some((button) => button.textContent.includes('登录知乎')));
});

test('设置页：只留用户要用的设置，排错按钮直接可见', async () => {
  const view = views.settings.mountSettingsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(20);
  const root = asElement(view.root);

  // 1) 引擎与各自的登录入口排在最前，普通设置都在它之后
  const cardTitles = root
    .querySelectorAll('.card')
    .map((card) => asElement(card).querySelectorAll('h2').map((h2) => asElement(h2).textContent)[0] ?? '')
    .filter(Boolean);
  assert.ok(cardTitles.length >= 2, '设置页应有多张卡片');
  assert.ok(
    cardTitles[0].includes('抓取引擎'),
    `第一张卡应是抓取引擎（登录与自检随引擎卡片提供），实际顺序：${cardTitles.join(' → ')}`,
  );
  assert.ok(
    root.querySelectorAll('button').some((button) => button.textContent.includes('登录')),
    '引擎卡片里应提供登录入口',
  );

  // 2) 技术词和「一般不用改」的项都不该再露出来：用户不是程序员，看到只会犹豫
  const allText = root.querySelectorAll('.card').map((card) => asElement(card).textContent).join(' ');
  for (const jargon of ['Cookie', 'F12', 'z_c0', 'd_c0']) {
    assert.ok(!allText.includes(jargon), `设置页不该出现技术词「${jargon}」，实际：${allText.slice(0, 200)}`);
  }
  for (const advanced of [
    'Python 路径',
    '浏览器路径',
    '浏览器端口',
    '请求间隔',
    '正文并发',
    '图片并发',
    '签名器命令',
    '进阶设置',
    '高级选项',
    '进阶信息',
  ]) {
    assert.ok(!allText.includes(advanced), `不该展示「${advanced}」，实际：${allText.slice(0, 240)}`);
  }
  assert.equal(root.querySelectorAll('details').length, 0, '设置页不该还有折叠区');

  // 3) 排错入口要常显，不能藏起来让用户找
  const labels = root.querySelectorAll('button').map((button) => button.textContent);
  assert.ok(labels.includes('检查登录状态'), '「检查登录状态」应直接可见');
  assert.ok(labels.includes('运行自检'), '「运行自检」应直接可见');
  assert.ok(allText.includes('作品目录'), '应保留「作品目录」这个用户真会改的设置');
  assert.ok(allText.includes('界面主题'), '应保留「界面主题」');
});

test('设置页：不向用户展示演示引擎（demo-offline 只给测试用）', async () => {
  const view = views.settings.mountSettingsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(20);
  const root = asElement(view.root);

  // 演示引擎是测试夹具：摆给用户看只会让他困惑「我该选哪个」
  const allText = root.querySelectorAll('.card').map((card) => asElement(card).textContent).join(' ');
  assert.ok(!allText.includes('demo-offline'), `设置页不该出现 demo-offline，实际：${allText.slice(0, 240)}`);
  assert.ok(!allText.includes('离线演示'), `设置页不该出现「离线演示」，实际：${allText.slice(0, 240)}`);

  // 标题不再带数量：只有一个引擎时「（1）」没有信息量（用户 2026-12-14 提出）
  const packTitle = root
    .querySelectorAll('h2')
    .map((h2) => asElement(h2).textContent)
    .find((text) => text.includes('抓取引擎'));
  assert.ok(packTitle, '应有一张抓取引擎卡片');
  assert.equal(packTitle, '抓取引擎', `标题应只写「抓取引擎」，实际：${packTitle}`);
  assert.ok(!/（\d+）/.test(packTitle), `标题不该带数量，实际：${packTitle}`);

  // 引擎的名字要说人话：中文名在前，内部标识不上首屏
  const visibleCount = root
    .querySelectorAll('.card')
    .filter((card) => asElement(card).textContent.includes('知乎文集抓取'))
    .length;
  assert.ok(visibleCount >= 1, '应展示「知乎文集抓取」这个中文引擎名');

  // 首屏 = 折叠区之外（目录、运行环境这些收在折叠区里，不算）
  const firstScreenParts: string[] = [];
  const walkFirstScreen = (node: unknown): void => {
    const element = node as { tagName?: string; children?: unknown[]; textContent?: string };
    if (element.tagName === 'DETAILS') return;
    if (element.children?.length) {
      for (const child of element.children) walkFirstScreen(child);
      return;
    }
    if (element.textContent) firstScreenParts.push(element.textContent);
  };
  walkFirstScreen(root);
  const firstScreenText = firstScreenParts.join(' ');
  for (const raw of ['zhihu-spyder', 'author_answers', 'browser_login', 'auth_status', 'HTTP']) {
    assert.ok(!firstScreenText.includes(raw), `首屏不该出现内部标识「${raw}」`);
  }
});

test('设置页：关于卡只留必要信息，不引导用户导出日志', async () => {
  const view = views.settings.mountSettingsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(20);
  const root = asElement(view.root);

  const aboutCard = root
    .querySelectorAll('.card')
    .find((card) => asElement(card).textContent.includes('关于与诊断'));
  assert.ok(aboutCard, '应有关于卡');
  const text = asElement(aboutCard).textContent;

  // 排错时日志由 agent 自己找，不需要教用户导出
  assert.ok(!text.includes('导出诊断'), `关于卡不该出现「导出诊断」，实际：${text.slice(0, 200)}`);
  // 版本信息对用户有用（报问题时能说清版本），保留
  assert.ok(text.includes('版本'), `关于卡应保留版本号，实际：${text.slice(0, 200)}`);
});

test('设置页：改主题立刻生效，不必先保存', async () => {
  const view = views.settings.mountSettingsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(20);
  const root = asElement(view.root);

  const themeSelect = root.querySelectorAll('select').find((select) => {
    const options = asElement(select).querySelectorAll('option').map((option) => asElement(option).textContent);
    return options.some((label) => label.includes('深色'));
  });
  assert.ok(themeSelect, '设置页应有主题下拉框');

  const element = asElement(themeSelect);
  // DOM stub 不提供事件派发：直接调用它记录下来的 change 监听器
  (element as unknown as { value: string }).value = 'dark';
  const listeners = (element as unknown as { listeners: Map<string, Array<(event: unknown) => void>> }).listeners;
  for (const handler of listeners.get('change') ?? []) handler({ type: 'change', target: element });
  await sleep(10);

  assert.equal(
    (globalThis.document as unknown as { documentElement: { dataset: Record<string, string> } }).documentElement.dataset.theme,
    'dark',
    '选了深色应立即应用到页面，而不是等用户点保存',
  );
});

test('设置页：改主题要顺手保存，切走页签再回来还是这个主题', async () => {
  const view = views.settings.mountSettingsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(20);
  const root = asElement(view.root);

  const themeSelect = root.querySelectorAll('select').find((select) => {
    const options = asElement(select).querySelectorAll('option').map((option) => asElement(option).textContent);
    return options.some((label) => label.includes('深色'));
  });
  assert.ok(themeSelect, '设置页应有主题下拉框');

  const element = asElement(themeSelect);
  (element as unknown as { value: string }).value = 'dark';
  const listeners = (element as unknown as { listeners: Map<string, Array<(event: unknown) => void>> }).listeners;
  posted.length = 0;
  for (const handler of listeners.get('change') ?? []) handler({ type: 'change', target: element });
  await sleep(60);

  const saved = posted.filter((entry) => entry.key === 'POST /api/settings').pop();
  assert.ok(
    saved,
    `改主题必须顺手保存：否则切到别的页签再回来，会按服务端旧设置重画成浅色（已发请求：${posted
      .map((entry) => entry.key)
      .join(' / ')}）`,
  );
  assert.equal(
    (saved.body as { theme?: string }).theme,
    'dark',
    '保存的主题必须就是刚选的那个，否则刷新回来又变浅色',
  );
});

test('设置页：图片档位不是推荐值时要说明原因（旧版本残留）', async () => {
  const view = views.settings.mountSettingsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(20);
  const root = asElement(view.root);

  const imageSelect = root.querySelectorAll('select').find((select) =>
    asElement(select).querySelectorAll('option').some((option) => asElement(option).textContent.includes('原图')),
  );
  assert.ok(imageSelect, '设置页应有图片档位下拉框');
  const options = asElement(imageSelect).querySelectorAll('option').map((option) => asElement(option).textContent);
  assert.deepEqual(options, ['原图（默认）', '高清', '无图'], '选项应把「原图」放在第一项，明确它是推荐值');
});

test('输出历史：产物入口只留「打开目录」（不再有重复的「打开 EPUB 所在目录」）', async () => {
  const view = views.outputs.mountOutputsView(ctx as never);
  const element = asElement(view.root);
  view.update((store as unknown as { state: never }).state);
  await sleep(40);

  const labels = element.querySelectorAll('button').map((button) => button.textContent);
  assert.ok(labels.includes('打开目录'), `应有「打开目录」按钮，实际：${labels.join(' / ')}`);
  // 这条记录本身带 epub，所以旧代码一定会渲染出两个按钮；现在只该有一个
  assert.ok(
    !labels.some((label) => /EPUB/i.test(label)),
    `产物入口不该再出现 EPUB 目录按钮，实际：${labels.join(' / ')}`,
  );

  // 点「输出历史」那一条的「打开目录」：打开的是这条记录的产物目录（不是书库那本）
  const historyCard = element.querySelectorAll('.card')[1];
  assert.ok(historyCard, '应有输出历史卡片');
  requested.length = 0;
  historyCard.querySelectorAll('button').find((button) => button.textContent === '打开目录')!.fire('click');
  await sleep(20);
  assert.ok(requested.includes('POST /api/open'), `应调用打开路径接口，实际：${requested.join(' / ')}`);
  const opened = posted.filter((entry) => entry.key === 'POST /api/open').pop();
  assert.equal((opened?.body as { targetPath?: string })?.targetPath, 'C:/data/output/示例作者');
});

test('API 客户端：成功与失败分支', async () => {
  const data = await views.api.api.info();
  assert.equal((data as { version: string }).version, '1.0.0');
  await assert.rejects(
    () => views.api.api.selftest(),
    (error: unknown) => (error as Error).name === 'ApiError',
  );
});

// ---------------------------------------------------------------- 多任务同时运行
function multiTask(id: string, name: string) {
  return {
    config: {
      ...(taskSnapshot.tasks[0]!.config as Record<string, unknown>),
      id,
      name,
      target: `https://www.zhihu.com/people/${id}`,
    },
    runtime: { taskId: id, status: 'running' },
  };
}

function multiProgress(taskId: string, runId: string, done: number) {
  return {
    runId, taskId, stage: 'detail', stageTitle: '取正文', status: 'progress',
    done, total: 10, message: `抓取中 ${done}`, updatedAt: Date.now(),
  };
}

test('store：两个任务可同时处于运行态，进度互不覆盖', () => {
  const s = store as unknown as {
    setTasks: (snapshot: unknown) => void;
    setProgress: (taskId: string, progress: unknown) => void;
    isRunning: (taskId: string) => boolean;
    state: { progress: Map<string, { done: number }> };
  };
  const tasks = [multiTask('task-a', '作者 A'), multiTask('task-b', '作者 B')];
  store.setTasks({ tasks, activeRuns: [
    { taskId: 'task-a', runId: 'run-a1' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] } as never);
  assert.equal(s.isRunning('task-a'), true);
  assert.equal(s.isRunning('task-b'), true);

  s.setProgress('task-a', multiProgress('task-a', 'run-a1', 3));
  s.setProgress('task-b', multiProgress('task-b', 'run-b1', 7));
  assert.equal(s.state.progress.get('task-a')?.done, 3);
  assert.equal(s.state.progress.get('task-b')?.done, 7);

  // A 进入新一轮，只清 A 的旧进度，B 不受影响
  s.setTasks({ tasks, activeRuns: [
    { taskId: 'task-a', runId: 'run-a2' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] });
  assert.equal(s.state.progress.get('task-a'), undefined, 'A 新一轮应从 0 开始');
  assert.equal(s.state.progress.get('task-b')?.done, 7, 'B 的进度不应被 A 的新一轮清掉');
  store.setTasks(taskSnapshot as never);
});

test('任务页：两行同时显示运行中进度，卡片头总览显示运行中 2', () => {
  const tasks = [multiTask('task-a', '作者 A'), multiTask('task-b', '作者 B')];
  store.setTasks({ tasks, activeRuns: [
    { taskId: 'task-a', runId: 'run-a1' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] } as never);
  store.setProgress('task-a', multiProgress('task-a', 'run-a1', 3) as never);
  store.setProgress('task-b', multiProgress('task-b', 'run-b1', 7) as never);

  const view = views.tasks.mountTasksView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  const root = asElement(view.root);
  const headText = root.querySelector('.card-head')?.textContent ?? '';
  assert.match(headText, /运行中\s*2/, `卡片头应显示运行中数量，实际：${headText}`);
  assert.doesNotMatch(headText, /有 2 个任务在运行/);
  const rows = root.querySelectorAll('.task-row');
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.notEqual(row.querySelector('.progress')?.style.display, 'none', '两行都应显示进度条');
    assert.match(row.querySelector('.chip')?.textContent ?? '', /运行中/);
  }
  assert.equal(root.querySelector('[data-bar="task-a"]')?.style.width, '30%');
  assert.equal(root.querySelector('[data-bar="task-b"]')?.style.width, '70%');
  view.destroy?.();
  store.setTasks(taskSnapshot as never);
});

test('设置页：每个引擎展示自带图标，登录按钮文案随当前引擎变化', async () => {
  const baseInfo = info as unknown as { settings: { activePackId?: string }; packs: Array<Record<string, unknown>> };
  const originalActive = baseInfo.settings.activePackId;
  try {
    baseInfo.settings.activePackId = 'zhihu-spyder';
    const zhihuView = views.settings.mountSettingsView(ctx as never);
    zhihuView.update((store as unknown as { state: never }).state);
    await sleep(20);
    const zhihuRoot = asElement(zhihuView.root);
    const icons = zhihuRoot.querySelectorAll('.pack-icon');
    assert.equal(icons.length, 1, '每个可见引擎都应有一个图标位（演示包不展示）');
    assert.equal(icons[0]?.getAttribute('src'), 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=');
    assert.ok(
      zhihuRoot.querySelectorAll('button').some((button) => button.textContent.includes('登录知乎')),
      '当前引擎声明了 loginLabel 时，登录按钮应显示对应文案',
    );

    const zhihuPack = baseInfo.packs.find((pack) => pack.id === 'zhihu-spyder');
    const savedLabel = zhihuPack?.loginLabel;
    try {
      delete zhihuPack?.loginLabel;
      const genericView = views.settings.mountSettingsView(ctx as never);
      genericView.update((store as unknown as { state: never }).state);
      await sleep(20);
      assert.ok(
        asElement(genericView.root).querySelectorAll('button').some((button) => button.textContent.includes('登录当前引擎')),
        '引擎没有 loginLabel 时，登录按钮应回落到通用文案',
      );
    } finally {
      if (savedLabel !== undefined && zhihuPack) zhihuPack.loginLabel = savedLabel;
    }
  } finally {
    baseInfo.settings.activePackId = originalActive;
  }
});

test('日志页：来源下拉按已发现引擎动态生成，不写死单个站点', async () => {
  const console = new views.logconsole.LogConsole(
    { minLevel: 'info', source: '', text: '', taskId: '', followCurrent: false } as never,
    { onClear: () => undefined, onOpenOutputDir: () => undefined, onFilterChange: () => undefined },
  );
  console.setEnginePacks(info.packs as never);
  const options = asElement(console.root).querySelectorAll('option');
  const values = options.map((option) => option.getAttribute('value'));
  assert.ok(values.includes('engine:zhihu-spyder'), '应列出知乎引擎日志来源');
  assert.ok(values.includes('engine'), '应保留全部引擎聚合项');
  assert.ok(!asElement(console.root).textContent?.includes('engine:zhihu-spyder'), '选项标题不应写成引擎 id');
});

test('任务页：卡片头标签可筛选，运行中始终置顶，点「全部」或再点一次恢复', () => {
  const base = taskSnapshot.tasks[0]!.config;
  const tasks = [
    { config: { ...base, id: 'done-1', name: '已完成一' }, runtime: { taskId: 'done-1', status: 'success' } },
    { config: { ...base, id: 'failed', name: '失败的书' }, runtime: { taskId: 'failed', status: 'failure' } },
    { config: { ...base, id: 'running', name: '正在跑的书' }, runtime: { taskId: 'running', status: 'idle' } },
    { config: { ...base, id: 'done-2', name: '已完成二' }, runtime: { taskId: 'done-2', status: 'success' } },
  ];
  const activeRuns = [{ taskId: 'running', runId: 'r-run' }];
  store.setTasks({ tasks, activeRuns } as never);
  const view = views.tasks.mountTasksView(ctx as never);
  const root = asElement(view.root);
  view.update((store as unknown as { state: never }).state);

  const chips = (): StubElement[] => root.querySelectorAll('.task-summary button[data-filter]');
  const chipOf = (key: string): StubElement => {
    const chip = chips().find((item) => item.getAttribute('data-filter') === key);
    assert.ok(chip, `应有筛选标签 ${key}`);
    return chip;
  };
  const rowIds = (): Array<string | null> =>
    root.querySelectorAll('.task-row').map((row) => row.getAttribute('data-task'));

  assert.deepEqual(chips().map((chip) => chip.getAttribute('data-filter')), ['all', 'running', 'success', 'failure']);
  assert.equal(chipOf('all').textContent, '全部 4');
  assert.equal(chipOf('all').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rowIds(), ['running', 'done-1', 'failed', 'done-2']);

  chipOf('failure').fire('click');
  assert.equal(chipOf('failure').getAttribute('aria-pressed'), 'true');
  assert.equal(chipOf('all').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(rowIds(), ['running', 'failed'], '筛选失败时运行中任务仍置顶可见');
  assert.equal(root.querySelector('.filter-count')?.textContent, '显示 2 / 4');

  store.setTasks({
    tasks: [...tasks, { config: { ...base, id: 'done-3', name: '已完成三' }, runtime: { taskId: 'done-3', status: 'success' } }],
    activeRuns,
  } as never);
  view.update((store as unknown as { state: never }).state);
  assert.deepEqual(rowIds(), ['running', 'failed'], '数据刷新不应悄悄清掉筛选');
  assert.equal(root.querySelector('.filter-count')?.textContent, '显示 2 / 5');

  chipOf('failure').fire('click');
  assert.equal(chipOf('all').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rowIds(), ['running', 'done-1', 'failed', 'done-2', 'done-3']);
  assert.equal(root.querySelector('.filter-count'), null);

  chipOf('success').fire('click');
  assert.deepEqual(rowIds(), ['running', 'done-1', 'done-2', 'done-3']);
  chipOf('all').fire('click');
  assert.equal(chipOf('all').getAttribute('aria-pressed'), 'true');

  chipOf('success').fire('click');
  store.setTasks({ tasks: [tasks[2]!], activeRuns } as never);
  view.update((store as unknown as { state: never }).state);
  assert.equal(chipOf('all').getAttribute('aria-pressed'), 'true', '选中的分类不再有任务时自动回到全部');
  assert.deepEqual(rowIds(), ['running']);

  view.destroy?.();
  store.setTasks(taskSnapshot as never);
});

test('日志页：可以按任务筛选日志', async () => {
  const tasks = [multiTask('task-a', '作者 A'), multiTask('task-b', '作者 B')];
  store.setTasks({ tasks, activeRuns: [] } as never);
  store.setFilter({ minLevel: 'info', source: '', text: '', taskId: '', followCurrent: false } as never);

  const view = views.logs.mountLogsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(10);
  store.appendLogs([
    { seq: 100, at: Date.now(), level: 'info', source: 'pipeline', msg: 'A 日志', taskId: 'task-a' },
    { seq: 101, at: Date.now(), level: 'info', source: 'pipeline', msg: 'B 日志', taskId: 'task-b' },
  ] as never);
  const root = asElement(view.root);
  const taskSelect = root.querySelectorAll('select').find((node) => node.getAttribute('title') === '按任务过滤');
  assert.ok(taskSelect, '工具栏应有按任务过滤的下拉框');
  assert.equal(taskSelect?.querySelectorAll('option').length, 3, '全部任务 + 两个任务');

  (taskSelect as unknown as HTMLSelectElement).value = 'task-a';
  taskSelect!.fire('change');
  await sleep(10);
  const text = root.textContent ?? '';
  assert.match(text, /A 日志/);
  assert.doesNotMatch(text, /B 日志/);
  view.destroy?.();
  store.setFilter({ minLevel: 'info', source: '', text: '', taskId: '', followCurrent: false } as never);
  store.setTasks(taskSnapshot as never);
});

test('日志页：同时呈现两个运行中任务的阶段进度', async () => {
  const tasks = [multiTask('task-a', '作者 A'), multiTask('task-b', '作者 B')];
  store.setTasks({ tasks, activeRuns: [
    { taskId: 'task-a', runId: 'run-a1' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] } as never);
  store.setProgress('task-a', multiProgress('task-a', 'run-a1', 3) as never, [multiProgress('task-a', 'run-a1', 3) as never]);
  store.setProgress('task-b', multiProgress('task-b', 'run-b1', 7) as never, [multiProgress('task-b', 'run-b1', 7) as never]);

  const view = views.logs.mountLogsView(ctx as never);
  view.update((store as unknown as { state: never }).state);
  await sleep(10);
  const root = asElement(view.root);
  const blocks = root.querySelectorAll('.log-run-block');
  assert.equal(blocks.length, 2, '两个运行各占一块汇总');
  assert.match(blocks[0]?.textContent ?? '', /作者 A/);
  assert.match(blocks[1]?.textContent ?? '', /作者 B/);
  view.destroy?.();
  store.setTasks(taskSnapshot as never);
});
