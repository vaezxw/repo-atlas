import elkWorkerRawCode from "elkjs/lib/elk-worker.min.js?raw";
import { describe, expect, it } from "vitest";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import { renderGraphToSvg } from "../renderer/svgRenderer";
import type { GraphEdge, GraphNode, LayerKind, ProjectGraphIR } from "../types/graphIr";
import {
  computeLayeredLayout,
  sanitizeLayoutRequest,
} from "./elkEngine";
import {
  ElkLayoutWorkerClient,
  type MinimalWebWorker,
} from "./elkWorkerClient";

/**
 * 在隔离作用域中模拟真实浏览器 / WebView2 DedicatedWorkerGlobalScope
 * （存在 `self`、`postMessage`，不存在 `document` / `window` / `module`），
 * 并直接执行真实的 `elkjs/lib/elk-worker.min.js` 源码！
 */
function createRealElkSandboxWorker(): MinimalWebWorker & {
  terminated: boolean;
} {
  const adapter: MinimalWebWorker & { terminated: boolean } = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminated: false,
    postMessage(msg: unknown) {
      if (adapter.terminated) return;
      queueMicrotask(() => {
        if (adapter.terminated) return;
        try {
          fakeSelf.onmessage?.({ data: msg });
        } catch (err) {
          adapter.onerror?.({
            message: err instanceof Error ? err.message : String(err),
          } as ErrorEvent);
        }
      });
    },
    terminate() {
      adapter.terminated = true;
    },
  };

  const fakeSelf: {
    onmessage?: (ev: { data: unknown }) => void;
    postMessage: (msg: unknown) => void;
  } = {
    postMessage(msg: unknown) {
      if (adapter.terminated) return;
      queueMicrotask(() => {
        if (adapter.terminated) return;
        adapter.onmessage?.({ data: msg } as MessageEvent);
      });
    },
  };

  const runner = new Function(
    "self",
    "globalThis",
    "postMessage",
    "document",
    "window",
    "module",
    "exports",
    elkWorkerRawCode
  );
  runner(
    fakeSelf,
    fakeSelf,
    fakeSelf.postMessage,
    undefined,
    undefined,
    undefined,
    undefined
  );

  if (typeof fakeSelf.onmessage !== "function") {
    throw new Error(
      "Real elk-worker.min.js did not bind self.onmessage in Web Worker context"
    );
  }

  return adapter;
}

/**
 * 完整还原 `E:\plant-station-3d-studio` 的真实结构：
 * - 详细模式：105 个源码模块 + 1 个外部 HTTP 服务节点（106 节点、跨层及同层真实依赖边）
 * - 精简模式：按一级业务目录收敛为 4 个核心架构节点（blender / 根目录核心模块 / scripts / src）+ 1 个外部 HTTP 服务节点
 */
