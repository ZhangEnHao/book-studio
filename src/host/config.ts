/** 运行期配置、路径解析与设置持久化。 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { AppSettings } from '../shared/contracts.js';
import { ensureDir, exists, readJsonSync, writeJsonAtomicSync } from './util/fsx.js';

/**
 * 数据目录沿用旧名：用户已保存的任务、作品和深色主题都在 %LOCALAPPDATA%\zhihu-studio，
 * 改目录名会让现有配置看起来「全部消失」。界面/包名已改叫 book-studio（文集工作台）。
 */
export const APP_NAME = 'book-studio';
/** 旧目录名；首次使用新目录时自动把旧数据迁过来，并保留旧目录作备份。 */
export const LEGACY_APP_NAME = 'zhihu-studio';
const MIGRATION_MARKER = '.migrated-from.json';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 项目根目录（dist/host → 项目根）。 */
export const PROJECT_ROOT = path.resolve(here, '..', '..');

export function readAppVersion(): string {
  const pkg = readJsonSync<{ version?: string }>(path.join(PROJECT_ROOT, 'package.json'), {});
  return pkg.version ?? '0.0.0';
}

export interface Paths {
  dataDir: string;
  settingsFile: string;
  tasksFile: string;
  /** 每个任务上一次运行的快照（结果/耗时/阶段），重启后任务面板靠它恢复。 */
  runsFile: string;
  outputDir: string;
  logsDir: string;
  packsDir: string;
  userPacksDir: string;
  webDir: string;
  runDir: string;
}

export function defaultDataDir(): string {
  const fromEnv = process.env.BOOK_STUDIO_DATA || process.env.ZHIHU_STUDIO_DATA;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
  const platform = process.platform;
  if (platform === 'win32') {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, APP_NAME);
  }
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
  }
  const xdg = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, APP_NAME);
}

