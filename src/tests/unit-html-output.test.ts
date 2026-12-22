/**
 * 生成的 HTML（多页版 + 单文件版）样式与目录结构回归。
 *
 * 1. 长链接 / 连续英文 / 代码块 / 表格不能在页面上撑出横向滚动条；
 * 2. 左侧目录的每个主题都有可收起的开关，标题链接仍然保留。
 * 真实浏览器的像素测量由布局探针覆盖；这里锁住生成出来的 CSS 与 DOM 约定。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildHtmlPages,
  buildSingleFileHtml,
  type RenderContext,
} from '../host/book/render.js';

function sampleContext(): RenderContext {
  const items = [
    {
      id: '1001',
      kind: 'answer',
      title: '第一篇回答',
      url: 'https://www.zhihu.com/question/1/answer/1001',
      author: '示例作者',
      createdAt: 1700000000000,
      voteup: 10,
      commentCount: 0,
      commentsKept: 0,
      bodyMd: '普通正文。',
      images: [],
      comments: [],
    },
    {
      id: '1002',
      kind: 'article',
      title: '第二篇文章',
      url: 'https://zhuanlan.zhihu.com/p/1002',
      author: '示例作者',
      createdAt: 1700000100000,
      voteup: 5,
      commentCount: 0,
      commentsKept: 0,
      bodyMd: '另一篇正文。',
      images: [],
      comments: [],
    },
  ];
  return {
    meta: {
      bookTitle: '示例文集',
      screenName: '示例作者',
      profileUrl: 'https://www.zhihu.com/people/demo',
      articleCount: 2,
      topicCount: 2,
      sortLabel: '按赞同从高到低',
      latestLabel: '2023-11-15',
      archivedAt: '2026-12-22',
      totalVoteup: 15,
      totalComments: 0,
      keptComments: 0,
      ranking: [],
    },
    topics: [
      { name: '主题一', items: ['1001'] },
      { name: '主题二', items: ['1002'] },
    ],
    itemsById: new Map(items.map((item) => [item.id, item])),
    keepImages: true,
    volumeIndex: 1,
    volumeCount: 1,
  } as unknown as RenderContext;
}

function styleOf(html: string): string {
  const match = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(match, '生成的 HTML 应内联样式');
  return match![1]!;
}

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`));
  assert.ok(match, `生成的 CSS 里找不到规则：${selector}`);
  return match![1]!;
}

function countMatches(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

test('生成的 HTML：长内容可折行、表格固定宽度、代码块换行，不产生横向滚动条', () => {
  const ctx = sampleContext();
  const pages = buildHtmlPages(ctx);
  const single = buildSingleFileHtml(ctx, new Map());
  const documents = [
    ...pages.filter((page) => page.file === 'index.html' || page.file === 'a-01-001.html'),
    { file: 'single.html', html: single },
  ];

  for (const page of documents) {
    const css = styleOf(page.html);
    assert.match(rule(css, 'body'), /overflow-wrap:\s*anywhere/, `${page.file}：普通文字/链接应能任意折行`);
    assert.match(rule(css, '.layout'), /minmax\(0,\s*1fr\)/, `${page.file}：布局列不能被内容撑宽`);
    assert.match(rule(css, '.sidebar'), /min-width:\s*0/, `${page.file}：侧栏要允许收缩`);
    assert.match(rule(css, 'main'), /min-width:\s*0/, `${page.file}：正文列要允许收缩`);
    assert.match(rule(css, 'table'), /table-layout:\s*fixed/, `${page.file}：表格不能按超长内容无限加宽`);
    assert.match(rule(css, 'table'), /width:\s*100%/, `${page.file}：表格宽度应约束在正文内`);
    assert.match(rule(css, 'th, td'), /overflow-wrap:\s*anywhere/, `${page.file}：表格单元格内容应折行`);

    const pre = rule(css, 'pre');
    assert.match(pre, /white-space:\s*pre-wrap/, `${page.file}：代码块应保留缩进同时允许换行`);
    assert.match(pre, /overflow-wrap:\s*anywhere/, `${page.file}：代码块长行应在块内折行`);
    assert.doesNotMatch(pre, /overflow(?:-x)?:\s*(?:auto|scroll)/, `${page.file}：代码块不能再有横向滚动条`);
    assert.doesNotMatch(css, /(?:^|[;\s])overflow:\s*(?:auto|scroll)/, `${page.file}：不应保留双向滚动容器`);
    assert.doesNotMatch(css, /overflow-x:\s*(?:auto|scroll)/, `${page.file}：不应出现横向滚动容器`);
  }
});

test('生成的 HTML：左侧目录的每个主题都有可收起开关，主题链接仍可跳转', () => {
  const ctx = sampleContext();
  const pages = buildHtmlPages(ctx);
  const index = pages.find((page) => page.file === 'index.html')!.html;
  const article = pages.find((page) => page.file === 'a-01-001.html')!.html;
  const single = buildSingleFileHtml(ctx, new Map());

  for (const [name, html] of [
    ['多页目录', index],
    ['多页正文', article],
    ['单文件版', single],
  ] as const) {
    assert.equal(countMatches(html, /class="toc-topic"/g), 2, `${name}：每个主题都应包在 toc-topic 里`);
    assert.equal(countMatches(html, /class="toc-toggle"/g), 2, `${name}：每个主题都应有一个收起按钮`);
    assert.equal(countMatches(html, /aria-expanded="true"/g), 2, `${name}：主题默认展开`);
    assert.equal(countMatches(html, /aria-controls="toc-items-\d+"/g), 2, `${name}：按钮应关联篇目列表`);
    assert.equal(countMatches(html, /class="toc-items"/g), 2, `${name}：每个主题的篇目应有独立容器`);
    assert.match(html, /class="toc-toggle"[^>]*aria-label="收起主题：主题一"/, `${name}：按钮应有明确的无障碍名称`);
    assert.match(html, /initTocTopics/);
    assert.match(html, /items\.hidden = isCollapsed/, `${name}：收起脚本应真正隐藏篇目列表`);
    assert.match(styleOf(html), /\.toc-items\[hidden\]\s*\{\s*display:\s*none;/);
  }

  assert.match(index, /class="toc-topic-link" href="sec-1\.html" data-page>主题一<\/a>/, '主题标题应继续链接章节页');
  assert.match(single, /class="toc-topic-link" href="#topic-主题一" data-page>主题一<\/a>/, '单文件版主题标题应保留页内链接');
  assert.match(index, /aria-controls="toc-items-1"[\s\S]*?<ul class="toc-items" id="toc-items-1">[\s\S]*?第一篇回答[\s\S]*?<\/ul>/, '收起按钮应控制对应主题的篇目');
});

test('生成的 HTML：单文件版正文撑满右侧，多页版保持原有阅读宽度', () => {
  const ctx = sampleContext();
  const index = buildHtmlPages(ctx).find((page) => page.file === 'index.html')!.html;
  const single = buildSingleFileHtml(ctx, new Map());

  assert.match(single, /<div class="layout single-file">/, '单文件版应标记自己的布局');
  assert.doesNotMatch(index, /class="layout single-file"/, '多页版不应套用单文件版宽布局');
  assert.match(rule(styleOf(single), '.layout.single-file main'), /max-width:\s*none/, '单文件版正文栏应解除 980px 上限');
  assert.match(rule(styleOf(index), 'main'), /max-width:\s*980px/, '多页版仍保持易读的正文宽度');
});
