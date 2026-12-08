import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Filter,
  GitBranch,
  Maximize2,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Route,
  Search,
  Square,
  Workflow,
  X,
} from "lucide-react";
import {
  renderCallFlowToSvg,
  renderSequenceDiagramToSvg,
  type CallFlowDiagramMode,
  type RenderedSvgArtifact,
} from "../renderer/callFlowRenderer";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { CallFlowGraph, EntryPoint, ProjectGraphIR } from "../types/graphIr";
import { buildCallFlowLocal } from "../utils/callFlowBuilder";

export interface CallFlowExportSnapshot {
  svg: string;
  width: number;
  height: number;
  mode: CallFlowDiagramMode;
  title: string;
  flowGraph: CallFlowGraph;
}

interface CallFlowViewProps {
  ir: ProjectGraphIR;
  themeId: ThemeId;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onSelectEdge?: (edgeId: string | null) => void;
  onExportSnapshotChange?: (snapshot: CallFlowExportSnapshot | null) => void;
}

function getMethodBadgeStyle(
  method: string | null | undefined,
  kind: EntryPoint["kind"],
  isDark: boolean
): { bg: string; fg: string; label: string } {
  const label = (
    method ||
    (kind === "frontendPage"
      ? "PAGE"
      : kind === "cronJob"
        ? "CRON"
        : kind === "cliCommand"
          ? "CLI"
          : kind === "httpApi"
            ? "HTTP"
            : "MAIN")
  ).toUpperCase();

  if (label === "GET") {
    return isDark
      ? { bg: "#064E3B", fg: "#6EE7B7", label }
      : { bg: "#ECFDF5", fg: "#047857", label };
  }
  if (label === "POST") {
    return isDark
      ? { bg: "#1E3A8A", fg: "#93C5FD", label }
      : { bg: "#EFF6FF", fg: "#1D4ED8", label };
  }
  if (label === "PUT" || label === "PATCH") {
    return isDark
      ? { bg: "#78350F", fg: "#FCD34D", label }
      : { bg: "#FFFBEB", fg: "#B45309", label };
  }
  if (label === "DELETE") {
    return isDark
      ? { bg: "#7F1D1D", fg: "#FCA5A5", label }
      : { bg: "#FEF2F2", fg: "#B91C1C", label };
  }
  if (label === "CRON") {
    return isDark
      ? { bg: "#4C1D95", fg: "#DDD6FE", label }
      : { bg: "#F5F3FF", fg: "#6D28D9", label };
  }
  if (label === "PAGE") {
    return isDark
      ? { bg: "#164E63", fg: "#67E8F9", label }
      : { bg: "#ECFEFF", fg: "#0E7490", label };
  }
  return isDark
    ? { bg: "#1E293B", fg: "#CBD5E1", label }
    : { bg: "#F1F5F9", fg: "#334155", label };
}

function deriveGroupName(entry: EntryPoint): string {
  if (entry.moduleGroup && entry.moduleGroup.trim().length > 0) {
    return entry.moduleGroup;
  }
  const parts = entry.location.relativePath.split("/").filter(Boolean);
  if (parts.length <= 1) return "root";
  return parts.slice(0, Math.min(2, parts.length - 1)).join("/");
}