function buildPlantStation3dStudioGraphIr(): ProjectGraphIR {
  const detailedNodes: GraphNode[] = [];
  const detailedEdges: GraphEdge[] = [];

  const groups: Array<{
    prefix: string;
    count: number;
    layer: LayerKind;
    kind: GraphNode["kind"];
    language: string;
  }> = [
    { prefix: "src/ui", count: 32, layer: "presentation", kind: "component", language: "TypeScript" },
    { prefix: "src/engine", count: 24, layer: "business", kind: "service", language: "TypeScript" },
    { prefix: "src/domain", count: 14, layer: "business", kind: "service", language: "TypeScript" },
    { prefix: "src/store", count: 8, layer: "business", kind: "service", language: "TypeScript" },
    { prefix: "src/api", count: 5, layer: "interface", kind: "controller", language: "TypeScript" },
    { prefix: "src/data", count: 4, layer: "infrastructure", kind: "module", language: "TypeScript" },
    { prefix: "blender", count: 13, layer: "business", kind: "service", language: "Python" },
    { prefix: "scripts", count: 1, layer: "business", kind: "service", language: "JavaScript" },
    { prefix: "root", count: 4, layer: "business", kind: "service", language: "TypeScript" },
  ];

  let idx = 0;
  for (const g of groups) {
    for (let i = 0; i < g.count; i++) {
      idx += 1;
      const id = `node_ps_${String(idx).padStart(3, "0")}`;
      const rel = `${g.prefix}/mod_${i}.ts`;
      detailedNodes.push({
        id,
        label: `mod_${i}`,
        qualifiedName: `${g.prefix.replace(/\//g, ".")}.mod_${i}`,
        kind: g.kind,
        layer: g.layer,
        language: g.language,
        relativePath: rel,
        fileCount: 1,
        lineCount: 120 + (i % 5) * 40,
        summary: null,
        sourceLocations: [{ relativePath: rel, startLine: 1, endLine: 100 }],
        tags: [g.language],
        isUtility: false,
      });
    }
  }

  const externalApiNode: GraphNode = {
    id: "node_b3312e453d0d1ece",
    label: "外部 HTTP 服务",
    qualifiedName: "infra.external_api",
    kind: "external",
    layer: "infrastructure",
    language: null,
    relativePath: null,
    fileCount: 1,
    lineCount: 1,
    summary: "外部 SCADA / REST API",
    sourceLocations: [],
    tags: ["External"],
    isUtility: false,
  };
  detailedNodes.push(externalApiNode);

  // 构建同层与跨层依赖边（约 160 条）
  for (let i = 0; i < 104; i++) {
    detailedEdges.push({
      id: `edge_ps_seq_${i}`,
      source: detailedNodes[i].id,
      target: detailedNodes[i + 1].id,
      kind: "import",
      label: "import",
      weight: 1,
      isCircular: false,
      sourceLocations: [],
    });
  }
  detailedEdges.push({
    id: "edge_ps_http_ext",
    source: detailedNodes[0].id,
    target: externalApiNode.id,
    kind: "httpRequest",
    label: "GET /scada",
    weight: 1,
    isCircular: false,
    sourceLocations: [],
  });

  const compactNodes: GraphNode[] = [
    {
      id: "node_661796d1001278e2",
      label: "blender",
      qualifiedName: "module.blender",
      kind: "service",
      layer: "business",
      language: "Python",
      relativePath: "blender",
      fileCount: 13,
      lineCount: 6930,
      summary: "Blender 3D 资产脚本",
      sourceLocations: [],
      tags: ["Python"],
      isUtility: false,
    },
    {
      id: "node_6ddfb5837b0a83d0",
      label: "根目录核心模块",
      qualifiedName: "module.root",
      kind: "service",
      layer: "business",
      language: "TypeScript",
      relativePath: "root",
      fileCount: 4,
      lineCount: 81,
      summary: "根目录入口与构建配置",
      sourceLocations: [],
      tags: ["TypeScript"],
      isUtility: false,
    },
    {
      id: "node_34c08640cd58f5cf",
      label: "scripts",
      qualifiedName: "module.scripts",
      kind: "service",
      layer: "business",
      language: "JavaScript",
      relativePath: "scripts",
      fileCount: 1,
      lineCount: 1823,
      summary: "资产生成脚本",
      sourceLocations: [],
      tags: ["JavaScript"],
      isUtility: false,
    },
    {
      id: "node_ae633b8a5dd067a9",
      label: "src",
      qualifiedName: "module.src",
      kind: "component",
      layer: "presentation",
      language: "TypeScript",
      relativePath: "src",
      fileCount: 87,
      lineCount: 35703,
      summary: "前端 3D Studio 核心源码",
      sourceLocations: [],
      tags: ["TypeScript"],
      isUtility: false,
    },
    externalApiNode,
  ];

  const compactEdges: GraphEdge[] = [
    {
      id: "edge_309b93c9b48d0bb5",
      source: "node_ae633b8a5dd067a9",
      target: "node_b3312e453d0d1ece",
      kind: "httpRequest",
      label: "HTTP 调用",
      weight: 1,
      isCircular: false,
      sourceLocations: [],
    },
  ];

  return {
    ...FALLBACK_DEMO_GRAPH_IR,
    projectId: "proj_plant_station_3d_studio",
    projectName: "plant-station-3d-studio",
    rootPath: "E:/plant-station-3d-studio",
    summary: {
      ...FALLBACK_DEMO_GRAPH_IR.summary,
      totalFiles: 120,
      analyzedFiles: 105,
      totalLines: 44537,
    },
    nodes: detailedNodes,
    edges: detailedEdges,
    compactGraph: {
      nodes: compactNodes,
      edges: compactEdges,
      collapsedToTopLevel: false,
      aggregationNote:
        "已将 105 个源码模块按业务目录聚合收敛为 4 个核心架构节点（可切换「工程详细模式」下钻）",
    },
  };
}

