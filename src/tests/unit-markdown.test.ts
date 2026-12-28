import assert from 'node:assert/strict';
import test from 'node:test';

import { escapeHtml, renderMarkdown, stripAllImages, stripExternalImages } from '../host/book/markdown.js';
import { articleBodyMarkdown } from '../host/book/render.js';
import { checkXmlBalance } from '../host/book/epub.js';
import type { ItemRecord } from '../shared/contracts.js';

test('转义：正文里的尖括号不会破坏结构', () => {
  const html = renderMarkdown('比较 a < b 且 c > d');
  assert.equal(html, '<p>比较 a &lt; b 且 c &gt; d</p>');
  assert.equal(escapeHtml('&<>'), '&amp;&lt;&gt;');
});

test('标题 / 分隔线 / 段落内换行', () => {
  const html = renderMarkdown('# 一\n\n## 二\n\n---\n\n第一行\n第二行');
  assert.match(html, /<h1>一<\/h1>/);
  assert.match(html, /<h2>二<\/h2>/);
  assert.match(html, /<hr\/>/);
  assert.match(html, /<p>第一行<br\/>第二行<\/p>/);
  assert.equal(checkXmlBalance(html), null);
});

test('headingBase：篇页里正文小节下沉一级（## → h3，### → h4）', () => {
  const html = renderMarkdown('## 小节\n\n### 细目\n\n正文', { headingBase: 1 });
  assert.match(html, /<h3>小节<\/h3>/);
  assert.match(html, /<h4>细目<\/h4>/);
  // 再深的也不会超过 h6
  const deep = renderMarkdown('###### 六级', { headingBase: 5 });
  assert.match(deep, /<h6>六级<\/h6>/);
});

test('强调 / 行内代码 / 链接 / 图片', () => {
  const html = renderMarkdown('**粗** *斜* `code` [文字](https://a.com/?x=1&y=2) ![图](https://b.com/c.png)');
  assert.match(html, /<strong>粗<\/strong>/);
  assert.match(html, /<em>斜<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/a.com\/\?x=1&amp;y=2">文字<\/a>/);
  assert.match(html, /<img src="https:\/\/b.com\/c.png" alt="图"\/>/);
  assert.equal(checkXmlBalance(html), null);
});

test('知乎视频卡：多行外链里的缩略图、裸地址与说明各自落到正确位置', () => {
  const markdown = [
    '[',
    '![](https://pic1.zhimg.com/video-cover.jpg)',
    'https://www.zhihu.com/video/1437686738131607552](https://link.zhihu.com/?target=https%3A//www.zhihu.com/video/1437686738131607552)**欢迎大家加微信wangtaotao20201030，方便交流。**',
  ].join('\n');
  const html = renderMarkdown(markdown);
  assert.equal(
    html,
    '<p><a href="https://link.zhihu.com/?target=https%3A//www.zhihu.com/video/1437686738131607552">'
      + '<img src="https://pic1.zhimg.com/video-cover.jpg" alt=""/><br/>'
      + 'https://www.zhihu.com/video/1437686738131607552</a>'
      + '<strong>欢迎大家加微信wangtaotao20201030，方便交流。</strong></p>',
  );
  assert.equal(checkXmlBalance(html), null);
  assert.doesNotMatch(html, /href="[^"]*\]\(/);
  assert.doesNotMatch(html, /<a [^>]*>(?:(?!<\/a>).)*<a /);
});

test('知乎视频卡：说明为斜体、地址前带文字或只有图片+地址时都不漏出 Markdown', () => {
  const video = 'https://www.zhihu.com/video/1448339694451314688';
  const href = 'https://link.zhihu.com/?target=https%3A//www.zhihu.com/video/1448339694451314688';
  const cases = [
    { caption: '*铁木真建立蒙古秩序*', expectedCaption: '<em>铁木真建立蒙古秩序</em>', line: video },
    { caption: '盟国的确成功实施过刺杀行动。', expectedCaption: '盟国的确成功实施过刺杀行动。', line: `盟国${video}` },
    { caption: '', expectedCaption: '', line: '靶场4发全中 https://www.zhihu.com/video/1448339694451314688' },
  ];
  for (const item of cases) {
    const markdown = `[\n![](https://pic3.zhimg.com/cover.jpg)\n${item.line}](${href})${item.caption}`;
    const html = renderMarkdown(markdown);
    assert.equal(checkXmlBalance(html), null, html);
    assert.ok(html.includes(`<a href="${href}"><img src="https://pic3.zhimg.com/cover.jpg" alt=""/><br/>`), html);
    assert.ok(html.endsWith(`</a>${item.expectedCaption}</p>`), html);
    assert.equal(html.includes('](https://link.zhihu.com/'), false, '外链地址里的 Markdown 残片不能出现在正文或属性里');
    assert.equal(html.includes('<a href="https://www.zhihu.com/video/'), false, '外链标签里的网址不能再套一层链接');
  }
});

