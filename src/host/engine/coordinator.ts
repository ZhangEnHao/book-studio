/**
 * 全局节奏协调器：多个引擎进程共用一份请求授权与压力反馈。
 *
 * 为什么必须有：档 2 每个联网任务各自一套本地节奏，N 个任务同时跑就把对知乎的
 * 请求率放大 N 倍，且各进程会「一起醒来」形成突发。这里集中发令牌（下一次最早
 * 允许发出的绝对时刻），任一进程遇到 403/429/5xx 时全员立即退让。
 *
 * 协议：本机 TCP，一行一个 JSON（与引擎包握手风格一致，绕开管道 stdio 限制）。
 * 请求 {"token":"...","cmd":"acquire|report|release","runId":"..."}
 * 应答 {"ok":true,"waitMs":0,"intervalMs":2000} / {"ok":false,"error":"..."}
 */
import net from 'node:net';

export interface CoordinatorReply {
  ok: boolean;
  waitMs?: number;
  intervalMs?: number;
  error?: string;
}

export interface CoordinatorOptions {
  initialMs?: number;
  minMs?: number;
  maxMs?: number;
  tightenRatio?: number;
  relaxRatio?: number;
  slowMs?: number;
}

interface CoordinatorRequest {
  token?: string;
  cmd?: string;
  runId?: string;
  status?: number;
  elapsedMs?: number;
}

export class RequestCoordinator {
  private server: net.Server | null = null;
  private port = 0;
  private readonly token = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly tightenRatio: number;
  private readonly relaxRatio: number;
  private readonly slowMs: number;
  private intervalMs: number;
  private nextAllowedAt = 0;
  /** 最近一次预约的 runId 与对应时刻，用于取消时回收尚未使用的空档。 */
  private lastReservation: { runId: string; slot: number } | null = null;

  constructor(options: CoordinatorOptions = {}) {
    this.minMs = Math.max(1, Math.trunc(options.minMs ?? 400));
    this.maxMs = Math.max(this.minMs, Math.trunc(options.maxMs ?? 12000));
    this.tightenRatio = options.tightenRatio ?? 0.85;
    this.relaxRatio = Math.max(
      1 / Math.max(1e-6, this.tightenRatio) * 1.5,
      options.relaxRatio ?? 2.0,
    );
    this.slowMs = options.slowMs ?? 1500;
    this.intervalMs = this.clamp(options.initialMs ?? 2000);
  }

  get running(): boolean {
    return this.server !== null;
  }

  get boundPort(): number {
    return this.port;
  }

  get authToken(): string {
    return this.token;
  }

  /** 传给引擎进程的环境变量：没有这些变量时包内退回本地节奏。 */
  env(): Record<string, string> {
    return {
      ZHIHU_STUDIO_COORDINATOR_HOST: '127.0.0.1',
      ZHIHU_STUDIO_COORDINATOR_PORT: String(this.port),
      ZHIHU_STUDIO_COORDINATOR_TOKEN: this.token,
    };
  }

  async start(): Promise<{ port: number; token: string }> {
    if (this.server) return { port: this.port, token: this.token };
    const server = net.createServer((socket) => this.handle(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    this.server = server;
    const address = server.address();
    this.port = typeof address === 'object' && address ? address.port : 0;
    return { port: this.port, token: this.token };
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** 通知协调器释放这个运行尚未使用的预约（任务取消/结束时调用）。 */
  async releaseRun(runId: string): Promise<void> {
    if (!this.server) return;
    const request = { token: this.token, cmd: 'release', runId };
    await new Promise<void>((resolve) => {
      const socket = net.connect({ port: this.port, host: '127.0.0.1' });
      socket.setTimeout(1500, () => {
        socket.destroy();
        resolve();
      });
      socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
      socket.on('data', () => {
        socket.destroy();
        resolve();
      });
      socket.on('error', () => resolve());
    });
  }

  private clamp(value: number): number {
    return Math.trunc(Math.max(this.minMs, Math.min(this.maxMs, value)));
  }

  private handle(socket: net.Socket): void {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const index = buffer.indexOf('\n');
      if (index === -1) return;
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      let reply: CoordinatorReply;
      try {
        reply = this.dispatch(JSON.parse(line) as CoordinatorRequest);
      } catch {
        reply = { ok: false, error: 'BAD_REQUEST' };
      }
      socket.end(`${JSON.stringify(reply)}\n`);
    });
    socket.on('error', () => undefined);
  }

  private dispatch(request: CoordinatorRequest): CoordinatorReply {
    if (request.token !== this.token) return { ok: false, error: 'FORBIDDEN' };
    const runId = String(request.runId ?? '');
    if (!runId) return { ok: false, error: 'BAD_RUN_ID' };
    if (request.cmd === 'acquire') return this.acquire(runId);
    if (request.cmd === 'report') return this.report(request);
    if (request.cmd === 'release') return this.release(runId);
    return { ok: false, error: 'UNKNOWN_COMMAND' };
  }

  private acquire(runId: string): CoordinatorReply {
    const now = Date.now();
    const waitMs = Math.max(0, this.nextAllowedAt - now);
    const slot = Math.max(now, this.nextAllowedAt);
    this.nextAllowedAt = slot + this.intervalMs;
    this.lastReservation = { runId, slot };
    return { ok: true, waitMs, intervalMs: this.intervalMs };
  }

  private release(runId: string): CoordinatorReply {
    // 只有最后一个预约还没被别的进程接走时才回收，避免把别人的令牌缩回去
    if (this.lastReservation?.runId === runId) {
      this.nextAllowedAt = Math.max(Date.now(), this.lastReservation.slot);
      this.lastReservation = null;
    }
    return { ok: true, intervalMs: this.intervalMs };
  }

  private report(request: CoordinatorRequest): CoordinatorReply {
    const status = Number(request.status ?? 0);
    const elapsed = Number(request.elapsedMs ?? 0);
    if (RequestCoordinator.isThrottleStatus(status)) {
      this.intervalMs = this.clamp(Math.trunc(this.intervalMs * this.relaxRatio));
    } else if (Number.isFinite(elapsed) && elapsed >= this.slowMs) {
      this.intervalMs = this.clamp(Math.trunc(this.intervalMs * this.relaxRatio));
    } else {
      this.intervalMs = this.clamp(Math.trunc(this.intervalMs * this.tightenRatio));
    }
    return { ok: true, intervalMs: this.intervalMs };
  }

  /** 与 Pacer.is_throttle_status 保持同一口径：403 / 429 / 5xx（G2/G3 待实测细化）。 */
  static isThrottleStatus(status: unknown): boolean {
    const code = Number(status);
    if (!Number.isFinite(code)) return false;
    return code === 403 || code === 429 || (code >= 500 && code <= 599);
  }
}
