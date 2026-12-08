import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import { isExternalMiddlewareNode, type LayerKind } from "../types/graphIr";
import { computeCollapsedDescendants } from "../utils/annotationsStore";
import type {
  ElkLayoutAdapter,
  GraphLayoutResult,
  LayoutEngineMode,
  LayoutRequest,
  Point2D,
  PositionedEdge,
  PositionedLane,
  PositionedNode,
} from "./elkTypes";

const NODE_WIDTH = 224;
const NODE_HEIGHT = 76;
const HEADER_HEIGHT = 72;
const CANVAS_PADDING = 36;
const LANE_GAP = 28;
const LANE_HEADER_HEIGHT = 38;
const LANE_PADDING_X = 24;
const LANE_PADDING_Y = 20;
const FALLBACK_NODE_GAP_X = 28;
const FALLBACK_NODE_GAP_Y = 32;

const DEFAULT_LAYERS: LayoutRequest["layers"] = [
  {
    id: "layer_presentation",
    kind: "presentation",
    name: "表现层 / 前端视图",
    description: "UI 页面、组件与交互视图",
    order: 0,
  },
  {
    id: "layer_interface",
    kind: "interface",
    name: "接入层 / 接口路由",
    description: "API 路由、控制器与协议适配",
    order: 1,
  },
  {
    id: "layer_business",
    kind: "business",
    name: "核心业务层",
    description: "领域服务、状态编排与核心算法",
    order: 2,
  },
  {
    id: "layer_infrastructure",
    kind: "infrastructure",
    name: "基础设施与外部依赖",
    description: "存储、缓存、消息队列与外部服务",
    order: 3,
  },
];

export interface ComputeLayoutOptions {
  elkAdapter?: ElkLayoutAdapter | null;
  engineMode?: LayoutEngineMode;
  /**
   * 当传入外部 Worker 适配器时开启：若适配器自身失败/超时，则向上抛出，
   * 以便 ElkLayoutWorkerClient 立即销毁失效 Worker 并自动降级到主线程 ELK 或确定性排版。
   */
  propagateAdapterError?: boolean;
}

export interface SanitizedLayoutGraph {
  sortedLayers: LayoutRequest["layers"];
  visibleNodes: LayoutRequest["nodes"];
  visibleEdges: LayoutRequest["edges"];
  hiddenUtilityCount: number;
  hiddenMiddlewareCount: number;
  hiddenByUserCount: number;
  collapsedChildCount: number;
  collapsedChildCounts: Record<string, number>;
  droppedEdgeCount: number;
}

let cachedMainThreadElkPromise: Promise<ElkLayoutAdapter> | null = null;

/**
 * 懒加载主线程 / Node.js 可用的真实 `elkjs` 实例（`elk.bundled.js`）。
 * 注意：禁止在自定义 Web Worker 线程中加载 `elk.bundled.js`（其内置 `elk-worker.min.js` 在
 * `document === undefined && self !== undefined` 时会跳过 `FakeWorker` 导出导致 `new ELK()` 崩溃）。
 */
export async function getMainThreadElkAdapter(): Promise<ElkLayoutAdapter> {
  if (!cachedMainThreadElkPromise) {
    cachedMainThreadElkPromise = import("elkjs/lib/elk.bundled.js")
      .then((mod) => {
        const ElkCtor = (
          mod as unknown as {
            default?: new () => ElkLayoutAdapter;
          }
        ).default ?? (mod as unknown as new () => ElkLayoutAdapter);
        if (typeof ElkCtor !== "function") {
          throw new Error("elkjs bundled constructor unavailable");
        }
        return new ElkCtor();
      })
      .catch((err) => {
        cachedMainThreadElkPromise = null;
        throw err;
      });
  }
  return cachedMainThreadElkPromise;
}

/**
 * 防御性图校验与清洗：
 * 1. 去重重复节点 ID，忽略非法空 ID；
 * 2. 补齐缺失的 layers，并将未知 layer 节点兜底归入 business / 首个有效层；
 * 3. 过滤悬空边（source/target 不在可见节点集合中）、自环边（source === target）及重复边 ID。
 */
