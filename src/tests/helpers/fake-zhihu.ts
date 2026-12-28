#!/usr/bin/env node
/**
 * 假知乎服务器：用来在没有网络的环境里验证「1000 条以上」与「免 Chrome」。
 *
 * 刻意复刻真实世界里最容易踩的两个事实：
 * 1. JSON 接口在深 offset 处**直接返回空**（知乎的隐式上限），靠 offset 硬翻必然拿不到全量；
 * 2. HTML 列表页（`?page=N`）仍然给 SSR 数据 —— HTTP 模式靠它兜底把剩下的捞回来；
 * 3. 允许注入「第 N 页 500」来验证容错与续抓。
 */
import http from 'node:http';

export interface FakeZhihuOptions {
  /** 作者 url_token（默认 fake-author；多任务并发验收时可换成第二个作者）。 */
  authorToken?: string;
  /** 总条目数。 */
  total?: number;
  /** JSON 接口的深 offset 上限（超过就返回空，模拟知乎）。 */
  jsonCap?: number;
  /** JSON 接口是否完全不可用（403，模拟必须签名）。 */
  jsonBlocked?: boolean;
  /** HTML 每页条数。 */
  htmlPageSize?: number;
  /** 指定「JSON 第 N 页」第一次请求返回 500（模拟偶发抖动，重试可恢复）。 */
  flakyJsonPages?: number[];
  /** HTML 第 N 页返回 500（持续失败）。 */
  flakyHtmlPages?: number[];
  /** 每条正文里塞多少字，用于验证正文抓取。 */
  bodyRepeat?: number;
  /**
   * 第 N 页「整页都是前面出现过的条目」（每页前 5 条换成上一页的尾巴）。
   *
   * 复刻真实知乎的分页游标近似性：2026-12-14 实测 offset=20 回吐 38 条、
   * offset=40 回吐 36 条（19 条与前页重复），第 5 页整页重复但后面还有内容。
   * 旧实现见一页重复就停 → 一个 188 条回答的账号只抓到 95 条。
   */
  repeatedPages?: number[];
  /** 「赞同」活动流里的混合内容样例（回答 + 文章）。 */
  liked?: FakeLikedItem[];
  /** 专栏元信息；给出时启用 /api/v4/columns/<id> 与 /articles 路由（文章复用 items 里的条目）。 */
  column?: { id: string; title: string; articlesCount?: number };
  /** 模拟已注销账号：成员资料与回答列表返回 410 + 310000。 */
  destroyedAuthor?: boolean;
}

export interface FakeLikedItem {
  id: string;
  kind: 'answer' | 'article';
  title: string;
  question?: string;
  author: string;
  authorToken: string;
  created: number;
  voteup: number;
  comments: number;
  body: string;
}

export interface FakeZhihuServer {
  baseUrl: string;
  requests: string[];
  counts: { json: number; html: number };
  /** 模拟「作者又发了新内容」：插到列表最前面（接口按 created 排序）。 */
  addItems: (count: number) => string[];
  close: () => Promise<void>;
}

