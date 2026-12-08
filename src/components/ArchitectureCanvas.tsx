import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDownUp,
  ArrowLeftRight,
  Database,
  Eye,
  EyeOff,
  FileCode2,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type {
  GraphLayoutResult,
  LayoutDirection,
  PositionedNode,
} from "../layout/elkTypes";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type {
  ArchitectureViewMode,
  DegradedLanguageNotice,
  GraphNode,
  NodeAnnotationPatch,
} from "../types/graphIr";

interface ArchitectureCanvasProps {
  themeId: ThemeId;
  layout: GraphLayoutResult | null;
  svgMarkup: string;
  layoutLoading: boolean;
  layoutError?: string | null;
  direction: LayoutDirection;
  viewMode: ArchitectureViewMode;
  hasCompactView: boolean;
  aggregationNote?: string | null;
  degradedNotices?: DegradedLanguageNotice[];
  hideUtilities: boolean;
  showMiddleware: boolean;
  searchQuery: string;
  searchMatchedNodeIds: string[];
  hiddenNodes: GraphNode[];
  onChangeSearchQuery: (q: string) => void;
  onChangeDirection: (dir: LayoutDirection) => void;
  onChangeViewMode: (mode: ArchitectureViewMode) => void;
  onToggleUtilities: () => void;
  onToggleMiddleware: () => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onUpdateNodeAnnotation: (nodeId: string, patch: NodeAnnotationPatch) => void;
  onRestoreHiddenNodes: (nodeIds?: string[]) => void;
}

interface ContextMenuState {
  node: PositionedNode;
  x: number;
  y: number;
}

interface InlineEditState {
  node: PositionedNode;
  value: string;
}