export function CallFlowView({
  ir,
  themeId,
  selectedNodeId,
  onSelectNode,
  onSelectEdge,
  onExportSnapshotChange,
}: CallFlowViewProps) {
  const theme = GRAPH_THEMES[themeId];
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>(() =>
    ir.entryPoints[0] ? [ir.entryPoints[0].id] : []
  );
  const [maxDepth, setMaxDepth] = useState<number>(3);
  const [diagramMode, setDiagramMode] =
    useState<CallFlowDiagramMode>("flowchart");
  const [filterNoise, setFilterNoise] = useState<boolean>(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(
    {}
  );
  const [selectedFlowEdgeId, setSelectedFlowEdgeId] = useState<string | null>(
    null
  );

  // 画布缩放与平移
  const [scale, setScale] = useState(0.95);
  const [translate, setTranslate] = useState({ x: 24, y: 20 });
  const dragRef = useRef({
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  // 切换项目时重置选中的入口
  useEffect(() => {
    setSelectedEntryIds((prev) => {
      const valid = prev.filter((id) =>
        ir.entryPoints.some((ep) => ep.id === id)
      );
      if (valid.length > 0) return valid;
      return ir.entryPoints[0] ? [ir.entryPoints[0].id] : [];
    });
  }, [ir.projectId, ir.entryPoints]);

  // 搜索过滤 + 按模块分组
  const groupedEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? ir.entryPoints.filter(
          (ep) =>
            ep.name.toLowerCase().includes(q) ||
            (ep.routeOrTarget ?? "").toLowerCase().includes(q) ||
            (ep.method ?? "").toLowerCase().includes(q) ||
            ep.location.relativePath.toLowerCase().includes(q) ||
            (ep.moduleGroup ?? "").toLowerCase().includes(q)
        )
      : ir.entryPoints;

    const map = new Map<string, EntryPoint[]>();
    for (const ep of filtered) {
      const group = deriveGroupName(ep);
      const list = map.get(group) ?? [];
      list.push(ep);
      map.set(group, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [ir.entryPoints, searchQuery]);

  // 纯内存同步构建调用链（切换入口 < 5ms，远快于 300ms 目标）
  const flowGraph = useMemo(
    () =>
      buildCallFlowLocal(ir, {
        entryIds: selectedEntryIds,
        maxDepth,
        filterNoise,
      }),
    [ir, selectedEntryIds, maxDepth, filterNoise]
  );

  // 纯矢量 SVG 渲染（流程图 / 时序图）
  const rendered: RenderedSvgArtifact = useMemo(() => {
    const opts = {
      themeId,
      selectedNodeId,
      selectedEdgeId: selectedFlowEdgeId,
      includeHeader: true,
    };
    return diagramMode === "flowchart"
      ? renderCallFlowToSvg(flowGraph, ir, opts)
      : renderSequenceDiagramToSvg(flowGraph, ir, opts);
  }, [flowGraph, ir, themeId, selectedNodeId, selectedFlowEdgeId, diagramMode]);

  // 同步当前调用图纯矢量 SVG 给顶栏导出按钮（支持 SVG / 2x PNG / 离线 HTML 导出）
  useEffect(() => {
    if (!onExportSnapshotChange) return;
    const exportArtifact =
      diagramMode === "flowchart"
        ? renderCallFlowToSvg(flowGraph, ir, {
            themeId,
            includeHeader: true,
          })
        : renderSequenceDiagramToSvg(flowGraph, ir, {
            themeId,
            includeHeader: true,
          });
    onExportSnapshotChange({
      svg: exportArtifact.svg,
      width: exportArtifact.width,
      height: exportArtifact.height,
      mode: diagramMode,
      title: flowGraph.entryTitles[0] ?? "call-flow",
      flowGraph,
    });
  }, [flowGraph, ir, themeId, diagramMode, onExportSnapshotChange]);

  useEffect(() => {
    return () => {
      onExportSnapshotChange?.(null);
    };
  }, [onExportSnapshotChange]);

  const fitView = useCallback(() => {
    if (!stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const availW = Math.max(320, rect.width - 40);
    const availH = Math.max(240, rect.height - 40);
    const nextScale = Math.min(
      1.05,
      Math.max(0.35, Math.min(availW / rendered.width, availH / rendered.height))
    );
    const offsetX = Math.max(
      16,
      Math.round((rect.width - rendered.width * nextScale) / 2)
    );
    const offsetY = Math.max(
      16,
      Math.round((rect.height - rendered.height * nextScale) / 2)
    );
    setScale(Number(nextScale.toFixed(2)));
    setTranslate({ x: offsetX, y: offsetY });
  }, [rendered.width, rendered.height]);

  useEffect(() => {
    fitView();
  }, [fitView]);

  // 单选入口（点击条目主体）
  const handleSelectSingleEntry = (entryId: string) => {
    setSelectedEntryIds([entryId]);
    setSelectedFlowEdgeId(null);
  };

  // 多选入口（点击复选框，最多同时追踪 3 个核心入口）
  const handleToggleMultiEntry = (entryId: string) => {
    setSelectedEntryIds((prev) => {
      if (prev.includes(entryId)) {
        return prev.length > 1 ? prev.filter((id) => id !== entryId) : prev;
      }
      if (prev.length >= 3) {
        return [...prev.slice(1), entryId];
      }
      return [...prev, entryId];
    });
    setSelectedFlowEdgeId(null);
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setScale((prev) =>
      Number(Math.min(2.5, Math.max(0.25, prev * factor)).toFixed(2))
    );
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    dragRef.current = {
      dragging: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: translate.x,
      origY: translate.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current.dragging) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
    }
    setTranslate({
      x: dragRef.current.origX + dx,
      y: dragRef.current.origY + dy,
    });
  };

  const handleMouseUp = () => {
    dragRef.current.dragging = false;
  };

  const handleCanvasClick = (e: React.MouseEvent) => {
    if (dragRef.current.moved) return;
    const target = e.target as Element | null;
    const nodeEl = target?.closest("[data-flow-node-id]");
    if (nodeEl) {
      const sourceNodeId = nodeEl.getAttribute("data-node-id");
      setSelectedFlowEdgeId(null);
      if (sourceNodeId) {
        onSelectNode(sourceNodeId);
        onSelectEdge?.(null);
      }
      return;
    }
    const edgeEl = target?.closest("[data-flow-edge-id]");
    if (edgeEl) {
      const fEdgeId = edgeEl.getAttribute("data-flow-edge-id");
      setSelectedFlowEdgeId(fEdgeId);
      const matchedEdge =
        flowGraph.edges.find((ed) => ed.id === fEdgeId) ??
        flowGraph.messages.find((m) => m.id === fEdgeId);
      if (matchedEdge) {
        const srcId =
          "source" in matchedEdge
            ? matchedEdge.source
            : matchedEdge.fromParticipantId;
        const dstId =
          "target" in matchedEdge
            ? matchedEdge.target
            : matchedEdge.toParticipantId;
        const irEdge = ir.edges.find(
          (ed) => ed.source === srcId && ed.target === dstId
        );
        if (irEdge && onSelectEdge) {
          onSelectNode(null);
          onSelectEdge(irEdge.id);
        } else if (ir.nodes.some((n) => n.id === srcId)) {
          onSelectNode(srcId);
        }
      }
      return;
    }
    setSelectedFlowEdgeId(null);
    onSelectNode(null);
    onSelectEdge?.(null);
  };

  return (
    <div
      className="flex min-h-0 flex-1 overflow-hidden"
      style={{
        backgroundColor: theme.ui.pageBg,
        color: theme.ui.textPrimary,
      }}
    >
      {/* 左侧可折叠入口清单栏（256px，PRD 4.2 240~260px 区间） */}
      {sidebarOpen && (
        <aside
          className="flex w-64 shrink-0 flex-col border-r"
          style={{
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.ui.border,
          }}
        >
          <div
            className="flex items-center justify-between border-b px-3 py-2.5"
            style={{ borderColor: theme.ui.border }}
          >
            <div className="flex items-center gap-1.5 text-xs font-bold">
              <Route
                className="h-3.5 w-3.5"
                style={{ color: theme.layers.interface.accent }}
              />
              入口清单 ({ir.entryPoints.length})
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="rounded-md p-1 transition hover:opacity-75"
              title="收起入口清单栏"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 入口搜索框 + 多选提示 */}
          <div
            className="space-y-2 border-b p-2.5"
            style={{ borderColor: theme.ui.border }}
          >
            <div
              className="flex items-center gap-1.5 rounded-lg border px-2 py-1.5"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.pageBg,
              }}
            >
              <Search
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: theme.ui.textSecondary }}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索路由 / 页面 / Cron / 模块..."
                className="w-full bg-transparent text-xs outline-none"
                style={{ color: theme.ui.textPrimary }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="rounded p-0.5 hover:opacity-75"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div
              className="flex items-center justify-between text-[11px]"
              style={{ color: theme.ui.textSecondary }}
            >
              <span>已选 {selectedEntryIds.length}/3 个入口（支持勾选多选）</span>
              {selectedEntryIds.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedEntryIds((prev) => prev.slice(0, 1))
                  }
                  className="font-semibold underline hover:opacity-80"
                >
                  仅保留首个
                </button>
              )}
            </div>
          </div>

          {/* 按模块分组的入口列表 */}
          <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
            {groupedEntries.map(([groupName, entries]) => {
              const isCollapsed = Boolean(collapsedGroups[groupName]);
              return (
                <div key={groupName} className="space-y-1">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({
                        ...prev,
                        [groupName]: !prev[groupName],
                      }))
                    }
                    className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-[11px] font-semibold transition hover:opacity-80"
                    style={{ color: theme.ui.textSecondary }}
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      {isCollapsed ? (
                        <ChevronRight className="h-3 w-3 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0" />
                      )}
                      <span className="truncate font-mono">{groupName}</span>
                    </span>
                    <span className="ml-1 shrink-0 rounded-full px-1.5 text-[10px]">
                      {entries.length}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="space-y-1">
                      {entries.map((ep) => {
                        const checked = selectedEntryIds.includes(ep.id);
                        const badge = getMethodBadgeStyle(
                          ep.method,
                          ep.kind,
                          theme.isDark
                        );
                        return (
                          <div
                            key={ep.id}
                            className="flex items-start gap-1.5 rounded-xl border p-2 transition"
                            style={{
                              backgroundColor: checked
                                ? theme.ui.surfaceMuted
                                : "transparent",
                              borderColor: checked
                                ? theme.layers.presentation.accent
                                : theme.ui.border,
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => handleToggleMultiEntry(ep.id)}
                              className="mt-0.5 shrink-0 rounded p-0.5 hover:opacity-80"
                              title={checked ? "取消多选" : "加入多选对比（最多 3 个）"}
                            >
                              {checked ? (
                                <CheckSquare
                                  className="h-3.5 w-3.5"
                                  style={{ color: theme.layers.presentation.accent }}
                                />
                              ) : (
                                <Square
                                  className="h-3.5 w-3.5"
                                  style={{ color: theme.ui.textSecondary }}
                                />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSelectSingleEntry(ep.id)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-bold"
                                  style={{
                                    backgroundColor: badge.bg,
                                    color: badge.fg,
                                  }}
                                >
                                  {badge.label}
                                </span>
                                <span className="truncate text-xs font-semibold">
                                  {ep.routeOrTarget ?? ep.name}
                                </span>
                              </div>
                              {ep.docSummary && (
                                <div className="mt-0.5 truncate text-[11px] font-medium">
                                  {ep.docSummary}
                                </div>
                              )}
                              <div
                                className="mt-0.5 truncate font-mono text-[10px]"
                                style={{ color: theme.ui.textSecondary }}
                              >
                                {ep.location.relativePath}:{ep.location.startLine}
                              </div>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {groupedEntries.length === 0 && (
              <div
                className="rounded-xl border p-3 text-xs"
                style={{
                  borderColor: theme.ui.border,
                  color: theme.ui.textSecondary,
                }}
              >
                {ir.entryPoints.length === 0
                  ? "当前项目未识别到 HTTP/Page/Cron/CLI 入口特征。"
                  : "没有匹配当前搜索条件的入口点。"}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* 右侧：顶部控制栏 + 纯矢量调用流程图/时序图画布 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 顶部控制条 */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"
          style={{
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.ui.border,
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition hover:opacity-85"
                style={{
                  borderColor: theme.ui.border,
                  backgroundColor: theme.ui.surfaceMuted,
                }}
                title="展开入口清单栏"
              >
                <PanelLeftOpen className="h-3.5 w-3.5" />
                入口清单
              </button>
            )}

            {/* 流程图 / 时序图 视图模式切换 */}
            <div
              className="flex items-center rounded-lg border p-0.5"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.surfaceMuted,
              }}
            >
              <button
                type="button"
                onClick={() => setDiagramMode("flowchart")}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition"
                style={{
                  backgroundColor:
                    diagramMode === "flowchart"
                      ? theme.ui.surfaceBg
                      : "transparent",
                  color:
                    diagramMode === "flowchart"
                      ? theme.ui.textPrimary
                      : theme.ui.textSecondary,
                }}
              >
                <Workflow className="h-3.5 w-3.5" />
                流程图
              </button>
              <button
                type="button"
                onClick={() => setDiagramMode("sequence")}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition"
                style={{
                  backgroundColor:
                    diagramMode === "sequence"
                      ? theme.ui.surfaceBg
                      : "transparent",
                  color:
                    diagramMode === "sequence"
                      ? theme.ui.textPrimary
                      : theme.ui.textSecondary,
                }}
              >
                <GitBranch className="h-3.5 w-3.5" />
                时序图
              </button>
            </div>

            {/* 调用深度滑块（1~4 层） */}
            <label
              className="flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.surfaceMuted,
              }}
            >
              <span className="font-medium">调用深度</span>
              <input
                type="range"
                min={1}
                max={4}
                step={1}
                value={maxDepth}
                onChange={(e) => setMaxDepth(Number(e.target.value))}
                className="w-20 accent-blue-600"
              />
              <span className="w-8 text-right font-mono font-bold">
                {maxDepth} 层
              </span>
            </label>

            {/* 噪声过滤开关 */}
            <button
              type="button"
              onClick={() => setFilterNoise((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-85"
              style={{
                backgroundColor: filterNoise
                  ? theme.ui.accentBg
                  : theme.ui.surfaceMuted,
                color: filterNoise ? theme.ui.accentText : theme.ui.textPrimary,
              }}
              title="默认跳过 logger.* / console.*、简单 getter/setter 与基础格式化调用"
            >
              <Filter className="h-3.5 w-3.5" />
              {filterNoise
                ? `噪声过滤: 开 (${flowGraph.filteredNoiseCount})`
                : "噪声过滤: 关"}
            </button>
          </div>

          {/* 诚实边界与环路状态徽标 */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className="rounded-full px-2 py-0.5 font-medium"
              style={{
                backgroundColor: theme.ui.surfaceMuted,
                color: theme.ui.textSecondary,
              }}
            >
              节点 {flowGraph.nodes.length} · 步骤 {flowGraph.edges.length}
            </span>
            {flowGraph.truncatedCycleCount > 0 && (
              <span className="rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-700">
                递归/循环已截断 ({flowGraph.truncatedCycleCount})
              </span>
            )}
            {flowGraph.unresolvedCount > 0 && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                虚线未解析边界 ({flowGraph.unresolvedCount})
              </span>
            )}
          </div>
        </div>

        {/* 纯矢量画布舞台 */}
        <div
          ref={stageRef}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onClick={handleCanvasClick}
          className="relative flex-1 overflow-hidden select-none"
          style={{
            backgroundColor: theme.canvasBg,
            cursor: dragRef.current.dragging ? "grabbing" : "grab",
          }}
        >
          <div
            className="ra-svg-host"
            style={{
              transform: `translate(${translate.x}px, ${translate.y}px) scale(${scale})`,
              transformOrigin: "0 0",
              width: "max-content",
              height: "max-content",
            }}
            dangerouslySetInnerHTML={{ __html: rendered.svg }}
          />

          {/* 右下角缩放胶囊 */}
          <div
            className="absolute right-4 bottom-4 z-10 flex items-center gap-1 rounded-xl border px-2 py-1 shadow-sm"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
              color: theme.ui.textPrimary,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() =>
                setScale((s) => Number(Math.max(0.25, s - 0.1).toFixed(2)))
              }
              className="rounded-lg p-1.5 hover:opacity-80"
              title="缩小"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="w-12 text-center font-mono text-xs font-medium">
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button"
              onClick={() =>
                setScale((s) => Number(Math.min(2.5, s + 0.1).toFixed(2)))
              }
              className="rounded-lg p-1.5 hover:opacity-80"
              title="放大"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <div
              className="mx-1 h-4 w-px"
              style={{ backgroundColor: theme.ui.border }}
            />
            <button
              type="button"
              onClick={fitView}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium hover:opacity-80"
              title="适应全屏"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              适应
            </button>
          </div>

          {/* 底部提示 */}
          <div
            className="pointer-events-none absolute bottom-4 left-4 rounded-lg border px-3 py-1.5 text-[11px]"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
              color: theme.ui.textSecondary,
            }}
          >
            支持顶栏一键导出当前{diagramMode === "flowchart" ? "调用流程图" : "调用时序图"}为 SVG / PNG 2x / 离线 HTML · 点击节点或连线溯源
          </div>
        </div>
      </div>
    </div>
  );
}