export async function startFakeZhihu(options: FakeZhihuOptions = {}): Promise<FakeZhihuServer> {
  const total = options.total ?? 1200;
  const jsonCap = options.jsonCap ?? 1000;
  const htmlPageSize = options.htmlPageSize ?? 20;
  const requests: string[] = [];
  const counts = { json: 0, html: 0 };
  const flakyJson = new Set(options.flakyJsonPages ?? []);
  const flakyHtml = new Set(options.flakyHtmlPages ?? []);
  const repeatedJson = new Set(options.repeatedPages ?? []);
  const bodyRepeat = options.bodyRepeat ?? 3;
  const likedItems = options.liked ?? [];
  const authorToken = options.authorToken ?? 'fake-author';

  const items = Array.from({ length: total }, (_, index) => {
    const id = 900000 + index;
    return {
      id: String(id),
      title: `第 ${index + 1} 篇：关于职场与副业的思考`,
      created: 1600000000 + index * 3600,
      voteup: total - index,
      comments: 3 + (index % 7),
      url: `https://www.zhihu.com/question/10000/answer/${id}`,
      body: `这是第 ${index + 1} 篇的正文。${'职场 副业 现金流。'.repeat(bodyRepeat)}`,
    };
  });

  /**
   * 服务端自己的「已发出到哪里」游标。
   *
   * 真实知乎的分页游标是近似的：客户端按 offset 请求，服务端却按自己的索引回吐，
   * 于是 offset=80 可能给的还是前面那 20 条，offset=100 才把中间缺的补上。
   * 这里用同一个模型：只有「不重复」的页才推进游标，重复页把上一段原样再发一次。
   */
  const servedOffsets = new Map<string, number>();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requests.push(url.pathname + url.search);
    const path = url.pathname;

    const sendJson = (payload: unknown, status = 200): void => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    };
    const sendHtml = (html: string, status = 200): void => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    };

    // 真实知乎（2026-12-14 实测）：只声明签名版本 x-zse-93、却不带签名 x-zse-96 时，
    // 列表 / 单篇正文 / 评论一律 403 10003「请求参数异常」。
    // 资料接口宽容（带 93 也返回），所以只在下面三处照实拒绝。
    const signatureMismatch =
      req.headers['x-zse-93'] !== undefined && req.headers['x-zse-96'] === undefined;
    const rejectMismatchedSignature = (): boolean => {
      if (!signatureMismatch) return false;
      sendJson({ error: { code: 10003, message: '请求参数异常，请升级客户端后重试。' } }, 403);
      return true;
    };

    // ---------- 已注销账号：真实响应 410 + 310000（AccountDestroyError / UserRegulateError）
    if (options.destroyedAuthor && path.startsWith('/api/v4/members/')) {
      if (path.includes('/answers')) {
        sendJson({ error: { message: '该账号已注销', code: 310000, name: 'AccountDestroyError' } }, 410);
      } else if (path.includes('/questions')) {
        sendJson({ error: { message: '该账号已注销', code: 310000, name: 'AccountDestroyError' } }, 410);
      } else {
        sendJson({ error: { code: 310000, name: 'UserRegulateError', message: '该账号已注销，主页无法访问' } }, 410);
      }
      return;
    }

    // ---------- 专栏
    if (options.column) {
      const columnInfo = /^\/api\/(?:v4\/)?columns\/([^/]+)$/.exec(path);
      if (columnInfo) {
        sendJson({
          id: options.column.id,
          title: options.column.title,
          description: '专栏简介',
          image_url: 'https://pic1.zhimg.com/v2-column.jpg',
          articles_count: options.column.articlesCount ?? items.length,
          followers: 42,
        });
        return;
      }
      const columnArticles = /^\/api\/v4\/columns\/([^/]+)\/articles$/.exec(path);
      if (columnArticles) {
        // 真实知乎（2026-12-28 实测）：专栏里多是回答，/articles 对这类专栏返回 totals=0。
        sendJson({ data: [], paging: { is_end: true, totals: 0, next: '' } });
        return;
      }
      const columnItems = /^\/api\/v4\/columns\/([^/]+)\/items$/.exec(path);
      if (columnItems) {
        counts.json += 1;
        const offset = Number(url.searchParams.get('offset') ?? '0');
        const limit = Number(url.searchParams.get('limit') ?? '20');
        const slice = items.slice(offset, offset + limit);
        const exhausted = offset + slice.length >= items.length;
        sendJson({
          data: slice.map((item, index) => {
            const type = (offset + index) % 2 === 0 ? 'answer' : 'article';
            const column = { id: options.column!.id, title: options.column!.title };
            if (type === 'answer') {
              return {
                id: item.id,
                type: 'answer',
                created_time: item.created,
                voteup_count: item.voteup,
                comment_count: item.comments,
                question: { id: '10000', title: item.title },
                author: { name: '压力测试作者', url_token: authorToken },
                content: `<p>${item.body}</p>`,
                column,
              };
            }
            return {
              id: item.id,
              type: 'article',
              title: item.title,
              created: item.created,
              voteup_count: item.voteup,
              comment_count: item.comments,
              author: { name: '压力测试作者', url_token: authorToken },
              content: `<p>${item.body}</p>`,
              column,
            };
          }),
          paging: {
            is_end: exhausted,
            totals: items.length,
            next: exhausted
              ? ''
              : `${serverUrl()}/api/v4/columns/${options.column!.id}/items?offset=${offset + limit}&limit=${limit}`,
          },
        });
        return;
      }
    }

    // ---------- 用户资料
    if (path.startsWith('/api/v4/members/') && !path.includes('/answers') && !path.includes('/articles')) {
      const profileToken = /^\/api\/v4\/members\/([^/?]+)/.exec(path)?.[1] ?? authorToken;
      if (options.jsonBlocked) {
        sendJson({ error: { code: 40353, message: 'need signin' } }, 403);
        return;
      }
      sendJson({
        url_token: profileToken,
        name: profileToken === 'fake-author' ? '压力测试作者' : `压力测试作者 ${profileToken}`,
        headline: '1200 篇回答',
        avatar_url: 'https://pic1.zhimg.com/v2-avatar.jpg',
        // 真实知乎（2026-12-14 实测）：回答数是**单数** answer_count；
        // include=answers_count 什么也不返回。旧夹具用复数，掩盖了这个字段名错误。
        answer_count: total,
        articles_count: 0,
        pins_count: 0,
        follower_count: 123,
      });
      return;
    }

    // ---------- 赞同过的回答/文章：真实形状是 v3 活动流，混有其他动作、每页少量
    const likedActivities = /^\/api\/v3\/moments\/[^/]+\/activities$/.exec(path);
    if (likedActivities) {
      const perPage = 2;
      const offset = Number(url.searchParams.get('offset') ?? '0') || 0;
      const pageNo = Math.max(0, Math.floor(offset / perPage));
      const activityFor = (item: FakeLikedItem, index: number): Record<string, unknown> => {
        const author = { name: item.author, url_token: item.authorToken, type: 'people' };
        if (item.kind === 'answer') {
          return {
            id: `act-${pageNo}-${index}-${item.id}`,
            type: 'feed',
            verb: 'MEMBER_VOTEUP_ANSWER',
            created_time: item.created + 60,
            action_text: '赞同了回答',
            target: {
              id: item.id,
              type: 'answer',
              url: `https://api.zhihu.com/answers/${item.id}`,
              voteup_count: item.voteup,
              comment_count: item.comments,
              created_time: item.created,
              updated_time: item.created,
              question: { id: `q-${item.id}`, title: item.question ?? item.title },
              author,
            },
          };
        }
        return {
          id: `act-${pageNo}-${index}-${item.id}`,
          type: 'feed',
          verb: 'MEMBER_VOTEUP_ARTICLE',
          created_time: item.created + 60,
          action_text: '赞同了文章',
          target: {
            id: item.id,
            type: 'article',
            url: `https://zhuanlan.zhihu.com/p/${item.id}`,
            title: item.title,
            created: item.created,
            updated: item.created,
            voteup_count: item.voteup,
            comment_count: item.comments,
            author,
          },
        };
      };
      const groups: Array<Array<Record<string, unknown>>> = [];
      for (let i = 0; i < likedItems.length; i += perPage) {
        groups.push(likedItems.slice(i, i + perPage).map((item, index) => activityFor(item, i + index)));
      }
      if (groups.length) {
        groups[0]!.unshift({
          id: 'act-other',
          type: 'feed',
          verb: 'MEMBER_FOLLOW_QUESTION',
          action_text: '关注了问题',
          target: { id: 'q-other', type: 'question', title: '其他动态不应进入合集' },
        });
      }
      const rows = groups[pageNo] ?? [];
      const isEnd = pageNo >= groups.length - 1;
      sendJson({
        data: rows,
        paging: {
          is_end: isEnd,
          need_force_login: false,
          next: isEnd ? '' : `${serverUrl()}/api/v3/moments/${authorToken}/activities?offset=${(pageNo + 1) * perPage}&page_num=${pageNo + 1}`,
        },
      });
      return;
    }

    // ---------- 列表（JSON）：超过 jsonCap 就返回空，模拟知乎的深分页上限
    if (/^\/api\/v4\/members\/[^/]+\/(answers|articles)$/.test(path)) {
      counts.json += 1;
      if (rejectMismatchedSignature()) return;
      if (options.jsonBlocked) {
        sendJson({ error: { code: 40353, message: 'need signin' } }, 403);
        return;
      }
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '20');
      const pathToken = /^\/api\/v4\/members\/([^/]+)\//.exec(path)?.[1] ?? authorToken;
      const servedOffset = servedOffsets.get(pathToken) ?? 0;
      if (flakyJson.has(offset / limit + 1)) {
        // 只失败第一次：重试应当恢复，验证「容错不整任务失败」
        flakyJson.delete(offset / limit + 1);
        sendJson({ error: { code: 500, message: 'boom' } }, 500);
        return;
      }
      if (servedOffset >= jsonCap && servedOffset < total) {
        // 深分页上限：空列表 + 不给 next，也不说 is_end（真实知乎的隐式上限就长这样）。
        // 这种表现要能被 HTML 兜底救回来；而 is_end=true 是「接口确实到底了」，
        // 差额属于知乎不回吐，不该再翻 HTML。
        sendJson({ data: [], paging: { is_end: false, totals: total, next: '' } });
        return;
      }
      const pageNo = Math.floor(offset / limit) + 1;
      if (repeatedJson.has(pageNo) && servedOffset >= limit) {
        // 这一页整页都是上一段出现过的条目（真实游标的回吐行为），游标不推进
        repeatedJson.delete(pageNo);
        sendJson({
          data: items.slice(servedOffset - limit, servedOffset).map((item) => ({
            id: item.id,
            type: 'answer',
            created_time: item.created,
            voteup_count: item.voteup,
            comment_count: item.comments,
            question: { id: '10000', title: item.title },
            author: { name: authorToken === 'fake-author' ? '压力测试作者' : `压力测试作者 ${authorToken}`, url_token: authorToken },
            url: `https://api.zhihu.com/answers/${item.id}`,
            content: `<p>${item.body}</p>`,
          })),
          paging: { is_end: false, totals: total, next: `${serverUrl()}/api/v4/members/${authorToken}/answers?offset=${offset + limit}&limit=${limit}&sort_by=created` },
        });
        return;
      }
      const slice = items.slice(servedOffset, Math.min(servedOffset + limit, total));
      servedOffsets.set(pathToken, Math.min(servedOffset + limit, total));
      const nextOffset = offset + limit;
      // 是否到底看服务端自己的游标（客户端 offset 可能落后于实际发出的位置）
      const exhausted = (servedOffsets.get(pathToken) ?? 0) >= total;
      const nextUrl =
        !exhausted
          ? `${serverUrl()}/api/v4/members/${authorToken}/answers?offset=${nextOffset}&limit=${limit}&sort_by=created`
          : '';
      sendJson({
        data: slice.map((item, index) => ({
          id: item.id,
          type: 'answer',
          created_time: item.created,
          voteup_count: item.voteup,
          comment_count: item.comments,
          question: { id: '10000', title: item.title },
          author: { name: authorToken === 'fake-author' ? '压力测试作者' : `压力测试作者 ${authorToken}`, url_token: authorToken },
          url: `https://api.zhihu.com/answers/${item.id}`,
          content: `<p>${item.body}</p>`,
          _index: offset + index,
        })),
        paging: { is_end: exhausted, totals: total, next: nextUrl },
      });
      return;
    }

    // ---------- 单篇正文（JSON）
    const detail = /^\/api\/v4\/(answers|articles)\/(\d+)$/.exec(path);
    if (detail) {
      if (rejectMismatchedSignature()) return;
      if (options.jsonBlocked) {
        sendJson({ error: { code: 40353, message: 'need signin' } }, 403);
        return;
      }
      const id = detail[2] as string;
      const item = items.find((row) => row.id === id);
      const likedRow = options.liked?.find((row) => row.id === id);
      if (likedRow) {
        sendJson({
          id,
          title: likedRow.title,
          question: { id: `q-${likedRow.id}`, title: likedRow.question ?? likedRow.title },
          content: `<p>${likedRow.body}</p>`,
          voteup_count: likedRow.voteup,
          comment_count: likedRow.comments,
          created_time: likedRow.created,
          updated_time: likedRow.created,
          author: { name: likedRow.author, url_token: likedRow.authorToken },
        });
        return;
      }
      sendJson({
        id,
        title: item?.title ?? '',
        content: `<p>${item?.body ?? ''}</p>`,
        voteup_count: item?.voteup ?? 0,
        comment_count: item?.comments ?? 0,
        created_time: item?.created ?? 0,
        author: { name: '压力测试作者' },
      });
      return;
    }

    // ---------- 评论（JSON，需要签名；这里模拟 403）
    if (path.includes('/comment_v5/')) {
      if (rejectMismatchedSignature()) return;
      sendJson({ error: { code: 40353, message: 'need signin' } }, 403);
      return;
    }

    // ---------- HTML 列表页：HTTP 兜底路径
    const listPage = /^\/people\/[^/]+\/(answers|posts|pins)$/.exec(path);
    if (listPage) {
      counts.html += 1;
      const page = Number(url.searchParams.get('page') ?? '1');
      if (flakyHtml.has(page)) {
        sendHtml('<html><body>500</body></html>', 500);
        return;
      }
      const start = (page - 1) * htmlPageSize;
      const slice = items.slice(start, start + htmlPageSize);
      const entities = Object.fromEntries(
        slice.map((item) => [
          item.id,
          {
            id: item.id,
            title: item.title,
            content: `<p>${item.body}</p>`,
            voteup_count: item.voteup,
            comment_count: item.comments,
            created: item.created,
            question: { id: '10000', title: item.title },
            url: `https://www.zhihu.com/question/10000/answer/${item.id}`,
          },
        ]),
      );
      sendHtml(renderListHtml(entities, slice.length > 0));
      return;
    }

    // ---------- HTML 内容页：SSR 正文
    const contentPath = /^\/question\/\d+\/answer\/(\d+)$/.exec(path);
    if (contentPath) {
      const id = contentPath[1] as string;
      const item = items.find((row) => row.id === id);
      const entities = item
        ? {
            [id]: {
              id,
              title: item.title,
              content: `<p>${item.body}</p>`,
              voteup_count: item.voteup,
              comment_count: item.comments,
              created_time: item.created,
              question: { id: '10000', title: item.title },
            },
          }
        : {};
      sendHtml(renderContentHtml(entities, item?.title ?? ''));
      return;
    }

    sendJson({ error: { code: 404, message: `no route ${path}` } }, 404);
  });

  const serverUrl = (): string => {
    const address = server.address();
    if (typeof address === 'object' && address) return `http://127.0.0.1:${address.port}`;
    return '';
  };

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    baseUrl: serverUrl(),
    requests,
    counts,
    /** 往「最新」那端插若干条，模拟作者刚发布的新内容（id 用 99xxxx 段，便于和旧内容区分）。 */
    addItems: (count: number): string[] => {
      const added: string[] = [];
      const newest = items.length ? Math.max(...items.map((item) => item.created)) : 1600000000;
      for (let index = 0; index < count; index += 1) {
        const id = String(990000 + added.length + 1);
        items.unshift({
          id,
          title: `最新发布第 ${added.length + 1} 篇`,
          created: newest + (index + 1) * 3600,
          voteup: 5,
          comments: 1,
          url: `https://www.zhihu.com/question/10000/answer/${id}`,
          body: `这是新发布的正文。职场 副业 现金流。`,
        });
        added.push(id);
      }
      return added;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function renderListHtml(entities: Record<string, unknown>, hasMore: boolean): string {
  const state = { initialState: { entities: { answers: entities }, currentUser: { name: '压力测试作者' } } };
  return `<!DOCTYPE html><html><head><title>压力测试作者的答案</title></head><body>
<script id="js-initialData" type="text/json">${JSON.stringify(state)}</script>
<div class="List-item">${hasMore ? '有更多' : '空'}</div>
</body></html>`;
}

function renderContentHtml(entities: Record<string, unknown>, title: string): string {
  const state = { initialState: { entities: { answers: entities } } };
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>
<script id="js-initialData" type="text/json">${JSON.stringify(state)}</script>
</body></html>`;
}
