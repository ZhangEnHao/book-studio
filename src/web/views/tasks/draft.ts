/**
 * 任务编辑态的模型（纯数据 + 纯函数，不碰 DOM）。
 *
 * 把「草稿、识别结果、预览、书名是否被手改过」这些散在视图闭包里的可变状态收成一个对象，
 * 好处是：行为可以单测、保存/识别的取舍写在一处、视图只负责把它渲染出来。
 */
import type { AuthorProfile, ItemRef, SortField, TaskConfig } from '../../../shared/contracts.js';
import { DEFAULT_SORT } from '../../../shared/contracts.js';
import { defaultBookTitle, normalizeBookName, type ContentTypeOption } from '../../../shared/naming.js';
import {
  contentTypesForPack,
  contentTypeOption,
  detectPackIdFromTarget,
  resolvePackId,
} from '../../../shared/packs.js';
import type { PackInfo } from '../../../shared/contracts.js';

/** 新建任务的默认配置（与宿主契约对齐）。 */
export function blankTask(packs: readonly PackInfo[] = [], activePackId = ''): TaskConfig {
  const packId = resolvePackId(packs, activePackId) || undefined;
  const pack = packs.find((entry) => entry.id === packId);
  const options = pack ? contentTypesForPack(pack) : [];
  const defaultType = contentTypeOption(options.some((option) => option.id === 'mix') ? 'mix' : (options[0]?.id ?? 'mix'));
  return {
    id: `task-${Math.random().toString(36).slice(2, 10)}`,
    target: '',
    packId,
    contentType: defaultType?.id,
    name: '',
    authorName: '',
    kinds: defaultType ? [...defaultType.kinds] : ['answer', 'article'],
    source: 'authored',
    // 与宿主共用一份默认排序：评论数降序 → 点赞降序
    sort: DEFAULT_SORT.map((rule) => ({ ...rule })),
    flat: false,
    top: null,
    maxPages: null,
    days: null,
    since: null,
    until: null,
    limit: null,
    withComments: false,
    commentScan: 100,
    commentTop: 50,
    commentReplies: 10,
    /** 默认原图（不压缩、不降分辨率）。 */
    imageMode: 'original',
    useTaxonomy: false,
    taxonomyPath: null,
    incremental: true,
    full: false,
    force: false,
    offline: false,
    volumeLimit: 0,
    volumeBytes: 0,
  };
}

export class TaskDraft {
  config: TaskConfig;
  profile: AuthorProfile | null = null;
  preview: ItemRef[] | null = null;
  /** 书名是否被用户手改过：改过就不再被「昵称 + 内容类型」的默认值覆盖。 */
  nameTouched: boolean;
  /** 是否已经落库（决定识别后要不要顺手把书名/链接存回去）。 */
  persisted: boolean;
  /** 打开/保存那一刻的快照，用来判断「有没有未保存的修改」。 */
  private baseline: string;

  constructor(config: TaskConfig, persisted: boolean) {
    this.config = { ...config, sort: (config.sort ?? []).map((rule) => ({ ...rule })) };
    this.persisted = persisted;
    this.nameTouched = Boolean(normalizeBookName(config.name));
    this.baseline = this.snapshot();
  }

  static fromSaved(task: TaskConfig): TaskDraft {
    return new TaskDraft(task, true);
  }

  static createNew(packs: readonly PackInfo[] = [], activePackId = ''): TaskDraft {
    return new TaskDraft(blankTask(packs, activePackId), false);
  }

  private snapshot(): string {
    return JSON.stringify(this.config);
  }

  /** 有没有未保存的修改（关抽屉前用来决定要不要确认）。 */
  get dirty(): boolean {
    return this.snapshot() !== this.baseline;
  }

  /** 把当前值记为已保存基线（保存成功后调用）。 */
  markClean(): this {
    this.baseline = this.snapshot();
    return this;
  }

  /**
   * 采纳服务端返回的任务（保存/识别之后）。
   *
   * **原地更新**而不是新建一个草稿：表单组件是拿着这个对象建的，换对象会让它后面的
   * 编辑落到旧实例上（界面看着在改，实际改的是一份孤儿数据）。
   */
  adopt(saved: TaskConfig): this {
    this.config = { ...saved, sort: (saved.sort ?? []).map((rule) => ({ ...rule })) };
    this.persisted = true;
    return this.markClean();
  }

