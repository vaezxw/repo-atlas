import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArchitectureCanvas } from "./components/ArchitectureCanvas";
import {
  CallFlowView,
  type CallFlowExportSnapshot,
} from "./components/CallFlowView";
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
  persistNodeAnnotation,
  persistRestoreHiddenNodes,
  pickLocalDirectory,
  scanLocalProject,
} from "./services/bridge";
import { GRAPH_THEMES, type ThemeId } from "./themes/tokens";
import type {
  ArchitectureViewMode,
  DiscoveredProject,
  DiscoveryResult,
  EngineInfo,
  NodeAnnotationPatch,
  ProjectGraphIR,
} from "./types/graphIr";
import {
  applyAnnotationsToGraphIr,
  extractAnnotationsFromIr,
  patchAnnotationsInMemory,
  restoreHiddenInMemory,
} from "./utils/annotationsStore";

export default function App() {
  const isDesktop = isTauriRuntime();
  const [mode, setMode] = useState<"discovery" | "workbench">("discovery");
  const [activeTab, setActiveTab] = useState<WorkbenchTab>("architecture");
  const [themeId, setThemeId] = useState<ThemeId>("executive-white");
  const [direction, setDirection] = useState<LayoutDirection>("DOWN");
  const [viewMode, setViewMode] = useState<ArchitectureViewMode>("compact");
  const [hideUtilities, setHideUtilities] = useState(true);
  const [showMiddleware, setShowMiddleware] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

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
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [callFlowExport, setCallFlowExport] =
    useState<CallFlowExportSnapshot | null>(null);

  useEffect(() => {
    void fetchEngineInfo().then(setEngineInfo);
    void fetchDemoGraphIr().then((demo) => setIr(demo));
  }, []);

  const activeGraph = useMemo(() => {
    if (!ir) return null;
    return selectGraphForViewMode(ir, viewMode);
  }, [ir, viewMode]);

  const hiddenNodes = useMemo(() => {
    if (!activeGraph) return [];
    return activeGraph.nodes.filter((n) => Boolean(n.hidden));
  }, [activeGraph]);

  // 搜索高亮匹配节点 ID 列表
  const searchMatchedNodeIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !layout) return [];
    return layout.nodes
      .filter(
        (n) =>
          n.label.toLowerCase().includes(q) ||
          (n.originalLabel ?? "").toLowerCase().includes(q) ||
          n.qualifiedName.toLowerCase().includes(q)
      )
      .map((n) => n.id);
  }, [searchQuery, layout]);

  // 每当 Graph IR / 粒度 / 排版方向 / 去噪 / 中间件 / 节点微调变化时，通过 ELKjs Web Worker 异步重新排版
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

  // 统一纯矢量 SVG 渲染输出（同时驱动画布与多格式导出，确保改名/隐藏/高亮 100% 同步）
  const previewSvgMarkup = useMemo(() => {
    if (!layout || !ir) return "";
    return renderGraphToSvg(layout, ir, {
      themeId,
      selectedNodeId,
      selectedEdgeId,
      searchMatchedNodeIds:
        searchQuery.trim().length > 0 ? searchMatchedNodeIds : null,
      includeHeader: true,
    });
  }, [
    layout,
    ir,
    themeId,
    selectedNodeId,
    selectedEdgeId,
    searchQuery,
    searchMatchedNodeIds,
  ]);

  const selectedNode = useMemo(() => {
    if (!selectedNodeId || !ir) return null;
    return (
      activeGraph?.nodes.find((n) => n.id === selectedNodeId) ??
      ir.nodes.find((n) => n.id === selectedNodeId) ??
      null
    );
  }, [activeGraph, ir, selectedNodeId]);

  const selectedEdge = useMemo(() => {
    if (!selectedEdgeId || !ir) return null;
    return (
      activeGraph?.edges.find((e) => e.id === selectedEdgeId) ??
      ir.edges.find((e) => e.id === selectedEdgeId) ??
      null
    );
  }, [activeGraph, ir, selectedEdgeId]);

  // F4.3：节点微调乐观更新 + 应用本地数据目录持久化
  const handleUpdateNodeAnnotation = useCallback(
    (nodeId: string, patch: NodeAnnotationPatch) => {
      if (!ir) return;
      const projectId = ir.projectId;

      setIr((prev) => {
        if (!prev) return prev;
        const currentAnns = extractAnnotationsFromIr(prev);
        const nextAnns = patchAnnotationsInMemory(currentAnns, nodeId, patch);
        return applyAnnotationsToGraphIr(prev, nextAnns);
      });

      if (patch.hidden) {
        setSelectedNodeId((curr) => (curr === nodeId ? null : curr));
      }

      void persistNodeAnnotation(projectId, nodeId, patch)
        .then((savedAnns) => {
          setIr((prev) =>
            prev && prev.projectId === projectId
              ? applyAnnotationsToGraphIr(prev, savedAnns)
              : prev
          );
        })
        .catch((err) => {
          setErrorMessage(
            `保存微调状态失败：${err instanceof Error ? err.message : String(err)}`
          );
        });
    },
    [ir]
  );

  const handleRestoreHiddenNodes = useCallback(
    (nodeIds?: string[]) => {
      if (!ir) return;
      const projectId = ir.projectId;

      setIr((prev) => {
        if (!prev) return prev;
        const currentAnns = extractAnnotationsFromIr(prev);
        const nextAnns = restoreHiddenInMemory(currentAnns, nodeIds);
        return applyAnnotationsToGraphIr(prev, nextAnns);
      });

      void persistRestoreHiddenNodes(projectId, nodeIds)
        .then((savedAnns) => {
          setIr((prev) =>
            prev && prev.projectId === projectId
              ? applyAnnotationsToGraphIr(prev, savedAnns)
              : prev
          );
        })
        .catch((err) => {
          setErrorMessage(
            `恢复隐藏节点失败：${err instanceof Error ? err.message : String(err)}`
          );
        });
    },
    [ir]
  );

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
      setSelectedEdgeId(null);
      setSearchQuery("");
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
    setSelectedEdgeId(null);
    setSearchQuery("");
    setActiveTab("architecture");
    setMode("workbench");
  };

  const handleRescanCurrent = async () => {
    if (!activeRealProjectPath) return;
    await handleAnalyzeProject(activeRealProjectPath);
  };

  const buildCurrentExportPayload = () => {
    if (!ir) return null;
    if (activeTab === "flows" && callFlowExport) {
      return {
        svg: callFlowExport.svg,
        width: callFlowExport.width,
        height: callFlowExport.height,
        slug: `call-${callFlowExport.mode}`,
        reportTitle: `${ir.projectName} — 调用${callFlowExport.mode === "sequence" ? "时序图" : "流程图"}汇报`,
      };
    }
    if (!layout) return null;
    const svg = renderGraphToSvg(layout, ir, {
      themeId,
      selectedNodeId: null,
      selectedEdgeId: null,
      includeHeader: true,
    });
    return {
      svg,
      width: layout.width,
      height: layout.height,
      slug: viewMode,
      reportTitle: `${ir.projectName} — 架构分析汇报`,
    };
  };

  const handleExportSvg = () => {
    const payload = buildCurrentExportPayload();
    if (!ir || !payload) return;
    triggerFileDownload(
      payload.svg,
      `${ir.projectName}-${payload.slug}-${themeId}.svg`,
      "image/svg+xml;charset=utf-8"
    );
  };

  const handleExportPng = async () => {
    const payload = buildCurrentExportPayload();
    if (!ir || !payload) return;
    setExportBusy(true);
    try {
      await exportSvgToPng2x(
        payload.svg,
        payload.width,
        payload.height,
        `${ir.projectName}-${payload.slug}-${themeId}@2x.png`,
        GRAPH_THEMES[themeId].canvasBg
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportHtml = () => {
    const payload = buildCurrentExportPayload();
    if (!ir || !payload) return;
    const html = buildOfflineHtmlReport(payload.svg, ir, {
      themeId,
      anonymizeLocalPath: true,
      reportTitle: payload.reportTitle,
    });
    triggerFileDownload(
      html,
      `${ir.projectName}-${payload.slug}-report-${themeId}.html`,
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
              searchQuery={searchQuery}
              searchMatchedNodeIds={searchMatchedNodeIds}
              hiddenNodes={hiddenNodes}
              onChangeSearchQuery={setSearchQuery}
              onChangeDirection={setDirection}
              onChangeViewMode={(next) => {
                setViewMode(next);
                setSelectedNodeId(null);
                setSelectedEdgeId(null);
              }}
              onToggleUtilities={() => setHideUtilities((v) => !v)}
              onToggleMiddleware={() => setShowMiddleware((v) => !v)}
              onSelectNode={setSelectedNodeId}
              onSelectEdge={setSelectedEdgeId}
              onUpdateNodeAnnotation={handleUpdateNodeAnnotation}
              onRestoreHiddenNodes={handleRestoreHiddenNodes}
            />
          )}

          {activeTab === "flows" && (
            <CallFlowView
              ir={ir}
              themeId={themeId}
              selectedNodeId={selectedNodeId}
              onSelectNode={setSelectedNodeId}
              onSelectEdge={setSelectedEdgeId}
              onExportSnapshotChange={setCallFlowExport}
            />
          )}

          <SourceDrawer
            node={selectedNode}
            edge={selectedEdge}
            ir={ir}
            activeNodes={activeGraph?.nodes}
            activeEdges={activeGraph?.edges}
            themeId={themeId}
            onClose={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
            }}
            onJumpNode={(id) => {
              setSelectedEdgeId(null);
              setSelectedNodeId(id);
            }}
            onUpdateNodeAnnotation={handleUpdateNodeAnnotation}
          />
        </div>
      )}
    </div>
  );
}