export function sanitizeLayoutRequest(req: LayoutRequest): SanitizedLayoutGraph {
  const showMiddleware = req.showMiddleware ?? true;

  // 节点按 ID 去重
  const dedupedNodes: LayoutRequest["nodes"] = [];
  const seenNodeIds = new Set<string>();
  for (const node of req.nodes ?? []) {
    if (!node || typeof node.id !== "string" || node.id.length === 0) {
      continue;
    }
    if (seenNodeIds.has(node.id)) {
      continue;
    }
    seenNodeIds.add(node.id);
    dedupedNodes.push(node);
  }

  const hiddenByUserCount = dedupedNodes.filter((n) => Boolean(n.hidden)).length;
  const { hiddenByCollapse, collapsedChildCounts } = computeCollapsedDescendants(
    dedupedNodes as unknown as Parameters<typeof computeCollapsedDescendants>[0],
    (req.edges ?? []) as unknown as Parameters<typeof computeCollapsedDescendants>[1]
  );

  const hiddenUtilityCount = req.hideUtilities
    ? dedupedNodes.filter((n) => n.isUtility && !n.hidden).length
    : 0;
  const hiddenMiddlewareCount = !showMiddleware
    ? dedupedNodes.filter((n) => isExternalMiddlewareNode(n) && !n.hidden).length
    : 0;

  const rawLayers =
    req.layers && req.layers.length > 0 ? req.layers : DEFAULT_LAYERS;
  const sortedLayers = [...rawLayers].sort((a, b) => a.order - b.order);
  const validLayerKinds = new Set<LayerKind>(sortedLayers.map((l) => l.kind));
  const fallbackLayerKind: LayerKind = validLayerKinds.has("business")
    ? "business"
    : sortedLayers[0].kind;

  const visibleNodes = dedupedNodes
    .filter((n) => {
      if (n.hidden) return false;
      if (hiddenByCollapse.has(n.id)) return false;
      if (req.hideUtilities && n.isUtility) return false;
      if (!showMiddleware && isExternalMiddlewareNode(n)) return false;
      return true;
    })
    .map((n) =>
      validLayerKinds.has(n.layer) ? n : { ...n, layer: fallbackLayerKind }
    );

  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
  const seenEdgeIds = new Set<string>();
  const visibleEdges: LayoutRequest["edges"] = [];
  let droppedEdgeCount = 0;

  for (let i = 0; i < (req.edges ?? []).length; i++) {
    const edge = req.edges[i];
    if (
      !edge ||
      typeof edge.source !== "string" ||
      typeof edge.target !== "string" ||
      edge.source === edge.target ||
      !visibleNodeIds.has(edge.source) ||
      !visibleNodeIds.has(edge.target)
    ) {
      droppedEdgeCount += 1;
      continue;
    }

    const normalizedId =
      typeof edge.id === "string" && edge.id.length > 0
        ? edge.id
        : `edge_${edge.source}_${edge.target}_${i}`;
    if (seenEdgeIds.has(normalizedId)) {
      droppedEdgeCount += 1;
      continue;
    }
    seenEdgeIds.add(normalizedId);
    visibleEdges.push(
      normalizedId === edge.id ? edge : { ...edge, id: normalizedId }
    );
  }

  return {
    sortedLayers,
    visibleNodes,
    visibleEdges,
    hiddenUtilityCount,
    hiddenMiddlewareCount,
    hiddenByUserCount,
    collapsedChildCount: hiddenByCollapse.size,
    collapsedChildCounts,
    droppedEdgeCount,
  };
}

/**
 * 确定性层内坐标兜底算法（零外部依赖、永不抛错）：
 * 使用基于拓扑入度的层级分配，将层内节点无重叠排布为整洁的行列网格。
 */
