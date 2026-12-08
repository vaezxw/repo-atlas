import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  ArrowLeftRight,
  Eye,
  EyeOff,
  Loader2,
  Maximize2,
  Minus,
  Plus,
} from "lucide-react";
import type { GraphLayoutResult, LayoutDirection } from "../layout/elkTypes";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";

interface ArchitectureCanvasProps {
  themeId: ThemeId;
  layout: GraphLayoutResult | null;
  svgMarkup: string;
  layoutLoading: boolean;
  direction: LayoutDirection;
  hideUtilities: boolean;
  onChangeDirection: (dir: LayoutDirection) => void;
  onToggleUtilities: () => void;
  onSelectNode: (nodeId: string | null) => void;
}

export function ArchitectureCanvas({
  themeId,
  layout,
  svgMarkup,
  layoutLoading,
  direction,
  hideUtilities,
  onChangeDirection,
  onToggleUtilities,
  onSelectNode,
}: ArchitectureCanvasProps) {
  const theme = GRAPH_THEMES[themeId];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0.9);
  const [translate, setTranslate] = useState({ x: 32, y: 24 });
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
  }, [fitView]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setScale((prev) =>
      Number(Math.min(2.5, Math.max(0.25, prev * factor)).toFixed(2))
    );
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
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
    if (dragStateRef.current.moved) return;
    const target = e.target as Element | null;
    const nodeGroup = target?.closest("[data-node-id]");
    if (nodeGroup) {
      const nodeId = nodeGroup.getAttribute("data-node-id");
      onSelectNode(nodeId);
    } else {
      onSelectNode(null);
    }
  };

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onClick={handleCanvasClick}
      className="relative flex-1 overflow-hidden select-none"
      style={{
        backgroundColor: theme.canvasBg,
        cursor: dragStateRef.current.dragging ? "grabbing" : "grab",
      }}
    >
      {/* 左上角轻量浮动控制条（PRD 4.2） */}
      <div
        className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-2 rounded-xl border px-2.5 py-1.5 shadow-sm"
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
        >
          {hideUtilities ? (
            <EyeOff className="h-3.5 w-3.5" />
          ) : (
            <Eye className="h-3.5 w-3.5" />
          )}
          {hideUtilities
            ? `已去噪工具节点 (${layout?.hiddenUtilityCount ?? 0})`
            : "隐藏通用工具节点"}
        </button>

        {layoutLoading && (
          <span
            className="inline-flex items-center gap-1 text-xs"
            style={{ color: theme.ui.textSecondary }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ELK Worker 排版中...
          </span>
        )}
      </div>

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

      {/* 右下角画布操控胶囊 */}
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

      {/* 底部轻提示 */}
      <div
        className="pointer-events-none absolute bottom-4 left-4 rounded-lg border px-3 py-1.5 text-[11px]"
        style={{
          backgroundColor: theme.ui.surfaceBg,
          borderColor: theme.ui.border,
          color: theme.ui.textSecondary,
        }}
      >
        滚轮缩放 · 拖拽画布平移 · 点击任意纯矢量节点查看稳定 ID 与源码溯源
      </div>
    </div>
  );
}