test('缩略图没下到或无图模式：摘掉图片不能把跨行视频卡拆成两段', () => {
  const video = 'https://www.zhihu.com/video/1446286242892050432';
  const href = 'https://link.zhihu.com/?target=https%3A//www.zhihu.com/video/1446286242892050432';
  const markdown = `[\n![](https://pic2.zhimg.com/missing.jpg)\n${video}](${href})**说明**`;
  const expected = `<p><a href="${href}">${video}</a><strong>说明</strong></p>`;

  const external = stripExternalImages(markdown);
  assert.equal(external.includes('missing.jpg'), false);
  assert.equal(renderMarkdown(external), expected);
  assert.equal(renderMarkdown(stripAllImages(markdown), { keepImages: false }), expected);

  // 普通外链图片单独成段时，删掉图片后前后仍然是两个段落。
  const separated = renderMarkdown(stripExternalImages('前文\n\n![](https://b.com/x.jpg)\n\n后文'));
  assert.equal(separated, '<p>前文</p>\n<p>后文</p>');
});

test('地址里的下划线和星号不被当成强调，标签文字里的强调照常生效', () => {
  const html = renderMarkdown(
    '![图](https://b.com/a__b__.png?x=1&y=2) [**粗** 和 *斜*](https://a.com/a__b__?x=1&y=2) 正文里的 __重点__',
  );
  assert.equal(
    html,
    '<p><img src="https://b.com/a__b__.png?x=1&amp;y=2" alt="图"/> '
      + '<a href="https://a.com/a__b__?x=1&amp;y=2"><strong>粗</strong> 和 <em>斜</em></a> '
      + '正文里的 <strong>重点</strong></p>',
  );
  assert.equal(checkXmlBalance(html), null);
});

test('行内代码里的星号不被当成强调', () => {
  const html = renderMarkdown('用 `a*b*c` 表示');
  assert.match(html, /<code>a\*b\*c<\/code>/);
});

test('嵌套列表落在上一项内部（结构正确）', () => {
  const html = renderMarkdown('- 一\n  - 一之一\n  - 一之二\n- 二');
  assert.equal(html, '<ul><li>一<ul><li>一之一</li><li>一之二</li></ul></li><li>二</li></ul>');
  assert.equal(checkXmlBalance(html), null);
});

test('有序列表与引用嵌套', () => {
  const html = renderMarkdown('1. 第一\n2. 第二\n\n> 引用\n>\n> > 内层引用');
  assert.match(html, /<ol><li>第一<\/li><li>第二<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>引用<\/p>\n<blockquote><p>内层引用<\/p><\/blockquote><\/blockquote>/);
  assert.equal(checkXmlBalance(html), null);
});

test('代码块（围栏内不做 Markdown 解析）', () => {
  const html = renderMarkdown('```python\nif a < b:\n    print("*x*")\n```');
  assert.match(html, /<pre><code class="language-python">if a &lt; b:\n    print\("\*x\*"\)<\/code><\/pre>/);
  assert.equal(checkXmlBalance(html), null);
});

test('GFM 表格', () => {
  const html = renderMarkdown('| 项目 | 金额 |\n| --- | --- |\n| 收入 | 1200 |\n| 进货 | 620 |');
  assert.match(html, /<table><thead><tr><th>项目<\/th><th>金额<\/th><\/tr><\/thead>/);
  assert.match(html, /<tbody><tr><td>收入<\/td><td>1200<\/td><\/tr><tr><td>进货<\/td><td>620<\/td><\/tr><\/tbody>/);
  assert.equal(checkXmlBalance(html), null);
});

