/**
 * 多引擎共用规则：选哪个包、这个包支持哪些内容类型、任务该向引擎翻哪份清单。
 *
 * 宿主与界面都读这一份，避免「设置页说用雪球、任务却按知乎翻回答」这类错位。
 * 规则只依赖包声明的能力，不写站点名。
 */
import type { EngineSourceId, PackManifest, TaskConfig } from './contracts.js';
import { CONTENT_TYPES, type ContentTypeId, type ContentTypeOption } from './naming.js';

type PackCapability = Pick<PackManifest, 'id' | 'capabilities' | 'urlPatterns'>;

/** 演示包是测试夹具，不出现在用户面前，也不参与默认选择。 */
export function isVisiblePack(pack: { id: string }): boolean {
  return !/^demo/i.test(pack.id) && !pack.id.includes('demo');
}

/**
 * 无显式选择时的默认引擎。
 *
 * 多引擎之前的老任务可能选了「赞同合集」，只有声明了 `author_liked` 的包能接住；
 * 因此默认优先它，而不是按 id 字母序选（那会让新引擎悄悄接管老任务）。
 */
export function defaultPackId(packs: readonly PackCapability[]): string {
  const visible = packs.filter(isVisiblePack);
  const legacy = visible.find((pack) => pack.capabilities.sources.includes('author_liked'));
  const chosen = legacy ?? [...visible].sort((a, b) => a.id.localeCompare(b.id))[0];
  return chosen?.id ?? '';
}

export function resolvePackId(packs: readonly PackCapability[], activeId: string | undefined): string {
  const visible = packs.filter(isVisiblePack);
  if (activeId && visible.some((pack) => pack.id === activeId)) return activeId;
  return defaultPackId(packs);
}

/** 包声明了「活动流」时，用雪球式内容类型（专栏长文 / 全部发帖 / 仅动态）；否则用回答/文章/文集/赞同。 */
export function contentTypesForPack(pack: PackCapability): ContentTypeOption[] {
  const sources = new Set<EngineSourceId>(pack.capabilities.sources);
  if (sources.has('author_activity')) {
    return CONTENT_TYPES.filter((option) => option.id === 'column' || option.id === 'posts' || option.id === 'status');
  }
  return CONTENT_TYPES.filter((option) => {
    if (option.id === 'liked') return sources.has('author_liked');
    if (option.id === 'answer') return sources.has('author_answers');
    if (option.id === 'article') return sources.has('author_articles');
    if (option.id === 'mix') return sources.has('author_answers') && sources.has('author_articles');
    if (option.id === 'zhihu_column') return sources.has('column');
    return false;
  });
}

export function contentTypeOption(id: ContentTypeId | string | undefined): ContentTypeOption | undefined {
  return CONTENT_TYPES.find((option) => option.id === id);
}

/** 新建任务填链接时按包声明的 urlPatterns 自动认领引擎；数字 ID / 昵称不猜。 */
export function detectPackIdFromTarget(
  target: string | undefined,
  packs: readonly PackCapability[],
): string {
  const text = (target ?? '').trim();
  if (!/^https?:\/\//i.test(text)) return '';
  for (const pack of packs) {
    if (!isVisiblePack(pack)) continue;
    for (const pattern of pack.urlPatterns ?? []) {
      try {
        if (new RegExp(pattern, 'i').test(text)) return pack.id;
      } catch {
        /* 清单里的坏正则不该让界面炸掉 */
      }
    }
  }
  return '';
}

/** 把「专栏链接」这类非作者目标认出来（供界面自动切换内容类型）。 */
export function isColumnTargetUrl(target: string | undefined): boolean {
  const text = (target ?? '').trim();
  return /^https?:\/\/(?:www\.)?zhihu\.com\/column\/[A-Za-z0-9_-]+/i.test(text)
    || /^https?:\/\/zhuanlan\.zhihu\.com\/(?!p\/|api\/)[A-Za-z0-9_-]+/i.test(text);
}

/** 任务当前选中的内容类型：优先已保存的 contentType，兼容只存了 kinds/source 的老任务。 */
export function contentTypeOfTask(
  task: Pick<TaskConfig, 'contentType' | 'kinds' | 'source'>,
  pack: PackCapability | undefined,
): ContentTypeOption {
  const options = pack ? contentTypesForPack(pack) : CONTENT_TYPES;
  const explicit = options.find((option) => option.id === task.contentType);
  if (explicit) return explicit;
  const set = new Set(task.kinds ?? []);
  const taskSource = task.source === 'liked' ? 'liked' : task.source === 'column' ? 'column' : 'authored';
  const sameKinds = options.filter(
    (option) =>
      option.source === taskSource
      && option.kinds.length === set.size
      && option.kinds.every((kind) => set.has(kind)),
  );
  return sameKinds[0] ?? options[0] ?? CONTENT_TYPES[0] as ContentTypeOption;
}

/** 列清单阶段要向引擎请求的 kind 列表。 */
export function listKindsForTask(task: Pick<TaskConfig, 'contentType' | 'kinds' | 'source'>, pack?: PackCapability): string[] {
  if (task.source === 'liked') return ['liked'];
  if (task.source === 'column') return ['column'];
  const option = contentTypeOfTask(task, pack);
  if (option.listKind) return [option.listKind];
  return [...(task.kinds ?? ['answer', 'article'])];
}
