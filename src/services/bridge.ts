import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  FALLBACK_DEMO_GRAPH_IR,
  FALLBACK_DISCOVERY_RESULT,
} from "../data/demoGraphIr";
import type {
  CallFlowGraph,
  DiscoveredProject,
  DiscoveryResult,
  EngineInfo,
  ExternalOpenResult,
  NodeAnnotationPatch,
  ProjectAnnotations,
  ProjectGraphIR,
  SourceTraceDetail,
} from "../types/graphIr";
import {
  applyAnnotationsToGraphIr,
  loadLocalStorageAnnotations,
  patchAnnotationsInMemory,
  restoreHiddenInMemory,
  saveLocalStorageAnnotations,
} from "../utils/annotationsStore";
import { buildCallFlowLocal } from "../utils/callFlowBuilder";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export async function fetchDemoGraphIr(): Promise<ProjectGraphIR> {
  if (!isTauriRuntime()) {
    const anns = loadLocalStorageAnnotations(FALLBACK_DEMO_GRAPH_IR.projectId);
    return applyAnnotationsToGraphIr(FALLBACK_DEMO_GRAPH_IR, anns);
  }
  return invoke<ProjectGraphIR>("get_demo_graph_ir");
}

export async function inspectLocalProject(
  rootPath: string
): Promise<DiscoveredProject> {
  if (!isTauriRuntime()) {
    const trimmed = rootPath.trim();
    if (!trimmed || trimmed.endsWith(".txt") || trimmed.endsWith(".json")) {
      throw new Error("请选择项目目录（当前路径不是有效文件夹）");
    }
    return {
      ...FALLBACK_DISCOVERY_RESULT.projects[0],
      name: trimmed.split(/[/\\]/).filter(Boolean).pop() ?? "demo-project",
      rootPath: trimmed,
      canonicalPath: trimmed.toLowerCase(),
      relativePath: ".",
    };
  }
  return invoke<DiscoveredProject>("inspect_project", { rootPath });
}

export async function discoverLocalProjects(
  parentPath: string,
  maxDepth = 3,
  scanId?: string
): Promise<DiscoveryResult> {
  if (!isTauriRuntime()) {
    return {
      ...FALLBACK_DISCOVERY_RESULT,
      parentPath: parentPath.trim() || FALLBACK_DISCOVERY_RESULT.parentPath,
    };
  }
  return invoke<DiscoveryResult>("discover_projects", {
    parentPath,
    maxDepth,
    scanId,
  });
}

export async function cancelLocalDiscovery(scanId?: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    return true;
  }
  return invoke<boolean>("cancel_discovery", { scanId });
}

export async function scanLocalProject(
  rootPath: string
): Promise<ProjectGraphIR> {
  if (!isTauriRuntime()) {
    const base: ProjectGraphIR = {
      ...FALLBACK_DEMO_GRAPH_IR,
      projectName:
        rootPath.split(/[/\\]/).filter(Boolean).pop() ??
        FALLBACK_DEMO_GRAPH_IR.projectName,
      rootPath,
    };
    const anns = loadLocalStorageAnnotations(base.projectId);
    return applyAnnotationsToGraphIr(base, anns);
  }
  return invoke<ProjectGraphIR>("scan_project", { rootPath });
}

export async function pickLocalDirectory(
  title = "选择要分析的本地代码项目目录"
): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    directory: true,
    multiple: false,
    title,
  });
  return typeof selected === "string" ? selected : null;
}

export async function fetchEngineInfo(): Promise<EngineInfo> {
  if (!isTauriRuntime()) {
    return {
      name: "repoatlas-core (browser-preview)",
      version: "0.1.0",
      offlineZeroAi: true,
      supportedLanguages: [
        "TypeScript",
        "JavaScript",
        "Vue",
        "Python",
        "Universal Topology",
      ],
    };
  }
  return invoke<EngineInfo>("get_engine_info");
}