  /** 局部改值（返回 this，便于链式调用）。 */
  patch(patch: Partial<TaskConfig>): this {
    this.config = { ...this.config, ...patch };
    return this;
  }

  /** 切内容类型：没手改过书名就跟着换默认后缀。 */
  setKinds(kinds: TaskConfig['kinds']): this {
    this.config = { ...this.config, kinds, source: 'authored' };
    return this.applyAutoName();
  }

  /** 切内容类型（回答 / 文章 / 文集 / 赞同）：类型与抓取来源一起换。 */
  setContentType(id: string): this {
    const option = contentTypeOption(id);
    this.config = {
      ...this.config,
      contentType: id,
      kinds: option ? [...option.kinds] : ['answer', 'article'],
      source: option?.source ?? 'authored',
    };
    return this.applyAutoName();
  }

  /** 切换引擎：内容类型重置成该引擎支持的第一项，避免把知乎的「赞同」带给雪球。 */
  setPack(packId: string, options: readonly ContentTypeOption[]): this {
    const next = contentTypeOption(options.some((option) => option.id === 'mix') ? 'mix' : (options[0]?.id ?? 'mix'));
    this.config = {
      ...this.config,
      packId,
      contentType: next?.id,
      kinds: next ? [...next.kinds] : ['answer', 'article'],
      source: next?.source ?? 'authored',
    };
    return this.applyAutoName();
  }

  /** 按链接自动认领引擎；命中包声明的 urlPatterns 才切换，昵称/数字 ID 不猜。 */
  detectPackFromTarget(target: string, packs: readonly PackInfo[]): string {
    return detectPackIdFromTarget(target, packs);
  }

  setSort(field: SortField, direction: 'asc' | 'desc', index: number): this {
    const next = this.config.sort.map((rule, position) =>
      position === index ? { field, direction } : { ...rule },
    );
    this.config = { ...this.config, sort: next };
    return this;
  }

  addSortRule(): this {
    this.config = { ...this.config, sort: [...this.config.sort, { field: 'createdAt', direction: 'desc' }] };
    return this;
  }

  removeSortRule(index: number): this {
    const next = this.config.sort.filter((_, position) => position !== index);
    this.config = {
      ...this.config,
      sort: next.length ? next : DEFAULT_SORT.map((rule) => ({ ...rule })),
    };
    return this;
  }

  /** 书名被手改（或清空回默认）。 */
  setName(value: string): this {
    this.nameTouched = value.trim().length > 0;
    this.config = { ...this.config, name: value };
    return this;
  }

  /** 记下识别结果，并按「昵称 + 内容类型」补默认书名（手改过的不动）。 */
  applyProfile(profile: AuthorProfile): this {
    const previous = this.profile?.screenName?.trim() ?? '';
    const current = (this.config.authorName ?? '').trim();
    this.profile = profile;
    // 署名还是空或上一次自动填的昵称时跟着识别结果更新；用户手改过的署名不覆盖。
    if (!current || current === previous) {
      this.config = { ...this.config, authorName: profile.screenName };
    }
    return this.applyAutoName();
  }

  applyAutoName(): this {
    if (this.nameTouched) return this;
    const nickname = this.profile?.screenName?.trim();
    if (!nickname) return this;
    this.config = {
      ...this.config,
      name: defaultBookTitle(nickname, this.config.kinds, this.config.source),
    };
    return this;
  }

  get displayName(): string {
    return normalizeBookName(this.config.name);
  }

  /**
   * 识别链接要写回的字段。
   *
   * **只写 target / name / authorName**，不把草稿里的其它未保存编辑一起提交：
   * 「识别」在语义上是查询，顺手把识别结果落库能修掉「列表还叫未命名、配置里已经识别到作者」的错位，
   * 但不该把用户正在改的分类、排序等一起悄悄保存。
   */
  recognitionPatch(): Partial<TaskConfig> {
    return {
      id: this.config.id,
      target: (this.config.target ?? '').trim(),
      name: this.config.name,
      authorName: this.config.authorName,
    };
  }

  toPayload(): TaskConfig {
    return this.config;
  }
}
