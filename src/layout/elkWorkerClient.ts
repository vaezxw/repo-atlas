import type {
  ArchitectureViewMode,
  GraphEdge,
  GraphNode,
  ProjectGraphIR,
} from "../types/graphIr";
import type {
  GraphLayoutResult,
  LayoutDirection,
  LayoutRequest,
  LayoutWorkerResponse,
} from "./elkTypes";

type PendingResolver = {
  resolve: (result: GraphLayoutResult) => void;
  reject: (reason?: unknown) => void;
};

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

/**
 * 封装 ELKjs Web Worker 客户端，确保 Layered 自动排版全程在独立线程运行，不阻塞 UI 主线程。
 */
export class ElkLayoutWorkerClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, PendingResolver>();

  private ensureWorker(): Worker | null {
    if (typeof Worker === "undefined") {
      return null;
    }
    if (!this.worker) {
      this.worker = new Worker(new URL("./elk.worker.ts", import.meta.url), {
        type: "module",
      });
      this.worker.onmessage = (event: MessageEvent<LayoutWorkerResponse>) => {
        const msg = event.data;
        const entry = this.pending.get(msg.requestId);
        if (!entry) return;
        this.pending.delete(msg.requestId);
        if (msg.ok && msg.result) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error || "ELK Worker layout failed"));
        }
      };
      this.worker.onerror = (event) => {
        for (const entry of this.pending.values()) {
          entry.reject(new Error(event.message || "ELK Worker runtime error"));
        }
        this.pending.clear();
      };
    }
    return this.worker;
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

    const worker = this.ensureWorker();
    if (!worker) {
      const { computeLayeredLayout } = await import("./elkEngine");
      return computeLayeredLayout(payload);
    }

    return new Promise<GraphLayoutResult>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      worker.postMessage(payload);
    });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
  }
}

export const sharedElkWorker = new ElkLayoutWorkerClient();
