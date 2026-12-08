import { useEffect, useMemo, useState } from "react";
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
import { sharedElkWorker } from "./layout/elkWorkerClient";
import { renderGraphToSvg } from "./renderer/svgRenderer";
import {
  fetchDemoGraphIr,
  fetchEngineInfo,
  isTauriRuntime,
  pickLocalDirectory,
  scanLocalProject,
} from "./services/bridge";
import { GRAPH_THEMES, type ThemeId } from "./themes/tokens";
import type { EngineInfo, ProjectGraphIR } from "./types/graphIr";

export default function App() {
  const [mode, setMode] = useState<"discovery" | "workbench">("workbench");
  const [activeTab, setActiveTab] = useState<WorkbenchTab>("architecture");
  const [themeId, setThemeId] = useState<ThemeId>("executive-white");
  const [direction, setDirection] = useState<LayoutDirection>("DOWN");
  const [hideUtilities, setHideUtilities] = useState(true);

  const [ir, setIr] = useState<ProjectGraphIR | null>(null);
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [layout, setLayout] = useState<GraphLayoutResult | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const isDesktop = isTauriRuntime();

  useEffect(() => {
    void fetchEngineInfo().then(setEngineInfo);
    void fetchDemoGraphIr().then((demo) => setIr(demo));
  }, []);

  // 每当 Graph IR / 排版方向 / 去噪开关变化时，通过 ELKjs Web Worker 异步重新排版
  useEffect(() => {
    if (!ir) return;
    let cancelled = false;
    setLayoutLoading(true);
    sharedElkWorker
      .layoutGraph(ir, direction, hideUtilities)
      .then((res) => {
        if (!cancelled) {
          setLayout(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            `ELKjs 自动排版失败：${err instanceof Error ? err.message : String(err)}`
          );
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
  }, [ir, direction, hideUtilities]);

  // 统一纯矢量 SVG 渲染输出（同时驱动画布与多格式导出）
  const previewSvgMarkup = useMemo(() => {
    if (!layout || !ir) return "";
    return renderGraphToSvg(layout, ir, {
      themeId,
      selectedNodeId,
      includeHeader: true,
    });
  }, [layout, ir, themeId, selectedNodeId]);

  const selectedNode = useMemo(
    () => ir?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [ir, selectedNodeId]
  );

  const handleScanPath = async (targetPath: string) => {
    setScanning(true);
    setErrorMessage(null);
    try {
      const scanned = await scanLocalProject(targetPath);
      setIr(scanned);
      setSelectedNodeId(null);
      setActiveTab("architecture");
      setMode("workbench");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handlePickFolder = async () => {
    setErrorMessage(null);
    const chosen = await pickLocalDirectory();
    if (chosen) {
      await handleScanPath(chosen);
    } else if (!isDesktop) {
      setErrorMessage(
        "当前运行于浏览器预览模式，请通过 Tauri 桌面端打开以调用原生目录选择器。"
      );
    }
  };

  const handleOpenDemo = async () => {
    setErrorMessage(null);
    const demo = await fetchDemoGraphIr();
    setIr(demo);
    setSelectedNodeId(null);
    setActiveTab("architecture");
    setMode("workbench");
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
      `${ir.projectName}-${themeId}.svg`,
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
        `${ir.projectName}-${themeId}@2x.png`,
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
        onBackToDiscovery={() => setMode("discovery")}
        onSelectTab={setActiveTab}
        onChangeTheme={setThemeId}
        onExportSvg={handleExportSvg}
        onExportPng={() => void handleExportPng()}
        onExportHtml={handleExportHtml}
        onOpenFolder={() => void handlePickFolder()}
      />

      {mode === "discovery" || !ir ? (
        <ProjectDiscoveryView
          themeId={themeId}
          engineInfo={engineInfo}
          scanning={scanning}
          errorMessage={errorMessage}
          isDesktop={isDesktop}
          onScanPath={(p) => void handleScanPath(p)}
          onPickFolder={() => void handlePickFolder()}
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
              direction={direction}
              hideUtilities={hideUtilities}
              onChangeDirection={setDirection}
              onToggleUtilities={() => setHideUtilities((v) => !v)}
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
            themeId={themeId}
            onClose={() => setSelectedNodeId(null)}
            onJumpNode={setSelectedNodeId}
          />
        </div>
      )}
    </div>
  );
}