export function ArchitectureCanvas({
  themeId,
  layout,
  svgMarkup,
  layoutLoading,
  layoutError,
  direction,
  viewMode,
  hasCompactView,
  aggregationNote,
  degradedNotices = [],
  hideUtilities,
  showMiddleware,
  searchQuery,
  searchMatchedNodeIds,
  hiddenNodes,
  onChangeSearchQuery,
  onChangeDirection,
  onChangeViewMode,
  onToggleUtilities,
  onToggleMiddleware,
  onSelectNode,
  onSelectEdge,
  onUpdateNodeAnnotation,
  onRestoreHiddenNodes,
}: ArchitectureCanvasProps) {
  const theme = GRAPH_THEMES[themeId];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);

  const [scale, setScale] = useState(0.9);
  const [translate, setTranslate] = useState({ x: 32, y: 24 });
  const [dismissNotice, setDismissNotice] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null);
  const [hiddenPopoverOpen, setHiddenPopoverOpen] = useState(false);
  const [searchCursor, setSearchCursor] = useState(0);

  const dragStateRef = useRef<{
    dragging: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const positionedNodeMap = useMemo(() => {
    const map = new Map<string, PositionedNode>();
    for (const n of layout?.nodes ?? []) {
      map.set(n.id, n);
    }
    return map;
  }, [layout]);

  useEffect(() => {
    setDismissNotice(false);
  }, [degradedNotices, aggregationNote, layoutError, layout?.fallbackReason]);

  useEffect(() => {
    setSearchCursor(0);
  }, [searchQuery]);

  useEffect(() => {
    if (inlineEdit && inlineInputRef.current) {
      inlineInputRef.current.focus();
      inlineInputRef.current.select();
    }
  }, [inlineEdit?.node.id]);

  // 仅当布局尺寸 / 方向变化时自动 Fit View（避免双击改名后画布视角跳动）
  const layoutFitKey = layout
    ? `${layout.direction}:${layout.width}:${layout.height}:${layout.lanes.length}`
    : "";

  const fitView = useCallback(() => {
    if (!containerRef.current || !layout) return;
    const rect = containerRef.current.getBoundingClientRect();
    const pad = 48;
    const availW = Math.max(320, rect.width - pad);
    const availH = Math.max(240, rect.height - pad);
    const nextScale = Math.min(
      1.05,
      Math.max(0.35, Math.min(availW / layout.width, availH / layout.height))
    );
    const offsetX = Math.max(
      16,
      Math.round((rect.width - layout.width * nextScale) / 2)
    );
    const offsetY = Math.max(
      16,
      Math.round((rect.height - layout.height * nextScale) / 2)
    );
    setScale(Number(nextScale.toFixed(2)));
    setTranslate({ x: offsetX, y: offsetY });
  }, [layout]);

  useEffect(() => {
    fitView();
  }, [layoutFitKey]);

  const centerOnNode = useCallback(
    (nodeId: string) => {
      const target = positionedNodeMap.get(nodeId);
      if (!target || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const targetScale = Math.max(scale, 0.95);
      const cx = target.x + target.width / 2;
      const cy = target.y + target.height / 2;
      setScale(Number(targetScale.toFixed(2)));
      setTranslate({
        x: Math.round(rect.width / 2 - cx * targetScale),
        y: Math.round(rect.height / 2 - cy * targetScale),
      });
    },
    [positionedNodeMap, scale]
  );

  const handleFocusNextSearchMatch = () => {
    if (searchMatchedNodeIds.length === 0) return;
    const idx = searchCursor % searchMatchedNodeIds.length;
    const targetId = searchMatchedNodeIds[idx];
    centerOnNode(targetId);
    onSelectNode(targetId);
    setSearchCursor((prev) => (prev + 1) % searchMatchedNodeIds.length);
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
    setContextMenu(null);
    dragStateRef.current = {
      dragging: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: translate.x,
      origY: translate.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragStateRef.current.dragging) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragStateRef.current.moved = true;
    }
    setTranslate({
      x: dragStateRef.current.origX + dx,
      y: dragStateRef.current.origY + dy,
    });
  };

  const handleMouseUp = () => {
    dragStateRef.current.dragging = false;
  };

  const handleCanvasClick = (e: React.MouseEvent) => {
    setContextMenu(null);
    if (dragStateRef.current.moved) return;
    const target = e.target as Element | null;
    const nodeGroup = target?.closest("[data-node-id]");
    if (nodeGroup) {
      const nodeId = nodeGroup.getAttribute("data-node-id");
      onSelectEdge(null);
      onSelectNode(nodeId);
      return;
    }
    const edgeGroup = target?.closest("[data-edge-id]");
    if (edgeGroup) {
      const edgeId = edgeGroup.getAttribute("data-edge-id");
      onSelectNode(null);
      onSelectEdge(edgeId);
      return;
    }
    onSelectNode(null);
    onSelectEdge(null);
  };

  const openInlineRename = (node: PositionedNode) => {
    setContextMenu(null);
    setInlineEdit({
      node,
      value: node.label,
    });
  };

  const commitInlineRename = () => {
    if (!inlineEdit) return;
    const trimmed = inlineEdit.value.trim();
    const original = inlineEdit.node.originalLabel ?? inlineEdit.node.label;
    onUpdateNodeAnnotation(inlineEdit.node.id, {
      customName: trimmed && trimmed !== original ? trimmed : null,
    });
    setInlineEdit(null);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    const target = e.target as Element | null;
    const nodeGroup = target?.closest("[data-node-id]");
    if (!nodeGroup) return;
    const nodeId = nodeGroup.getAttribute("data-node-id");
    if (!nodeId) return;
    const posNode = positionedNodeMap.get(nodeId);
    if (posNode) {
      e.stopPropagation();
      openInlineRename(posNode);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    const target = e.target as Element | null;
    const nodeGroup = target?.closest("[data-node-id]");
    if (!nodeGroup || !containerRef.current) {
      setContextMenu(null);
      return;
    }
    const nodeId = nodeGroup.getAttribute("data-node-id");
    if (!nodeId) return;
    const posNode = positionedNodeMap.get(nodeId);
    if (!posNode) return;

    e.preventDefault();
    e.stopPropagation();

    const rect = containerRef.current.getBoundingClientRect();
    const menuW = 196;
    const menuH = 220;
    const rawX = e.clientX - rect.left;
    const rawY = e.clientY - rect.top;

    setContextMenu({
      node: posNode,
      x: Math.max(8, Math.min(rect.width - menuW - 8, rawX)),
      y: Math.max(8, Math.min(rect.height - menuH - 8, rawY)),
    });
  };

  const fallbackNotice = layout?.fallbackReason ?? null;
  const showBanner =
    !dismissNotice &&
    (degradedNotices.length > 0 ||
      Boolean(aggregationNote) ||
      Boolean(layoutError) ||
      Boolean(fallbackNotice));

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onClick={handleCanvasClick}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      className="relative flex-1 overflow-hidden select-none"
      style={{
        backgroundColor: theme.canvasBg,
        cursor: dragStateRef.current.dragging ? "grabbing" : "grab",
      }}
    >
      {/* 左上角轻量浮动控制条（PRD 4.2 & F3.2 & F4.1） */}
      <div
        className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5 rounded-xl border px-2.5 py-1.5 shadow-sm"
        style={{
          backgroundColor: theme.ui.surfaceBg,
          borderColor: theme.ui.border,
          color: theme.ui.textPrimary,
        }}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {/* 汇报精简模式 / 工程详细模式切换 */}
        {hasCompactView && (
          <div
            className="flex items-center rounded-lg border p-0.5"
            style={{
              borderColor: theme.ui.border,
              backgroundColor: theme.ui.surfaceMuted,
            }}
          >
            <button
              type="button"
              onClick={() => onChangeViewMode("compact")}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition"
              style={{
                backgroundColor:
                  viewMode === "compact" ? theme.ui.surfaceBg : "transparent",
                color:
                  viewMode === "compact"
                    ? theme.ui.textPrimary
                    : theme.ui.textSecondary,
              }}
              title="按二级业务目录聚合收敛为 8~20 个核心节点，适合 PPT 汇报"
            >
              <Layers className="h-3 w-3" />
              汇报精简
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode("detailed")}
              className="rounded-md px-2 py-1 text-xs font-semibold transition"
              style={{
                backgroundColor:
                  viewMode === "detailed" ? theme.ui.surfaceBg : "transparent",
                color:
                  viewMode === "detailed"
                    ? theme.ui.textPrimary
                    : theme.ui.textSecondary,
              }}
              title="展开全部已解析文件/模块节点，适合开发排查"
            >
              工程详细
            </button>
          </div>
        )}

        {/* TB / LR 排版方向 */}
        <button
          type="button"
          onClick={() =>
            onChangeDirection(direction === "DOWN" ? "RIGHT" : "DOWN")
          }
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-85"
          style={{ backgroundColor: theme.ui.surfaceMuted }}
        >
          {direction === "DOWN" ? (
            <>
              <ArrowDownUp className="h-3.5 w-3.5" />
              自上而下 (TB)
            </>
          ) : (
            <>
              <ArrowLeftRight className="h-3.5 w-3.5" />
              从左到右 (LR)
            </>
          )}
        </button>

        {/* 去噪开关：隐藏通用工具节点 */}
        <button
          type="button"
          onClick={onToggleUtilities}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-85"
          style={{
            backgroundColor: hideUtilities
              ? theme.ui.accentBg
              : theme.ui.surfaceMuted,
            color: hideUtilities ? theme.ui.accentText : theme.ui.textPrimary,
          }}
          title="隐藏 utils / common / types / constants / assets / tests 对主干的噪声连线"
        >
          {hideUtilities ? (
            <EyeOff className="h-3.5 w-3.5" />
          ) : (
            <Eye className="h-3.5 w-3.5" />
          )}
          {hideUtilities
            ? `已去噪工具 (${layout?.hiddenUtilityCount ?? 0})`
            : "隐藏工具节点"}
        </button>

        {/* 显示/隐藏外部中间件与数据库开关 */}
        <button
          type="button"
          onClick={onToggleMiddleware}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-85"
          style={{
            backgroundColor: showMiddleware
              ? theme.ui.accentBg
              : theme.ui.surfaceMuted,
            color: showMiddleware ? theme.ui.accentText : theme.ui.textPrimary,
          }}
          title="控制是否叠加显示 Docker / ORM / 源码识别出的数据库、缓存、队列与外部服务节点"
        >
          <Database className="h-3.5 w-3.5" />
          {showMiddleware
            ? "外部中间件: 开"
            : `中间件已隐藏 (${layout?.hiddenMiddlewareCount ?? 0})`}
        </button>

        {/* 节点搜索高亮框 */}
        <div
          className="flex items-center gap-1.5 rounded-lg border px-2 py-1"
          style={{
            borderColor: searchQuery
              ? theme.layers.presentation.accent
              : theme.ui.border,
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
            onChange={(e) => onChangeSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleFocusNextSearchMatch();
              }
            }}
            placeholder="搜索节点定位..."
            className="w-28 bg-transparent text-xs outline-none sm:w-36"
            style={{ color: theme.ui.textPrimary }}
          />
          {searchQuery && (
            <>
              <button
                type="button"
                onClick={handleFocusNextSearchMatch}
                className="rounded px-1 font-mono text-[10px] font-semibold hover:opacity-80"
                style={{
                  backgroundColor: theme.ui.surfaceMuted,
                  color:
                    searchMatchedNodeIds.length > 0
                      ? theme.layers.presentation.accent
                      : theme.ui.textSecondary,
                }}
                title="按回车或点击定位下一个匹配节点"
              >
                {searchMatchedNodeIds.length} 项
              </button>
              <button
                type="button"
                onClick={() => onChangeSearchQuery("")}
                className="rounded p-0.5 hover:opacity-75"
              >
                <X className="h-3 w-3" />
              </button>
            </>
          )}
        </div>

        {layoutLoading && (
          <span
            className="inline-flex items-center gap-1 text-xs"
            style={{ color: theme.ui.textSecondary }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ELK 排版中...
          </span>
        )}
      </div>

      {/* 顶部降级与聚合收敛友好提示条 */}
      {showBanner && (
        <div
          className="absolute top-14 left-3 z-10 flex max-w-2xl items-start gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-3 py-2 text-xs text-amber-900 shadow-sm"
          onClick={(e) => e.stopPropagation()}
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <div className="space-y-0.5">
            {degradedNotices.map((notice) => (
              <div key={notice.language}>{notice.message}</div>
            ))}
            {aggregationNote && viewMode === "compact" && (
              <div className="text-amber-800">{aggregationNote}</div>
            )}
            {fallbackNotice && (
              <div className="text-amber-900">{fallbackNotice}</div>
            )}
            {layoutError && (
              <div className="font-medium text-red-700">{layoutError}</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setDismissNotice(true)}
            className="ml-1 rounded p-0.5 hover:bg-amber-200/60"
            title="关闭提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 纯矢量 SVG 画布舞台 */}
      <div
        className="ra-svg-host"
        style={{
          transform: `translate(${translate.x}px, ${translate.y}px) scale(${scale})`,
          transformOrigin: "0 0",
          width: "max-content",
          height: "max-content",
        }}
        dangerouslySetInnerHTML={{ __html: svgMarkup }}
      />

      {/* 双击节点就地改名输入框（F4.3 30 秒汇报微调） */}
      {inlineEdit && (
        <div
          className="absolute z-30 rounded-xl border p-2 shadow-lg"
          style={{
            left: Math.max(12, translate.x + inlineEdit.node.x * scale),
            top: Math.max(60, translate.y + inlineEdit.node.y * scale),
            width: Math.max(224, inlineEdit.node.width * scale),
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.layers.presentation.accent,
            color: theme.ui.textPrimary,
          }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <input
            ref={inlineInputRef}
            type="text"
            value={inlineEdit.value}
            onChange={(e) =>
              setInlineEdit({ ...inlineEdit, value: e.target.value })
            }
            onBlur={commitInlineRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitInlineRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setInlineEdit(null);
              }
            }}
            placeholder="输入中文业务名（留空还原原名）"
            className="w-full rounded-md border px-2 py-1 text-xs font-bold outline-none"
            style={{
              borderColor: theme.ui.border,
              backgroundColor: theme.ui.pageBg,
              color: theme.ui.textPrimary,
            }}
          />
          <div
            className="mt-1 flex items-center justify-between text-[10px]"
            style={{ color: theme.ui.textSecondary }}
          >
            <span className="truncate font-mono">
              原符号：{inlineEdit.node.originalLabel ?? inlineEdit.node.qualifiedName}
            </span>
            <span className="ml-2 shrink-0">Enter 保存 · Esc 取消</span>
          </div>
        </div>
      )}

      {/* 右键节点上下文菜单（F4.3：隐藏 / 折叠子节点 / 重点高亮 / 重命名 / 溯源） */}
      {contextMenu && (
        <div
          className="absolute z-30 w-48 rounded-xl border p-1.5 text-xs shadow-xl"
          style={{
            left: contextMenu.x,
            top: contextMenu.y,
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.ui.border,
            color: theme.ui.textPrimary,
          }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div
            className="mb-1 truncate border-b px-2 py-1 text-[11px] font-bold"
            style={{
              borderColor: theme.ui.border,
              color: theme.ui.textSecondary,
            }}
          >
            {contextMenu.node.label}
          </div>
          <button
            type="button"
            onClick={() => openInlineRename(contextMenu.node)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:opacity-80"
            style={{ backgroundColor: "transparent" }}
          >
            <Pencil className="h-3.5 w-3.5" />
            修改中文业务名
          </button>
          <button
            type="button"
            onClick={() => {
              onUpdateNodeAnnotation(contextMenu.node.id, {
                highlighted: !contextMenu.node.highlighted,
              });
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:opacity-80"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
            {contextMenu.node.highlighted ? "取消高亮重点" : "设为高亮重点节点"}
          </button>
          <button
            type="button"
            onClick={() => {
              onUpdateNodeAnnotation(contextMenu.node.id, {
                collapsed: !contextMenu.node.collapsed,
              });
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:opacity-80"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            {contextMenu.node.collapsed ? "展开下游子节点" : "折叠下游子节点"}
          </button>
          <button
            type="button"
            onClick={() => {
              onUpdateNodeAnnotation(contextMenu.node.id, { hidden: true });
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-red-600 transition hover:opacity-80"
          >
            <EyeOff className="h-3.5 w-3.5" />
            隐藏此节点
          </button>
          <div
            className="my-1 h-px"
            style={{ backgroundColor: theme.ui.border }}
          />
          <button
            type="button"
            onClick={() => {
              onSelectEdge(null);
              onSelectNode(contextMenu.node.id);
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:opacity-80"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            查看源码溯源
          </button>
        </div>
      )}

      {/* 右下角画布操控胶囊 */}
      <div
        className="absolute right-4 bottom-4 z-10 flex items-center gap-1 rounded-xl border px-2 py-1 shadow-sm"
        style={{
          backgroundColor: theme.ui.surfaceBg,
          borderColor: theme.ui.border,
          color: theme.ui.textPrimary,
        }}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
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

      {/* 底部左下角：已隐藏节点恢复角标 + 轻操作提示 */}
      <div
        className="absolute bottom-4 left-4 z-10 flex items-center gap-2"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {hiddenNodes.length > 0 && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setHiddenPopoverOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold shadow-sm transition hover:opacity-90"
              style={{
                backgroundColor: theme.ui.accentBg,
                borderColor: theme.ui.accentBg,
                color: theme.ui.accentText,
              }}
            >
              <EyeOff className="h-3.5 w-3.5" />
              已隐藏 ({hiddenNodes.length})
            </button>

            {hiddenPopoverOpen && (
              <div
                className="absolute bottom-10 left-0 w-72 rounded-xl border p-2.5 text-xs shadow-xl"
                style={{
                  backgroundColor: theme.ui.surfaceBg,
                  borderColor: theme.ui.border,
                  color: theme.ui.textPrimary,
                }}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-bold">
                    已隐藏节点 ({hiddenNodes.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onRestoreHiddenNodes();
                      setHiddenPopoverOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold hover:opacity-80"
                    style={{
                      backgroundColor: theme.ui.surfaceMuted,
                      color: theme.layers.presentation.accent,
                    }}
                  >
                    <RotateCcw className="h-3 w-3" />
                    全部恢复
                  </button>
                </div>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {hiddenNodes.map((hn) => (
                    <div
                      key={hn.id}
                      className="flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5"
                      style={{
                        borderColor: theme.ui.border,
                        backgroundColor: theme.ui.pageBg,
                      }}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{hn.label}</div>
                        <div
                          className="truncate font-mono text-[10px]"
                          style={{ color: theme.ui.textSecondary }}
                        >
                          {hn.qualifiedName}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRestoreHiddenNodes([hn.id])}
                        className="shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium hover:opacity-80"
                        style={{
                          borderColor: theme.ui.border,
                          backgroundColor: theme.ui.surfaceBg,
                        }}
                      >
                        恢复
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div
          className="pointer-events-none rounded-lg border px-3 py-1.5 text-[11px]"
          style={{
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.ui.border,
            color: theme.ui.textSecondary,
          }}
        >
          双击节点改中文名 · 右键隐藏/折叠/高亮 · 点击节点或连线溯源
        </div>
      </div>
    </div>
  );
}
