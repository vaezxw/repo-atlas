import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  FALLBACK_DEMO_GRAPH_IR,
  FALLBACK_DISCOVERY_RESULT,
} from "../data/demoGraphIr";
import type {
  DiscoveredProject,
  DiscoveryResult,
  EngineInfo,
  ProjectGraphIR,
} from "../types/graphIr";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export async function fetchDemoGraphIr(): Promise<ProjectGraphIR> {
  if (!isTauriRuntime()) {
    return FALLBACK_DEMO_GRAPH_IR;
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
    // 浏览器纯预览模式：返回演示架构图，保证交互体验完整
    return {
      ...FALLBACK_DEMO_GRAPH_IR,
      projectName:
        rootPath.split(/[/\\]/).filter(Boolean).pop() ??
        FALLBACK_DEMO_GRAPH_IR.projectName,
      rootPath,
    };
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
