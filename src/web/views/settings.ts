/** 设置页：只放用户真正要用的东西——登录、常用设置、抓取引擎与关于信息。 */
import type { AppSettings, PackInfo } from '../../shared/contracts.js';
import { resolvePackId } from '../../shared/packs.js';
import { api } from '../api.js';
import { el, on } from '../dom.js';
import { buildButton } from '../components/button.js';
import { applyTheme } from '../theme.js';
import type { AppState } from '../store.js';
import type { ViewContext, ViewInstance } from '../main.js';

/** 推荐的图片档位；旧版本默认是「高清」，老设置文件里会残留。 */
const DEFAULT_IMAGE_MODE = 'original';
const IMAGE_MODE_LABEL: Record<string, string> = {
  original: '原图',
  hd: '高清',
  none: '无图',
};

/** 演示引擎是测试夹具（无网络、内置样例数据），只留在 packs/ 给测试用。 */
function visiblePacksOf(packs: PackInfo[]): PackInfo[] {
  return packs.filter((pack) => !/^demo/i.test(pack.id) && !pack.id.includes('demo'));
}

function activePackOf(packs: PackInfo[], activeId: string): PackInfo | undefined {
  const visible = visiblePacksOf(packs);
  const id = resolvePackId(visible, activeId);
  return visible.find((pack) => pack.id === id) ?? visible[0];
}

function packIcon(pack: PackInfo): HTMLElement {
  if (pack.iconUrl) {
    return el('img', { class: 'pack-icon', src: pack.iconUrl, alt: '', title: pack.name });
  }
  // 没有图标的包给一个中性字母位，排版不会左偏
  return el('span', { class: 'pack-icon pack-icon-fallback', title: pack.name }, (pack.name.trim()[0] ?? '引'));
}

function loginLabelOf(pack: PackInfo | undefined): string {
  return pack?.loginLabel?.trim() || '登录当前引擎';
}

