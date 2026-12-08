import type { ElkNode } from "elkjs/lib/elk-api";
import elkWorkerUrl from "elkjs/lib/elk-worker.min.js?url";
import type {
  ArchitectureViewMode,
  GraphEdge,
  GraphNode,
  ProjectGraphIR,
} from "../types/graphIr";
import {
  computeDeterministicLayeredLayout,
  computeLayeredLayout,
} from "./elkEngine";
import type {
  ElkLayoutAdapter,
  GraphLayoutResult,
  LayoutDirection,
  LayoutRequest,
} from "./elkTypes";

const DEFAULT_WORKER_TIMEOUT_MS = 5000;
const DEFAULT_MAIN_THREAD_TIMEOUT_MS = 5000;

interface ElkWorkerProtocolMessage {
  id: number;
  data?: ElkNode;
  error?: unknown;
}

interface PendingCommand {
  resolve: (value: ElkNode) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface MinimalWebWorker {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export interface ElkWorkerClientOptions {
  /** 自定义 Worker 工厂（用于测试异常、僵尸恢复与超时降级） */
  workerFactory?: (url: string) => MinimalWebWorker;
  /** Worker 脚本 URL（默认指向 Vite 静态资源 `elkjs/lib/elk-worker.min.js?url`） */
  workerUrl?: string;
  /** Worker 单次排版超时毫秒数 */
  workerTimeoutMs?: number;
  /** 主线程 ELK 降级超时毫秒数 */
  mainThreadTimeoutMs?: number;
  /** 自定义主线程 ELK 适配器（便于测试主线程也异常时的终极确定性兜底） */
  mainThreadAdapterFactory?: () => Promise<ElkLayoutAdapter>;
}

/** 根据视图粒度（汇报精简 / 工程详细）选取当前要排版与导出的真实节点和边集合。 */
export function selectGraphForViewMode(
  ir: ProjectGraphIR,
  viewMode: ArchitectureViewMode
): {
  nodes: GraphNode[];
  edges: GraphEdge[];
  aggregationNote: string | null;
  collapsedToTopLevel: boolean;
} {
  if (
    viewMode === "compact" &&
    ir.compactGraph &&
    ir.compactGraph.nodes.length > 0
  ) {
    return {
      nodes: ir.compactGraph.nodes,
      edges: ir.compactGraph.edges,
      aggregationNote: ir.compactGraph.aggregationNote ?? null,
      collapsedToTopLevel: Boolean(ir.compactGraph.collapsedToTopLevel),
    };
  }
  return {
    nodes: ir.nodes,
    edges: ir.edges,
    aggregationNote: null,
    collapsedToTopLevel: false,
  };
}

function formatElkError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message?: unknown }).message ?? err);
  }
  return String(err);
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * 受管原生 ELK Web Worker 桥接器：
 * - 直接加载官方 classic 脚本 `elkjs/lib/elk-worker.min.js`，规避 `elk.bundled.js` 在自定义 ESM Worker 中
 *   因 `document === undefined && self !== undefined` 跳过 `FakeWorker` 导出导致的顶层崩溃；
 * - 完整捕获 `onerror`、`onmessageerror` 与请求超时，一旦异常立即 `terminate()` 并置空引用，杜绝僵尸 Worker。
 */
class ManagedElkWorkerBridge implements ElkLayoutAdapter {
  private worker: MinimalWebWorker | null = null;
  private registerPromise: Promise<void> | null = null;
  private msgSeq = 0;
  private pending = new Map<number, PendingCommand>();
  private readonly workerUrl: string;
  private readonly workerFactory: (url: string) => MinimalWebWorker;
  private readonly timeoutMs: number;

  constructor(options: {
    workerUrl: string;
    workerFactory: (url: string) => MinimalWebWorker;
    timeoutMs: number;
  }) {
    this.workerUrl = options.workerUrl;
    this.workerFactory = options.workerFactory;
    this.timeoutMs = options.timeoutMs;
  }

