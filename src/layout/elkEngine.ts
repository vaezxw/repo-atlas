import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import { isExternalMiddlewareNode, type LayerKind } from "../types/graphIr";
import { computeCollapsedDescendants } from "../utils/annotationsStore";
import type {
  GraphLayoutResult,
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

const elk = new ELK();

/**
 * 使用 ELKjs Layered 算法执行分层自动排版：
 * 1. 先按 4 层泳道对各层内部子图执行 ELK layered 排版，获得整洁的层内排布；
 * 2. 将非空泳道按 TB (DOWN) 或 LR (RIGHT) 顺序统一对齐并组合为分层泳道结构；
 * 3. 再用正交折线路由器计算跨层与层内连线路径，确保零重叠与视觉整洁。
 */
export async function computeLayeredLayout(
  req: LayoutRequest
): Promise<GraphLayoutResult> {
  const showMiddleware = req.showMiddleware ?? true;

  const hiddenByUserCount = req.nodes.filter((n) => Boolean(n.hidden)).length;
  const { hiddenByCollapse, collapsedChildCounts } = computeCollapsedDescendants(
    req.nodes as unknown as Parameters<typeof computeCollapsedDescendants>[0],
    req.edges as unknown as Parameters<typeof computeCollapsedDescendants>[1]
  );

  const hiddenUtilityCount = req.hideUtilities
    ? req.nodes.filter((n) => n.isUtility && !n.hidden).length
    : 0;
  const hiddenMiddlewareCount = !showMiddleware
    ? req.nodes.filter((n) => isExternalMiddlewareNode(n) && !n.hidden).length
    : 0;

  const visibleNodes = req.nodes.filter((n) => {
    if (n.hidden) return false;
    if (hiddenByCollapse.has(n.id)) return false;
    if (req.hideUtilities && n.isUtility) return false;
    if (!showMiddleware && isExternalMiddlewareNode(n)) return false;
    return true;
  });

  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = req.edges.filter(
    (e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target)
  );

  const sortedLayers = [...req.layers].sort((a, b) => a.order - b.order);
  const nodesByLayer = new Map<LayerKind, typeof visibleNodes>();
  for (const layer of sortedLayers) {
    nodesByLayer.set(layer.kind, []);
  }
  for (const node of visibleNodes) {
    const bucket = nodesByLayer.get(node.layer);
    if (bucket) {
      bucket.push(node);
    }
  }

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
      hiddenUtilityCount,
      hiddenMiddlewareCount,
      hiddenByUserCount,
      collapsedChildCount: hiddenByCollapse.size,
    };
  }

  // 第一步：使用 ELK layered 对每一层内部节点排版
  const intraDirection = req.direction === "DOWN" ? "RIGHT" : "DOWN";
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
    const intraEdges: ElkExtendedEdge[] = visibleEdges
      .filter((e) => layerNodeIds.has(e.source) && layerNodeIds.has(e.target))
      .map((e) => ({
        id: e.id,
        sources: [e.source],
        targets: [e.target],
      }));

    const elkGraph: ElkNode = {
      id: layer.id,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": intraDirection,
        "elk.spacing.nodeNode": "28",
        "elk.layered.spacing.nodeNodeBetweenLayers": "36",
        "elk.padding": "[top=0,left=0,bottom=0,right=0]",
        "elk.layered.nodePlacement.strategy": "SIMPLE",
      },
      children: layerNodes.map((n) => ({
        id: n.id,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      })),
      edges: intraEdges,
    };

    const laidOut = await elk.layout(elkGraph);
    const localNodes = (laidOut.children ?? []).map((child) => {
      const original = layerNodes.find((n) => n.id === child.id)!;
      return {
        node: original,
        x: Math.round(child.x ?? 0),
        y: Math.round(child.y ?? 0),
      };
    });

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

  // 第二步：按 DOWN (水平泳道堆叠) 或 RIGHT (垂直泳道并列) 对齐外框尺寸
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
          collapsedChildCount: collapsedChildCounts[local.node.id] ?? 0,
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
          collapsedChildCount: collapsedChildCounts[local.node.id] ?? 0,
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

  // 第三步：生成清晰的正交路由折线（带轻微扇出偏移避免多边重叠）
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
    if (!src || !dst) continue;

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
    hiddenUtilityCount,
    hiddenMiddlewareCount,
    hiddenByUserCount,
    collapsedChildCount: hiddenByCollapse.size,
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
      // 同层横向连接：若是循环回边走下方小弧，否则走水平直线或上方轻微折线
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