/** F3.3：构建入口调用流程图/时序图数据（桌面端调用 Rust 内核，浏览器预览走同构本地构建器）。 */
export async function buildCallFlow(
  ir: ProjectGraphIR,
  entryIds: string[],
  maxDepth = 3,
  filterNoise = true
): Promise<CallFlowGraph> {
  if (!isTauriRuntime()) {
    return buildCallFlowLocal(ir, { entryIds, maxDepth, filterNoise });
  }
  return invoke<CallFlowGraph>("build_call_flow", {
    ir,
    entryIds,
    maxDepth,
    filterNoise,
  });
}

/** F4.2：获取节点或连线的源码溯源详情（含磁盘真实代码片段与原始注释）。 */
export async function fetchSourceTrace(
  ir: ProjectGraphIR,
  targetId: string,
  targetKind?: "node" | "edge"
): Promise<SourceTraceDetail | null> {
  if (!isTauriRuntime()) {
    return buildFallbackSourceTrace(ir, targetId, targetKind);
  }
  try {
    return await invoke<SourceTraceDetail>("get_source_trace", {
      ir,
      targetId,
      targetKind,
    });
  } catch {
    return buildFallbackSourceTrace(ir, targetId, targetKind);
  }
}

function buildFallbackSourceTrace(
  ir: ProjectGraphIR,
  targetId: string,
  targetKind?: "node" | "edge"
): SourceTraceDetail | null {
  const allNodes = new Map(ir.nodes.map((n) => [n.id, n]));
  if (ir.compactGraph) {
    for (const n of ir.compactGraph.nodes) {
      if (!allNodes.has(n.id)) allNodes.set(n.id, n);
    }
  }
  const allEdges = [...ir.edges, ...(ir.compactGraph?.edges ?? [])];

  if (targetKind === "edge" || (!allNodes.has(targetId) && allEdges.some((e) => e.id === targetId))) {
    const edge = allEdges.find((e) => e.id === targetId);
    if (!edge) return null;
    const src = allNodes.get(edge.source);
    const dst = allNodes.get(edge.target);
    return {
      targetId: edge.id,
      targetKind: "edge",
      title: `${src?.label ?? edge.source} → ${dst?.label ?? edge.target}`,
      originalTitle: edge.label ?? null,
      qualifiedName: `${edge.kind} (${edge.weight} 处引用)`,
      summary: `依赖类型：${edge.kind} · 标签：${edge.label ?? "-"} · 循环依赖：${edge.isCircular ? "是" : "否"}`,
      locations: edge.sourceLocations.map((loc) => ({
        relativePath: loc.relativePath,
        absolutePath: null,
        existsOnDisk: false,
        startLine: loc.startLine,
        endLine: loc.endLine,
        symbolName: loc.symbolName ?? null,
        codeSnippet: null,
        commentExcerpt: null,
      })),
      incomingEdges: [
        {
          edgeId: edge.id,
          peerNodeId: edge.source,
          peerLabel: src?.label ?? edge.source,
          kind: edge.kind,
          label: edge.label ?? null,
          weight: edge.weight,
          isCircular: edge.isCircular,
          sourceLocations: edge.sourceLocations,
        },
      ],
      outgoingEdges: [
        {
          edgeId: edge.id,
          peerNodeId: edge.target,
          peerLabel: dst?.label ?? edge.target,
          kind: edge.kind,
          label: edge.label ?? null,
          weight: edge.weight,
          isCircular: edge.isCircular,
          sourceLocations: edge.sourceLocations,
        },
      ],
    };
  }

  const node = allNodes.get(targetId);
  if (!node) return null;
  const scopeEdges =
    ir.compactGraph &&
    ir.compactGraph.nodes.some((n) => n.id === node.id) &&
    !ir.nodes.some((n) => n.id === node.id)
      ? ir.compactGraph.edges
      : ir.edges;

  return {
    targetId: node.id,
    targetKind: "node",
    title: node.label,
    originalTitle: node.originalLabel ?? null,
    qualifiedName: node.qualifiedName,
    summary: node.summary ?? null,
    locations: node.sourceLocations.map((loc) => ({
      relativePath: loc.relativePath,
      absolutePath: null,
      existsOnDisk: false,
      startLine: loc.startLine,
      endLine: loc.endLine,
      symbolName: loc.symbolName ?? null,
      codeSnippet: null,
      commentExcerpt: node.summary ?? null,
    })),
    incomingEdges: scopeEdges
      .filter((e) => e.target === node.id)
      .map((e) => ({
        edgeId: e.id,
        peerNodeId: e.source,
        peerLabel: allNodes.get(e.source)?.label ?? e.source,
        kind: e.kind,
        label: e.label ?? null,
        weight: e.weight,
        isCircular: e.isCircular,
        sourceLocations: e.sourceLocations,
      })),
    outgoingEdges: scopeEdges
      .filter((e) => e.source === node.id)
      .map((e) => ({
        edgeId: e.id,
        peerNodeId: e.target,
        peerLabel: allNodes.get(e.target)?.label ?? e.target,
        kind: e.kind,
        label: e.label ?? null,
        weight: e.weight,
        isCircular: e.isCircular,
        sourceLocations: e.sourceLocations,
      })),
  };
}