  private failAndReset(reason: Error): void {
    const activeWorker = this.worker;
    this.worker = null;
    this.registerPromise = null;

    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
      this.pending.delete(id);
    }

    if (activeWorker) {
      try {
        activeWorker.terminate();
      } catch {
        // 忽略已终止 Worker 的清理异常
      }
    }
  }

  private ensureWorker(): MinimalWebWorker {
    if (this.worker) {
      return this.worker;
    }

    const instance = this.workerFactory(this.workerUrl);
    instance.onmessage = (event: MessageEvent) => {
      const msg = event.data as ElkWorkerProtocolMessage | undefined;
      if (!msg || typeof msg.id !== "number") return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(formatElkError(msg.error)));
      } else {
        entry.resolve(msg.data as ElkNode);
      }
    };

    instance.onerror = (event: ErrorEvent) => {
      const detail = event?.message || "ELK Worker runtime error";
      this.failAndReset(new Error(detail));
    };

    instance.onmessageerror = () => {
      this.failAndReset(new Error("ELK Worker message deserialization error"));
    };

    this.worker = instance;
    return instance;
  }

  private sendCommand(
    payload: Record<string, unknown>,
    timeoutLabel: string
  ): Promise<ElkNode> {
    const worker = this.ensureWorker();
    const id = ++this.msgSeq;

    return new Promise<ElkNode>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.failAndReset(
          new Error(`ELK Worker ${timeoutLabel} 超时（>${this.timeoutMs}ms）`)
        );
        reject(
          new Error(`ELK Worker ${timeoutLabel} 超时（>${this.timeoutMs}ms）`)
        );
      }, this.timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      try {
        worker.postMessage({ ...payload, id });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        const wrapped = new Error(
          `ELK Worker postMessage 失败：${formatElkError(err)}`
        );
        this.failAndReset(wrapped);
        reject(wrapped);
      }
    });
  }

  private ensureRegistered(): Promise<void> {
    if (!this.registerPromise) {
      this.registerPromise = this.sendCommand(
        {
          cmd: "register",
          algorithms: ["layered"],
        },
        "初始化注册"
      ).then(() => undefined);
      // 防止 register 失败产生未捕获的 Rejection，并重置 registerPromise 供下次重建
      this.registerPromise.catch(() => {
        this.registerPromise = null;
      });
    }
    return this.registerPromise;
  }

  async layout(graph: ElkNode): Promise<ElkNode> {
    await this.ensureRegistered();
    return this.sendCommand(
      {
        cmd: "layout",
        graph,
        layoutOptions: graph.layoutOptions ?? {},
        options: {
          logging: false,
          measureExecutionTime: false,
        },
      },
      "排版"
    );
  }

  dispose(): void {
    this.failAndReset(new Error("ELK Worker disposed"));
  }
}

/**
 * 封装 ELKjs 异步排版客户端，提供三级容错保障：
 * 1. 首选官方原生 `elk-worker.min.js` 独立 Web Worker 线程，不阻塞 UI 主线程；
 * 2. 若 Worker 不可用、启动报错或超时，自动销毁失效 Worker 并无缝降级到主线程真实 `elkjs`；
 * 3. 若主线程 `elkjs` 仍失败或超时，自动兜底到纯确定性分层坐标排布，确保绝不永久白屏卡死。
 */
export class ElkLayoutWorkerClient {
  private bridge: ManagedElkWorkerBridge | null = null;
  private seq = 0;
  private readonly workerUrl: string;
  private readonly customWorkerFactory?: (url: string) => MinimalWebWorker;
  private readonly workerTimeoutMs: number;
  private readonly mainThreadTimeoutMs: number;
  private readonly mainThreadAdapterFactory?: () => Promise<ElkLayoutAdapter>;