test('无图模式与外部图片剔除', () => {
  const markdown = '正文\n\n![图](https://pic1.zhimg.com/a.jpg)\n\n![本地](../_assets/b.jpg)';
  assert.equal(renderMarkdown(markdown, { keepImages: false }).includes('<img'), false);
  assert.equal(stripExternalImages(markdown).includes('https://pic1.zhimg.com/a.jpg'), false);
  assert.equal(stripExternalImages(markdown).includes('../_assets/b.jpg'), true);
  assert.equal(stripAllImages(markdown).includes('img'), false);
});

test('知乎正文的真实形态：公式与表情残留不炸', () => {
  const markdown = '### 结论\n\n$E=mc^2$\n\n@路人甲 [吃瓜] 说得好\n\n| 表头 |\n| --- |';
  const html = renderMarkdown(markdown);
  assert.equal(checkXmlBalance(html), null);
  assert.match(html, /<h3>结论<\/h3>/);
});

test('同一位置重复插入的同一张图只保留一张（旧缓存正文也能修好）', () => {
  const url = 'https://picx.zhimg.com/50/v2-abc_720w.jpg?source=2c26e567';
  const other = 'https://pic1.zhimg.com/50/v2-def_720w.jpg?source=2c26e567';
  const item = {
    id: '1',
    kind: 'answer',
    title: '示例',
    url: 'https://www.zhihu.com/question/1/answer/1',
    author: '作者',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd: `前面\n\n![](${url})\n\n![](${url})\n\n中间\n\n![](${other})\n\n![](${url})`,
    images: [
      { url, file: 'img-a.jpg' },
      { url: other, file: 'img-b.jpg' },
    ],
    comments: [],
  } as unknown as ItemRecord;
  const body = articleBodyMarkdown(item, true, '../images/');
  assert.equal(body, '前面\n\n![](../images/img-a.jpg)\n\n中间\n\n![](../images/img-b.jpg)\n\n![](../images/img-a.jpg)');
  assert.equal((body.match(/img-a\.jpg/g) ?? []).length, 2, '正文里隔开的同一张图仍应保留');
});

test('同一张图换了 CDN 子域也算重复（不同本地文件名也不重复插图）', () => {
  const picx = 'https://picx.zhimg.com/50/v2-e712681abfb97fafe6bf0f6eb7a5dbae_720w.jpg?source=2c26e567';
  const pic1 = 'https://pic1.zhimg.com/50/v2-e712681abfb97fafe6bf0f6eb7a5dbae_720w.jpg?source=2c26e567';
  const item = {
    id: '78745936662',
    kind: 'answer',
    title: '为什么今年看不到返乡潮呢？',
    url: 'https://www.zhihu.com/question/8594375974/answer/78745936662',
    author: '作者',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd: `前文\n\n![](${picx})\n\n![](${pic1})`,
    images: [
      { url: picx, file: 'img-3509da64ab53981a.jpg' },
      { url: pic1, file: 'img-4bc394b927223639.jpg' },
    ],
    comments: [],
  } as unknown as ItemRecord;
  const body = articleBodyMarkdown(item, true, '_assets/');
  assert.equal(body, '前文\n\n![](_assets/img-3509da64ab53981a.jpg)');
});

test('视觉去重映射后指向同一本地文件的相邻图片只保留一张', () => {
  const a = 'https://picx.zhimg.com/50/v2-11111111111111111111111111111111_720w.jpg?source=x';
  const b = 'https://picx.zhimg.com/50/v2-22222222222222222222222222222222_720w.jpg?source=x';
  const item = {
    id: '1',
    kind: 'answer',
    title: '示例',
    url: 'https://www.zhihu.com/question/1/answer/1',
    author: '作者',
    createdAt: 0,
    voteup: 0,
    commentCount: 0,
    bodyMd: `前文\n\n![](${a})\n\n![](${b})`,
    images: [
      { url: a, file: 'img-canonical.jpg' },
      { url: b, file: 'img-canonical.jpg' },
    ],
    comments: [],
  } as unknown as ItemRecord;
  const body = articleBodyMarkdown(item, true, '_assets/');
  assert.equal(body, '前文\n\n![](_assets/img-canonical.jpg)');
});

test('XML 平衡检查能抓出未闭合标签', () => {
  assert.equal(checkXmlBalance('<p>a</p>'), null);
  assert.match(String(checkXmlBalance('<p>a')), /未闭合/);
  assert.match(String(checkXmlBalance('<p>a</b>')), /不匹配/);
  // meta 是带闭合标签的元素，不能当成 void 误报
  assert.equal(checkXmlBalance('<metadata><meta property="x">值</meta></metadata>'), null);
});
