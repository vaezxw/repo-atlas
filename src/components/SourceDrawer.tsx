import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Code2,
  EyeOff,
  FileCode2,
  Fingerprint,
  FolderOpen,
  GitCommitHorizontal,
  Minimize2,
  Pencil,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  fetchSourceTrace,
  openSourceInEditor,
  revealSourceInExplorer,
} from "../services/bridge";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type {
  GraphEdge,
  GraphNode,
  NodeAnnotationPatch,
  ProjectGraphIR,
  SourceTraceDetail,
} from "../types/graphIr";

interface SourceDrawerProps {
  node: GraphNode | null;
  edge?: GraphEdge | null;
  ir: ProjectGraphIR;
  activeNodes?: GraphNode[];
  activeEdges?: GraphEdge[];
  themeId: ThemeId;
  onClose: () => void;
  onJumpNode: (nodeId: string) => void;
  onUpdateNodeAnnotation?: (
    nodeId: string,
    patch: NodeAnnotationPatch
  ) => void;
}

export function SourceDrawer({
  node,
  edge = null,
  ir,
  activeNodes,
  activeEdges,
  themeId,
  onClose,
  onJumpNode,
  onUpdateNodeAnnotation,
}: SourceDrawerProps) {
  const theme = GRAPH_THEMES[themeId];
  const [traceDetail, setTraceDetail] = useState<SourceTraceDetail | null>(
    null
  );
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [actionNotice, setActionNotice] = useState<{
    kind: "info" | "warn";
    text: string;
  } | null>(null);

  const targetId = node?.id ?? edge?.id ?? null;
  const targetKind: "node" | "edge" | null = node
    ? "node"
    : edge
      ? "edge"
      : null;

  useEffect(() => {
    setEditingName(false);
    setDraftName(node?.label ?? "");
    setActionNotice(null);
  }, [node?.id, node?.label, edge?.id]);

  useEffect(() => {
    if (!targetId || !targetKind) {
      setTraceDetail(null);
      return;
    }
    let cancelled = false;
    void fetchSourceTrace(ir, targetId, targetKind).then((detail) => {
      if (!cancelled) {
        setTraceDetail(detail);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ir, targetId, targetKind]);

  const nodes = activeNodes ?? ir.nodes;
  const edges = activeEdges ?? ir.edges;
  const nodeMap = useMemo(
    () => new Map(nodes.map((n) => [n.id, n])),
    [nodes]
  );

  if (!node && !edge) return null;

  const incoming = node
    ? edges.filter((e) => e.target === node.id)
    : edge
      ? [edge]
      : [];
  const outgoing = node
    ? edges.filter((e) => e.source === node.id)
    : edge
      ? [edge]
      : [];

  const handleSaveName = () => {
    if (!node || !onUpdateNodeAnnotation) return;
    const trimmed = draftName.trim();
    const original = node.originalLabel ?? node.label;
    onUpdateNodeAnnotation(node.id, {
      customName: trimmed && trimmed !== original ? trimmed : null,
    });
    setEditingName(false);
  };

  const handleResetName = () => {
    if (!node || !onUpdateNodeAnnotation) return;
    onUpdateNodeAnnotation(node.id, { customName: null });
    setEditingName(false);
  };

  const handleRevealExplorer = async (relativePath: string) => {
    setActionNotice(null);
    try {
      const res = await revealSourceInExplorer(ir.rootPath, relativePath);
      setActionNotice({
        kind: res.ok && !res.fallbackUsed ? "info" : "warn",
        text: res.message,
      });
    } catch (err) {
      setActionNotice({
        kind: "warn",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleOpenEditor = async (relativePath: string, line: number) => {
    setActionNotice(null);
    try {
      const res = await openSourceInEditor(ir.rootPath, relativePath, line);
      setActionNotice({
        kind: res.ok && !res.fallbackUsed ? "info" : "warn",
        text: res.message,
      });
    } catch (err) {
      setActionNotice({
        kind: "warn",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const displayTitle =
    node?.label ??
    traceDetail?.title ??
    `${nodeMap.get(edge!.source)?.label ?? edge!.source} → ${nodeMap.get(edge!.target)?.label ?? edge!.target}`;

  const displaySubtitle =
    node?.qualifiedName ??
    traceDetail?.qualifiedName ??
    `${edge!.kind} (${edge!.weight})`;

  const locations =
    traceDetail?.locations ??
    (node?.sourceLocations ?? edge?.sourceLocations ?? []).map((loc) => ({
      relativePath: loc.relativePath,
      absolutePath: null,
      existsOnDisk: false,
      startLine: loc.startLine,
      endLine: loc.endLine,
      symbolName: loc.symbolName ?? null,
      codeSnippet: null,
      commentExcerpt: null,
    }));

  return (
    <aside
      className="flex w-80 shrink-0 flex-col border-l"
      style={{
        backgroundColor: theme.ui.surfaceBg,
        borderColor: theme.ui.border,
        color: theme.ui.textPrimary,
      }}
    >
      {/* 顶部标题区 + 节点中文名称直接编辑 */}
      <div
        className="border-b px-4 py-3"
        style={{ borderColor: theme.ui.border }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {node && editingName ? (
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  autoFocus
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveName();
                    if (e.key === "Escape") setEditingName(false);
                  }}
                  placeholder="输入中文业务名称..."
                  className="w-full rounded-md border px-2 py-1 text-xs font-semibold outline-none"
                  style={{
                    borderColor: theme.layers.presentation.accent,
                    backgroundColor: theme.ui.pageBg,
                    color: theme.ui.textPrimary,
                  }}
                />
                <button
                  type="button"
                  onClick={handleSaveName}
                  className="rounded-md p-1 text-emerald-600 hover:bg-emerald-50"
                  title="保存中文名称"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <div className="truncate text-sm font-bold">{displayTitle}</div>
                {node && onUpdateNodeAnnotation && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftName(node.label);
                      setEditingName(true);
                    }}
                    className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
                    title="修改中文业务名（本地持久化）"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            {node?.customName && node.originalLabel && (
              <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px]">
                <span
                  className="truncate font-mono"
                  style={{ color: theme.ui.textSecondary }}
                >
                  原符号：{node.originalLabel}
                </span>
                {onUpdateNodeAnnotation && (
                  <button
                    type="button"
                    onClick={handleResetName}
                    className="inline-flex shrink-0 items-center gap-0.5 text-[10px] underline hover:opacity-80"
                    style={{ color: theme.ui.textSecondary }}
                    title="恢复原始解析名"
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    还原
                  </button>
                )}
              </div>
            )}

            <div
              className="mt-0.5 truncate font-mono text-[11px]"
              style={{ color: theme.ui.textSecondary }}
            >
              {displaySubtitle}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 hover:opacity-75"
            title="关闭溯源抽屉"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 节点微调快捷开关（高亮 / 折叠子节点 / 隐藏） */}
        {node && onUpdateNodeAnnotation && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                onUpdateNodeAnnotation(node.id, {
                  highlighted: !node.highlighted,
                })
              }
              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85"
              style={{
                borderColor: node.highlighted ? "#D97706" : theme.ui.border,
                backgroundColor: node.highlighted
                  ? theme.isDark
                    ? "#78350F"
                    : "#FEF3C7"
                  : theme.ui.surfaceMuted,
                color: node.highlighted
                  ? theme.isDark
                    ? "#FDE68A"
                    : "#B45309"
                  : theme.ui.textPrimary,
              }}
            >
              <Sparkles className="h-3 w-3" />
              {node.highlighted ? "已重点高亮" : "重点高亮"}
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdateNodeAnnotation(node.id, {
                  collapsed: !node.collapsed,
                })
              }
              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: node.collapsed
                  ? theme.ui.accentBg
                  : theme.ui.surfaceMuted,
                color: node.collapsed
                  ? theme.ui.accentText
                  : theme.ui.textPrimary,
              }}
            >
              <Minimize2 className="h-3 w-3" />
              {node.collapsed ? "展开子节点" : "折叠子节点"}
            </button>
            <button
              type="button"
              onClick={() => {
                onUpdateNodeAnnotation(node.id, { hidden: true });
                onClose();
              }}
              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.surfaceMuted,
                color: theme.ui.textPrimary,
              }}
            >
              <EyeOff className="h-3 w-3" />
              隐藏
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        {/* 外部定位操作反馈条 */}
        {actionNotice && (
          <div
            className={`rounded-xl border px-3 py-2 text-[11px] leading-relaxed ${
              actionNotice.kind === "warn"
                ? "border-amber-300 bg-amber-50 text-amber-900"
                : "border-emerald-300 bg-emerald-50 text-emerald-900"
            }`}
          >
            {actionNotice.text}
          </div>
        )}

        {/* 稳定语义 ID */}
        <div
          className="rounded-xl border p-3"
          style={{
            backgroundColor: theme.ui.surfaceMuted,
            borderColor: theme.ui.border,
          }}
        >
          <div
            className="mb-1 flex items-center gap-1.5 font-semibold"
            style={{ color: theme.ui.textSecondary }}
          >
            <Fingerprint className="h-3.5 w-3.5" />
            {node ? "稳定语义节点 ID（行号无关）" : "稳定依赖边 ID"}
          </div>
          <code className="block break-all font-mono text-[11px]">
            {targetId}
          </code>
        </div>

        {/* 职责 / 原始注释 */}
        {(node?.summary || traceDetail?.summary) && (
          <div>
            <div
              className="mb-1 font-semibold"
              style={{ color: theme.ui.textSecondary }}
            >
              源码注释 / 模块职责
            </div>
            <p className="leading-relaxed">
              {node?.summary ?? traceDetail?.summary}
            </p>
          </div>
        )}

        {/* 源码锚点列表 + 资源管理器 / VS Code 定位 */}
        <div>
          <div
            className="mb-1.5 flex items-center gap-1.5 font-semibold"
            style={{ color: theme.ui.textSecondary }}
          >
            <FileCode2 className="h-3.5 w-3.5" />
            真实源码溯源 ({locations.length})
          </div>
          <div className="space-y-2">
            {locations.map((loc, idx) => (
              <div
                key={`${loc.relativePath}-${loc.startLine}-${idx}`}
                className="space-y-1.5 rounded-xl border p-2.5"
                style={{
                  borderColor: theme.ui.border,
                  backgroundColor: theme.ui.pageBg,
                }}
              >
                <div className="break-all font-mono text-[11px] font-semibold">
                  {loc.relativePath}
                </div>
                <div
                  className="flex items-center justify-between font-mono text-[10.5px]"
                  style={{ color: theme.ui.textSecondary }}
                >
                  <span>
                    L{loc.startLine} – L{loc.endLine}
                  </span>
                  {loc.symbolName && (
                    <span className="max-w-[140px] truncate">
                      {loc.symbolName}
                    </span>
                  )}
                </div>

                {loc.codeSnippet && (
                  <pre
                    className="max-h-28 overflow-x-auto rounded-lg border p-2 font-mono text-[10px] leading-snug"
                    style={{
                      borderColor: theme.ui.border,
                      backgroundColor: theme.ui.surfaceBg,
                      color: theme.ui.textSecondary,
                    }}
                  >
                    {loc.codeSnippet}
                  </pre>
                )}

                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleOpenEditor(loc.relativePath, loc.startLine)}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85"
                    style={{
                      borderColor: theme.ui.border,
                      backgroundColor: theme.ui.surfaceBg,
                      color: theme.ui.textPrimary,
                    }}
                    title={`在 VS Code 中打开并定位到第 ${loc.startLine} 行`}
                  >
                    <Code2 className="h-3 w-3" />
                    VS Code :L{loc.startLine}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRevealExplorer(loc.relativePath)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85"
                    style={{
                      borderColor: theme.ui.border,
                      backgroundColor: theme.ui.surfaceBg,
                      color: theme.ui.textPrimary,
                    }}
                    title="在系统资源管理器中显示此文件"
                  >
                    <FolderOpen className="h-3 w-3" />
                    文件夹
                  </button>
                </div>
              </div>
            ))}
            {locations.length === 0 && (
              <div
                className="rounded-lg border px-2.5 py-2 text-[11px]"
                style={{
                  borderColor: theme.ui.border,
                  color: theme.ui.textSecondary,
                }}
              >
                当前元素暂无可定位的源码行记录。
              </div>
            )}
          </div>
        </div>

        {/* 入边 / 出边依赖明细 */}
        <div>
          <div
            className="mb-1.5 flex items-center gap-1.5 font-semibold"
            style={{ color: theme.ui.textSecondary }}
          >
            <GitCommitHorizontal className="h-3.5 w-3.5" />
            {node
              ? `依赖关系（入边 ${incoming.length} / 出边 ${outgoing.length}）`
              : "连线起止节点"}
          </div>
          <div className="space-y-1.5">
            {outgoing.map((e) => {
              const target = nodeMap.get(e.target);
              return (
                <button
                  key={`out-${e.id}`}
                  type="button"
                  onClick={() => target && onJumpNode(target.id)}
                  className="flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition hover:opacity-85"
                  style={{ borderColor: theme.ui.border }}
                >
                  <span className="truncate">
                    → {target?.label ?? e.target}
                  </span>
                  <span
                    className="ml-2 shrink-0 text-[10px]"
                    style={{ color: theme.ui.textSecondary }}
                  >
                    {e.label ?? e.kind}
                  </span>
                </button>
              );
            })}
            {incoming.map((e) => {
              const source = nodeMap.get(e.source);
              return (
                <button
                  key={`in-${e.id}`}
                  type="button"
                  onClick={() => source && onJumpNode(source.id)}
                  className="flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition hover:opacity-85"
                  style={{ borderColor: theme.ui.border }}
                >
                  <span className="truncate">
                    ← {source?.label ?? e.source}
                  </span>
                  <span
                    className="ml-2 shrink-0 text-[10px]"
                    style={{ color: theme.ui.textSecondary }}
                  >
                    {e.label ?? e.kind}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}
