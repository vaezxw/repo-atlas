import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArchitectureCanvas } from "./components/ArchitectureCanvas";
import { EntryFlowView } from "./components/EntryFlowView";
import { HeaderBar, type WorkbenchTab } from "./components/HeaderBar";
import { OverviewView } from "./components/OverviewView";
import { ProjectDiscoveryView } from "./components/ProjectDiscoveryView";
import { SourceDrawer } from "./components/SourceDrawer";
import {
  buildOfflineHtmlReport,
  exportSvgToPng2x,
  triggerFileDownload,
} from "./exporters/exportArtifacts";
import type { GraphLayoutResult, LayoutDirection } from "./layout/elkTypes";
import {
  selectGraphForViewMode,
  sharedElkWorker,
} from "./layout/elkWorkerClient";
import { renderGraphToSvg } from "./renderer/svgRenderer";
import {
  cancelLocalDiscovery,
  discoverLocalProjects,
  fetchDemoGraphIr,
  fetchEngineInfo,
  inspectLocalProject,
  isTauriRuntime,
  pickLocalDirectory,
  scanLocalProject,
} from "./services/bridge";
import { GRAPH_THEMES, type ThemeId } from "./themes/tokens";
import type {
  ArchitectureViewMode,
  DiscoveredProject,
  DiscoveryResult,
  EngineInfo,
  ProjectGraphIR,
} from "./types/graphIr";