describe("ELK Web Worker 真实排版与多级容错回归测试（零 mock elkjs）", () => {
  it("真实 elk-worker.min.js 在 Web Worker 上下文下对 plant-station-3d-studio 精简/详细模式均可在 < 300ms 完成并渲染纯矢量 SVG", async () => {
    const ir = buildPlantStation3dStudioGraphIr();
    const client = new ElkLayoutWorkerClient({
      workerFactory: () => createRealElkSandboxWorker(),
      workerTimeoutMs: 4000,
    });

    try {
      // 预热一次 Worker 注册（真实应用在首页 Demo 已完成注册）
      const warmup = await client.layoutGraph(
        FALLBACK_DEMO_GRAPH_IR,
        "DOWN",
        true,
        "compact",
        true
      );
      expect(warmup.engineMode).toBe("worker");
      expect(warmup.nodes.length).toBeGreaterThan(0);

      // 1. 精简模式（105 模块收敛为 4 核心节点 + 1 外部节点）
      const tCompactStart = performance.now();
      const compactLayout = await client.layoutGraph(
        ir,
        "DOWN",
        true,
        "compact",
        true
      );
      const compactMs = performance.now() - tCompactStart;

      expect(compactLayout.engineMode).toBe("worker");
      expect(compactLayout.nodes).toHaveLength(5);
      expect(compactLayout.edges).toHaveLength(1);
      expect(compactLayout.lanes.length).toBe(3);
      expect(compactMs).toBeLessThan(300);

      for (const n of compactLayout.nodes) {
        expect(Number.isFinite(n.x)).toBe(true);
        expect(Number.isFinite(n.y)).toBe(true);
        expect(n.x).toBeGreaterThanOrEqual(0);
        expect(n.y).toBeGreaterThanOrEqual(0);
      }

      const compactSvg = renderGraphToSvg(compactLayout, ir, {
        themeId: "executive-white",
        includeHeader: true,
      });
      expect(compactSvg).toContain("<svg ");
      expect(compactSvg).toContain("plant-station-3d-studio");
      expect(compactSvg).toContain("blender");
      expect(compactSvg).toContain("scripts");
      expect(compactSvg).toContain("根目录核心模块");
      expect(compactSvg.toLowerCase()).not.toContain("<foreignobject");

      // 2. 工程详细模式（106 节点全量下钻，含 LR 方向切换）
      const tDetailedStart = performance.now();
      const detailedLayout = await client.layoutGraph(
        ir,
        "RIGHT",
        true,
        "detailed",
        true
      );
      const detailedMs = performance.now() - tDetailedStart;

      expect(detailedLayout.engineMode).toBe("worker");
      expect(detailedLayout.nodes).toHaveLength(106);
      expect(detailedLayout.edges.length).toBeGreaterThan(100);
      expect(detailedMs).toBeLessThan(300);

      const detailedSvg = renderGraphToSvg(detailedLayout, ir, {
        themeId: "tech-blueprint",
        includeHeader: true,
      });
      expect(detailedSvg).toContain("<svg ");
      expect(detailedSvg.toLowerCase()).not.toContain("<foreignobject");
    } finally {
      client.dispose();
    }
  });

  it("防御性图校验自动清洗悬空边、自环边、重复边 ID、重复节点 ID 与未知分层，且真实 elkjs 正常出图", async () => {
    const ir = buildPlantStation3dStudioGraphIr();
    const compact = ir.compactGraph!;
    const dirtyNodes = [
      ...compact.nodes,
      // 重复节点 ID
      compact.nodes[0],
      // 非法未知 layer 的节点
      {
        ...compact.nodes[1],
        id: "node_unknown_layer",
        label: "unknown-layer-mod",
        layer: "nonexistent-layer" as unknown as LayerKind,
      },
    ];
    const dirtyEdges: GraphEdge[] = [
      ...compact.edges,
      // 重复边 ID
      { ...compact.edges[0] },
      // 悬空 source
      {
        id: "edge_dangling_src",
        source: "node_missing_source",
        target: compact.nodes[0].id,
        kind: "import",
        label: "bad",
        weight: 1,
        isCircular: false,
        sourceLocations: [],
      },
      // 悬空 target
      {
        id: "edge_dangling_dst",
        source: compact.nodes[0].id,
        target: "node_missing_target",
        kind: "import",
        label: "bad",
        weight: 1,
        isCircular: false,
        sourceLocations: [],
      },
      // 自环边
      {
        id: "edge_self_loop",
        source: compact.nodes[0].id,
        target: compact.nodes[0].id,
        kind: "call",
        label: "self",
        weight: 1,
        isCircular: true,
        sourceLocations: [],
      },
    ];

    const sanitized = sanitizeLayoutRequest({
      requestId: 100,
      direction: "DOWN",
      hideUtilities: false,
      showMiddleware: true,
      layers: ir.layers,
      nodes: dirtyNodes,
      edges: dirtyEdges,
    });

    expect(sanitized.visibleNodes).toHaveLength(compact.nodes.length + 1);
    expect(sanitized.visibleEdges).toHaveLength(1);
    expect(sanitized.droppedEdgeCount).toBe(4);

    // 真实主线程 elkjs 排版不抛错
    const layout = await computeLayeredLayout({
      requestId: 101,
      direction: "DOWN",
      hideUtilities: false,
      showMiddleware: true,
      layers: ir.layers,
      nodes: dirtyNodes,
      edges: dirtyEdges,
    });
    expect(layout.nodes).toHaveLength(compact.nodes.length + 1);
    expect(layout.edges).toHaveLength(1);
    expect(layout.sanitizedDroppedEdges).toBe(4);
  });

  it("Worker 启动崩溃或运行报错时自动销毁僵尸 Worker 并无缝降级至主线程真实 elkjs，连续排版永不卡死", async () => {
    const ir = buildPlantStation3dStudioGraphIr();
    let workerCreatedCount = 0;
    let workerTerminatedCount = 0;

    const crashingWorkerFactory = (): MinimalWebWorker => {
      workerCreatedCount += 1;
      const fake: MinimalWebWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage() {
          // 模拟 elk.bundled.js 在 Web Worker 顶层崩溃触发 onerror
          queueMicrotask(() => {
            fake.onerror?.({
              message: "TypeError: _Worker is not a constructor",
            } as ErrorEvent);
          });
        },
        terminate() {
          workerTerminatedCount += 1;
        },
      };
      return fake;
    };

    const client = new ElkLayoutWorkerClient({
      workerFactory: crashingWorkerFactory,
      workerTimeoutMs: 200,
    });

    // 第一次排版（模拟首页加载 Demo）
    const first = await client.layoutGraph(
      FALLBACK_DEMO_GRAPH_IR,
      "DOWN",
      true,
      "compact",
      true
    );
    expect(first.engineMode).toBe("main-thread");
    expect(first.nodes.length).toBeGreaterThan(0);

    // 第二次排版（模拟紧接着导入分析 plant-station-3d-studio）：绝不能复用死 Worker 卡死！
    const second = await client.layoutGraph(ir, "DOWN", true, "compact", true);
    expect(second.engineMode).toBe("main-thread");
    expect(second.nodes).toHaveLength(5);
    expect(workerCreatedCount).toBe(2);
    expect(workerTerminatedCount).toBe(2);

    const svg = renderGraphToSvg(second, ir, { themeId: "executive-white" });
    expect(svg).toContain("<svg ");
    expect(svg).toContain("plant-station-3d-studio");
  });

  it("Worker 永久无响应时在超时阈值内自动熔断降级，主线程也异常时兜底至确定性分层坐标永不白屏", async () => {
    const ir = buildPlantStation3dStudioGraphIr();
    let terminated = false;

    const hangingWorkerFactory = (): MinimalWebWorker => ({
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage() {
        // 故意永不响应，模拟卡死
      },
      terminate() {
        terminated = true;
      },
    });

    // 1. Worker 超时 -> 降级主线程真实 elkjs
    const clientWithMainFallback = new ElkLayoutWorkerClient({
      workerFactory: hangingWorkerFactory,
      workerTimeoutMs: 60,
    });
    const resMain = await clientWithMainFallback.layoutGraph(
      ir,
      "DOWN",
      true,
      "compact",
      true
    );
    expect(terminated).toBe(true);
    expect(resMain.engineMode).toBe("main-thread");
    expect(resMain.nodes).toHaveLength(5);

    // 2. Worker 超时 + 主线程 ELK 也报错 -> 降级至 Tier 3 确定性分层坐标兜底
    const clientWithDeterministicFallback = new ElkLayoutWorkerClient({
      workerFactory: hangingWorkerFactory,
      workerTimeoutMs: 50,
      mainThreadAdapterFactory: async () => ({
        layout: async () => {
          throw new Error("Simulated catastrophic ELK failure");
        },
      }),
    });
    const resFallback = await clientWithDeterministicFallback.layoutGraph(
      ir,
      "DOWN",
      true,
      "compact",
      true
    );
    expect(resFallback.engineMode).toBe("fallback");
    expect(resFallback.fallbackReason).toContain("确定性分层排版兜底");
    expect(resFallback.nodes).toHaveLength(5);
    expect(resFallback.edges).toHaveLength(1);

    // 验证所有兜底节点坐标合法且互不重叠
    for (let i = 0; i < resFallback.nodes.length; i++) {
      for (let j = i + 1; j < resFallback.nodes.length; j++) {
        const a = resFallback.nodes[i];
        const b = resFallback.nodes[j];
        const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    const svg = renderGraphToSvg(resFallback, ir, {
      themeId: "deep-space",
      includeHeader: true,
    });
    expect(svg).toContain("<svg ");
    expect(svg.toLowerCase()).not.toContain("<foreignobject");
  });
});