export function mountSettingsView(ctx: ViewContext): ViewInstance {
  const root = el('section', { class: 'view view-scroll' });
  const basicsCard = el('div', { class: 'card' });
  const engineCard = el('div', { class: 'card' });
  const packsCard = el('div', { class: 'card' });
  const aboutCard = el('div', { class: 'card' });
    // 顺序即引导：用户唯一的必做动作（登录）放在最前，其余设置都在它之后
    root.append(engineCard, basicsCard, packsCard, aboutCard);

  let form: AppSettings | null = null;
  let authInfo: { loggedIn: boolean; name: string } | null = null;
  let selftest: { ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> } | null = null;
  let packs: PackInfo[] = [];
  let rendered = false;

  function renderBasics(state: AppState): void {
    const settings = form ?? state.info?.settings;
    if (!settings) return;
    form = { ...settings };

    const field = (
      label: string,
      key: keyof AppSettings,
      type: 'text' | 'number' | 'checkbox' | 'select' = 'text',
      options?: Array<{ value: string; label: string }>,
      hint?: string,
    ): HTMLElement => {
      const value = form?.[key];
      let input: HTMLInputElement | HTMLSelectElement;
      if (type === 'checkbox') {
        const checkbox = el('input', { type: 'checkbox', checked: value ? true : undefined });
        on(checkbox, 'change', () => {
          form = { ...(form as AppSettings), [key]: checkbox.checked };
        });
        input = checkbox;
      } else if (type === 'select') {
        const select = el(
          'select',
          { class: 'select sm' },
          ...(options ?? []).map((option) =>
            el('option', { value: option.value, selected: String(value) === option.value }, option.label),
          ),
        );
        on(select, 'change', () => {
          form = { ...(form as AppSettings), [key]: select.value as never };
          // 主题这类「看得见」的选项要立刻生效：等用户点保存再变，他会以为功能坏了
          if (key === 'theme') {
            const theme = select.value as 'system' | 'light' | 'dark';
            applyTheme(theme);
            // 光改屏幕不算数：切到别的浏览器页签再回来，界面会按服务端存的旧主题重画，
            // 于是「刚选的深色又变回浅色」。所以选完顺手存下来，不用再点保存。
            void api
              .saveSettings({ theme })
              .then((saved) => {
                form = { ...(form as AppSettings), theme: saved.settings.theme };
                // 让界面状态跟上：否则下一次进设置页读到的还是旧主题
                void ctx.refresh();
              })
              .catch((error: Error) => {
                ctx.toast(`主题没能保存（切走页签会变回去）：${error.message}`, 'warn');
              });
          }
        });
        input = select;
      } else {
        const text = el('input', {
          class: 'input sm',
          type: type === 'number' ? 'number' : 'text',
          value: value === undefined || value === null ? '' : String(value),
          style: 'width:220px',
        });
        on(text, 'change', () => {
          form = {
            ...(form as AppSettings),
            [key]: type === 'number' ? Number(text.value) : text.value,
          } as AppSettings;
        });
        input = text;
      }
      const wrapper = el('div', { class: 'field' }, el('label', {}, label), input);
      if (hint) wrapper.append(el('span', { class: 'hint' }, hint));
      return wrapper;
    };

    // ---------- 目录（数据 / 产物，都可自定义）
    const pathRow = (
      label: string,
      key: 'dataDir' | 'outputDir',
      hint: string,
      current: string,
    ): HTMLElement => {
      const input = el('input', {
        class: 'input sm',
        type: 'text',
        style: 'width:420px',
        value: current,
        placeholder: key === 'outputDir' ? '留空 = 数据目录下的 output' : '应用数据目录',
      });
      on(input, 'change', () => {
        form = { ...(form as AppSettings), [key]: input.value.trim() } as AppSettings;
      });

      const checkButton = el('button', { class: 'btn xs' }, '检查');
      on(checkButton, 'click', async () => {
        const target = input.value.trim() || current;
        try {
          const result = await api.checkDir(target, key === 'dataDir' ? 'data' : 'output');
          ctx.toast(`目录可用：${result.path}` , 'info');
          input.dataset.checked = 'ok';
        } catch (error) {
          ctx.toast((error as Error).message, 'error');
        }
      });

      const openButton = el('button', { class: 'btn xs' }, '打开');
      on(openButton, 'click', async () => {
        const target = input.value.trim() || current;
        try {
          await api.openPath(target);
        } catch (error) {
          ctx.toast(`打不开（可能还不存在）：${(error as Error).message}`, 'warn');
        }
      });

      return el(
        'div',
        { class: 'field' },
        el('label', {}, label),
        el('div', { class: 'row' }, input, checkButton, openButton),
        el('span', { class: 'hint' }, hint),
      );
    };

    basicsCard.replaceChildren(
      el(
        'div',
        { class: 'card-head' },
        el('h2', {}, '常用设置'),
        el('div', { class: 'spacer' }),
        el('span', { class: 'chip' }, `作品目录 ${state.info?.outputDir ?? ''}`),
        buildButton('保存设置', 'primary', async () => {
          if (!form) return;
          try {
            const saved = await api.saveSettings(form);
            form = saved.settings;
            ctx.toast(
              saved.requiresRestart
                ? '设置已保存；数据目录改动需重启工作台才生效（设置与任务已迁移到新目录）'
                : '设置已保存',
              saved.requiresRestart ? 'warn' : 'info',
            );
            await ctx.refresh();
            render(state);
          } catch (error) {
            ctx.toast((error as Error).message, 'error');
          }
        }),
      ),
      pathRow(
        '作品目录（书与抓取缓存）',
        'outputDir',
        '所有书、正文图片与抓取缓存都保存在这里；留空则用「数据目录/output」。',
        form?.outputDir ?? state.info?.outputDir ?? '',
      ),
      el('div', { class: 'grid-2' },
        field('默认图片档位', 'defaultImageMode', 'select', [
          { value: 'original', label: '原图（默认）' },
          { value: 'hd', label: '高清' },
          { value: 'none', label: '无图' },
        ],
        form?.defaultImageMode && form.defaultImageMode !== DEFAULT_IMAGE_MODE
          ? `当前是「${IMAGE_MODE_LABEL[form.defaultImageMode] ?? form.defaultImageMode}」，推荐用「原图」；这是早期版本留下的设置`
          : undefined),
        field('界面主题', 'theme', 'select', [
          { value: 'system', label: '跟随系统' },
          { value: 'light', label: '浅色' },
          { value: 'dark', label: '深色' },
        ]),
      ),
    );
  }

  function renderEngine(state: AppState): void {
    const status = authInfo
      ? el('span', { class: `chip ${authInfo.loggedIn ? 'ok' : 'warn'}` }, authInfo.loggedIn ? `已登录：${authInfo.name}` : '未登录')
      : el('span', { class: 'chip' }, '未检查');
    const activePack = activePackOf(packs, state.info?.settings.activePackId ?? '');
    const loginLabel = loginLabelOf(activePack);
    const activePackId = activePack?.id;

    const checks = selftest
      ? el(
          'div',
          { style: 'margin-top:10px' },
          ...selftest.checks.map((check) =>
            el(
              'div',
              { class: 'row', style: 'border-bottom:1px solid var(--border);padding:4px 0' },
              el('span', { class: `chip ${check.ok ? 'ok' : 'error'}` }, check.ok ? '✓' : '✗'),
              el('strong', { style: 'min-width:120px' }, check.name),
              el('span', { class: 'small muted ellipsis' }, check.detail),
            ),
          ),
        )
      : null;

    engineCard.replaceChildren(
      el(
        'div',
        { class: 'card-head' },
        el('h2', {}, '登录'),
        status,
        el('div', { class: 'spacer' }),
        buildButton(loginLabel, 'primary', async () => {
          ctx.toast('已打开登录窗口，完成登录即可，登录后会自动记住', 'info');
          try {
            authInfo = await api.login(300000, activePackId);
            ctx.toast(
              authInfo.loggedIn ? `登录成功：${authInfo.name}` : '还没完成登录，可以再点一次',
              authInfo.loggedIn ? 'info' : 'warn',
            );
            render(state);
          } catch (error) {
            ctx.toast(`登录失败：${(error as Error).message}`, 'error');
          }
        }),
      ),
      el(
        'div',
        { class: 'small muted' },
        '登录一次就够了，之后会一直记得。换电脑或清理过浏览器数据时，回来再点一次「登录」。',
      ),
      el(
        'div',
        { class: 'row', style: 'margin-top:10px' },
        buildButton('检查登录状态', '', async () => {
          try {
             authInfo = await api.authStatus(activePackId);
            ctx.toast(authInfo.loggedIn ? `已登录：${authInfo.name}` : '还没登录', authInfo.loggedIn ? 'info' : 'warn');
            render(state);
          } catch (error) {
            ctx.toast(`检查失败：${(error as Error).message}`, 'error');
          }
        }),
        buildButton('运行自检', '', async () => {
          try {
             selftest = await api.selftest(activePackId);
            ctx.toast(selftest.ok ? '自检通过' : '自检有未通过项', selftest.ok ? 'info' : 'warn');
            render(state);
          } catch (error) {
            ctx.toast(`自检失败：${(error as Error).message}`, 'error');
          }
        }),
      ),
      checks ?? el('div', {}),
    );
  }

  function renderPacks(state: AppState): void {
    const visiblePacks = visiblePacksOf(packs);
    const activeId = state.info?.settings.activePackId ?? '';
    const activePack = activePackOf(packs, activeId);

    const cards = visiblePacks.map((pack) =>
      el(
        'div',
        { style: 'border:1px solid var(--border);border-radius:9px;padding:10px 12px;margin-bottom:10px' },
        el(
          'div',
          { class: 'row', style: 'justify-content:space-between' },
          // 名字在前、版本在后且更小：用户只关心「这是什么」，版本是报问题时才用得上的
          el(
            'div',
            { class: 'row' },
            packIcon(pack),
            el('strong', {}, pack.name),
            el('span', { class: 'small muted' }, `v${pack.version}`),
          ),
          el(
            'span',
            { class: `chip ${pack.available ? 'ok' : 'warn'}` },
            pack.available ? '就绪' : `缺少：${pack.probe.missing.join('、')}`,
          ),
        ),
        el('div', { class: 'small muted' }, pack.description ?? ''),
      ),
    );

    const packSelect = el(
      'select',
      { class: 'select sm' },
      el('option', { value: '', selected: !activeId }, '自动选择'),
      ...visiblePacks.map((pack) =>
        el(
          'option',
          { value: pack.id, selected: activeId === pack.id },
          `${pack.name}${pack.available ? '' : '（还没准备好）'}`,
        ),
      ),
    );
    on(packSelect, 'change', async () => {
      try {
        await api.saveSettings({ activePackId: packSelect.value });
        const chosen = visiblePacks.find((pack) => pack.id === packSelect.value);
        ctx.toast(chosen ? `已改用「${chosen.name}」` : '已改回自动选择', 'info');
        await ctx.refresh();
        // 登录态属于当前引擎：换引擎后要重新问一次，登录按钮文案也跟着换
        try {
          authInfo = await api.authStatus(chosen?.id);
        } catch {
          authInfo = null;
        }
        render(currentState() ?? state);
      } catch (error) {
        ctx.toast((error as Error).message, 'error');
      }
    });

    packsCard.replaceChildren(
      el(
        'div',
        { class: 'card-head' },
        // 标题不写数量：只有一个引擎时「（1）」没有信息量，只是噪音
        el('h2', {}, '抓取引擎'),
        el('div', { class: 'spacer' }),
        activePack
          ? el('span', { class: `chip ${activePack.available ? 'ok' : 'warn'}` }, activePack.available ? '可用' : '缺少组件')
          : el('span', { class: 'chip warn' }, '未找到'),
      ),
      ...(cards.length ? cards : [el('div', { class: 'empty' }, '没有找到可用的抓取引擎，请重新安装。')]),
      // 切换引擎属于「一般不用改」：只有一个引擎时连这一项都不显示
      ...(visiblePacks.length > 1
        ? [
            el(
              'div',
              { class: 'row', style: 'margin-top:8px' },
              el('span', { class: 'small muted' }, '使用哪个引擎'),
              packSelect,
            ),
          ]
        : []),
    );
    void state;
  }

  function renderAbout(state: AppState): void {
    const info = state.info;
    aboutCard.replaceChildren(
      el('div', { class: 'card-head' }, el('h2', {}, '关于与诊断')),
      el(
        'div',
        { class: 'grid-2' },
        el(
          'div',
          {},
          // 只留用户用得上的：版本号（报问题时能说清），以及「书在哪」。
          // 路径字符串、Node 版本这类信息排错时由 agent 自己找，不摆给用户。
          el('div', { class: 'small muted' }, `版本 ${info?.version ?? '-'}`),
          el('div', { class: 'small muted' }, '所有书与抓取缓存都保存在本机，不会上传。'),
        ),
        el(
          'div',
          { class: 'row', style: 'justify-content:flex-end' },
          buildButton('打开数据目录', '', async () => {
            try {
              await api.openPath(info?.dataDir ?? '');
            } catch (error) {
              ctx.toast((error as Error).message, 'error');
            }
          }),
        ),
      ),
    );
  }

  function render(state?: AppState): void {
    const current = state ?? currentState();
    if (!current) return;
    packs = current.info?.packs ?? packs;
    renderBasics(current);
    renderEngine(current);
    renderPacks(current);
    renderAbout(current);
    rendered = true;
  }

  function currentState(): AppState | null {
    const holder = (window as unknown as { __studio?: { store: { state: AppState } } }).__studio;
    return holder?.store.state ?? null;
  }

  void (async () => {
    packs = currentState()?.info?.packs ?? packs;
    try {
      authInfo = await api.authStatus(activePackOf(packs, currentState()?.info?.settings.activePackId ?? '')?.id);
    } catch {
      authInfo = null;
    }
    render();
  })();

  return {
    root,
    update(state: AppState) {
      if (!rendered) render(state);
    },
  };
}
