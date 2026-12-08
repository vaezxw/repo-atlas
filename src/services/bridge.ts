import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import type { EngineInfo, ProjectGraphIR } from "../types/graphIr";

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

export async function scanLocalProject(
  rootPath: string
): Promise<ProjectGraphIR> {
  if (!isTauriRuntime()) {
    throw new Error(
      "当前为纯浏览器预览模式，请通过 Tauri 桌面端运行以扫描本机文件系统目录。"
    );
  }
  return invoke<ProjectGraphIR>("scan_project", { rootPath });
}

export async function pickLocalDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    directory: true,
    multiple: false,
    title: "选择要分析的本地代码项目目录",
  });
  return typeof selected === "string" ? selected : null;
}

export async function fetchEngineInfo(): Promise<EngineInfo> {
  if (!isTauriRuntime()) {
    return {
      name: "repoatlas-core (browser-preview)",
      version: "0.1.0",
      offlineZeroAi: true,
      supportedLanguages: ["TypeScript", "JavaScript", "Python"],
    };
  }
  return invoke<EngineInfo>("get_engine_info");
}