/** F4.2：在资源管理器中显示目标源码文件。 */
export async function revealSourceInExplorer(
  rootPath: string,
  relativePath: string
): Promise<ExternalOpenResult> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      usedEditor: "Browser Preview",
      fallbackUsed: true,
      message: `浏览器预览模式无法拉起本地资源管理器（目标路径：${relativePath}），请在桌面端中使用直达定位。`,
    };
  }
  return invoke<ExternalOpenResult>("reveal_in_explorer", {
    rootPath,
    relativePath,
  });
}

/** F4.2：在 VS Code 或默认编辑器中打开目标源码并定位行号。 */
export async function openSourceInEditor(
  rootPath: string,
  relativePath: string,
  line = 1
): Promise<ExternalOpenResult> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      usedEditor: "Browser Preview",
      fallbackUsed: true,
      message: `浏览器预览模式无法拉起本地编辑器（目标：${relativePath}:${line}），请在桌面端中使用 VS Code 直达。`,
    };
  }
  return invoke<ExternalOpenResult>("open_in_editor", {
    rootPath,
    relativePath,
    line,
  });
}

/** F4.3：读取项目本地微调记录（应用本地数据目录 / 浏览器 localStorage）。 */
export async function loadProjectAnnotations(
  projectId: string
): Promise<ProjectAnnotations> {
  if (!isTauriRuntime()) {
    return loadLocalStorageAnnotations(projectId);
  }
  return invoke<ProjectAnnotations>("load_project_annotations", { projectId });
}

/** F4.3：增量更新并持久化单个节点的改名/隐藏/折叠/高亮微调状态。 */
export async function persistNodeAnnotation(
  projectId: string,
  nodeId: string,
  patch: NodeAnnotationPatch
): Promise<ProjectAnnotations> {
  if (!isTauriRuntime()) {
    const current = loadLocalStorageAnnotations(projectId);
    const updated = patchAnnotationsInMemory(current, nodeId, patch);
    saveLocalStorageAnnotations(updated);
    return updated;
  }
  // 约定："" 表示清空恢复原名，undefined（不传字段）表示保持不变
  const payload: Record<string, unknown> = {};
  if ("customName" in patch && patch.customName !== undefined) {
    payload.customName = patch.customName === null ? "" : patch.customName;
  }
  if (patch.hidden !== undefined) payload.hidden = patch.hidden;
  if (patch.collapsed !== undefined) payload.collapsed = patch.collapsed;
  if (patch.highlighted !== undefined) payload.highlighted = patch.highlighted;

  return invoke<ProjectAnnotations>("update_node_annotation", {
    projectId,
    nodeId,
    patch: payload,
  });
}

/** F4.3：恢复指定或全部已隐藏节点并持久化。 */
export async function persistRestoreHiddenNodes(
  projectId: string,
  nodeIds?: string[]
): Promise<ProjectAnnotations> {
  if (!isTauriRuntime()) {
    const current = loadLocalStorageAnnotations(projectId);
    const updated = restoreHiddenInMemory(current, nodeIds);
    saveLocalStorageAnnotations(updated);
    return updated;
  }
  return invoke<ProjectAnnotations>("restore_hidden_nodes", {
    projectId,
    nodeIds: nodeIds ?? null,
  });
}
