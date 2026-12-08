import type {
  GraphEdge,
  GraphNode,
  NodeAnnotation,
  NodeAnnotationPatch,
  ProjectAnnotations,
  ProjectGraphIR,
} from "../types/graphIr";

const STORAGE_PREFIX = "repoatlas:annotations:v1:";

export function createEmptyAnnotations(projectId: string): ProjectAnnotations {
  return {
    projectId,
    updatedAt: new Date().toISOString(),
    nodes: {},
  };
}

export function isAnnotationEmpty(ann: NodeAnnotation | undefined): boolean {
  if (!ann) return true;
  return (
    (!ann.customName || ann.customName.trim().length === 0) &&
    !ann.hidden &&
    !ann.collapsed &&
    !ann.highlighted
  );
}

/** 浏览器纯预览模式下的本地微调降级持久化（严禁写入目标代码目录）。 */
export function loadLocalStorageAnnotations(
  projectId: string
): ProjectAnnotations {
  if (typeof window === "undefined" || !window.localStorage) {
    return createEmptyAnnotations(projectId);
  }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${projectId}`);
    if (!raw) return createEmptyAnnotations(projectId);
    const parsed = JSON.parse(raw) as ProjectAnnotations;
    if (!parsed || typeof parsed.nodes !== "object") {
      return createEmptyAnnotations(projectId);
    }
    return parsed;
  } catch {
    return createEmptyAnnotations(projectId);
  }
}

export function saveLocalStorageAnnotations(
  annotations: ProjectAnnotations
): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      `${STORAGE_PREFIX}${annotations.projectId}`,
      JSON.stringify(annotations)
    );
  } catch {
    // 忽略浏览器隐私模式配额错误
  }
}

export function patchAnnotationsInMemory(
  current: ProjectAnnotations,
  nodeId: string,
  patch: NodeAnnotationPatch
): ProjectAnnotations {
  const prev = current.nodes[nodeId] ?? {
    customName: null,
    hidden: false,
    collapsed: false,
    highlighted: false,
  };

  const next: NodeAnnotation = {
    customName:
      patch.customName !== undefined
        ? patch.customName && patch.customName.trim().length > 0
          ? patch.customName.trim()
          : null
        : prev.customName ?? null,
    hidden: patch.hidden !== undefined ? patch.hidden : prev.hidden,
    collapsed: patch.collapsed !== undefined ? patch.collapsed : prev.collapsed,
    highlighted:
      patch.highlighted !== undefined ? patch.highlighted : prev.highlighted,
  };

  const nextNodes = { ...current.nodes };
  if (isAnnotationEmpty(next)) {
    delete nextNodes[nodeId];
  } else {
    nextNodes[nodeId] = next;
  }

  return {
    projectId: current.projectId,
    updatedAt: new Date().toISOString(),
    nodes: nextNodes,
  };
}

export function restoreHiddenInMemory(
  current: ProjectAnnotations,
  nodeIds?: string[]
): ProjectAnnotations {
  const targetSet = nodeIds ? new Set(nodeIds) : null;
  const nextNodes: Record<string, NodeAnnotation> = {};
  for (const [id, ann] of Object.entries(current.nodes)) {
    const shouldRestore = !targetSet || targetSet.has(id);
    const updated: NodeAnnotation = shouldRestore
      ? { ...ann, hidden: false }
      : ann;
    if (!isAnnotationEmpty(updated)) {
      nextNodes[id] = updated;
    }
  }
  return {
    projectId: current.projectId,
    updatedAt: new Date().toISOString(),
    nodes: nextNodes,
  };
}

function applyNodeAnnotation(
  node: GraphNode,
  ann?: NodeAnnotation
): GraphNode {
  const originalLabel = node.originalLabel ?? node.label;
  const customName =
    ann?.customName && ann.customName.trim().length > 0
      ? ann.customName.trim()
      : null;

  return {
    ...node,
    originalLabel,
    customName,
    label: customName ?? originalLabel,
    hidden: Boolean(ann?.hidden),
    collapsed: Boolean(ann?.collapsed),
    highlighted: Boolean(ann?.highlighted),
  };
}

/** 将稳定语义 ID 对应的用户微调状态合并到整个 ProjectGraphIR（含详细视图与精简视图）。 */
export function applyAnnotationsToGraphIr(
  ir: ProjectGraphIR,
  annotations: ProjectAnnotations
): ProjectGraphIR {
  return {
    ...ir,
    nodes: ir.nodes.map((n) => applyNodeAnnotation(n, annotations.nodes[n.id])),
    compactGraph: ir.compactGraph
      ? {
          ...ir.compactGraph,
          nodes: ir.compactGraph.nodes.map((n) =>
            applyNodeAnnotation(n, annotations.nodes[n.id])
          ),
        }
      : ir.compactGraph,
  };
}

/**
 * 计算因节点设置「折叠子节点」而应临时折叠隐藏的下游子节点集合，
 * 同时返回每个折叠节点折叠掉的子节点计数（用于在卡片上显示 `+N 已折叠` 徽标）。
 */
export function computeCollapsedDescendants(
  nodes: GraphNode[],
  edges: GraphEdge[]
): {
  hiddenByCollapse: Set<string>;
  collapsedChildCounts: Record<string, number>;
} {
  const collapsedIds = new Set(
    nodes.filter((n) => n.collapsed && !n.hidden).map((n) => n.id)
  );
  if (collapsedIds.size === 0) {
    return { hiddenByCollapse: new Set(), collapsedChildCounts: {} };
  }

  const outMap = new Map<string, string[]>();
  const inMap = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    const outs = outMap.get(edge.source) ?? [];
    outs.push(edge.target);
    outMap.set(edge.source, outs);

    const ins = inMap.get(edge.target) ?? [];
    ins.push(edge.source);
    inMap.set(edge.target, ins);
  }

  const hiddenByCollapse = new Set<string>();
  const collapsedChildCounts: Record<string, number> = {};

  for (const rootId of collapsedIds) {
    const queue = [...(outMap.get(rootId) ?? [])];
    const visited = new Set<string>([rootId]);
    let count = 0;

    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (visited.has(curr) || collapsedIds.has(curr)) continue;
      visited.add(curr);

      // 仅折叠其入边均来源于当前折叠子树（或已被隐藏）的节点，避免误伤其他主链路公共节点
      const parents = inMap.get(curr) ?? [];
      const exclusiveToCollapsed =
        parents.length > 0 &&
        parents.every(
          (p) => p === rootId || visited.has(p) || hiddenByCollapse.has(p)
        );

      if (exclusiveToCollapsed) {
        hiddenByCollapse.add(curr);
        count += 1;
        for (const next of outMap.get(curr) ?? []) {
          if (!visited.has(next)) {
            queue.push(next);
          }
        }
      }
    }

    if (count > 0) {
      collapsedChildCounts[rootId] = count;
    }
  }

  return { hiddenByCollapse, collapsedChildCounts };
}

/** 根据 IR 中已应用微调的节点还原 `ProjectAnnotations` 快照（用于与 Rust 首次加载状态对齐）。 */
export function extractAnnotationsFromIr(
  ir: ProjectGraphIR
): ProjectAnnotations {
  const nodes: Record<string, NodeAnnotation> = {};
  const collect = (list: GraphNode[]) => {
    for (const n of list) {
      const ann: NodeAnnotation = {
        customName: n.customName ?? null,
        hidden: Boolean(n.hidden),
        collapsed: Boolean(n.collapsed),
        highlighted: Boolean(n.highlighted),
      };
      if (!isAnnotationEmpty(ann)) {
        nodes[n.id] = ann;
      }
    }
  };
  collect(ir.nodes);
  if (ir.compactGraph) {
    collect(ir.compactGraph.nodes);
  }
  return {
    projectId: ir.projectId,
    updatedAt: new Date().toISOString(),
    nodes,
  };
}