  constructor(options: ElkWorkerClientOptions = {}) {
    this.workerUrl = options.workerUrl ?? elkWorkerUrl;
    this.customWorkerFactory = options.workerFactory;
    this.workerTimeoutMs = options.workerTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
    this.mainThreadTimeoutMs =
      options.mainThreadTimeoutMs ?? DEFAULT_MAIN_THREAD_TIMEOUT_MS;
    this.mainThreadAdapterFactory = options.mainThreadAdapterFactory;
  }

  private getWorkerBridge(): ManagedElkWorkerBridge | null {
    const factory =
      this.customWorkerFactory ??
      (typeof Worker !== "undefined"
        ? (url: string) => new Worker(url)
        : null);

    if (!factory) {
      return null;
    }

    if (!this.bridge) {
      this.bridge = new ManagedElkWorkerBridge({
        workerUrl: this.workerUrl,
        workerFactory: factory,
        timeoutMs: this.workerTimeoutMs,
      });
    }
    return this.bridge;
  }

  async layoutGraph(
    ir: ProjectGraphIR,
    direction: LayoutDirection,
    hideUtilities: boolean,
    viewMode: ArchitectureViewMode = "compact",
    showMiddleware = true
  ): Promise<GraphLayoutResult> {
    const requestId = ++this.seq;
    const active = selectGraphForViewMode(ir, viewMode);
    const payload: LayoutRequest = {
      requestId,
      direction,
      hideUtilities,
      showMiddleware,
      layers: ir.layers,
      nodes: active.nodes.map((n) => ({
        id: n.id,
        label: n.label,
        originalLabel: n.originalLabel,
        customName: n.customName,
        qualifiedName: n.qualifiedName,
        kind: n.kind,
        layer: n.layer,
        language: n.language,
        fileCount: n.fileCount,
        lineCount: n.lineCount,
        isUtility: n.isUtility,
        hidden: n.hidden,
        collapsed: n.collapsed,
        highlighted: n.highlighted,
      })),
      edges: active.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        kind: e.kind,
        label: e.label,
        weight: e.weight,
        isCircular: e.isCircular,
      })),
    };

    // Tier 1: 原生 ELK Web Worker 线程排版
    const bridge = this.getWorkerBridge();
    if (bridge) {
      try {
        return await withTimeout(
          computeLayeredLayout(payload, {
            elkAdapter: bridge,
            engineMode: "worker",
            propagateAdapterError: true,
          }),
          this.workerTimeoutMs + 500,
          `ELK Worker 排版整体超时（>${this.workerTimeoutMs}ms）`
        );
      } catch (workerErr) {
        // 销毁失效 Worker，彻底杜绝僵尸 Worker 复用，随后自动降级到主线程真实 ELK
        bridge.dispose();
        console.warn(
          "[RepoAtlas] ELK Web Worker 排版异常，自动降级至主线程 ELK：",
          workerErr
        );
      }
    }

    // Tier 2: 主线程真实 ELKjs 排版（Node/Vitest 或 Worker 异常时）
    try {
      const mainAdapter = this.mainThreadAdapterFactory
        ? await this.mainThreadAdapterFactory()
        : undefined;
      return await withTimeout(
        computeLayeredLayout(payload, {
          elkAdapter: mainAdapter,
          engineMode: "main-thread",
          propagateAdapterError: true,
        }),
        this.mainThreadTimeoutMs,
        `主线程 ELK 排版超时（>${this.mainThreadTimeoutMs}ms）`
      );
    } catch (mainErr) {
      console.warn(
        "[RepoAtlas] 主线程 ELK 排版失败，启用确定性分层兜底排版：",
        mainErr
      );
      // Tier 3: 纯确定性分层坐标兜底，保证 100% 出图永不白屏
      return computeDeterministicLayeredLayout(
        payload,
        `ELK 引擎异常，已自动使用确定性分层排版兜底（${formatElkError(mainErr)}）`
      );
    }
  }

  dispose(): void {
    if (this.bridge) {
      this.bridge.dispose();
      this.bridge = null;
    }
  }
}

export const sharedElkWorker = new ElkLayoutWorkerClient();