export function layoutLayerDeterministic(
  layerNodes: LayoutRequest["nodes"],
  intraEdges: Array<{ source: string; target: string }>,
  intraDirection: LayoutRequest["direction"]
): Array<{ node: LayoutRequest["nodes"][number]; x: number; y: number }> {
  if (layerNodes.length === 0) return [];

  const nodeIds = new Set(layerNodes.map((n) => n.id));
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const n of layerNodes) {
    inDegree.set(n.id, 0);
    adjacency.set(n.id, []);
  }
  for (const edge of intraEdges) {
    if (
      edge.source !== edge.target &&
      nodeIds.has(edge.source) &&
      nodeIds.has(edge.target)
    ) {
      adjacency.get(edge.source)!.push(edge.target);
      inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
    }
  }

  // Kahn 拓扑分层；存在环路时按剩余节点顺序平稳破环
  const rankMap = new Map<string, number>();
  const remaining = new Set(layerNodes.map((n) => n.id));
  let currentRank = 0;

  while (remaining.size > 0) {
    let wave = [...remaining].filter((id) => (inDegree.get(id) ?? 0) <= 0);
    if (wave.length === 0) {
      // 存在强连通环，取入度最小的节点破环
      let bestId = "";
      let bestDeg = Number.POSITIVE_INFINITY;
      for (const id of remaining) {
        const deg = inDegree.get(id) ?? 0;
        if (deg < bestDeg) {
          bestDeg = deg;
          bestId = id;
        }
      }
      wave = [bestId];
    }

    for (const id of wave) {
      rankMap.set(id, currentRank);
      remaining.delete(id);
    }
    for (const id of wave) {
      for (const next of adjacency.get(id) ?? []) {
        if (remaining.has(next)) {
          inDegree.set(next, Math.max(0, (inDegree.get(next) ?? 0) - 1));
        }
      }
    }
    currentRank += 1;
  }

  const buckets = new Map<number, LayoutRequest["nodes"]>();
  for (const node of layerNodes) {
    const rank = rankMap.get(node.id) ?? 0;
    const list = buckets.get(rank) ?? [];
    list.push(node);
    buckets.set(rank, list);
  }

  const maxPerRowOrCol = Math.max(
    4,
    Math.ceil(Math.sqrt(layerNodes.length))
  );
  const sortedRanks = [...buckets.keys()].sort((a, b) => a - b);
  const placed: Array<{
    node: LayoutRequest["nodes"][number];
    x: number;
    y: number;
  }> = [];

  if (intraDirection === "RIGHT") {
    // 泳道水平展开（DOWN 总体方向）：按 rank 从左向右，单 rank 过长自动换行
    let colCursor = 0;
    for (const rank of sortedRanks) {
      const group = buckets.get(rank) ?? [];
      if (sortedRanks.length === 1 && group.length > maxPerRowOrCol) {
        group.forEach((node, idx) => {
          const col = idx % maxPerRowOrCol;
          const row = Math.floor(idx / maxPerRowOrCol);
          placed.push({
            node,
            x: col * (NODE_WIDTH + FALLBACK_NODE_GAP_X),
            y: row * (NODE_HEIGHT + FALLBACK_NODE_GAP_Y),
          });
        });
      } else {
        group.forEach((node, row) => {
          placed.push({
            node,
            x: colCursor * (NODE_WIDTH + FALLBACK_NODE_GAP_X),
            y: row * (NODE_HEIGHT + FALLBACK_NODE_GAP_Y),
          });
        });
        colCursor += 1;
      }
    }
  } else {
    // 泳道垂直展开（RIGHT 总体方向）：按 rank 从上向下
    let rowCursor = 0;
    for (const rank of sortedRanks) {
      const group = buckets.get(rank) ?? [];
      if (sortedRanks.length === 1 && group.length > maxPerRowOrCol) {
        group.forEach((node, idx) => {
          const row = idx % maxPerRowOrCol;
          const col = Math.floor(idx / maxPerRowOrCol);
          placed.push({
            node,
            x: col * (NODE_WIDTH + FALLBACK_NODE_GAP_X),
            y: row * (NODE_HEIGHT + FALLBACK_NODE_GAP_Y),
          });
        });
      } else {
        group.forEach((node, col) => {
          placed.push({
            node,
            x: col * (NODE_WIDTH + FALLBACK_NODE_GAP_X),
            y: rowCursor * (NODE_HEIGHT + FALLBACK_NODE_GAP_Y),
          });
        });
        rowCursor += 1;
      }
    }
  }

  return placed;
}

/**
 * 终极兜底：纯确定性分层排版（完全不依赖 ELKjs，保证任何异常下 100% 出图不卡死）。
 */
