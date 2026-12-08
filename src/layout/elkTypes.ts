import type { ElkNode } from "elkjs/lib/elk-api";
import type { EdgeKind, LayerKind, NodeKind } from "../types/graphIr";

export type LayoutDirection = "DOWN" | "RIGHT";

export type LayoutEngineMode = "worker" | "main-thread" | "fallback";

export interface ElkLayoutAdapter {
  layout(graph: ElkNode): Promise<ElkNode>;
}

export interface LayoutRequest {
  requestId: number;
  direction: LayoutDirection;
  hideUtilities: boolean;
  showMiddleware?: boolean;
  layers: Array<{
    id: string;
    kind: LayerKind;
    name: string;
    description: string;
    order: number;
  }>;
  nodes: Array<{
    id: string;
    label: string;
    originalLabel?: string | null;
    customName?: string | null;
    qualifiedName: string;
    kind: NodeKind;
    layer: LayerKind;
    language?: string | null;
    fileCount: number;
    lineCount: number;
    isUtility: boolean;
    hidden?: boolean;
    collapsed?: boolean;
    highlighted?: boolean;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    kind: EdgeKind;
    label?: string | null;
    weight: number;
    isCircular: boolean;
  }>;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface PositionedLane {
  id: string;
  kind: LayerKind;
  name: string;
  description: string;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
  nodeCount: number;
}

export interface PositionedNode {
  id: string;
  label: string;
  originalLabel?: string | null;
  customName?: string | null;
  qualifiedName: string;
  kind: NodeKind;
  layer: LayerKind;
  language?: string | null;
  fileCount: number;
  lineCount: number;
  highlighted?: boolean;
  collapsed?: boolean;
  collapsedChildCount?: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  label?: string | null;
  weight: number;
  isCircular: boolean;
  points: Point2D[];
  labelPosition?: Point2D;
}

export interface GraphLayoutResult {
  direction: LayoutDirection;
  width: number;
  height: number;
  headerHeight: number;
  lanes: PositionedLane[];
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  hiddenUtilityCount: number;
  hiddenMiddlewareCount?: number;
  hiddenByUserCount?: number;
  collapsedChildCount?: number;
  engineMode?: LayoutEngineMode;
  fallbackReason?: string | null;
  sanitizedDroppedEdges?: number;
}

export interface LayoutWorkerResponse {
  requestId: number;
  ok: boolean;
  result?: GraphLayoutResult;
  error?: string;
}