export default function App() {
  const isDesktop = isTauriRuntime();
  // Tauri 桌面端默认打开工作区发现台（PRD 4.1 首页）；浏览器预览默认同样打开发现台并支持一键进演示
  const [mode, setMode] = useState<"discovery" | "workbench">("discovery");
  const [activeTab, setActiveTab] = useState<WorkbenchTab>("architecture");
  const [themeId, setThemeId] = useState<ThemeId>("executive-white");
  const [direction, setDirection] = useState<LayoutDirection>("DOWN");
  const [viewMode, setViewMode] = useState<ArchitectureViewMode>("compact");
  const [hideUtilities, setHideUtilities] = useState(true);
  const [showMiddleware, setShowMiddleware] = useState(true);

  const [ir, setIr] = useState<ProjectGraphIR | null>(null);
  const [activeRealProjectPath, setActiveRealProjectPath] = useState<
    string | null
  >(null);
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [layout, setLayout] = useState<GraphLayoutResult | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);

  // 发现台状态
  const [maxDepth, setMaxDepth] = useState(3);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryResult, setDiscoveryResult] =
    useState<DiscoveryResult | null>(null);
  const [inspectedProject, setInspectedProject] =
    useState<DiscoveredProject | null>(null);
  const [scanningProjectPath, setScanningProjectPath] = useState<string | null>(
    null
  );
  const activeScanIdRef = useRef<string | null>(null);

  const [exportBusy, setExportBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  useEffect(() => {
    void fetchEngineInfo().then(setEngineInfo);
    void fetchDemoGraphIr().then((demo) => setIr(demo));
  }, []);

  const activeGraph = useMemo(() => {
    if (!ir) return null;
    return selectGraphForViewMode(ir, viewMode);
  }, [ir, viewMode]);

  // 每当 Graph IR / 粒度 / 排版方向 / 去噪 / 中间件开关变化时，通过 ELKjs Web Worker 异步重新排版
  useEffect(() => {
    if (!ir) return;
    let cancelled = false;
    setLayoutLoading(true);
    setLayoutError(null);
    sharedElkWorker
      .layoutGraph(ir, direction, hideUtilities, viewMode, showMiddleware)
      .then((res) => {
        if (!cancelled) {
          setLayout(res);
          setLayoutError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = `ELKjs 自动排版失败：${err instanceof Error ? err.message : String(err)}`;
          setLayoutError(msg);
          setErrorMessage(msg);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLayoutLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [ir, direction, hideUtilities, viewMode, showMiddleware]);

  // 统一纯矢量 SVG 渲染输出（同时驱动画布与多格式导出，确保 100% 一致）
  const previewSvgMarkup = useMemo(() => {
    if (!layout || !ir) return "";
    return renderGraphToSvg(layout, ir, {
      themeId,
      selectedNodeId,
      includeHeader: true,
    });
  }, [layout, ir, themeId, selectedNodeId]);

  const selectedNode = useMemo(() => {
    if (!selectedNodeId || !ir) return null;
    return (
      activeGraph?.nodes.find((n) => n.id === selectedNodeId) ??
      ir.nodes.find((n) => n.id === selectedNodeId) ??
      null
    );
  }, [activeGraph, ir, selectedNodeId]);

  const handleInspectSinglePath = useCallback(async (targetPath: string) => {
    setErrorMessage(null);
    try {
      const proj = await inspectLocalProject(targetPath);
      setInspectedProject(proj);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleAnalyzeProject = useCallback(async (targetPath: string) => {
    setScanningProjectPath(targetPath);
    setErrorMessage(null);
    try {
      const scanned = await scanLocalProject(targetPath);
      setIr(scanned);
      setActiveRealProjectPath(targetPath);
      setViewMode("compact");
      setSelectedNodeId(null);
      setActiveTab("architecture");
      setMode("workbench");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningProjectPath(null);
    }
  }, []);

  const handlePickSingleProject = useCallback(async () => {
    setErrorMessage(null);
    const chosen = await pickLocalDirectory("选择要导入分析的单个本地项目目录");
    if (chosen) {
      await handleInspectSinglePath(chosen);
    } else if (!isDesktop) {
      setErrorMessage(
        "当前运行于浏览器预览模式，请通过 Tauri 桌面端打开以调用原生目录选择器，或直接点击「加载示例盘点 / 演示工作台」。"
      );
    }
  }, [handleInspectSinglePath, isDesktop]);

  const handleDiscoverParent = useCallback(
    async (parentPath: string, depth: number) => {
      const scanId = `scan_${Date.now()}`;
      activeScanIdRef.current = scanId;
      setDiscovering(true);
      setErrorMessage(null);
      try {
        const res = await discoverLocalProjects(parentPath, depth, scanId);
        setDiscoveryResult(res);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      } finally {
        if (activeScanIdRef.current === scanId) {
          activeScanIdRef.current = null;
        }
        setDiscovering(false);
      }
    },
    []
  );

  const handlePickParentFolder = useCallback(async () => {
    setErrorMessage(null);
    const chosen = await pickLocalDirectory("选择包含多个代码项目的父目录");
    if (chosen) {
      await handleDiscoverParent(chosen, maxDepth);
    } else if (!isDesktop) {
      await handleDiscoverParent("E:\\code", maxDepth);
    }
  }, [handleDiscoverParent, isDesktop, maxDepth]);

  const handleStopDiscovery = useCallback(async () => {
    const scanId = activeScanIdRef.current;
    if (scanId) {
      await cancelLocalDiscovery(scanId);
    }
  }, []);

  const handleOpenDemo = async () => {
    setErrorMessage(null);
    const demo = await fetchDemoGraphIr();
    setIr(demo);
    setActiveRealProjectPath(null);
    setViewMode("compact");
    setSelectedNodeId(null);
    setActiveTab("architecture");
    setMode("workbench");
  };

  const handleRescanCurrent = async () => {
    if (!activeRealProjectPath) return;
    await handleAnalyzeProject(activeRealProjectPath);
  };

  const buildExportSvg = () => {
    if (!layout || !ir) return "";
    return renderGraphToSvg(layout, ir, {
      themeId,
      selectedNodeId: null,
      includeHeader: true,
    });
  };

  const handleExportSvg = () => {
    if (!ir) return;
    const svg = buildExportSvg();
    triggerFileDownload(
      svg,
      `${ir.projectName}-${viewMode}-${themeId}.svg`,
      "image/svg+xml;charset=utf-8"
    );
  };

  const handleExportPng = async () => {
    if (!ir || !layout) return;
    setExportBusy(true);
    try {
      const svg = buildExportSvg();
      await exportSvgToPng2x(
        svg,
        layout.width,
        layout.height,
        `${ir.projectName}-${viewMode}-${themeId}@2x.png`,
        GRAPH_THEMES[themeId].canvasBg
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportHtml = () => {
    if (!ir) return;
    const svg = buildExportSvg();
    const html = buildOfflineHtmlReport(svg, ir, {
      themeId,
      anonymizeLocalPath: true,
    });
    triggerFileDownload(
      html,
      `${ir.projectName}-report-${themeId}.html`,
      "text/html;charset=utf-8"
    );
  };

  const theme = GRAPH_THEMES[themeId];
  const hasCompactView = Boolean(
    ir?.compactGraph &&
      ir.compactGraph.nodes.length > 0 &&
      ir.compactGraph.nodes.length !== ir.nodes.length
  );

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{
        backgroundColor: theme.ui.pageBg,
        color: theme.ui.textPrimary,
      }}
    >
      <HeaderBar
        mode={mode}
        projectName={ir?.projectName}
        activeTab={activeTab}
        themeId={themeId}
        exportBusy={exportBusy}
        canRescan={Boolean(activeRealProjectPath)}
        rescanning={Boolean(scanningProjectPath)}
        onBackToDiscovery={() => setMode("discovery")}
        onSelectTab={setActiveTab}
        onChangeTheme={setThemeId}
        onRescan={() => void handleRescanCurrent()}
        onExportSvg={handleExportSvg}
        onExportPng={() => void handleExportPng()}
        onExportHtml={handleExportHtml}
        onOpenFolder={() => void handlePickSingleProject()}
      />

      {mode === "discovery" || !ir ? (
        <ProjectDiscoveryView
          themeId={themeId}
          engineInfo={engineInfo}
          isDesktop={isDesktop}
          scanningProjectPath={scanningProjectPath}
          discovering={discovering}
          discoveryResult={discoveryResult}
          inspectedProject={inspectedProject}
          maxDepth={maxDepth}
          errorMessage={errorMessage}
          onChangeMaxDepth={setMaxDepth}
          onInspectSinglePath={(p) => void handleInspectSinglePath(p)}
          onPickSingleProject={() => void handlePickSingleProject()}
          onDiscoverParent={(p, d) => void handleDiscoverParent(p, d)}
          onPickParentFolder={() => void handlePickParentFolder()}
          onStopDiscovery={() => void handleStopDiscovery()}
          onAnalyzeProject={(p) => void handleAnalyzeProject(p)}
          onOpenDemo={() => void handleOpenDemo()}
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {activeTab === "overview" && (
            <OverviewView
              ir={ir}
              themeId={themeId}
              onJumpToArchitecture={() => setActiveTab("architecture")}
            />
          )}

          {activeTab === "architecture" && (
            <ArchitectureCanvas
              themeId={themeId}
              layout={layout}
              svgMarkup={previewSvgMarkup}
              layoutLoading={layoutLoading}
              layoutError={layoutError}
              direction={direction}
              viewMode={viewMode}
              hasCompactView={hasCompactView}
              aggregationNote={activeGraph?.aggregationNote}
              degradedNotices={ir.summary.degradedLanguages ?? []}
              hideUtilities={hideUtilities}
              showMiddleware={showMiddleware}
              onChangeDirection={setDirection}
              onChangeViewMode={(next) => {
                setViewMode(next);
                setSelectedNodeId(null);
              }}
              onToggleUtilities={() => setHideUtilities((v) => !v)}
              onToggleMiddleware={() => setShowMiddleware((v) => !v)}
              onSelectNode={setSelectedNodeId}
            />
          )}

          {activeTab === "flows" && (
            <EntryFlowView
              ir={ir}
              themeId={themeId}
              onSelectNode={setSelectedNodeId}
            />
          )}

          <SourceDrawer
            node={selectedNode}
            ir={ir}
            activeNodes={activeGraph?.nodes}
            activeEdges={activeGraph?.edges}
            themeId={themeId}
            onClose={() => setSelectedNodeId(null)}
            onJumpNode={setSelectedNodeId}
          />
        </div>
      )}
    </div>
  );
}