function defaultDataBase(): string {
  return process.platform === 'win32'
    ? (process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'))
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : (process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'));
}

/** 把旧设置里指向旧目录的绝对路径改写到新目录。 */
function remapLegacyPath(value: unknown, legacy: string, target: string): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.replace(/\\/g, '/');
  const oldBase = legacy.replace(/\\/g, '/');
  if (normalized.toLowerCase().startsWith(oldBase.toLowerCase())) {
    return path.join(target, normalized.slice(oldBase.length).replace(/^\/+/, ''));
  }
  return value;
}

function copyMissing(from: string, to: string): void {
  const stat = fs.statSync(from);
  if (stat.isDirectory()) {
    ensureDir(to);
    for (const entry of fs.readdirSync(from)) {
      copyMissing(path.join(from, entry), path.join(to, entry));
    }
    return;
  }
  if (exists(to)) return;
  fs.copyFileSync(from, to);
}

/**
 * 首次使用 book-studio 默认目录时，把旧 zhihu-studio 的设置、任务、作品与登录态搬过来。
 * 原目录保留作备份；目标目录已有设置或迁移标记时不重复执行。
 */
export function migrateLegacyData(target: string): string {
  const resolvedTarget = path.resolve(target);
  const legacy = path.join(defaultDataBase(), LEGACY_APP_NAME);
  if (!exists(legacy) || exists(path.join(resolvedTarget, MIGRATION_MARKER))) return '';
  if (exists(path.join(resolvedTarget, 'settings.json'))) return '';
  try {
    ensureDir(resolvedTarget);
    for (const entry of fs.readdirSync(legacy)) {
      copyMissing(path.join(legacy, entry), path.join(resolvedTarget, entry));
    }
    const settingsPath = path.join(resolvedTarget, 'settings.json');
    if (exists(settingsPath)) {
      const settings = readJsonSync<Record<string, unknown>>(settingsPath, {});
      for (const key of ['dataDir', 'outputDir']) {
        settings[key] = remapLegacyPath(settings[key], legacy, resolvedTarget);
      }
      writeJsonAtomicSync(settingsPath, settings, 2);
    }
    writeJsonAtomicSync(
      path.join(resolvedTarget, MIGRATION_MARKER),
      { from: legacy, at: new Date().toISOString(), note: '旧目录保留作备份' },
      2,
    );
    return `已将旧目录 ${LEGACY_APP_NAME} 的设置、任务与作品迁移到 ${APP_NAME}（原目录保留作备份）`;
  } catch (error) {
    return `迁移旧数据失败（原目录仍在，可继续手动拷贝）：${(error as Error).message}`;
  }
}

export function resolvePaths(dataDir: string, outputDir?: string): Paths {
  const root = path.resolve(dataDir || defaultDataDir());
  return {
    dataDir: root,
    settingsFile: path.join(root, 'settings.json'),
    tasksFile: path.join(root, 'tasks.json'),
    runsFile: path.join(root, 'task-runs.json'),
    outputDir: outputDir && outputDir.trim() ? path.resolve(outputDir.trim()) : path.join(root, 'output'),
    logsDir: path.join(root, 'logs'),
    runDir: path.join(root, 'runtime'),
    packsDir: path.join(PROJECT_ROOT, 'packs'),
    userPacksDir: path.join(root, 'packs'),
    webDir: path.join(PROJECT_ROOT, 'dist', 'web'),
  };
}

export const DEFAULT_SETTINGS: AppSettings = {
  dataDir: '',
  outputDir: '',
  pythonPath: 'python',
  chromePath: '',
  cookie: '',
  signerCmd: '',
  fetchDriver: 'auto',
  chromeDebugPort: 9223,
  requestDelay: 2,
  detailConcurrency: 1,
  imageConcurrency: 4,
  serverPort: 8790,
  openOutputOnFinish: false,
  /** 默认抓原图（不降分辨率）。 */
  defaultImageMode: 'original',
  enabledPacks: [],
  activePackId: '',
  /** 默认跟随系统：用户不用管，白天黑夜自动适配。 */
  theme: 'system',
};

export interface UpdateResult {
  settings: AppSettings;
  /** true 表示改了「应用数据目录」，需要重启工作台才生效。 */
  requiresRestart: boolean;
  /** 已经生效的路径（重启后才是最终值）。 */
  paths: { dataDir: string; outputDir: string };
}

/** 检查目录是否可写（不存在就尝试创建）。返回错误信息或 null。 */
export function checkWritableDir(dirPath: string): string | null {
  const target = (dirPath ?? '').trim();
  if (!target) return '目录不能为空';
  try {
    const resolved = path.resolve(target);
    ensureDir(resolved);
    const probe = path.join(resolved, `.write-test-${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export class ConfigStore {
  readonly paths: Paths;
  /** 首次启动发生目录迁移时的提示，由入口写进日志。 */
  migrationNotice = '';
  private settings: AppSettings;

  constructor(dataDir?: string) {
    const envData = process.env.BOOK_STUDIO_DATA || process.env.ZHIHU_STUDIO_DATA;
    const initialDataDir = dataDir ?? envData ?? defaultDataDir();
    // 只有使用默认目录时才自动迁移；显式指定目录（含测试与环境变量）保持原样
    if (dataDir === undefined && !envData) this.migrationNotice = migrateLegacyData(initialDataDir);
    const stored = readJsonSync<Partial<AppSettings>>(path.join(path.resolve(initialDataDir), 'settings.json'), {});
    // 产物目录可以在设置里自定义；数据目录以启动参数/环境变量为准
    this.paths = resolvePaths(initialDataDir, stored.outputDir);
    ensureDir(this.paths.dataDir);
    ensureDir(this.paths.outputDir);
    ensureDir(this.paths.logsDir);
    ensureDir(this.paths.runDir);
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      dataDir: this.paths.dataDir,
      outputDir: this.paths.outputDir,
    };
    // 早期版本默认「高清」，默认值后来改成「原图」，但已写入文件的旧值不会被覆盖。
    // 一次性迁移旧默认值；用户之后手动选高清仍会被尊重（迁移后值已不是 hd）。
    if (stored.defaultImageMode === 'hd') {
      this.settings.defaultImageMode = DEFAULT_SETTINGS.defaultImageMode;
      this.persist();
    }
    // 同理：主题的旧默认值是「浅色」，「跟随系统」是 2026-12-14 才加的。
    // 文件里躺着 light 且用户从没亲手选过（没有 themeExplicit 标记）→ 那是当年的默认值，
    // 不迁移的话界面上永远显示「浅色」，用户会以为「默认跟随系统」这个改动没生效。
    if (!stored.themeExplicit && stored.theme === 'light') {
      this.settings.theme = DEFAULT_SETTINGS.theme;
      this.persist();
    }
    if (!fs.existsSync(this.paths.settingsFile)) this.persist();
  }

  get(): AppSettings {
    return this.settings;
  }

  /**
   * 局部更新。
   *
   * - `outputDir`：立即可改，会创建目录并校验可写，工作区/产物随之切换；
   * - `dataDir`：应用状态（设置/任务/日志/登录态）的位置，改了需要重启；
   *   这里会把设置与任务清单**预写**到新目录，重启后不用重新配置。
   */
  update(patch: Partial<AppSettings>): UpdateResult {
    const next: AppSettings = { ...this.settings, ...patch };
    // 用户亲手改过主题（界面选一下就会保存）之后，就再也不该被「旧默认值迁移」改回去。
    if (typeof patch.theme === 'string') next.themeExplicit = true;
    if (typeof next.requestDelay === 'number') {
      next.requestDelay = Math.min(30, Math.max(0.2, next.requestDelay));
    }
    if (typeof next.detailConcurrency === 'number') {
      next.detailConcurrency = Math.min(4, Math.max(1, Math.round(next.detailConcurrency)));
    }
    if (typeof next.imageConcurrency === 'number') {
      next.imageConcurrency = Math.min(8, Math.max(1, Math.round(next.imageConcurrency)));
    }
    if (typeof next.chromeDebugPort === 'number') {
      next.chromeDebugPort = Math.min(65535, Math.max(1024, Math.round(next.chromeDebugPort)));
    }

    let requiresRestart = false;

    // ---------- 产物目录：立即生效
    const wantedOutput = (next.outputDir ?? '').trim();
    if (wantedOutput && path.resolve(wantedOutput) !== path.resolve(this.paths.outputDir)) {
      const problem = checkWritableDir(wantedOutput);
      if (problem) throw new Error(`产物目录不可用：${problem}`);
      const resolved = path.resolve(wantedOutput);
      this.paths.outputDir = resolved;
      next.outputDir = resolved;
      ensureDir(resolved);
    } else {
      next.outputDir = this.paths.outputDir;
    }

    // ---------- 应用数据目录：需要重启，先把配置预写到新位置
    const wantedData = (next.dataDir ?? '').trim();
    if (wantedData && path.resolve(wantedData) !== path.resolve(this.paths.dataDir)) {
      const problem = checkWritableDir(wantedData);
      if (problem) throw new Error(`数据目录不可用：${problem}`);
      const resolved = path.resolve(wantedData);
      requiresRestart = true;
      next.dataDir = resolved;
      // 预写设置与任务清单，重启后直接沿用
      const targetSettingsFile = path.join(resolved, 'settings.json');
      const targetTasksFile = path.join(resolved, 'tasks.json');
      writeJsonAtomicSync(targetSettingsFile, next, 2);
      if (!fs.existsSync(targetTasksFile) && fs.existsSync(this.paths.tasksFile)) {
        try {
          fs.copyFileSync(this.paths.tasksFile, targetTasksFile);
        } catch {
          /* 复制失败不阻塞保存 */
        }
      }
      const targetRunsFile = path.join(resolved, 'task-runs.json');
      if (!fs.existsSync(targetRunsFile) && fs.existsSync(this.paths.runsFile)) {
        try {
          fs.copyFileSync(this.paths.runsFile, targetRunsFile);
        } catch {
          /* 复制失败不阻塞保存 */
        }
      }
    } else {
      next.dataDir = this.paths.dataDir;
    }

    this.settings = next;
    this.persist();
    return {
      settings: this.settings,
      requiresRestart,
      paths: { dataDir: this.paths.dataDir, outputDir: this.paths.outputDir },
    };
  }

  persist(): void {
    writeJsonAtomicSync(this.paths.settingsFile, this.settings, 2);
  }
}