export function computeDeterministicLayeredLayout(
  req: LayoutRequest,
  fallbackReason?: string
): GraphLayoutResult {
  const sanitized = sanitizeLayoutRequest(req);
  return assembleLayeredLayout(
    req,
    sanitized,
    (layerNodes, intraEdges, intraDirection) =>
      layoutLayerDeterministic(layerNodes, intraEdges, intraDirection),
    "fallback",
    fallbackReason ?? "已自动切换至确定性分层兜底排版"
  );
}

/**
 * 使用 ELKjs Layered 算法执行分层自动排版：
 * 1. 先执行防御性图校验（去重节点/边 ID、剔除悬空边与自环边、修复未知分层）；
 * 2. 按 4 层泳道对各层内部子图执行 ELK layered 排版，获得整洁的层内排布；
 * 3. 将非空泳道按 TB (DOWN) 或 LR (RIGHT) 顺序统一对齐并组合为分层泳道结构；
 * 4. 再用正交折线路由器计算跨层与层内连线路径，确保零重叠与视觉整洁。
 */
export async function computeLayeredLayout(
  req: LayoutRequest,
  options: ComputeLayoutOptions = {}
): Promise<GraphLayoutResult> {
  const sanitized = sanitizeLayoutRequest(req);
  const { sortedLayers, visibleNodes, visibleEdges } = sanitized;

  const nodesByLayer = bucketNodesByLayer(sortedLayers, visibleNodes);
  const activeLayers = sortedLayers.filter(
    (l) => (nodesByLayer.get(l.kind)?.length ?? 0) > 0
  );

  if (activeLayers.length === 0) {
    return {
      direction: req.direction,
      width: 960,
      height: 460,
      headerHeight: HEADER_HEIGHT,
      lanes: [],
      nodes: [],
      edges: [],
      hiddenUtilityCount: sanitized.hiddenUtilityCount,
      hiddenMiddlewareCount: sanitized.hiddenMiddlewareCount,
      hiddenByUserCount: sanitized.hiddenByUserCount,
      collapsedChildCount: sanitized.collapsedChildCount,
      engineMode: options.engineMode ?? (options.elkAdapter ? "worker" : "main-thread"),
      fallbackReason: null,
      sanitizedDroppedEdges: sanitized.droppedEdgeCount,
    };
  }

  let adapter: ElkLayoutAdapter;
  let engineMode: LayoutEngineMode =
    options.engineMode ?? (options.elkAdapter ? "worker" : "main-thread");

  if (options.elkAdapter) {
    adapter = options.elkAdapter;
  } else {
    try {
      adapter = await getMainThreadElkAdapter();
      engineMode = "main-thread";
    } catch (err) {
      if (options.propagateAdapterError) {
        throw err;
      }
      return computeDeterministicLayeredLayout(
        req,
        `主线程 ELK 初始化失败，已自动降级为确定性分层排版：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const intraDirection: LayoutRequest["direction"] =
    req.direction === "DOWN" ? "RIGHT" : "DOWN";
  const layerLocalNodes = new Map<
    string,
    Array<{ node: LayoutRequest["nodes"][number]; x: number; y: number }>
  >();
  let fallbackReason: string | null = null;

  for (const layer of activeLayers) {
    const layerNodes = nodesByLayer.get(layer.kind) ?? [];
    // 单节点泳道直接放置原点，避免无意义的 Worker IPC 与 ELK 计算开销
    if (layerNodes.length === 1) {
      layerLocalNodes.set(layer.id, [{ node: layerNodes[0], x: 0, y: 0 }]);
      continue;
    }

    const layerNodeIds = new Set(layerNodes.map((n) => n.id));
    const intraEdgesRaw = visibleEdges.filter(
      (e) =>
        e.source !== e.target &&
        layerNodeIds.has(e.source) &&
        layerNodeIds.has(e.target)
    );

    // 防御：确保传入 ELK 的边 ID 在当前子图内严格唯一
    const seenIntraIds = new Set<string>();
    const intraEdges: ElkExtendedEdge[] = [];
    for (let i = 0; i < intraEdgesRaw.length; i++) {
      const e = intraEdgesRaw[i];
      const safeId = seenIntraIds.has(e.id) ? `${e.id}__${i}` : e.id;
      seenIntraIds.add(safeId);
      intraEdges.push({
        id: safeId,
        sources: [e.source],
        targets: [e.target],
      });
    }

    // 外层使用独立正交折线路由器，ELK 内部无需计算昂贵的 ORTHOGONAL 边通道
    const layoutOptions: Record<string, string> = {
      "elk.algorithm": "layered",
      "elk.direction": intraDirection,
      "elk.edgeRouting": "POLYLINE",
      "elk.spacing.nodeNode": "28",
      "elk.layered.spacing.nodeNodeBetweenLayers": "36",
      "elk.padding": "[top=0,left=0,bottom=0,right=0]",
      "elk.layered.nodePlacement.strategy": "SIMPLE",
    };
    if (layerNodes.length > 20) {
      layoutOptions["elk.layered.thoroughness"] = "2";
      layoutOptions["elk.layered.crossingMinimization.greedySwitch.type"] = "OFF";
    }

    const elkGraph: ElkNode = {
      id: layer.id,
      layoutOptions,
      children: layerNodes.map((n) => ({
        id: n.id,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      })),
      edges: intraEdges,
    };

    try {
      const laidOut = await adapter.layout(elkGraph);
      const nodeLookup = new Map(layerNodes.map((n) => [n.id, n]));
      const localNodes: Array<{
        node: LayoutRequest["nodes"][number];
        x: number;
        y: number;
      }> = [];
      const placedIds = new Set<string>();

      for (const child of laidOut.children ?? []) {
        const original = nodeLookup.get(child.id);
        if (!original) continue;
        const x =
          typeof child.x === "number" && Number.isFinite(child.x)
            ? Math.round(child.x)
            : 0;
        const y =
          typeof child.y === "number" && Number.isFinite(child.y)
            ? Math.round(child.y)
            : 0;
        placedIds.add(original.id);
        localNodes.push({ node: original, x, y });
      }

      // 若 ELK 返回结果遗漏任意节点，使用确定性排版兜底该层
      if (localNodes.length !== layerNodes.length || placedIds.size !== layerNodes.length) {
        layerLocalNodes.set(
          layer.id,
          layoutLayerDeterministic(layerNodes, intraEdgesRaw, intraDirection)
        );
        fallbackReason = "ELK 返回节点不完整，已对局部泳道应用确定性坐标兜底";
      } else {
        layerLocalNodes.set(layer.id, localNodes);
      }
    } catch (err) {
      if (options.propagateAdapterError) {
        throw err;
      }
      layerLocalNodes.set(
        layer.id,
        layoutLayerDeterministic(layerNodes, intraEdgesRaw, intraDirection)
      );
      engineMode = "fallback";
      fallbackReason = `ELK 排版异常，已自动降级为确定性分层排版：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  return assembleLayeredLayout(
    req,
    sanitized,
    (layerNodes, intraEdges, dir, layerId) =>
      layerLocalNodes.get(layerId) ??
      layoutLayerDeterministic(layerNodes, intraEdges, dir),
    engineMode,
    fallbackReason
  );
}

function bucketNodesByLayer(
  sortedLayers: LayoutRequest["layers"],
  visibleNodes: LayoutRequest["nodes"]
): Map<LayerKind, LayoutRequest["nodes"]> {
  const nodesByLayer = new Map<LayerKind, LayoutRequest["nodes"]>();
  for (const layer of sortedLayers) {
    nodesByLayer.set(layer.kind, []);
  }
  const fallbackKind = sortedLayers[0]?.kind;
  for (const node of visibleNodes) {
    const bucket =
      nodesByLayer.get(node.layer) ??
      (fallbackKind ? nodesByLayer.get(fallbackKind) : undefined);
    if (bucket) {
      bucket.push(node);
    }
  }
  return nodesByLayer;
}

function assembleLayeredLayout(
  req: LayoutRequest,
  sanitized: SanitizedLayoutGraph,
  resolveLayerNodes: (
    layerNodes: LayoutRequest["nodes"],
    intraEdges: LayoutRequest["edges"],
    intraDirection: LayoutRequest["direction"],
    layerId: string
  ) => Array<{ node: LayoutRequest["nodes"][number]; x: number; y: number }>,
  engineMode: LayoutEngineMode,
  fallbackReason: string | null
): GraphLayoutResult {
  const { sortedLayers, visibleNodes, visibleEdges } = sanitized;
  const nodesByLayer = bucketNodesByLayer(sortedLayers, visibleNodes);
  const activeLayers = sortedLayers.filter(
    (l) => (nodesByLayer.get(l.kind)?.length ?? 0) > 0
  );

  if (activeLayers.length === 0) {
    return {
      direction: req.direction,
      width: 960,
      height: 460,
      headerHeight: HEADER_HEIGHT,
      lanes: [],
      nodes: [],
      edges: [],
      hiddenUtilityCount: sanitized.hiddenUtilityCount,
      hiddenMiddlewareCount: sanitized.hiddenMiddlewareCount,
      hiddenByUserCount: sanitized.hiddenByUserCount,
      collapsedChildCount: sanitized.collapsedChildCount,
      engineMode,
      fallbackReason,
      sanitizedDroppedEdges: sanitized.droppedEdgeCount,
    };
  }

  const intraDirection: LayoutRequest["direction"] =
    req.direction === "DOWN" ? "RIGHT" : "DOWN";
  const laneLayouts: Array<{
    layer: (typeof activeLayers)[number];
    innerWidth: number;
    innerHeight: number;
    localNodes: Array<{
      node: (typeof visibleNodes)[number];
      x: number;
      y: number;
    }>;
  }> = [];

  for (const layer of activeLayers) {
    const layerNodes = nodesByLayer.get(layer.kind) ?? [];
    const layerNodeIds = new Set(layerNodes.map((n) => n.id));
    const intraEdges = visibleEdges.filter(
      (e) =>
        e.source !== e.target &&
        layerNodeIds.has(e.source) &&
        layerNodeIds.has(e.target)
    );
    const localNodes = resolveLayerNodes(
      layerNodes,
      intraEdges,
      intraDirection,
      layer.id
    );

    const maxRight = localNodes.reduce(
      (acc, item) => Math.max(acc, item.x + NODE_WIDTH),
      NODE_WIDTH
    );
    const maxBottom = localNodes.reduce(
      (acc, item) => Math.max(acc, item.y + NODE_HEIGHT),
      NODE_HEIGHT
    );

    laneLayouts.push({
      layer,
      innerWidth: maxRight,
      innerHeight: maxBottom,
      localNodes,
    });
  }

  // 按 DOWN (水平泳道堆叠) 或 RIGHT (垂直泳道并列) 对齐外框尺寸
  const lanes: PositionedLane[] = [];
  const positionedNodes: PositionedNode[] = [];
  const nodeMap = new Map<string, PositionedNode>();

  let totalWidth = 0;
  let totalHeight = 0;

  if (req.direction === "DOWN") {
    const unifiedLaneWidth = Math.max(
      760,
      ...laneLayouts.map((l) => l.innerWidth + LANE_PADDING_X * 2)
    );
    let cursorY = HEADER_HEIGHT + CANVAS_PADDING;

    for (const item of laneLayouts) {
      const laneHeight =
        LANE_HEADER_HEIGHT + item.innerHeight + LANE_PADDING_Y * 2;
      const laneX = CANVAS_PADDING;
      const laneY = cursorY;

      lanes.push({
        id: item.layer.id,
        kind: item.layer.kind,
        name: item.layer.name,
        description: item.layer.description,
        order: item.layer.order,
        x: laneX,
        y: laneY,
        width: unifiedLaneWidth,
        height: laneHeight,
        nodeCount: item.localNodes.length,
      });

      // 泳道内水平居中，使架构图视觉对称稳重
      const offsetX =
        laneX + Math.round((unifiedLaneWidth - item.innerWidth) / 2);
      const offsetY = laneY + LANE_HEADER_HEIGHT + LANE_PADDING_Y;

      for (const local of item.localNodes) {
        const pn: PositionedNode = {
          id: local.node.id,
          label: local.node.label,
          originalLabel: local.node.originalLabel,
          customName: local.node.customName,
          qualifiedName: local.node.qualifiedName,
          kind: local.node.kind,
          layer: local.node.layer,
          language: local.node.language,
          fileCount: local.node.fileCount,
          lineCount: local.node.lineCount,
          highlighted: local.node.highlighted,
          collapsed: local.node.collapsed,
          collapsedChildCount: sanitized.collapsedChildCounts[local.node.id] ?? 0,
          x: offsetX + local.x,
          y: offsetY + local.y,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
        };
        positionedNodes.push(pn);
        nodeMap.set(pn.id, pn);
      }

      cursorY += laneHeight + LANE_GAP;
    }

    totalWidth = unifiedLaneWidth + CANVAS_PADDING * 2;
    totalHeight = cursorY - LANE_GAP + CANVAS_PADDING;
  } else {
    const unifiedLaneHeight = Math.max(
      420,
      ...laneLayouts.map(
        (l) => LANE_HEADER_HEIGHT + l.innerHeight + LANE_PADDING_Y * 2
      )
    );
    let cursorX = CANVAS_PADDING;

    for (const item of laneLayouts) {
      const laneWidth = Math.max(
        NODE_WIDTH + LANE_PADDING_X * 2,
        item.innerWidth + LANE_PADDING_X * 2
      );
      const laneX = cursorX;
      const laneY = HEADER_HEIGHT + CANVAS_PADDING;

      lanes.push({
        id: item.layer.id,
        kind: item.layer.kind,
        name: item.layer.name,
        description: item.layer.description,
        order: item.layer.order,
        x: laneX,
        y: laneY,
        width: laneWidth,
        height: unifiedLaneHeight,
        nodeCount: item.localNodes.length,
      });

      const offsetX = laneX + Math.round((laneWidth - item.innerWidth) / 2);
      const offsetY =
        laneY +
        LANE_HEADER_HEIGHT +
        Math.round(
          (unifiedLaneHeight - LANE_HEADER_HEIGHT - item.innerHeight) / 2
        );

      for (const local of item.localNodes) {
        const pn: PositionedNode = {
          id: local.node.id,
          label: local.node.label,
          originalLabel: local.node.originalLabel,
          customName: local.node.customName,
          qualifiedName: local.node.qualifiedName,
          kind: local.node.kind,
          layer: local.node.layer,
          language: local.node.language,
          fileCount: local.node.fileCount,
          lineCount: local.node.lineCount,
          highlighted: local.node.highlighted,
          collapsed: local.node.collapsed,
          collapsedChildCount: sanitized.collapsedChildCounts[local.node.id] ?? 0,
          x: offsetX + local.x,
          y: offsetY + local.y,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
        };
        positionedNodes.push(pn);
        nodeMap.set(pn.id, pn);
      }

      cursorX += laneWidth + LANE_GAP;
    }

    totalWidth = cursorX - LANE_GAP + CANVAS_PADDING;
    totalHeight = HEADER_HEIGHT + unifiedLaneHeight + CANVAS_PADDING * 2;
  }

  // 生成清晰的正交路由折线（带轻微扇出偏移避免多边重叠）
  const outCount = new Map<string, number>();
  const outTotal = new Map<string, number>();
  const inCount = new Map<string, number>();
  const inTotal = new Map<string, number>();

  for (const e of visibleEdges) {
    outTotal.set(e.source, (outTotal.get(e.source) ?? 0) + 1);
    inTotal.set(e.target, (inTotal.get(e.target) ?? 0) + 1);
  }

  const positionedEdges: PositionedEdge[] = [];
  for (let idx = 0; idx < visibleEdges.length; idx++) {
    const edge = visibleEdges[idx];
    const src = nodeMap.get(edge.source);
    const dst = nodeMap.get(edge.target);
    if (!src || !dst || src.id === dst.id) continue;

    const sIdx = outCount.get(edge.source) ?? 0;
    outCount.set(edge.source, sIdx + 1);
    const tIdx = inCount.get(edge.target) ?? 0;
    inCount.set(edge.target, tIdx + 1);

    const sTot = outTotal.get(edge.source) ?? 1;
    const tTot = inTotal.get(edge.target) ?? 1;

    const points = routeOrthogonalEdge(
      src,
      dst,
      req.direction,
      sIdx,
      sTot,
      tIdx,
      tTot,
      edge.isCircular,
      idx
    );

    const labelPosition = computeEdgeMidpoint(points);
    positionedEdges.push({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      kind: edge.kind,
      label: edge.label,
      weight: edge.weight,
      isCircular: edge.isCircular,
      points,
      labelPosition,
    });
  }

  return {
    direction: req.direction,
    width: Math.max(totalWidth, 820),
    height: Math.max(totalHeight, 440),
    headerHeight: HEADER_HEIGHT,
    lanes,
    nodes: positionedNodes,
    edges: positionedEdges,
    hiddenUtilityCount: sanitized.hiddenUtilityCount,
    hiddenMiddlewareCount: sanitized.hiddenMiddlewareCount,
    hiddenByUserCount: sanitized.hiddenByUserCount,
    collapsedChildCount: sanitized.collapsedChildCount,
    engineMode,
    fallbackReason,
    sanitizedDroppedEdges: sanitized.droppedEdgeCount,
  };
}

function fanOffset(index: number, total: number, spread: number): number {
  if (total <= 1) return 0;
  const ratio = index / (total - 1) - 0.5;
  return Math.round(ratio * spread);
}

function routeOrthogonalEdge(
  src: PositionedNode,
  dst: PositionedNode,
  direction: LayoutRequest["direction"],
  sIdx: number,
  sTot: number,
  tIdx: number,
  tTot: number,
  isCircular: boolean,
  edgeIndex: number
): Point2D[] {
  const sameRow = Math.abs(src.y - dst.y) < 10;
  const sameCol = Math.abs(src.x - dst.x) < 10;
  const jitter = ((edgeIndex % 5) - 2) * 4;

  if (direction === "DOWN") {
    if (sameRow) {
      const leftToRight = src.x < dst.x;
      const sx = leftToRight ? src.x + src.width : src.x;
      const dx = leftToRight ? dst.x : dst.x + dst.width;
      const offsetY = isCircular ? (leftToRight ? -10 : 12) : 0;
      const sy = src.y + src.height / 2 + offsetY;
      const dy = dst.y + dst.height / 2 + offsetY;
      return [
        { x: sx, y: sy },
        { x: dx, y: dy },
      ];
    }

    const downFlow = src.y < dst.y;
    const sx = src.x + src.width / 2 + fanOffset(sIdx, sTot, 48);
    const sy = downFlow ? src.y + src.height : src.y;
    const dx = dst.x + dst.width / 2 + fanOffset(tIdx, tTot, 48);
    const dy = downFlow ? dst.y : dst.y + dst.height;
    const midY = Math.round((sy + dy) / 2 + jitter);

    return [
      { x: sx, y: sy },
      { x: sx, y: midY },
      { x: dx, y: midY },
      { x: dx, y: dy },
    ];
  } else {
    if (sameCol) {
      const topToBottom = src.y < dst.y;
      const offsetX = isCircular ? (topToBottom ? -12 : 12) : 0;
      const sx = src.x + src.width / 2 + offsetX;
      const sy = topToBottom ? src.y + src.height : src.y;
      const dx = dst.x + dst.width / 2 + offsetX;
      const dy = topToBottom ? dst.y : dst.y + dst.height;
      return [
        { x: sx, y: sy },
        { x: dx, y: dy },
      ];
    }

    const leftToRight = src.x < dst.x;
    const sx = leftToRight ? src.x + src.width : src.x;
    const sy = src.y + src.height / 2 + fanOffset(sIdx, sTot, 32);
    const dx = leftToRight ? dst.x : dst.x + dst.width;
    const dy = dst.y + dst.height / 2 + fanOffset(tIdx, tTot, 32);
    const midX = Math.round((sx + dx) / 2 + jitter);

    return [
      { x: sx, y: sy },
      { x: midX, y: sy },
      { x: midX, y: dy },
      { x: dx, y: dy },
    ];
  }
}

function computeEdgeMidpoint(points: Point2D[]): Point2D {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 2) {
    return {
      x: Math.round((points[0].x + points[1].x) / 2),
      y: Math.round((points[0].y + points[1].y) / 2),
    };
  }
  const midIdx = Math.floor(points.length / 2);
  const p1 = points[midIdx - 1];
  const p2 = points[midIdx];
  return {
    x: Math.round((p1.x + p2.x) / 2),
    y: Math.round((p1.y + p2.y) / 2),
  };
}
