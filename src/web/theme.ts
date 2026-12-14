/**
 * 主题解析。
 *
 * `theme` 设置有三档：跟随系统 / 浅色 / 深色。
 * 「跟随系统」不能在启动时算一次就完事——用户白天黑夜切换、或系统自动切换时，
 * 界面要跟着变，否则他只会觉得「这个选项没作用」。
 */

export type ThemeChoice = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

/** 系统是否偏好深色。无 matchMedia（如测试环境）时按浅色处理。 */
export function systemPrefersDark(): boolean {
  const matchMedia = (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia;
  if (typeof matchMedia !== 'function') return false;
  try {
    return Boolean(matchMedia('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
}

/** 把设置值解析成真正要画的主题。 */
export function resolveTheme(choice: ThemeChoice | undefined, prefersDark: boolean): ResolvedTheme {
  if (choice === 'dark') return 'dark';
  if (choice === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

/**
 * 应用主题，并在「跟随系统」时订阅系统变化。
 *
 * 返回取消订阅函数；切换成显式主题时也应调用它，避免继续被系统事件覆盖。
 */
export function applyTheme(choice: ThemeChoice | undefined): () => void {
  const root = (globalThis as { document?: { documentElement: { dataset: Record<string, string> } } }).document
    ?.documentElement;
  const paint = (): void => {
    const resolved = resolveTheme(choice, systemPrefersDark());
    if (root) root.dataset.theme = resolved;
  };

  paint();
  if (choice !== 'system') return () => undefined;

  const matchMedia = (globalThis as { matchMedia?: (query: string) => unknown }).matchMedia;
  if (typeof matchMedia !== 'function') return () => undefined;
  const query = matchMedia('(prefers-color-scheme: dark)') as {
    addEventListener?: (type: string, handler: () => void) => void;
    removeEventListener?: (type: string, handler: () => void) => void;
    addListener?: (handler: () => void) => void;
    removeListener?: (handler: () => void) => void;
  };
  if (query.addEventListener) {
    query.addEventListener('change', paint);
    return () => query.removeEventListener?.('change', paint);
  }
  // 老浏览器只有 addListener
  if (query.addListener) {
    query.addListener(paint);
    return () => query.removeListener?.(paint);
  }
  return () => undefined;
}
